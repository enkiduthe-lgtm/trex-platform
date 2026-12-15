import { dealerDeliveryErrors, normalizeDealerDelivery, validDealerMoney, type DealerDelivery } from './dealer-order-validation';
export { validDealerMoney as validOrderAmount } from './dealer-order-validation';

export type AdminOrderOptions={
  products:{id:string;name:string;sku:string;amount:string|null;currency:string|null}[];
  warehouses:{id:string;name:string}[];
  customers:{id:string;email:string;first_name:string;last_name:string;phone:string|null}[];
  dealers?:{id:string;code:string;company_name:string;level_name:string}[];
};
export type AdminOrderForm=DealerDelivery&{whatsappOrderUpdates?:boolean;note?:string;salesChannel:string;dealerId?:string;customerId:string;warehouseId:string;paymentMethod:string;currency:string;priceChangeReason:string};
export type AdminOrderLine={productId:string;quantity:number;unitAmount:string};
const channels=['RETAIL','WHOLESALE','PUBLIC_WEB','INSTAGRAM','DEALER_PORTAL','MARKETPLACE'];
export function verifyAdminOrderOptions(value:unknown):AdminOrderOptions{
  const row=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
  const list=(value:unknown)=>Array.isArray(value)&&value.every(item=>row(item)&&typeof item.id==='string'&&!!item.id)&&new Set(value.map(item=>item.id)).size===value.length;
  if(!row(value)||!list(value.products)||!list(value.warehouses)||!list(value.customers))throw new Error('Ürün, depo ve müşteri listesi doğrulanamadı. Seçenekleri yeniden yükleyin.');
  const options=value as unknown as AdminOrderOptions;
  if(options.dealers!==undefined&&(!list(options.dealers)||options.dealers.some(dealer=>[dealer.code,dealer.company_name,dealer.level_name].some(field=>typeof field!=='string'))))throw new Error('Bayi listesi doğrulanamadı. Listeyi yeniden yükleyin.');
  if(options.products.some(item=>typeof item.name!=='string'||typeof item.sku!=='string'||!(item.amount===null||typeof item.amount==='string'&&validDealerMoney(item.amount))||!(item.currency===null||typeof item.currency==='string'&&/^[A-Z]{3}$/.test(item.currency.trim())))||options.warehouses.some(item=>typeof item.name!=='string')||options.customers.some(item=>typeof item.email!=='string'||typeof item.first_name!=='string'||typeof item.last_name!=='string'||!(item.phone===null||typeof item.phone==='string')))throw new Error('Sipariş seçenekleri doğrulanamadı. Listeyi yeniden yükleyin.');
  return options;
}
const cents=(amount:string)=>{const [whole,fraction='']=amount.split('.');return BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));};
export function reviewAdminOrder(form:AdminOrderForm,items:AdminOrderLine[],fee:string,options:AdminOrderOptions){
  if(!channels.includes(form.salesChannel))throw new Error('Satış kanalını seçin.');
  const dealerSale=form.salesChannel==='DEALER_PORTAL';
  if(dealerSale&&!options.dealers?.some(dealer=>dealer.id===form.dealerId))throw new Error('Bayi Satış kanalı için ilgili bayiyi seçin.');
  if(dealerSale&&(form.paymentMethod==='HAND_CASH'||form.customerId))throw new Error('Bayi siparişi için alıcı bilgilerini ve ödeme yöntemini kontrol edin.');
  if(!options.warehouses.some(item=>item.id===form.warehouseId))throw new Error('Güncel listeden bir depo seçin.');
  if(form.customerId&&!options.customers.some(item=>item.id===form.customerId))throw new Error('Seçilen müşteri güncel listede bulunmuyor. Müşteriyi yeniden seçin.');
  const normalized=normalizeDealerDelivery(form),errors=Object.values(dealerDeliveryErrors(normalized));
  if(errors.length)throw new Error(errors[0]);
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized.contactEmail))throw new Error('Geçerli bir e-posta adresi girin.');
  if(!['TRY','EUR','USD'].includes(form.currency)||!['TRANSFER','PAYTR','TREXTEA_SITE','HAND_CASH','COD_CARD','COD_CASH'].includes(form.paymentMethod))throw new Error('Ödeme yöntemini ve para birimini kontrol edin.');
  const cod=form.paymentMethod.startsWith('COD_');
  if(cod&&form.currency!=='TRY')throw new Error('Kapıda ödeme yalnız TL olabilir.');
  if(cod&&!validDealerMoney(fee))throw new Error('Geçerli bir kapıda ödeme hizmet bedeli girin.');
  if(!items.length||items.length>100||new Set(items.map(item=>item.productId)).size!==items.length)throw new Error('Her ürünü tek satırda ekleyin; en fazla 100 ürün satırı kullanılabilir.');
  let subtotal=0n;
  const lines=items.map(item=>{
    const product=options.products.find(product=>product.id===item.productId);
    if(!product||product.amount===null||product.currency?.trim()!=='TRY')throw new Error('Ürünleri güncel fiyat listesinden yeniden seçin.');
    if(!Number.isInteger(item.quantity)||item.quantity<1||item.quantity>100000)throw new Error('Ürün adedi 1 ile 100.000 arasında tam sayı olmalı.');
    if((item.unitAmount!==''&&!validDealerMoney(item.unitAmount))||(item.unitAmount===''&&form.currency!=='TRY'))throw new Error('Her ürün için geçerli birim fiyat girin. Döviz tutarlarını boş bırakmayın.');
    const amount=item.unitAmount!==''?item.unitAmount:product.amount;
    if(dealerSale&&form.currency==='TRY'&&cents(amount)<cents(product.amount))throw new Error(`${product.name} için birim fiyat bayi alış fiyatının altında olamaz.`);
    subtotal+=cents(amount)*BigInt(item.quantity);
    return {productId:item.productId,quantity:item.quantity,...(item.unitAmount!==''?{unitAmount:Number(item.unitAmount)}:{})};
  });
  if(subtotal<=0n)throw new Error('Ürün toplamı sıfırdan büyük olmalı.');
  if(subtotal+(cod?cents(fee):0n)>999999999999n)throw new Error('Sipariş toplamı kayıt sınırını aşıyor.');
  const reason=form.priceChangeReason.trim();
  if(reason.length>500||items.some(item=>item.unitAmount!=='')&&!reason)throw new Error('Özel fiyat için en fazla 500 karakterlik bir değişiklik nedeni girin.');
  const note=form.note?.trim();
  if(note&&note.length>1000)throw new Error('Sipariş açıklaması en fazla 1.000 karakter olabilir.');
  return {...normalized,dealerId:dealerSale?form.dealerId:undefined,note:note||undefined,codServiceFee:cod?Number(fee):undefined,priceChangeReason:reason||undefined,customerId:form.customerId||undefined,items:lines};
}

