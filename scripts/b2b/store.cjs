const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const src=file=>require('../../apps/api/src/'+file+'.ts');
module.exports=async({db,me,next,child,productId,query,row})=>{
 const {ShopController,StorefrontController}=src('dealers/storefront.controller');
 const shop=new ShopController(db),store=new StorefrontController(db),req={user:next};
 await shop.toggle(req,{enabled:true});
 const {token}=await shop.info(req);
 await query("INSERT INTO product_prices(product_id,scope,channel,amount) VALUES($1,'CHANNEL','PUBLIC_WEB',450)",[productId]);
 const catalog=await store.catalog(token);
 assert.equal(Number(catalog.products.find(p=>p.id===productId).amount),450);
 await store.visit(token);
 const pricing=new (src('pricing/pricing.service').PricingService)(db);
 const cart=new (src('carts/cart.controller').CartController)(new (src('carts/cart.service').CartService)(db,pricing));
 const {id,guestKey}=await cart.createGuest();
 await cart.addItem(id,guestKey,{productId,quantity:2});
 const check=new (src('checkout/checkout.service').CheckoutService)(db,pricing);
 const dto={cartId:id,guestKey,warehouseId:catalog.warehouse,storeToken:token,storeTotal:'900.00',reservationMinutes:20,recipientName:'Test Test',contactEmail:'test@example.org',city:'Bursa',district:'Test',addressLine:'Test adres satırı',phone:'05550000000',legalAcceptances:catalog.legal.map(({code,version})=>({code,version}))};
 await assert.rejects(check.create({...dto,storeTotal:'1.00'},randomUUID()),/Sepet değişti/);
 const stock=async()=>Number((await row('SELECT reserved_quantity FROM inventory WHERE product_id=$1 AND warehouse_id=$2',[productId,catalog.warehouse])).reserved_quantity);
 const before=await stock();
 const second={user:me};
 await shop.toggle(second,{enabled:true});
 const other=(await shop.info(second)).token;
 assert.ok(other&&other!==token);
 const key=randomUUID(),{checkoutId}=await check.create(dto,key);
 assert.equal((await check.create(dto,key)).checkoutId,checkoutId);
 await assert.rejects(check.create({...dto,storeToken:other},key),/işlem anahtarı/);
 await assert.rejects(check.create({...dto,storeToken:other},randomUUID()),/daha önce/);
 await assert.rejects(check.create({...dto,storeToken:undefined,storeTotal:undefined},randomUUID()),/daha önce/);
 assert.equal(await stock(),before+2);
 const pay=new (src('payments/payments.service').PaymentsService)(db,{});
 assert.deepEqual(await pay.storeStatus(checkoutId,guestKey),{status:'NOT_STARTED'});
 await assert.rejects(pay.storeStatus(checkoutId,'other'),/bulunamadı/);
 const result=await pay.initializeManual(checkoutId,guestKey,'TRANSFER');
 assert.equal((await pay.initializeManual(checkoutId,guestKey,'TRANSFER')).orderId,result.orderId);
 assert.equal((await row('SELECT seller_id FROM dealer_share_snapshots WHERE order_id=$1',[result.orderId])).seller_id,child);
 assert.equal(await stock(),before+2);
 assert.equal((await shop.info(second)).orders,0);
 const secondCart=await cart.createGuest();
 await cart.addItem(secondCart.id,secondCart.guestKey,{productId,quantity:1});
 const cod=await check.create({...dto,cartId:secondCart.id,guestKey:secondCart.guestKey,storeToken:other,storeTotal:'450.00'},randomUUID());
 const submit=()=>pay.initializeManual(cod.checkoutId,secondCart.guestKey,'COD');
 const sent=await submit();
 assert.equal((await submit()).orderId,sent.orderId);
 await assert.rejects(pay.initializeManual(cod.checkoutId,secondCart.guestKey,'TRANSFER'));
 const totals=await row('SELECT total_amount,cod_service_fee FROM orders WHERE id=$1',[sent.orderId]);
 assert.equal(Number(totals.total_amount),450+Number(catalog.cod));
 assert.equal(Number(totals.cod_service_fee),Number(catalog.cod));
 assert.equal(await stock(),before+3);
 assert.equal((await shop.info(second)).orders,1);
 assert.deepEqual(await pay.storeStatus(checkoutId,guestKey),{status:'REVIEW'});
 const data=await shop.info(req);
 assert.equal(data.orders,1);
 assert.deepEqual(Object.keys(data.sales[0]).sort(),['created_at','order_number','status']);
 const cardCart=await cart.createGuest();
 await cart.addItem(cardCart.id,cardCart.guestKey,{productId,quantity:1});
 const card=await check.create({...dto,cartId:cardCart.id,guestKey:cardCart.guestKey,storeTotal:'450.00'},randomUUID());
 const read=()=>pay.storeStatus(card.checkoutId,cardCart.guestKey);
 const old=process.env.PAYMENT_PROVIDER;
 process.env.PAYMENT_PROVIDER='paytr';
 let calls=0;
 try{
   const stub=new (src('payments/payments.service').PaymentsService)(db,{},{
    initialize:async({reference})=>{calls++;return {providerReference:reference.replaceAll('-',''),redirectUrl:'https://www.paytr.com/odeme/guvenli/test'}}
   });
   const open=()=>stub.initialize(card.checkoutId,cardCart.guestKey);
   await open();await open();
   assert.equal(calls,1);
   assert.deepEqual(await read(),{status:'PENDING'});
   const callback=async(checkout,status)=>{
    const merchant_oid=checkout.replaceAll('-','');
    const hash=require('node:crypto').createHmac('sha256','test-key').update(merchant_oid+'test-salt'+status+'45000').digest('base64');
    const dto={merchant_oid,status,total_amount:'45000',payment_amount:'45000',currency:'TL',hash};
    const prev=[process.env.PAYTR_MERCHANT_KEY,process.env.PAYTR_MERCHANT_SALT];
    try{
     process.env.PAYTR_MERCHANT_KEY='test-key';process.env.PAYTR_MERCHANT_SALT='test-salt';
     await stub.receivePaytrCallback(dto);
     await stub.receivePaytrCallback(dto);
    }finally{
     ['PAYTR_MERCHANT_KEY','PAYTR_MERCHANT_SALT'].forEach((k,i)=>{if(prev[i]===undefined)delete process.env[k];else process.env[k]=prev[i]});
    }
   };
   assert.equal(await stock(),before+4);
   await callback(card.checkoutId,'failed');
   assert.deepEqual(await read(),{status:'FAILED'});
   assert.equal(await stock(),before+3);
   assert.equal((await row("SELECT count(*)::int AS n FROM stock_reservations WHERE reference_id=$1 AND status='RELEASED'",[card.checkoutId])).n,1);
   const paidCart=await cart.createGuest();
   await cart.addItem(paidCart.id,paidCart.guestKey,{productId,quantity:1});
   const paid=await check.create({...dto,cartId:paidCart.id,guestKey:paidCart.guestKey,storeTotal:'450.00'},randomUUID());
   await stub.initialize(paid.checkoutId,paidCart.guestKey);
   await callback(paid.checkoutId,'success');
   const receipt=await stub.storeStatus(paid.checkoutId,paidCart.guestKey);
   assert.equal(receipt.status,'PAID');assert.ok(receipt.orderNumber);
   assert.equal((await row('SELECT count(*)::int AS n FROM orders WHERE checkout_id=$1',[paid.checkoutId])).n,1);
   assert.equal((await row('SELECT count(*)::int AS n FROM orders WHERE checkout_id=$1',[card.checkoutId])).n,0);
   assert.equal(await stock(),before+4);
   console.log('Repeated signed failure and success callbacks OK');
 }finally{if(old===undefined)delete process.env.PAYMENT_PROVIDER;else process.env.PAYMENT_PROVIDER=old}
 console.log('PayTR stub, guest isolation, pending and failed status OK');
 await shop.toggle(req,{enabled:false});
 await assert.rejects(store.catalog(token));
 console.log('Referral checkout, price, replay, privacy and revocation OK');
}
