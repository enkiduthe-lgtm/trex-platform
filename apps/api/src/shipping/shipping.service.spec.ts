import { ShippingService } from './shipping.service';
describe('ShippingService', () => {
  it.each([
    [null,'PACK','Aras entegrasyon kodu kaydedilmemiş'],
    ['REF',null,'Paket barkodu eksik'],
    ['REF','   ','Paket barkodu eksik'],
  ])('explains incomplete registration without querying or resending (%s, %s)',async(reference,barcode,message)=>{
    const query=jest.fn().mockResolvedValue({rows:[{provider:'aras',provider_reference:reference,package_barcode:barcode}]});
    const aras={verifyRegisteredShipment:jest.fn(),createShipment:jest.fn()};
    await expect(new ShippingService({query} as never,{} as never,aras as never).verifyArasRegistration('order')).rejects.toThrow(message!);
    expect(aras.verifyRegisteredShipment).not.toHaveBeenCalled();expect(aras.createShipment).not.toHaveBeenCalled();expect(query).toHaveBeenCalledTimes(1);
  });
  it.each([true,false])('queries Aras registration without resending or changing records (%s)',async found=>{
    const query=jest.fn().mockResolvedValue({rows:[{provider:'aras',provider_reference:'REF',package_barcode:'PKG',order_number:'ORDER'}]});
    const aras={verifyRegisteredShipment:jest.fn().mockResolvedValue(found),createShipment:jest.fn()};
    const service=new ShippingService({query} as never,{} as never,aras as never);
    await expect(service.verifyArasRegistration('order')).resolves.toEqual({orderNumber:'ORDER',integrationCode:'REF',packageBarcode:'PKG',found,checkedAt:expect.any(String)});
    expect(aras.verifyRegisteredShipment).toHaveBeenCalledWith('REF','PKG');
    expect(aras.createShipment).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toMatch(/^SELECT /);
  });
  it('verifies the registered package code and checks that the packed label belongs to this order',async()=>{
    const query=jest.fn().mockResolvedValue({rows:[{
      provider:'aras',provider_reference:'REF',registered_package_barcode:'REGISTERED',package_barcode:'REGISTERED',order_number:'ORDER',
    }]});
    const aras={verifyRegisteredShipment:jest.fn().mockResolvedValue(true)};
    const service=new ShippingService({query} as never,{} as never,aras as never);
    await expect(service.verifyArasRegistration('order')).resolves.toMatchObject({packageBarcode:'REGISTERED',found:true});
    expect(query).toHaveBeenCalledWith(expect.stringContaining("pk.package_barcode=btrim(s.provider_payload->>'packageBarcode')"),['order']);
    expect(aras.verifyRegisteredShipment).toHaveBeenCalledWith('REF','REGISTERED');
  });
  it('blocks printing if the registered barcode is missing from the packing records',async()=>{
    const query=jest.fn().mockResolvedValue({rows:[{
      provider:'aras',provider_reference:'REF',registered_package_barcode:'REGISTERED',package_barcode:null,
    }]});
    const aras={verifyRegisteredShipment:jest.fn()};
    await expect(new ShippingService({query} as never,{} as never,aras as never).verifyArasRegistration('order'))
      .rejects.toThrow('bu siparişin paketleme kayıtlarında bulunamadı');
    expect(aras.verifyRegisteredShipment).not.toHaveBeenCalled();
  });
  it('rejects archived or cancelled shipping records without querying Aras',async()=>{
    const query=jest.fn().mockResolvedValue({rows:[]});
    const aras={verifyRegisteredShipment:jest.fn()};
    await expect(new ShippingService({query} as never,{} as never,aras as never).verifyArasRegistration('order'))
      .rejects.toThrow('Etkin kargo kaydı bulunamadı');
    expect(query).toHaveBeenCalledWith(expect.stringContaining("o.archived_at IS NULL AND o.status<>'CANCELLED' AND s.status<>'CANCELLED'"),['order']);
    expect(aras.verifyRegisteredShipment).not.toHaveBeenCalled();
  });
  it('rejects a non-Aras record before contacting Aras',async()=>{
    const query=jest.fn().mockResolvedValue({rows:[{provider:'mock',provider_reference:'REF',package_barcode:'PKG'}]});
    const aras={verifyRegisteredShipment:jest.fn()};
    const service=new ShippingService({query} as never,{} as never,aras as never);
    await expect(service.verifyArasRegistration('order')).rejects.toThrow('Bu Kayıt Aras Gönderisi Değil');
    expect(aras.verifyRegisteredShipment).not.toHaveBeenCalled();
  });
  it('returns an existing created shipment without calling the provider again', async () => {
    const query = jest.fn().mockResolvedValueOnce({rows:[{locked:true}]}).mockResolvedValue({ rows: [{ id: 'shipment', status: 'CREATED', tracking_number: 'TRX1' }] });
    const db = { transaction: async (work:any)=>work({query}) };
    const provider = { createShipment: jest.fn() };
    const service = new ShippingService(db as never, provider as never, provider as never);
    await expect(service.create('order')).resolves.toEqual({ shipmentId: 'shipment', trackingNumber: 'TRX1', replayed: true });
    expect(provider.createShipment).not.toHaveBeenCalled();
  });

  it('verifies an existing Aras record before replay and never returns placeholder tracking',async()=>{
    const query=jest.fn().mockResolvedValueOnce({rows:[{locked:true}]}).mockResolvedValue({rows:[{id:'shipment',status:'CREATED',provider:'aras',provider_reference:'REF',package_barcode:'PKG',order_number:'ORDER',tracking_number:'ORDER'}]});
    const db={transaction:async(work:any)=>work({query})};
    const aras={verifyRegisteredShipment:jest.fn().mockResolvedValue(true),createShipment:jest.fn()};
    await expect(new ShippingService(db as never,{} as never,aras as never).create('order')).resolves.toMatchObject({replayed:true,trackingNumber:null});
    expect(aras.verifyRegisteredShipment).toHaveBeenCalledWith('REF','PKG');expect(aras.createShipment).not.toHaveBeenCalled();
  });

  it('does not call the carrier when a second request is already registering the order',async()=>{
    const query=jest.fn().mockResolvedValue({rows:[{locked:false}]});
    const provider={createShipment:jest.fn(),verifyRegisteredShipment:jest.fn()};
    const service=new ShippingService({transaction:async(work:any)=>work({query})} as never,provider as never,provider as never);
    await expect(service.create('order')).rejects.toThrow('Şu Anda İşleniyor');
    expect(query).toHaveBeenCalledTimes(1);
    expect(provider.createShipment).not.toHaveBeenCalled();
  });

  it('never sends an in-transit shipment back to the carrier registration step',async()=>{
    const query=jest.fn().mockResolvedValueOnce({rows:[{locked:true}]}).mockResolvedValueOnce({rows:[{status:'IN_TRANSIT'}]})
      .mockResolvedValueOnce({rows:[{sales_status:'SHIPPED',fulfillment_hold:false}]});
    const provider={createShipment:jest.fn()};
    const service=new ShippingService({transaction:async(work:any)=>work({query})} as never,provider as never,provider as never);
    await expect(service.create('order')).rejects.toThrow('Yeni Kargo Kaydı Oluşturulamaz');
    expect(provider.createShipment).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('never registers a shipment that Aras marked as returned',async()=>{
    const query=jest.fn().mockResolvedValueOnce({rows:[{locked:true}]}).mockResolvedValueOnce({rows:[{status:'FAILED',tracking_direction_code:'3'}]})
      .mockResolvedValueOnce({rows:[{sales_status:'PROCESSING',fulfillment_hold:false}]});
    const provider={createShipment:jest.fn()};
    const service=new ShippingService({transaction:async(work:any)=>work({query})} as never,provider as never,provider as never);
    await expect(service.create('order')).rejects.toThrow('iade bildirilen gönderi');
    expect(provider.createShipment).not.toHaveBeenCalled();
  });

  function setupCodRegistration(payment: { status: string; verified_at: Date | null; collected: string }) {
    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ locked: true }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ order_number: 'ORDER', total_amount: '500.00', currency: 'TRY', payment_provider: 'cash_on_delivery_card' }] })
      .mockResolvedValueOnce({ rows: [{ sales_status: 'PROCESSING', fulfillment_hold: false }] })
      .mockResolvedValueOnce({ rows: [{ recipient_name: 'Test', phone: '05000000000', city: 'Bursa', district: 'Nilüfer', address_line: 'Test', postal_code: null }] })
      .mockResolvedValueOnce({ rows: [{ package_barcode: 'PACKAGE' }] })
      .mockResolvedValueOnce({ rows: [payment] })
      .mockResolvedValue({ rows: [{ id: 'shipment' }] });
    const provider = { createShipment: jest.fn().mockResolvedValue({ reference: 'REFERENCE', trackingNumber: null }) };
    const service = new ShippingService({ transaction: async (work: Function) => work({ query }) } as never, provider as never, provider as never);
    return { service, provider };
  }
  it.each([
    ['PENDING', null, '0.00', '500.00', 'cash_on_delivery_card'],
    ['PENDING', null, '120.32', '379.68', 'cash_on_delivery_card'],
    ['SUCCEEDED', new Date(), '500.00', '0.00', undefined],
    ['REFUNDED', new Date(), '500.00', '0.00', undefined],
  ])('sends only the uncollected COD balance for payment status %s', async (status, verified_at, collected, totalAmount, paymentProvider) => {
    const { service, provider } = setupCodRegistration({ status, verified_at, collected });
    await expect(service.create('order')).resolves.toMatchObject({ shipmentId: 'shipment' });
    expect(provider.createShipment).toHaveBeenCalledWith(expect.objectContaining({ totalAmount, paymentProvider }));
  });
  it('keeps ambiguous COD refunds out of carrier registration', async () => {
    const { service, provider } = setupCodRegistration({ status: 'REFUNDED', verified_at: null, collected: '120.32' });
    await expect(service.create('order')).rejects.toThrow('Kapıda tahsilat bakiyesi doğrulanamadı');
    expect(provider.createShipment).not.toHaveBeenCalled();
  });

  it('lists only packed orders without an existing shipment in the shipment queue', async () => {
    const db={query:jest.fn().mockResolvedValue({rows:[{order_id:'order',order_number:'2026-0001'}]})};
    const service=new ShippingService(db as never,{} as never,{} as never);
    await expect(service.readyToShip()).resolves.toEqual([{order_id:'order',order_number:'2026-0001'}]);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("o.status='PROCESSING'"));
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('pk.package_barcode'));
  });
  it('records a manual status transition as an event and audit entry',async()=>{
    const query=jest.fn().mockResolvedValueOnce({rows:[{id:'shipment',status:'CREATED',order_status:'PROCESSING',contact_email:'buyer@example.com',order_number:'2026-1'}]}).mockResolvedValueOnce({rows:[{sales_status:'PROCESSING',fulfillment_hold:false}]}).mockResolvedValue({rows:[]});
    const notifications={recordOrderStatus:jest.fn()};
    const service=new ShippingService({transaction:async(work:(client:unknown)=>unknown)=>work({query})} as never,{} as never,{} as never,notifications as never);
    await expect(service.updateStatus('order',{status:'IN_TRANSIT'} as never,'actor')).resolves.toEqual({id:'shipment',status:'IN_TRANSIT'});
    expect(query).toHaveBeenCalledWith(expect.stringContaining('FOR UPDATE'),['order']);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('shipment_events'),expect.any(Array));
    expect(notifications.recordOrderStatus).toHaveBeenCalledWith('buyer@example.com','2026-1','SHIPPED',{query});
  });
  it('allows a newly created shipment to be cancelled before dispatch',async()=>{
    const query=jest.fn().mockResolvedValueOnce({rows:[{id:'shipment',status:'CREATED',contact_email:null,order_number:'2026-1'}]}).mockResolvedValue({rows:[]});
    const service=new ShippingService({transaction:async(work:(client:unknown)=>unknown)=>work({query})} as never,{} as never,{} as never);
    await expect(service.updateStatus('order',{status:'CANCELLED',description:'Adres değişti'} as never,'actor')).resolves.toEqual({id:'shipment',status:'CANCELLED'});
    expect(query).toHaveBeenCalledWith(expect.stringContaining('UPDATE shipments SET status=$1'),['CANCELLED','Adres değişti','shipment']);
  });
  it('records a customer notification when delivery fails',async()=>{
    const query=jest.fn().mockResolvedValueOnce({rows:[{id:'shipment',status:'IN_TRANSIT',contact_email:'buyer@example.com',order_number:'2026-2'}]}).mockResolvedValue({rows:[]});
    const notifications={recordOrderStatus:jest.fn()};
    const service=new ShippingService({transaction:async(work:(client:unknown)=>unknown)=>work({query})} as never,{} as never,{} as never,notifications as never);
    await service.updateStatus('order',{status:'FAILED'} as never,'actor');
    expect(notifications.recordOrderStatus).toHaveBeenCalledWith('buyer@example.com','2026-2','DELIVERY_EXCEPTION',{query});
  });
});

