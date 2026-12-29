import { DealerPayoutsService } from './dealer-payouts.service';

describe('Dealer payout retry',()=>{
  const account='f61db1b6-5bd6-4c68-9564-e063d34e1f68';
  function setup(saved:{account_id:string;reference_number:string}|null) {
    const query=jest.fn()
      .mockResolvedValueOnce({rows:[{dealer_id:'dealer'}]})
      .mockResolvedValueOnce({rows:[{id:'dealer'}]})
      .mockResolvedValueOnce({rows:[{dealer_id:'dealer',status:'PAID',finance_transaction_id:'transaction'}]})
      .mockResolvedValueOnce({rows:saved?[saved]:[]});
    const service=new DealerPayoutsService({transaction:(work:Function)=>work({query})} as never);
    return {query,service};
  }

  it('returns the original finance transaction for the same bank details without writing again',async()=>{
    const {query,service}=setup({account_id:account,reference_number:'DEKONT-1'});
    await expect(service.pay('request',account.toUpperCase(),' DEKONT-1 ','manager'))
      .resolves.toEqual({id:'request',financeTransactionId:'transaction',replayed:true});
    expect(query.mock.calls.every(([sql])=>sql.trimStart().startsWith('SELECT'))).toBe(true);
  });

  it.each([
    {account_id:'another-account',reference_number:'DEKONT-1'},
    {account_id:account,reference_number:'FARKLI-DEKONT'},
    null,
  ])('does not validate an inconsistent payout retry (%j)',async saved=>{
    const {query,service}=setup(saved);
    await expect(service.pay('request',account,'DEKONT-1','manager')).rejects.toThrow('farklı bilgilerle kaydedilmiş');
    expect(query).toHaveBeenCalledTimes(4);
    expect(query.mock.calls.every(([sql])=>sql.trimStart().startsWith('SELECT'))).toBe(true);
  });
});

describe('Dealer payout request balance',()=>{
  it.each([{available:'20.00',eligible:'50.00'},{available:'50.00',eligible:'20.00'}])(
    'rejects amounts that exceed either balance (%j) before writing a request',async balance=>{
      const query=jest.fn()
        .mockResolvedValueOnce({rows:[{dealer_id:'dealer'}]})
        .mockResolvedValueOnce({rowCount:1,rows:[{id:'dealer'}]})
        .mockResolvedValueOnce({rows:[]})
        .mockResolvedValueOnce({rows:[balance]});
      const service=new DealerPayoutsService({transaction:(work:Function)=>work({query})} as never);

      await expect(service.request('user','request',30)).rejects.toThrow('talep edilebilir primi aşıyor');
      expect(query).toHaveBeenCalledTimes(4);
      expect(query.mock.calls.every(([sql])=>/^(SELECT|WITH)\s/.test(sql.trimStart()))).toBe(true);
    },
  );
});

describe('Dealer payout approval balance',()=>{
  it.each([{available:'24.99',eligible:'25.00',allowed:false},{available:'25.00',eligible:'25.00',allowed:true}])(
    'rechecks the current balance excluding the request itself (%j)',async ({available,eligible,allowed})=>{
      const query=jest.fn()
        .mockResolvedValueOnce({rows:[{dealer_id:'dealer'}]})
        .mockResolvedValueOnce({rows:[{id:'dealer'}]})
        .mockResolvedValueOnce({rows:[{status:'REQUESTED',amount:'25.00',currency:'TRY'}]})
        .mockResolvedValueOnce({rows:[{available,eligible}]})
        .mockResolvedValueOnce({rowCount:1,rows:[{id:'request'}]})
        .mockResolvedValueOnce({rowCount:1});
      const service=new DealerPayoutsService({transaction:(work:Function)=>work({query})} as never);

      const result=service.decide('request','APPROVED','manager');
      if(allowed)await expect(result).resolves.toEqual({id:'request'});
      else await expect(result).rejects.toThrow('Talep onaylanmadı');
      expect(query).toHaveBeenNthCalledWith(4,expect.stringContaining('WITH earned'),['dealer','TRY','request']);
      expect(query).toHaveBeenCalledTimes(allowed?6:4);
    },
  );
});

describe('Dealer payout bank reference',()=>{
  it.each([true,false])('checks for an existing bank reference under the account lock (%s)',async duplicate=>{
    const query=jest.fn()
      .mockResolvedValueOnce({rows:[{dealer_id:'dealer'}]})
      .mockResolvedValueOnce({rows:[{id:'dealer'}]})
      .mockResolvedValueOnce({rows:[{dealer_id:'dealer',status:'APPROVED',amount:'25.00',currency:'TRY',due:true,payment_day:true}]})
      .mockResolvedValueOnce({rows:[{available:'25.00',eligible:'25.00'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'bank'}]})
      .mockResolvedValueOnce({rowCount:duplicate?1:0})
      .mockResolvedValueOnce({rows:[{id:'transaction'}]})
      .mockResolvedValue({rowCount:1});
    const service=new DealerPayoutsService({transaction:(work:Function)=>work({query})} as never);

    const result=service.pay('request','bank',' DEKONT-1 ','manager');
    if(duplicate)await expect(result).rejects.toThrow('başka bir prim ödemesinde kayıtlı');
    else await expect(result).resolves.toEqual({id:'request',financeTransactionId:'transaction'});
    expect(query).toHaveBeenNthCalledWith(5,expect.stringContaining('FOR UPDATE'),['bank','TRY']);
    expect(query).toHaveBeenNthCalledWith(6,expect.stringContaining('lower(regexp_replace(t.reference_number'),['bank','DEKONT-1']);
    expect(query).toHaveBeenCalledTimes(duplicate?6:9);
  });
});

it.each(['REQUESTED','APPROVED'])('blocks a suspended dealer before any write for %s',async status=>{
  const query=jest.fn().mockResolvedValueOnce({rows:[{dealer_id:'dealer'}]})
    .mockResolvedValueOnce({rows:[]})
    .mockResolvedValueOnce({rows:[{dealer_id:'dealer',status,due:true,payment_day:true}]});
  const service=new DealerPayoutsService({transaction:(fn:Function)=>fn({query})} as never);
  await expect(status==='REQUESTED'?service.decide('req','APPROVED','actor'):service.pay('req','bank','ref','actor')).rejects.toThrow('Pasif');
  expect(query.mock.calls[1][0]).toContain("status='ACTIVE' AND archived_at IS NULL FOR UPDATE");
  expect(query).toHaveBeenCalledTimes(3);
});

describe('Dealer payout decision recovery',()=>{
  it.each([
    ['APPROVED','manager',' Not ',true],
    ['REJECTED','manager','Not',true],
    ['APPROVED','other','Not',false],
    ['REJECTED','manager','Different',false],
  ] as const)('recognizes only the same decision and actor (%s, %s, %s)',async (status,actor,note,allowed)=>{
    const query=jest.fn()
      .mockResolvedValueOnce({rows:[{dealer_id:'dealer'}]})
      .mockResolvedValueOnce({rows:[{id:'dealer'}]})
      .mockResolvedValueOnce({rows:[{status,approved_by:'manager',note:'Not'}]});
    const service=new DealerPayoutsService({transaction:(work:Function)=>work({query})} as never);

    const result=service.decide('request',status,actor,note);
    if(allowed)await expect(result).resolves.toEqual({id:'request',replayed:true});
    else await expect(result).rejects.toThrow('farklı bilgilerle kaydedilmiş');
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls.every(([sql])=>sql.trimStart().startsWith('SELECT'))).toBe(true);
  });
});
