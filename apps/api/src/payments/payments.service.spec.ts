import { PaymentsService } from './payments.service';
import { createHmac } from 'crypto';

describe('PaymentsService', () => {
  it.each([true,false])('only opens panel PayTR with matching stock (reservation valid: %s)', async valid => {
    const query = jest.fn()
      .mockResolvedValueOnce({rows:[{checkout_id:'checkout',total_amount:'10.00',currency:'TRY'}]})
      .mockResolvedValueOnce({rows:[{id:'payment',checkout_id:'checkout',amount:'10.00',currency:'TRY',provider_reference:'ref',status:'PENDING',panel_form_issued:false}]})
      .mockResolvedValueOnce({rows:[{valid}]});
    const service = new PaymentsService({transaction:(work:(client:unknown)=>unknown)=>work({query})} as never,{} as never);
    const initialize = jest.spyOn(service as unknown as {initializePaytr: (...args: unknown[])=>Promise<{redirectUrl:string}>},'initializePaytr')
      .mockResolvedValue({redirectUrl:'https://www.paytr.com/odeme/guvenli/test'});
    const result = service.openPanelPayment('order','203.0.113.1');
    if (valid) {
      await expect(result).resolves.toHaveProperty('redirectUrl');
      expect(initialize).toHaveBeenCalledWith('checkout','10.00','TRY','203.0.113.1','ref',expect.objectContaining({query}));
      expect(query).toHaveBeenCalledWith('UPDATE payments SET panel_form_issued=true WHERE id=$1',['payment']);
    } else {
      await expect(result).rejects.toThrow('Stok rezervasyonu');
      expect(initialize).not.toHaveBeenCalled();
      expect(query).toHaveBeenCalledWith(expect.stringContaining('SELECT SUM(r.quantity) FROM stock_reservations r'),['order','checkout']);
      expect(query).toHaveBeenCalledWith(expect.stringContaining('i.reserved_quantity<h.quantity'),['order','checkout']);
      expect(query).toHaveBeenCalledWith(expect.stringContaining('w.is_active IS DISTINCT FROM true'),['order','checkout']);
      expect(query.mock.calls.some(([sql])=>sql.includes('SET panel_form_issued'))).toBe(false);
    }
  });

  it('keeps a confirmed PayTR failure cancellable if the new form cannot be opened',async()=>{
    const query=jest.fn()
      .mockResolvedValueOnce({rows:[{checkout_id:'checkout',total_amount:'10.00',currency:'TRY'}]})
      .mockResolvedValueOnce({rows:[{id:'payment',checkout_id:'checkout',amount:'10.00',currency:'TRY',provider_reference:'old',status:'FAILED'}]})
      .mockResolvedValueOnce({rows:[{valid:true}]});
    const service=new PaymentsService({transaction:(work:(client:unknown)=>unknown)=>work({query})} as never,{} as never);
    jest.spyOn(service as unknown as {initializePaytr:()=>Promise<unknown>},'initializePaytr').mockRejectedValue(new Error('PayTR unavailable'));
    await expect(service.openPanelPayment('order','203.0.113.1')).rejects.toThrow('PayTR unavailable');
    expect(query.mock.calls.some(([sql])=>sql.includes('UPDATE payments SET')||sql.includes('INSERT INTO payment_attempts'))).toBe(false);
  });

  it.each(['created', 'concurrent', 'attempt-failed'])('atomically initializes payments: %s', async scenario => {
    const previous = process.env.PAYMENT_PROVIDER;
    process.env.PAYMENT_PROVIDER = 'paytr';
    try {
      const query = jest.fn().mockResolvedValueOnce({ rows: [{ id: 'checkout' }] })
        .mockResolvedValueOnce({ rows: scenario === 'concurrent' ? [{ id: 'existing', provider_reference: 'original', status: 'PENDING' }] : [] })
        .mockResolvedValueOnce({ rows: [{ id: 'new-payment' }] });
      if (scenario === 'attempt-failed') query.mockRejectedValueOnce(new Error('attempt insert failed'));
      else query.mockResolvedValueOnce({ rows: [] });
      const db = {
        query: jest.fn().mockResolvedValueOnce({ rows: [{ id: 'checkout', total_amount: '10.00', currency: 'TRY' }] }).mockResolvedValueOnce({ rows: [] }),
        transaction: jest.fn(async (work: any) => work({ query })),
      };
      const service = new PaymentsService(db as never, {} as never);
      jest.spyOn(service as any, 'initializePaytr').mockResolvedValue({ providerReference: 'new-reference', redirectUrl: 'https://example.com' });
      const result = service.initialize('checkout', 'guest');
      if (scenario === 'attempt-failed') await expect(result).rejects.toThrow('attempt insert failed');
      else if (scenario === 'concurrent') {
        await expect(result).resolves.toEqual({ paymentId: 'existing', providerReference: 'original', status: 'PENDING' });
        expect(query).toHaveBeenCalledTimes(2);
      } else {
        await expect(result).resolves.toMatchObject({ paymentId: 'new-payment', status: 'PENDING' });
        expect(query.mock.calls[3][0]).toContain('INSERT INTO payment_attempts');
      }
      expect(db.transaction).toHaveBeenCalledTimes(1);
      expect(db.query).toHaveBeenCalledTimes(2);
      expect(query.mock.calls[0][0]).toContain('FOR UPDATE');
    } finally {
      if (previous === undefined) delete process.env.PAYMENT_PROVIDER;
      else process.env.PAYMENT_PROVIDER = previous;
    }
  });
  it('does not persist a payment when checkout expires during provider initialization',async()=>{
    const previous=process.env.PAYMENT_PROVIDER;process.env.PAYMENT_PROVIDER='paytr';
    try{
      const client={query:jest.fn().mockResolvedValueOnce({rows:[]})};
      const db={query:jest.fn().mockResolvedValueOnce({rows:[{id:'checkout',total_amount:'10',currency:'TRY'}]}).mockResolvedValueOnce({rows:[]}),transaction:async(work:any)=>work(client)};
      const service=new PaymentsService(db as never,{} as never);
      jest.spyOn(service as any,'initializePaytr').mockResolvedValue({providerReference:'reference',redirectUrl:'https://example.com'});
      await expect(service.initialize('checkout','guest')).rejects.toThrow('sepetin süresi doldu');
      expect(db.query).toHaveBeenCalledTimes(2);
      expect(client.query).toHaveBeenCalledTimes(1);
      expect(client.query.mock.calls[0][0]).toContain("status='OPEN' AND expires_at>now() FOR UPDATE");
    }finally{if(previous===undefined)delete process.env.PAYMENT_PROVIDER;else process.env.PAYMENT_PROVIDER=previous;}
  });
  it('returns an existing payment instead of creating a duplicate initialization', async () => {
    const db = { query: jest.fn().mockResolvedValueOnce({ rows: [{ id: 'checkout', total_amount: '99.00', currency: 'TRY' }] }).mockResolvedValueOnce({ rows: [{ id: 'payment', provider_reference: 'mock_ref', status: 'PENDING' }] }) };
    const service = new PaymentsService(db as never, {} as never);
    await expect(service.initialize('checkout','guest-key')).resolves.toEqual({ paymentId: 'payment', providerReference: 'mock_ref', status: 'PENDING' });
  });

  it.each([
    ['12500', true], ['12600', true], ['12499', false]
  ] as const)('checks the signed panel payment amount %s before releasing the existing order', async (amount, valid) => {
    const env = {...process.env};
    process.env.PAYTR_MERCHANT_KEY='panel-key';
    process.env.PAYTR_MERCHANT_SALT='panel-salt';
    const query=jest.fn().mockResolvedValue({rows:[],rowCount:1})
      .mockResolvedValueOnce({rowCount:1})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'existing-order',status:'PENDING_PAYMENT',total_amount:'125.00',currency:'TRY',archived_at:null}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'payment',status:'PENDING',amount:'125.00',currency:'TRY'}]});
    const service=new PaymentsService({transaction:(work:Function)=>work({query})} as never,{} as never);
    const hash=createHmac('sha256','panel-key').update('panel-orderpanel-saltsuccess'+amount).digest('base64');
    try{
      const result=service.receivePaytrCallback({merchant_oid:'panel-order',status:'success',total_amount:amount,hash});
      if(valid) await expect(result).resolves.toMatchObject({orderId:'existing-order'});
      else await expect(result).rejects.toThrow('tutarı');
      expect(query.mock.calls.some(([sql])=>sql.includes("UPDATE orders SET status='PAID'"))).toBe(valid);
      expect(query.mock.calls.some(([sql])=>sql.includes('INSERT INTO orders'))).toBe(false);
    }finally{process.env=env;}
  });
  it('rejects a PayTR callback whose signature is not valid', async () => {
    const previousKey = process.env.PAYTR_MERCHANT_KEY; const previousSalt = process.env.PAYTR_MERCHANT_SALT;
    process.env.PAYTR_MERCHANT_KEY = 'test-key'; process.env.PAYTR_MERCHANT_SALT = 'test-salt';
    const service = new PaymentsService({ transaction: jest.fn() } as never, {} as never);
    await expect(service.receivePaytrCallback({ merchant_oid: 'order-1', status: 'success', total_amount: '10000', hash: 'invalid' })).rejects.toThrow('Geçersiz PayTR bildirimi');
    process.env.PAYTR_MERCHANT_KEY = previousKey; process.env.PAYTR_MERCHANT_SALT = previousSalt;
  });

  it('does not acknowledge an unmatched signed callback so the provider can retry', async () => {
    const previousKey = process.env.PAYTR_MERCHANT_KEY; const previousSalt = process.env.PAYTR_MERCHANT_SALT;
    process.env.PAYTR_MERCHANT_KEY = 'test-key'; process.env.PAYTR_MERCHANT_SALT = 'test-salt';
    const hash = createHmac('sha256', 'test-key').update('order-1test-saltsuccess10000').digest('base64');
    const query = jest.fn().mockResolvedValueOnce({ rowCount: 1 }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rowCount: 0, rows: [] });
    const service = new PaymentsService({ transaction: async (work: (client: unknown) => Promise<unknown>) => work({ query }) } as never, {} as never);
    await expect(service.receivePaytrCallback({ merchant_oid: 'order-1', status: 'success', total_amount: '10000', hash })).rejects.toThrow('yeniden denenmeli');
    process.env.PAYTR_MERCHANT_KEY = previousKey; process.env.PAYTR_MERCHANT_SALT = previousSalt;
  });

  it.each([['12499','12500','TL'],['12500','12499','TL'],['12500','12500','EUR']])('blocks storefront completion for invalid PayTR amounts or currency (%s, %s, %s)', async (total,principal,currency) => {
    const env = {...process.env};
    process.env.PAYTR_MERCHANT_KEY='test-key'; process.env.PAYTR_MERCHANT_SALT='test-salt';
    const query=jest.fn().mockResolvedValueOnce({rowCount:1}).mockResolvedValueOnce({rows:[]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'payment',status:'PENDING',amount:'125.00',currency:'TRY'}]});
    const service=new PaymentsService({transaction:(work:Function)=>work({query})} as never,{} as never);
    const hash=createHmac('sha256','test-key').update('storetest-saltsuccess'+total).digest('base64');
    try {
      await expect(service.receivePaytrCallback({merchant_oid:'store',status:'success',total_amount:total,payment_amount:principal,currency:currency as 'TL'|'EUR',hash})).rejects.toThrow('PayTR tutarı veya para birimi');
      expect(query).toHaveBeenCalledTimes(3);
    } finally {process.env=env;}
  });

  it.each([
    ['SUCCEEDED',true,'12500',true],
    ['REFUNDED',true,'12500',true],
    ['REFUNDED',false,'12500',false],
    ['SUCCEEDED',true,'12499',false],
  ] as const)('validates and safely handles a late PayTR success in %s (verified=%s, amount=%s)', async(status,verified,total,accepted)=>{
    const env=process.env;
    process.env={...env,PAYTR_MERCHANT_KEY:'test-key',PAYTR_MERCHANT_SALT:'test-salt'};
    const query=jest.fn().mockResolvedValueOnce({rowCount:0})
      .mockResolvedValueOnce({rows:[{id:'order',status:'DELIVERED'}]})
      .mockResolvedValueOnce({rowCount:1,rows:[{id:'payment',status,amount:'125.00',currency:'TRY',verified_at:verified?new Date():null}]});
    const service=new PaymentsService({transaction:(work:Function)=>work({query})} as never,{} as never);
    const hash=createHmac('sha256','test-key').update('late-ordertest-saltsuccess'+total).digest('base64');
    try{
      const result=service.receivePaytrCallback({merchant_oid:'late-order',status:'success',total_amount:total,hash});
      if(accepted)await expect(result).resolves.toMatchObject({response:'OK',replayed:true});
      else await expect(result).rejects.toThrow('PayTR');
      expect(query).toHaveBeenCalledTimes(3);
    }finally{process.env=env;}
  });

  it('turns a signed matching PayTR success callback into one order completion', async () => {
    const previousKey = process.env.PAYTR_MERCHANT_KEY; const previousSalt = process.env.PAYTR_MERCHANT_SALT;
    process.env.PAYTR_MERCHANT_KEY = 'test-key'; process.env.PAYTR_MERCHANT_SALT = 'test-salt';
    const hash = createHmac('sha256', 'test-key').update('order-2test-saltsuccess12500').digest('base64');
    const query = jest.fn().mockResolvedValueOnce({ rowCount: 1 }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'payment-1', status: 'PENDING', amount:'125.00',currency:'TRY' }] });
    const service = new PaymentsService({ transaction: async (work: (client: unknown) => Promise<unknown>) => work({ query }) } as never, {} as never);
    const complete = jest.spyOn(service as any, 'completeSuccessfulPayment').mockResolvedValue({ status: 'SUCCEEDED', orderId: 'order-2', orderNumber: '20261005-000001', replayed: false });
    await expect(service.receivePaytrCallback({ merchant_oid: 'order-2', status: 'success', total_amount: '12500', hash })).resolves.toMatchObject({ response: 'OK', matched: true, orderId: 'order-2' });
    expect(complete).toHaveBeenCalledWith(expect.anything(), 'payment-1', undefined, {allowExpiredCheckout:true});
    process.env.PAYTR_MERCHANT_KEY = previousKey; process.env.PAYTR_MERCHANT_SALT = previousSalt;
  });

  it('does not create a second manual-payment order for the same checkout', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'checkout', total_amount: '125.00', currency: 'TRY' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'payment', provider:'bank_transfer', provider_reference: 'bank_transfer_ref', status: 'PENDING', order_id: 'order', order_number: '20261005-000001' }] });
    const service = new PaymentsService({ transaction: async (work: (client: unknown) => Promise<unknown>) => work({ query }) } as never, {} as never);
    await expect(service.initializeManual('checkout', 'guest-key', 'TRANSFER')).resolves.toEqual({ paymentId: 'payment', providerReference: 'bank_transfer_ref', status: 'PENDING', orderId: 'order', orderNumber: '20261005-000001', method: 'TRANSFER', replayed: true });
  });

  it('charges the COD fee once and creates a picking record while payment stays pending', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'checkout', total_amount: '125.01', currency: 'TRY', payable: true }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 'payment' }] })
      .mockResolvedValue({ rows: [] });
    const service = new PaymentsService({ transaction: async (work: (client: unknown) => Promise<unknown>) => work({ query }) } as never, {} as never);
    const complete = jest.spyOn(service as any, 'completeSuccessfulPayment').mockResolvedValue({ status: 'PENDING', orderId: 'order', orderNumber: '20261106-000001' });
    await expect(service.initializeManual('checkout', 'guest-key', 'COD')).resolves.toMatchObject({ status:'PENDING', orderNumber:'20261106-000001' });
    expect(query.mock.calls[2][1]).toEqual(['checkout','200.01']);
    expect(query.mock.calls[3][1]).toEqual(['checkout','cash_on_delivery_cash',expect.any(String),'200.01','TRY']);
    expect(complete).toHaveBeenCalledWith(expect.anything(),'payment','checkout',{orderStatus:'PROCESSING',createPick:true,markPaymentSucceeded:false});
    expect(query.mock.calls.at(-1)?.[1]).toEqual(['order','75.00']);
  });
});

