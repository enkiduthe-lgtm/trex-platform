import { OrdersService } from './orders.service';

describe('Cancellation with invoice commitments',()=>{
  function setup(invoiceStatus?:string){
    const query=jest.fn(async(sql:string)=>{
      if(sql.startsWith('SELECT o.checkout_id'))return {rows:[{checkout_id:'checkout',status:'PENDING_PAYMENT',sales_status:'PENDING_PAYMENT',sales_channel:'DEALER_PORTAL'}],rowCount:1};
      if(sql.includes(' AS fulfillment_hold FROM orders o'))return {rows:[{fulfillment_hold:false,sales_status:'PENDING_PAYMENT'}],rowCount:1};
      if(sql.startsWith('SELECT id,status,provider FROM payments'))return {rows:[{id:'payment',status:'PENDING',provider:'bank_transfer'}],rowCount:1};
      if(sql.includes('FROM order_invoices'))return {rows:invoiceStatus&&['ISSUED','PENDING_PROVIDER'].includes(invoiceStatus)?[{order_id:'order'}]:[],rowCount:invoiceStatus&&['ISSUED','PENDING_PROVIDER'].includes(invoiceStatus)?1:0};
      if(sql.includes('FROM finance_transactions')||sql.includes('FROM packing_sessions')||sql.includes('FROM stock_reservations'))return {rows:[],rowCount:0};
      return {rows:[],rowCount:1};
    });
    return {query,service:new OrdersService({transaction:async(work:any)=>work({query})} as never)};
  }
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
