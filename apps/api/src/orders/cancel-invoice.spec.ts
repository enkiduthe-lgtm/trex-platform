import { OrdersService } from './orders.service';

describe('Cancellation with invoice commitments',()=>{
  function setup(invoiceStatus?:string, payment: {status:string;provider:string;paytr_failure_confirmed:boolean;paytr_unstarted?:boolean} = {status:'PENDING',provider:'bank_transfer',paytr_failure_confirmed:false}, withReservation=false, reservedQuantity=2, reservationStatus='ACTIVE', shipmentBlocksCancellation=false, priorRefund=false, matchingSpend=true){
    const query=jest.fn(async(sql:string)=>{
      if(sql.startsWith('SELECT o.checkout_id'))return {rows:[{checkout_id:'checkout',status:payment.provider==='dealer_commission'?'PAID':'PENDING_PAYMENT',sales_status:'PENDING_PAYMENT',sales_channel:'DEALER_PORTAL'}],rowCount:1};
      if(sql.includes(' AS fulfillment_hold FROM orders o'))return {rows:[{fulfillment_hold:false,sales_status:'PENDING_PAYMENT',shipment_blocks_cancel:shipmentBlocksCancellation}],rowCount:1};
      if(sql.startsWith('SELECT id,status,provider,'))return {rows:[{id:'payment',...payment}],rowCount:1};
      if(sql.includes('FROM order_invoices'))return {rows:invoiceStatus&&['ISSUED','PENDING_PROVIDER'].includes(invoiceStatus)?[{order_id:'order'}]:[],rowCount:invoiceStatus&&['ISSUED','PENDING_PROVIDER'].includes(invoiceStatus)?1:0};
      if(sql.includes('FROM stock_reservations'))return {rows:withReservation?[{id:'hold',product_id:'tea',warehouse_id:'warehouse',quantity:reservedQuantity,status:reservationStatus}]:[],rowCount:withReservation?1:0};
      if(sql.includes('SELECT 1 FROM dealer_prim_refunds'))return {rows:[],rowCount:priorRefund?1:0};
      if(sql.includes('FROM dealer_commission_spends'))return !matchingSpend?{rows:[],rowCount:0}: {rows:[{dealer_id:'dealer',amount:'123.47'}],rowCount:1};
      if(sql.includes('FROM finance_transactions')||sql.includes('FROM packing_sessions'))return {rows:[],rowCount:0};
      return {rows:[],rowCount:1};
    });
    return {query,service:new OrdersService({transaction:async(work:any)=>work({query})} as never)};
  }
  it.each(['PENDING','SUCCEEDED','FAILED'])('keeps %s PayTR orders without a confirmed decline intact',async status=>{
    const {service,query}=setup(undefined,{status,provider:'paytr',paytr_failure_confirmed:false},true);
    await expect(service.cancel('order',{id:'director',role:'SUPER_ADMIN'} as never)).rejects.toThrow();
    expect(query.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
  });
  it('releases reserved units when the new PayTR order has never exposed a payment form',async()=>{
    const {service,query}=setup(undefined,{status:'PENDING',provider:'paytr',paytr_failure_confirmed:false,paytr_unstarted:true},true);
    await expect(service.cancel('order',{id:'director',role:'SUPER_ADMIN'} as never))
      .resolves.toMatchObject({status:'CANCELLED',releasedQuantity:2});
    expect(query).toHaveBeenCalledWith('UPDATE payments SET status=$1 WHERE id=$2',['FAILED','payment']);
  });
  it.each([2,3,5])('releases the main product reservation for two %i-unit dealer packs', async size => {
    const quantity = 2 * size;
    const {service,query}=setup(undefined,undefined,true,quantity);
    await expect(service.cancel('order',{id:'director',role:'SUPER_ADMIN'} as never)).resolves.toMatchObject({releasedQuantity:quantity});
    expect(query).toHaveBeenCalledWith(expect.stringContaining('reserved_quantity=reserved_quantity-$1'),[quantity,'tea','warehouse']);
    expect(query.mock.calls.some(([sql])=>sql.includes('physical_quantity='))).toBe(false);
  });
  it.each([[true,true],[false,false]])('stops before releasing stock with prior refund=%s and matching spend=%s',async(prior,matching)=>{
    const {service,query}=setup(undefined,{status:'SUCCEEDED',provider:'dealer_commission',paytr_failure_confirmed:false},true,10,'ACTIVE',false,prior,matching);
    await expect(service.cancel('order',{id:'director',role:'SUPER_ADMIN'} as never)).rejects.toThrow(prior?'iade kaydı var':'tutarı doğrulanamadı');
    expect(query.mock.calls.every(([sql])=>sql.trimStart().startsWith('SELECT'))).toBe(true);
  });
  it('returns the spent dealer commission balance on eligible cancellation without awarding sales margin',async()=>{
    const {service,query}=setup(undefined,{status:'SUCCEEDED',provider:'dealer_commission',paytr_failure_confirmed:false},true,10);
    await expect(service.cancel('order',{id:'director',role:'SUPER_ADMIN'} as never)).resolves.toMatchObject({status:'CANCELLED',releasedQuantity:10});
    expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO dealer_prim_refunds'),['dealer','order','123.47','director']);
    expect(query).toHaveBeenCalledWith('UPDATE payments SET status=$1 WHERE id=$2',['REFUNDED','payment']);
    expect(query.mock.calls.some(([sql])=>sql.includes('INSERT INTO commission_entries'))).toBe(false);
  });
  it('blocks cancellation after physical stock consumption even if the packing record is missing',async()=>{
    const {service,query}=setup(undefined,{status:'SUCCEEDED',provider:'dealer_commission',paytr_failure_confirmed:false},true,10,'CONSUMED');
    await expect(service.cancel('order',{id:'director',role:'SUPER_ADMIN'} as never)).rejects.toThrow('fiziksel stok çıkışı yapılmış');
    expect(query.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
  });
  it.each(['SUPER_ADMIN','ADMIN','DEALER'])('blocks %s cancellation after carrier registration even without a packing record',async role=>{
    const {service,query}=setup(undefined,undefined,true,2,'ACTIVE',true);
    await expect(service.cancel('order',{id:'user',role} as never)).rejects.toThrow('Kargo kaydı oluşturulmuş veya sonucu belirsiz');
    expect(query.mock.calls[0][0]).toContain('FOR UPDATE OF o');
    expect(query.mock.calls.find(([sql])=>sql.includes('AS shipment_blocks_cancel'))?.[0]).toContain('FROM shipments');
    expect(query.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
    expect(query.mock.calls.some(([sql])=>sql.includes('FOR UPDATE OF p'))).toBe(false);
  });
  it('releases reserved units when cancelling a confirmed PayTR failure',async()=>{
    const {service,query}=setup(undefined,{status:'FAILED',provider:'paytr',paytr_failure_confirmed:true},true);
    await expect(service.cancel('order',{id:'director',role:'SUPER_ADMIN'} as never))
      .resolves.toMatchObject({status:'CANCELLED',releasedQuantity:2});
    expect(query).toHaveBeenCalledWith(expect.stringContaining('reserved_quantity=reserved_quantity-$1'),[2,'tea','warehouse']);
    expect(query.mock.calls.some(([sql])=>sql.startsWith('UPDATE payments'))).toBe(false);
  });
  it.each(['ISSUED','PENDING_PROVIDER'])('prevents %s cancellation before changing money or stock',async status=>{
    const {service,query}=setup(status);
    await expect(service.cancel('order',{id:'director',role:'SUPER_ADMIN'} as never)).rejects.toThrow('Faturası gönderilmiş');
    expect(query.mock.calls.every(([sql])=>sql.startsWith('SELECT'))).toBe(true);
  });
  it.each([undefined,'DRAFT','FAILED'])('retains eligible cancellation with uncommitted invoice %s',async status=>{
    const {service}=setup(status);
    await expect(service.cancel('order',{id:'director',role:'SUPER_ADMIN'} as never)).resolves.toMatchObject({status:'CANCELLED',replayed:false});
  });
});