describe('Store checkout recovery',()=>{
  const lookup=(row:unknown)=>{
    const query=jest.fn().mockResolvedValue({rows:row?[row]:[]});
    return new PaymentsService({query} as never,{} as never).storeStatus('checkout','key');
  };
  it.each(['cash_on_delivery_cash','cash_on_delivery','bank_transfer'])('recovers %s without marking it paid',async provider=>{
    await expect(lookup({provider,status:'PENDING',order_number:'T1',order_status:provider==='bank_transfer'?'PENDING_PAYMENT':'PROCESSING'}))
      .resolves.toEqual({status:'ORDER_CREATED',orderNumber:'T1',method:provider==='bank_transfer'?'TRANSFER':'COD',awaitingTransfer:provider==='bank_transfer'});
  });
  it.each(['CANCELLED','REFUNDED',null])('does not confirm unavailable orders %s',async order_status=>{
    await expect(lookup({provider:'bank_transfer',status:'PENDING',order_number:'T1',order_status})).resolves.toEqual({status:'REVIEW'});
  });
  it('does not ask for a second transfer',async()=>{
    await expect(lookup({provider:'bank_transfer',status:'SUCCEEDED',order_number:'T1',order_status:'PAID'})).resolves.toMatchObject({awaitingTransfer:false});
  });
  it('keeps card confirmation separate',async()=>{
    await expect(lookup({provider:'paytr',status:'SUCCEEDED',order_number:'T2'})).resolves.toEqual({status:'PAID',orderNumber:'T2'});
    await expect(lookup(null)).rejects.toThrow('Ödeme bulunamadı');
  });
  it('blocks in-person cash before creating a storefront payment',async()=>{
    const query=jest.fn().mockResolvedValue({rows:[{referral_dealer_id:'dealer'}]});
    const service=new PaymentsService({transaction:(fn:Function)=>fn({query})} as never,{} as never);
    await expect(service.initializeManual('id','key','CASH')).rejects.toThrow('elden tahsilat');
    expect(query).toHaveBeenCalledTimes(1);
  });
});
