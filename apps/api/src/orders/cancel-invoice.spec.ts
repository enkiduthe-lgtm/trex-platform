import { OrdersService } from './orders.service';

describe('Cancellation with invoice commitments',()=>{
  function setup(invoiceStatus?:string, payment: {status:string;provider:string;paytr_failure_confirmed:boolean;paytr_unstarted?:boolean} = {status:'PENDING',provider:'bank_transfer',paytr_failure_confirmed:false}, withReservation=false){
    const query=jest.fn(async(sql:string)=>{
      if(sql.startsWith('SELECT o.checkout_id'))return {rows:[{checkout_id:'checkout',status:'PENDING_PAYMENT',sales_status:'PENDING_PAYMENT',sales_channel:'DEALER_PORTAL'}],rowCount:1};
      if(sql.includes(' AS fulfillment_hold FROM orders o'))return {rows:[{fulfillment_hold:false,sales_status:'PENDING_PAYMENT'}],rowCount:1};
      if(sql.startsWith('SELECT id,status,provider,'))return {rows:[{id:'payment',...payment}],rowCount:1};
      if(sql.includes('FROM order_invoices'))return {rows:invoiceStatus&&['ISSUED','PENDING_PROVIDER'].includes(invoiceStatus)?[{order_id:'order'}]:[],rowCount:invoiceStatus&&['ISSUED','PENDING_PROVIDER'].includes(invoiceStatus)?1:0};
      if(sql.includes('FROM stock_reservations'))return {rows:withReservation?[{id:'hold',product_id:'tea',warehouse_id:'warehouse',quantity:2}]:[],rowCount:withReservation?1:0};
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