describe('Verified Aras transitions',()=>{
 const observation={reference:'REF',eventId:'aras:unique',code:'6',direction:'1',trackingNumber:'123'};
 function setup(status='CREATED',order_status='PROCESSING',provider_reference='REF') {
  const query=jest.fn().mockResolvedValueOnce({rows:[{id:'shipment',status,order_status,provider:'aras',provider_reference,contact_email:null,order_number:'ORDER'}]}).mockResolvedValue({rows:[]});
  const commissions={awardForDeliveredOrder:jest.fn(),confirmForOrderItem:jest.fn()};
  const service=new ShippingService({transaction:async(work:any)=>work({query})} as never,{} as never,{} as never,undefined,commissions as never);
  return {query,service,commissions};
 }
 it('allows a missed transit scan to be followed by verified delivery and commission finalization',async()=>{
  const s=setup();await s.service.updateStatus('order',{status:'DELIVERED'},null,observation);
  expect(s.commissions.awardForDeliveredOrder).toHaveBeenCalledTimes(1);
  expect(s.query).toHaveBeenCalledWith(expect.stringContaining('UPDATE orders SET status'),['DELIVERED','order']);
  expect(s.query).toHaveBeenCalledWith(expect.stringContaining('tracking_number=COALESCE'),['6','1','shipment','123']);
 });
 it('rejects an expired worker lease under the shipment row lock before changing orders or commissions',async()=>{
  const s=setup();await expect(s.service.updateStatus('order',{status:'DELIVERED'},null,{...observation,leaseToken:'expired'})).rejects.toThrow('çalışma süresi doldu');
  expect(s.query).toHaveBeenCalledTimes(2);expect(s.query.mock.calls[0][0]).toContain('FOR UPDATE');expect(s.query.mock.calls[1][0]).toContain('background_job_leases');expect(s.commissions.awardForDeliveredOrder).not.toHaveBeenCalled();
 });
 it('accepts a current worker lease and finalizes delivery in the same transaction',async()=>{
  const s=setup();s.query.mockResolvedValueOnce({rows:[{valid:1}],rowCount:1});await s.service.updateStatus('order',{status:'DELIVERED'},null,{...observation,leaseToken:'current'});
  expect(s.query).toHaveBeenNthCalledWith(2,expect.stringContaining('clock_timestamp() FOR SHARE'),['current']);
  expect(s.query.mock.calls[1][1]).toEqual(['current']);expect(s.commissions.awardForDeliveredOrder).toHaveBeenCalledTimes(1);
 });
 it('a repeated delivery never creates commissions or events again',async()=>{
  const s=setup('DELIVERED','DELIVERED');await s.service.updateStatus('order',{status:'DELIVERED'},null,observation);
  expect(s.commissions.awardForDeliveredOrder).not.toHaveBeenCalled();expect(s.query).toHaveBeenCalledTimes(1);
 });
 it('rejects stale shipment references and canceled orders before any update',async()=>{
  const changed=setup('CREATED','PROCESSING','DIFFERENT');await expect(changed.service.updateStatus('order',{status:'DELIVERED'},null,observation)).rejects.toThrow();expect(changed.query).toHaveBeenCalledTimes(1);
  const cancelled=setup('CREATED','CANCELLED');await expect(cancelled.service.updateStatus('order',{status:'DELIVERED'},null,observation)).rejects.toThrow();expect(cancelled.query).toHaveBeenCalledTimes(1);
 });
 it('return observations record an exception without finalizing customer delivery or commissions',async()=>{
  const s=setup('IN_TRANSIT','SHIPPED');await s.service.updateStatus('order',{status:'FAILED',description:'Aras Kargo İade Olarak Bildirdi'},null,{...observation,direction:'3'});
  expect(s.commissions.awardForDeliveredOrder).not.toHaveBeenCalled();expect(s.query.mock.calls.some(([sql])=>sql.startsWith('UPDATE orders SET'))).toBe(false);
 });
});
it.each([['123',false],[null,true]] as const)('counts only changed tracking details for an in-transit order with number %s',async(number,changed)=>{
 const query=jest.fn().mockResolvedValueOnce({rows:[{id:'shipment',status:'IN_TRANSIT',order_status:'SHIPPED',provider:'aras',provider_reference:'REF',tracking_number:number,tracking_status_code:'2',tracking_direction_code:'1'}]})
   .mockResolvedValueOnce({rows:[{valid:1}],rowCount:1}).mockResolvedValue({rows:[]});
 const notifications={recordOrderStatus:jest.fn()};
 const service=new ShippingService({transaction:async(work:any)=>work({query})} as never,{} as never,{} as never,notifications as never);
 const result=await service.updateStatus('order',{status:'IN_TRANSIT'},null,{reference:'REF',eventId:'aras:event',code:'2',direction:'1',trackingNumber:'123',leaseToken:'current'});
 expect(result).toMatchObject({trackingChanged:changed});
 expect(notifications.recordOrderStatus).not.toHaveBeenCalled();
});
