import { CommissionsService } from './commissions.service';
import { moneyCents, walletSql } from './dealer-wallet';

describe('CommissionsService legacy dealer earnings',()=>{
  it('preserves the fixed per-unit rule and reconciles refunds completed before delivery',async()=>{
    const query=jest.fn()
      .mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rows:[{id:'rule',amount_per_unit:'12.50'}]})
      .mockResolvedValueOnce({rows:[{id:'entry',amount:'62.50'}]})
      .mockResolvedValueOnce({rows:[{id:'first'},{id:'second'}]});
    const client={query};
    const service=new CommissionsService({query,transaction:(work:Function)=>work(client)} as never);
    const reverse=jest.spyOn(service,'reverseForOrder').mockResolvedValue({reversed:1});

    await expect(service.confirmForOrderItem({dealerId:'d',orderId:'o',orderItemId:'line',productId:'p',quantity:5})).resolves.toMatchObject({amount:'62.50'});
    expect(query).toHaveBeenNthCalledWith(2,expect.stringContaining("r.recipient_kind='DEALER'"),['p','d']);
    expect(query.mock.calls[1][0]).toContain('r.dealer_level_id=d.dealer_level_id');
    expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO commission_entries'),['d','o','line','rule',62.5]);
    expect(reverse).toHaveBeenNthCalledWith(1,'o',null,expect.any(String),client,'first','entry');
    expect(reverse).toHaveBeenNthCalledWith(2,'o',null,expect.any(String),client,'second','entry');
  });

  it('records each partial return once and limits total reversals to the original earnings',async()=>{
    const entry={id:'entry',dealer_id:'dealer',order_item_id:'line',rule_id:'rule',amount:'62.50',currency:'TRY',calculation_source:null};
    const saved=new Map<string|null,string>();
    const query=jest.fn(async (sql:string,params:unknown[])=>{
      if(sql.includes("entry_kind='EARN'"))return {rows:[entry]};
      if(sql.includes('return_id IS NOT DISTINCT'))return {rowCount:saved.has(params[1] as string|null)?1:0};
      if(sql.includes('SUM(amount)')){
        const total=[...saved.values()].reduce((sum,amount)=>sum+moneyCents(amount),0n);
        return {rows:[{amount:(Number(total)/100).toFixed(2)}]};
      }
      if(sql.includes('AS previously_returned'))return {rows:[{returned:2,original:5,previously_returned:2}]};
      if(sql.includes('INSERT INTO commission_entries')){
        expect(sql.split('VALUES')[0]).not.toContain('rule_id');
        expect(params[8]).toBe('DEALER_RULE_REVERSAL_V1');
        saved.set(params[6] as string|null,String(params[3]));
        return {rowCount:1};
      }
      return {rows:[]};
    });
    const service=new CommissionsService({transaction:(work:Function)=>work({query})} as never);

    await expect(service.reverseForOrder('order','actor','İade',undefined,'a')).resolves.toEqual({reversed:1});
    expect(saved.get('a')).toBe('-25.00');
    await expect(service.reverseForOrder('order','actor','İade',undefined,'a')).resolves.toEqual({reversed:0});
    await expect(service.reverseForOrder('order','actor','İade',undefined,'b')).resolves.toEqual({reversed:1});
    expect(saved.get('b')).toBe('-25.00');
    await expect(service.reverseForOrder('order','actor','İptal')).resolves.toEqual({reversed:1});
    expect(saved.get(null)).toBe('-12.50');
    expect(walletSql).toContain("'DEALER_RULE_REVERSAL_V1'");
  });
});
