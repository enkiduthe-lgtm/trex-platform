import { FinanceService } from './finance.service';
import { BadRequestException } from '@nestjs/common';

describe('Finance reconciliation input safety',()=>{
  it.each([['2026-02-29',undefined],['2026-04-31',undefined],['not-a-date',undefined],['0000-01-01',undefined],['2026-11-21T00:00:00Z',undefined],[undefined,'2026-13-01'],['2026-11-22','2026-11-21']])('rejects invalid or reversed dates before database access: %s / %s',async(from,to)=>{
    const query=jest.fn();
    await expect(new FinanceService({query} as never).reconciliation(from,to)).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('Manual finance transaction safety', () => {
  it('keeps settlement-linked transactions immutable', async () => {
    const query=jest.fn().mockResolvedValue({rows:[{locked:true}]});
    const service=new FinanceService({transaction:async(work:any)=>work({query})} as never);
    const actor={id:'actor'} as never;
    await expect(service.updateTransaction('settlement',{description:'Test'} as never,actor)).rejects.toThrow('Bağlı Para Hareketi');
    await expect(service.deleteTransaction('settlement',actor)).rejects.toThrow('Bağlı Para Hareketi');
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls.every(([sql])=>sql.includes('FOR UPDATE OF t'))).toBe(true);
  });
  it('does not write to an inactive or missing account', async () => {
    const query=jest.fn().mockResolvedValue({rowCount:0,rows:[]});
    const service=new FinanceService({transaction:async(work:(client:unknown)=>unknown)=>work({query})} as never);
    await expect(service.createTransaction({accountId:'account',kind:'EXPENSE' as never,amount:10,description:'Kargo'} as never,{id:'actor'} as never)).rejects.toBeInstanceOf(BadRequestException);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('writes an audit entry when an account is created', async () => {
    const query = jest.fn().mockResolvedValueOnce({ rows: [{ id: 'account' }] }).mockResolvedValueOnce({ rows: [] });
    const service = new FinanceService({ transaction: async (work: (client: unknown) => Promise<unknown>) => work({ query }) } as never);
    await expect(service.createAccount({ name: 'Ana kasa', accountType: 'CASH', currency: 'TRY' } as never, { id: 'admin' } as never)).resolves.toEqual({ id: 'account' });
    expect(query.mock.calls[1][1]).toEqual(['admin', 'finance.account.created', 'finance_account', 'account', expect.any(String)]);
  });
});

describe('FinanceService marketplace settlements', () => {
  it.each([['paytr','SUCCEEDED','yöntemi'],['dealer_commission','SUCCEEDED','yöntemi'],['bank_transfer','SUCCEEDED','bekleyen ödemesi']])(
    'rejects manual collection for %s with %s payment', async (provider,status,message) => {
      const query=jest.fn()
        .mockResolvedValueOnce({rowCount:1,rows:[{id:'collection',amount:'100.00',currency:'TRY'}]})
        .mockResolvedValueOnce({rowCount:1,rows:[{id:'order',status:'DELIVERED',currency:'TRY',checkout_id:'checkout'}]})
        .mockResolvedValueOnce({rows:[{provider,status,currency:'TRY'}]});
      await expect(new FinanceService({transaction:async(work:any)=>work({query})} as never)
        .approveCollection('collection',{orderId:'order'},{} as never)).rejects.toThrow(message);
      expect(query).toHaveBeenCalledTimes(3);
    },
  );
  it.each(['EUR','USD'])('rejects %s collection against TRY order without writes',async currency=>{
    const query=jest.fn().mockResolvedValueOnce({rowCount:1,rows:[{id:'collection',amount:'100.00',currency}]}).mockResolvedValueOnce({rowCount:1,rows:[{id:'order',status:'PENDING_PAYMENT',total_amount:'100.00',currency:'TRY'}]});
    const service=new FinanceService({transaction:async(work:any)=>work({query})} as never);
    await expect(service.approveCollection('collection',{orderId:'order'},{} as never)).rejects.toThrow('aynı para biriminde');
    expect(query).toHaveBeenCalledTimes(2);
  });
  it('rejects approval after the reviewed collection has changed', async () => {
    const query = jest.fn().mockResolvedValueOnce({rowCount:1,rows:[{id:'collection', amount:'100.00', currency:'TRY', collection_version:'b'.repeat(32)}]});
    const service = new FinanceService({transaction:async(work:any)=>work({query})} as never);
    await expect(service.approveCollection('collection',{orderId:'order',expectedVersion:'a'.repeat(32)},{} as never)).rejects.toMatchObject({status:409});
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE OF t');
  });
  it.each([
    {state:'changed',rows:[{account_id:'bank', currency:'TRY', amount:'120.00', collection_version:'b'.repeat(32)}]},
    {state:'approved',rows:[]},
  ])('does not overwrite a $state collection', async ({rows}) => {
    const query = jest.fn().mockResolvedValueOnce({rows});
    const service = new FinanceService({transaction:async(work:any)=>work({query})} as never);
    await expect(service.updatePendingCollection('collection',{
      accountId:'bank',amount:90,description:'Havale',expectedVersion:'a'.repeat(32),
    },{role:'SUPER_ADMIN'} as never)).rejects.toMatchObject({status:409});
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE OF t');
  });
  it('updates a pending collection when the reviewed version still matches', async () => {
    const expectedVersion = 'a'.repeat(32);
    const query = jest.fn().mockResolvedValue({rows:[]})
      .mockResolvedValueOnce({rows:[{account_id:'bank',currency:'TRY',amount:'100.00',collection_version:expectedVersion}]})
      .mockResolvedValueOnce({rows:[{id:'bank',currency:'TRY'}]});
    const service = new FinanceService({transaction:async(work:any)=>work({query})} as never);
    await expect(service.updatePendingCollection('collection',{
      accountId:'bank',amount:90,description:'Havale',expectedVersion,
    },{id:'manager',role:'SUPER_ADMIN'} as never)).resolves.toEqual({id:'collection',updated:true});
    expect(query).toHaveBeenCalledWith(expect.stringContaining('UPDATE finance_transactions'),['bank','90.00',null,null,'Havale','collection']);
  });
  it('rejects cancelled order collection',async()=>{
    const query=jest.fn().mockResolvedValueOnce({rowCount:1,rows:[{id:'collection',amount:'100.00',currency:'TRY'}]}).mockResolvedValueOnce({rowCount:1,rows:[{id:'order',status:'CANCELLED',currency:'TRY'}]});
    await expect(new FinanceService({transaction:async(work:any)=>work({query})} as never).approveCollection('collection',{orderId:'order'},{} as never)).rejects.toThrow('İptal edilmiş');
    expect(query).toHaveBeenCalledTimes(2);
  });
  it('rejects a completed full return before approving a collection',async()=>{
    const query=jest.fn()
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'collection',amount:'100.00',currency:'TRY'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'order',status:'DELIVERED',sales_status:'REFUNDED',currency:'TRY'}]});
    await expect(new FinanceService({transaction:async(work:any)=>work({query})} as never)
      .approveCollection('collection',{orderId:'order'},{} as never)).rejects.toThrow('Tamamen iade edilmiş');
    expect(query).toHaveBeenCalledTimes(2);
  });
  it('rejects a transfer between different currencies before writes',async()=>{
    const query=jest.fn().mockResolvedValue({rows:[{id:'from',currency:'EUR'},{id:'to',currency:'TRY'}]});
    await expect(new FinanceService({transaction:async(work:any)=>work({query})} as never).createTransfer({fromAccountId:'from',toAccountId:'to',amount:100,description:'Test'},{} as never)).rejects.toThrow('aynı para biriminde');
    expect(query).toHaveBeenCalledTimes(1);
  });
  it('writes an audit entry for a completed transfer', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'from', currency: 'TRY' }, { id: 'to', currency: 'TRY' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'transfer-group' }] })
      .mockResolvedValue({ rows: [] });
    const service = new FinanceService({ transaction: async (work: (client: unknown) => Promise<unknown>) => work({ query }) } as never);
    await expect(service.createTransfer({ fromAccountId: 'from', toAccountId: 'to', amount: 10, description: 'Kasalar arası' }, { id: 'admin' } as never)).resolves.toEqual({ transferGroupId: 'transfer-group' });
    expect(query.mock.calls.at(-1)?.[1]).toEqual(['admin', 'finance.transfer.created', 'finance_transfer', 'transfer-group', expect.any(String)]);
  });
  it.each(['EUR','USD'])('accepts partial collection in the matching %s account',async currency=>{
    const query=jest.fn().mockResolvedValue({rowCount:1,rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'collection',amount:'20.25',currency}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'order',status:'PENDING_PAYMENT',total_amount:'40.50',currency,checkout_id:'checkout'}]})
      .mockResolvedValueOnce({rows:[{id:'payment',provider:'bank_transfer',status:'PENDING',currency}]})
      .mockResolvedValueOnce({rows:[{total:'0.00'}]});
    await expect(new FinanceService({transaction:async(work:any)=>work({query})} as never).approveCollection('collection',{orderId:'order'},{} as never)).resolves.toMatchObject({collectedTotal:20.25,outstandingAmount:20.25,orderStatus:'PENDING_PAYMENT'});
  });
  it('marks collected COD payment paid without changing delivery status or creating another pick',async()=>{
    const query=jest.fn().mockResolvedValue({rowCount:1,rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'collection',amount:'100.00',currency:'TRY'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'order',status:'DELIVERED',total_amount:'100.00',checkout_id:'checkout',currency:'TRY'}]})
      .mockResolvedValueOnce({rows:[{id:'payment',provider:'cash_on_delivery_card',status:'PENDING',currency:'TRY'}]})
      .mockResolvedValueOnce({rows:[{total:'0.00'}]});
    const service=new FinanceService({transaction:async(work:any)=>work({query})} as never);
    await expect(service.approveCollection('collection',{orderId:'order'},{id:'user'} as never)).resolves.toMatchObject({orderStatus:'DELIVERED',outstandingAmount:0});
    expect(query).toHaveBeenCalledWith(expect.stringContaining("UPDATE payments SET status='SUCCEEDED'"),['payment']);
    expect(query.mock.calls.some(([sql])=>sql.includes('UPDATE orders')||sql.includes('INSERT INTO picking_sessions'))).toBe(false);
  });
  it('rejects deductions that exceed the marketplace gross sale before any write', async () => {
    const transaction = jest.fn();
    const service = new FinanceService({ transaction } as never);

    await expect(service.createMarketplaceSettlement({ accountId: '00000000-0000-4000-8000-000000000001', marketplaceName: 'Trendyol', grossSalesAmount: 100, commissionAmount: 101 }, { id: '00000000-0000-4000-8000-000000000002' } as never)).rejects.toThrow('Kesintiler brüt satış tutarından yüksek olamaz');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('keeps an order awaiting payment when an approved collection only covers part of it', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'collection-1', amount: '40.00', currency:'TRY' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'order-1', status: 'PENDING_PAYMENT', total_amount: '100.00', checkout_id: 'checkout-1', currency:'TRY' }] })
      .mockResolvedValueOnce({ rows: [{ id:'payment',provider:'bank_transfer',status:'PENDING',currency:'TRY' }] })
      .mockResolvedValueOnce({ rows: [{ total: '0.00' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });
    const service = new FinanceService({ transaction: async (work: (client: unknown) => Promise<unknown>) => work({ query }) } as never);

    await expect(service.approveCollection('collection-1', { orderId: 'order-1' }, { id: 'user-1' } as never)).resolves.toEqual({ collectionId: 'collection-1', orderId: 'order-1', paymentStatus: 'PAID', orderStatus: 'PENDING_PAYMENT', collectedTotal: 40, outstandingAmount: 60 });
    expect(query.mock.calls.some(([sql]) => String(sql).includes("UPDATE orders SET status='PAID'"))).toBe(false);
  });

  it('approves a fully covered order and starts a picking session once', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'collection-1', amount: '100.00', currency:'TRY' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'order-1', status: 'PENDING_PAYMENT', total_amount: '100.00', checkout_id: 'checkout-1', currency:'TRY' }] })
      .mockResolvedValueOnce({ rows: [{ id:'payment',provider:'bank_transfer',status:'PENDING',currency:'TRY' }] })
      .mockResolvedValueOnce({ rows: [{ total: '0.00' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rows: [{ warehouse_id: 'warehouse-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'pick-1' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'order-item-1', quantity: 2 }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });
    const service = new FinanceService({ transaction: async (work: (client: unknown) => Promise<unknown>) => work({ query }) } as never);

    await expect(service.approveCollection('collection-1', { orderId: 'order-1' }, { id: 'user-1' } as never)).resolves.toMatchObject({ orderStatus: 'PAID', collectedTotal: 100, outstandingAmount: 0 });
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO picking_sessions'))).toBe(true);
  });
});

describe('manager collection access',()=>{
  it('rejects collection writes before going to the database',async()=>{
    const query=jest.fn(),transaction=jest.fn();
    const service=new FinanceService({query,transaction} as never);
    const manager={id:'manager',role:'ADMIN'} as never;
    await Promise.all([
      expect(service.createMarketplaceSettlement({} as never,manager)).rejects.toMatchObject({status:403}),
      expect(service.createCarrierSettlement({} as never,manager)).rejects.toMatchObject({status:403}),
      expect(service.markCarrierSettlementPaid('shipment',manager)).rejects.toMatchObject({status:403}),
      expect(service.updatePendingCollection('bank',{} as never,manager)).rejects.toMatchObject({status:403}),
      expect(service.approveCollection('bank',{} as never,manager)).rejects.toMatchObject({status:403}),
      expect(service.createTransaction({kind:'COLLECTION'} as never,manager)).rejects.toMatchObject({status:403}),
    ]);
    expect(query).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe('Cash dashboard periods',()=>{
 it.each(['day','week','month'])('binds %s to Istanbul dates and leaves pending collections unfiltered',async period=>{
  const query=jest.fn().mockResolvedValue({rows:[{income:'20',expense:'10',net:'10',pending_collection:'3'}]});
  const report=await new FinanceService({query} as never).dashboard(undefined,period);
  expect(report.period).toBe(period);
  expect(query.mock.calls[0][1]).toEqual([true,null,period]);
  const sql=query.mock.calls[0][0];
  expect(sql).toContain("date_trunc($3::text,now() AT TIME ZONE 'Europe/Istanbul')");
  expect(sql.match(/WHERE in_period AND/g)).toHaveLength(2);
 });
 it('rejects unsupported periods before accessing the database',async()=>{
  const query=jest.fn();
  await expect(new FinanceService({query} as never).dashboard(undefined,'year')).rejects.toThrow(BadRequestException);
  expect(query).not.toHaveBeenCalled();
 });
});

describe('Exact transfer matching',()=>{
  const expectedVersion='a'.repeat(32);
  const serviceFor=(query:jest.Mock)=>new FinanceService({transaction:async(work:any)=>work({query})} as never);
  it.each([false,true])('rejects an already processed or unversioned collection (pending %s)',async pending=>{
    const query=jest.fn().mockResolvedValueOnce({rowCount:pending?1:0,rows:pending?[{collection_version:expectedVersion}]:[]});
    await expect(serviceFor(query).approveCollection('bank',{orderId:'order',exactMatch:true,expectedVersion:pending?undefined:expectedVersion},{} as never)).rejects.toMatchObject({status:409});
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE OF t');
  });
  it.each(['79.99','80.01'])('rejects %s when 80 TRY remains, without a write',async amount=>{
    const query=jest.fn()
      .mockResolvedValueOnce({rowCount:1,rows:[{collection_version:expectedVersion,currency:'TRY',amount}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'order',status:'PENDING_PAYMENT',currency:'TRY',total_amount:'100.00',checkout_id:'c'}]})
      .mockResolvedValueOnce({rows:[{provider:'bank_transfer',status:'PENDING',currency:'TRY'}]})
      .mockResolvedValueOnce({rows:[{total:'20.00'}]});
    await expect(serviceFor(query).approveCollection('bank',{orderId:'order',exactMatch:true,expectedVersion},{} as never)).rejects.toThrow('tam eşleşmeli');
    expect(query).toHaveBeenCalledTimes(4);
    expect(query.mock.calls[1][0]).toContain('FOR UPDATE OF o');
    expect(query.mock.calls[2][0]).toContain('FOR UPDATE');
  });
});
