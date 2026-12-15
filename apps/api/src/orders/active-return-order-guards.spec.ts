import { AdminOrderService } from './admin-order.service';
import { OrdersService } from './orders.service';
import { editVersion } from './edit-version';

describe('Approved-return order guards', () => {
  const contact={contact_name:'Test',contact_email:'test@example.test'};
  const address={recipient_name:'Test',phone:'05000000000',city:'Bursa',district:'Nilüfer',address_line:'Test address',postal_code:null};
  const lines=[{id:'line',product_id:'product',quantity:2,unit_amount:'20.25'}];
  const dto={version:editVersion(contact,address,lines,'bank_ref'),reason:'Correction',recipientName:'Test',contactEmail:contact.contact_email,phone:address.phone,city:address.city,district:address.district,addressLine:address.address_line,postalCode:'',items:[{itemId:'line',quantity:2,unitAmount:20.25}]};
  function setup(hold=true,salesStatus='PENDING_PAYMENT',channel='RETAIL',deliveryLocked=false,hasShipment=deliveryLocked) {
    const query=jest.fn(async(sql:string,_params?:unknown[])=>{
      if(sql.startsWith('SELECT o.checkout_id'))return {rows:[{checkout_id:'checkout',status:'PENDING_PAYMENT',sales_status:'PENDING_PAYMENT',sales_channel:channel,currency:'TRY',total_amount:'40.50',discount_amount:'0',cod_service_fee:'0',fulfillment_hold:false}],rowCount:1};
      if(sql.includes(' AS fulfillment_hold FROM orders o'))return {rows:[{fulfillment_hold:hold,sales_status:salesStatus,delivery_locked:deliveryLocked,has_shipment:hasShipment}],rowCount:1};
      if(sql.includes(' AS locked'))return {rows:[{locked:false}],rowCount:1};
      if(sql.startsWith('SELECT contact_name'))return {rows:[contact],rowCount:1};
      if(sql.startsWith('SELECT id,status,provider'))return {rows:[{id:'payment',provider:'bank_transfer',status:'PENDING',provider_reference:'bank_ref'}],rowCount:1};
      if(sql.startsWith('SELECT recipient_name'))return {rows:[address],rowCount:1};
      if(sql.startsWith('SELECT id,product_id,quantity,unit_amount'))return {rows:lines,rowCount:1};
      if(sql.includes('FROM audit_logs'))return {rows:[{id:'owner'}],rowCount:1};
      return {rows:[],rowCount:0};
    });
    const db={transaction:async(work:any)=>work({query})};
    return {query,orders:new OrdersService(db as never),admin:new AdminOrderService(db as never)};
  }
  it.each(['SUPER_ADMIN','ADMIN','DEALER'])('prevents %s cancellation before stock, payments or wallet writes',async role=>{
    const {query,orders}=setup();
    await expect(orders.cancel('order',{id:'user',role} as never)).rejects.toThrow('Onaylı iade');
    expect(query.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
  });
  it('prevents the director price-only endpoint from writing',async()=>{
    const {query,admin}=setup();
    await expect(admin.updatePrices('order',{version:dto.version,reason:'Correction',items:[{itemId:'line',unitAmount:25}]},{id:'user',role:'SUPER_ADMIN'} as never)).rejects.toThrow('Onaylı iade');
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE OF o');
    expect(query.mock.calls[1][0]).toContain(' AS fulfillment_hold FROM orders o');
  });
  it.each([
    {items:[{itemId:'line',quantity:3,unitAmount:20.25}]},
    {items:[{itemId:'line',quantity:2,unitAmount:25}]},
    {paymentMethod:'COD_CASH'},
  ])('blocks quantity, price or payment changes through the combined editor',async change=>{
    const {query,admin}=setup();
    await expect(admin.update('order',{...dto,...change} as never,{id:'user',role:'SUPER_ADMIN'} as never)).rejects.toThrow('Onaylı iade');
    expect(query.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
  });
  it.each(['SUPER_ADMIN','ADMIN'])('allows %s delivery correction without changing money or stock',async role=>{
    const {query,admin}=setup();
    await expect(admin.update('order',{...dto,addressLine:'Corrected address'} as never,{id:'user',role} as never)).resolves.toMatchObject({id:'order',total_amount:'40.50'});
    const writes=query.mock.calls.map(([sql])=>sql).filter(sql=>!sql.startsWith('SELECT'));
    expect(writes.some(sql=>sql.startsWith('UPDATE order_addresses'))).toBe(true);
    expect(writes.some(sql=>/^UPDATE (orders |order_items |payments |inventory |stock_reservations )/.test(sql))).toBe(false);
  });
  it.each(['SUPER_ADMIN','ADMIN'])('lets %s correct a dealer delivery before shipping without changing price or stock',async role=>{
    const {query,admin}=setup(false,'PENDING_PAYMENT','DEALER_PORTAL');
    const phone='05380000001';
    await expect(admin.update('order',{...dto,phone} as never,{id:'user',role} as never)).resolves.toMatchObject({id:'order',total_amount:'40.50'});
    const updates=query.mock.calls.filter(([sql])=>sql.startsWith('UPDATE '));
    expect(updates).toHaveLength(3);
    expect(updates.find(([sql])=>sql.startsWith('UPDATE checkout_sessions'))).toEqual([
      expect.stringContaining('whatsapp_order_phone($5)=whatsapp_order_phone($6)'),
      ['Test',contact.contact_email,'40.50','checkout',phone,address.phone],
    ]);
  });
  it.each([
    {items:[{itemId:'line',quantity:3,unitAmount:20.25}]},
    {items:[{itemId:'line',quantity:2,unitAmount:25}]},
    {paymentMethod:'COD_CARD'},
  ])('preserves dealer order quantities, price and payment when an editor submits changes',async change=>{
    const {query,admin}=setup(false,'PENDING_PAYMENT','DEALER_PORTAL');
    await expect(admin.update('order',{...dto,...change} as never,{id:'user',role:'ADMIN'} as never)).rejects.toThrow('yalnız müşteri ve teslimat bilgileri');
    expect(query.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
  });
  it.each(['DEALER_PORTAL','RETAIL'])('locks %s delivery after a shipment record appears under the order lock',async channel=>{
    const {query,admin}=setup(false,'PROCESSING',channel,true);
    await expect(admin.update('order',{...dto,addressLine:'New street'} as never,{id:'user',role:'ADMIN'} as never)).rejects.toThrow('Kargo kaydı açılmış');
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE OF o');
    expect(query.mock.calls[1][0]).toContain('FROM shipments');
    expect(query.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
  });
  it('permits delivery correction after a definitive Aras failure and keeps payment details fixed',async ()=>{
    const correction=setup(false,'PROCESSING','RETAIL',false,true);
    const actor={id:'user',role:'ADMIN'} as never;
    await expect(correction.admin.update('order',{...dto,addressLine:'New street'} as never,actor)).resolves.toMatchObject({id:'order'});
    expect(correction.query.mock.calls[1][0]).toContain("s.provider='aras' AND s.status='FAILED'");
    expect(correction.query.mock.calls[1][0]).toContain('s.provider_reference IS NULL AND s.provider_payload IS NULL');

    const repricing=setup(false,'PROCESSING','RETAIL',false,true);
    await expect(repricing.admin.update('order',{...dto,paymentMethod:'COD_CARD'} as never,actor)).rejects.toThrow('ödeme yöntemi değiştirilemez');
    expect(repricing.query.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
  });
  it.each(['cancel','prices','edit'])('blocks %s if a full refund completed while the order lock was pending',async operation=>{
    const {query,orders,admin}=setup(false,'REFUNDED');
    const actor={id:'user',role:'SUPER_ADMIN'} as never;
    const promise=operation==='cancel'?orders.cancel('order',actor):operation==='prices'?admin.updatePrices('order',{version:dto.version,reason:'Correction',items:[{itemId:'line',unitAmount:25}]},actor):admin.update('order',dto as never,actor);
    await expect(promise).rejects.toThrow('Tamamen İade');
    expect(query.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
  });
});
