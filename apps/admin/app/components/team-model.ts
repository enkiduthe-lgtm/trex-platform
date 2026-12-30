export type TeamMember={
  id:string; parent_id:string|null; code:string;company_name:string;
  status:string;depth:number;root:boolean;direct:boolean;
};
export type ShareTerm={
  id:string;dealer_id:string;product_id:string;product_name:string;partner:string;
  unit_cents:string;state:'OFFERED'|'ACCEPTED'|'DECLINED'|'WITHDRAWN'|'ENDED';incoming:boolean;
  outgoing:boolean;created_at:string;decided_at:string|null;ended_at:string|null;
};
export type TeamData={
  ownerId:string|null;canAct:boolean;members:TeamMember[];
  products:{id:string;name:string;sku:string}[];
  terms:ShareTerm[];invites:{id:string;created_at:string;expires_at:string}[];
  history:Pick<ShareTerm,'product_name'|'state'|'partner'|'unit_cents'|'created_at'|'decided_at'|'ended_at'|'incoming'>[];
};
export type TeamRequest=<T=unknown>(path:string,method:'POST'|'PATCH',body:unknown,success:string)=>Promise<T|undefined>;
export type Preview={
  state:'COVERED'|'REVERSED'|'BUDGET_REQUIRED'|'OWN_STOCK';
  budget:number;availableCents:number;shortage:number;remaining:number;
  rows:{dealerId:string;name:string;entitlement:number;netUnit:number;gross:number;reversal:number;net:number}[];
};
export const tl=(value:string|number)=>new Intl.NumberFormat('tr-TR',{style:'currency',currency:'TRY'}).format(Number(value)/100);
export const dateTime=(value:string)=>new Date(value).toLocaleString('tr-TR',{timeZone:'Europe/Istanbul',dateStyle:'short',timeStyle:'short'});
export const stateLabel:Record<string,string>={
  ACTIVE:'Aktif',SUSPENDED:'Askıda',RECEIVED:'Başvuru',PENDING:'Başvuru',REVIEWING:'İncelemede',
  DOCUMENTS_REQUESTED:'Belge bekliyor',REJECTED:'Reddedildi',OFFERED:'Yanıt bekliyor',ACCEPTED:'Kabul edildi',
  DECLINED:'Reddedildi',WITHDRAWN:'Geri çekildi',ENDED:'Önceki pay',
};

export function offerPreview(data:TeamData,childId:string,productId:string,value:string) {
  const outgoing=data.terms.filter(t=>t.product_id===productId&&t.outgoing&&t.dealer_id===childId);
  const own=data.terms.filter(t=>t.product_id===productId&&t.incoming);
  const accepted=outgoing.find(t=>t.state==='ACCEPTED');
  const current=Number(accepted?.unit_cents??0);
  const active=Number(own.find(t=>t.state==='ACCEPTED')?.unit_cents??0);
  const ceiling=Math.min(active,Number(own.find(t=>t.state==='OFFERED')?.unit_cents??active));
  const amount=/^(?:0|[1-9]\d{0,7})(?:[.,]\d{1,2})?$/.test(value)?Math.round(Number(value.replace(',','.'))*100):null;
  const error=outgoing.some(t=>t.state==='OFFERED')?'Teklif bekliyor':
    data.ownerId&&!own.some(t=>t.state==='ACCEPTED')?'Önce bu ürün için payınız tanımlanmalı ve kabul edilmeli':!value?'':amount===null?'TL tutarını kontrol edin':
    amount===current?'Mevcut tutarla aynı':
    data.ownerId && amount>ceiling?'En fazla '+tl(ceiling):'';
  return {active,current,ceiling,accepted,amount,error};
}