export type EditableOrderLine={id:string;product_name:string;quantity:number;unit_amount:string};
export function verifyEditableOrder(value:unknown,id:string,kind:'edit'|'prices'){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Sipariş bilgileri doğrulanamadı.');
  const data=value as Record<string,unknown>;
  if(typeof data.id!=='string'||data.id.toLowerCase()!==id.toLowerCase())throw new Error('Sipariş yanıtı seçilen kayıtla eşleşmiyor. Sayfayı yeniden açın.');
  const money=(amount:unknown)=>typeof amount==='string'&&validDealerMoney(amount);
  if(typeof data.order_number!=='string'||typeof data.currency!=='string'||!/^[A-Z]{3}$/.test(data.currency)||!Array.isArray(data.items)||!data.items.length||data.items.length>100||data.items.some(item=>!item||typeof item.id!=='string'||!item.id||typeof item.product_name!=='string'||!Number.isInteger(item.quantity)||item.quantity<1||item.quantity>100000||!money(item.unit_amount))||new Set(data.items.map(item=>item.id)).size!==data.items.length||[data.cod_service_fee,data.discount_amount].some(amount=>amount!==undefined&&!money(amount))||typeof data[kind==='edit'?'financial_editable':'price_editable']!=='boolean')throw new Error('Sipariş ürünleri veya tutarları doğrulanamadı.');
  if(typeof data.edit_version!=='string'||!/^[a-f0-9]{64}$/.test(data.edit_version))throw new Error('Sipariş sürümü doğrulanamadı. Sayfayı yeniden yükleyin.');
  if(kind==='edit'){
    const address=data.address as Record<string,unknown>|null;
    if(!address||['recipient_name','phone','city','district','address_line'].some(field=>typeof address[field]!=='string')||!(address.postal_code===null||typeof address.postal_code==='string')||typeof data.edit_version!=='string'||!data.edit_version||!Array.isArray(data.payments)||data.payments.length!==1||data.payments.some(payment=>!payment||typeof payment.provider!=='string'||typeof payment.status!=='string'))throw new Error('Sipariş adresi veya ödeme kaydı doğrulanamadı.');
  }
}
export function reviewEditedLines(original:EditableOrderLine[],draft:{itemId:string;quantity:string;unitAmount:string}[],allowQuantity:boolean,allowPrice:boolean){
  if(draft.length!==original.length||new Set(draft.map(item=>item.itemId)).size!==draft.length)throw new Error('Siparişin bütün ürün satırlarını kontrol edin.');
  return draft.map(item=>{
    const saved=original.find(line=>line.id===item.itemId);
    if(!saved||!/^\d+$/.test(item.quantity)||!Number.isInteger(Number(item.quantity))||Number(item.quantity)<1||Number(item.quantity)>100000||!validDealerMoney(item.unitAmount))throw new Error('Ürün adedi ve birim fiyatını kontrol edin. Boş veya geçersiz tutar kaydedilemez.');
    if(!allowQuantity&&Number(item.quantity)!==saved.quantity)throw new Error('Bu siparişin ürün adetleri değişikliğe kapalı.');
    if(!allowPrice&&Number(item.unitAmount)!==Number(saved.unit_amount))throw new Error('Bu işlemde birim fiyat değiştirilemez.');
    return {itemId:item.itemId,quantity:Number(item.quantity),unitAmount:Number(item.unitAmount)};
  });
}
export function checkEditedOrderTotal(items:{quantity:number;unitAmount:number}[],fee:string,discount='0',positive=true){
  const sum=items.reduce((total,item)=>total+cents(item.unitAmount.toFixed(2))*BigInt(item.quantity),cents(fee)-cents(discount));
  if(sum>999999999999n||sum<0n||positive&&sum===0n)throw new Error('Sipariş toplamı sıfırdan büyük olmalı ve kayıt sınırını aşmamalı.');
}
export function reviewEditDelivery<T extends DealerDelivery&{reason:string}>(form:T){
  const normalized=normalizeDealerDelivery(form),errors=Object.values(dealerDeliveryErrors(normalized));
  if(errors.length)throw new Error(errors[0]);
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized.contactEmail))throw new Error('Geçerli bir e-posta adresi girin.');
  const reason=normalized.reason.trim();if(!reason||reason.length>500)throw new Error('En fazla 500 karakterlik bir değişiklik nedeni girin.');
  return {...normalized,reason};
}
