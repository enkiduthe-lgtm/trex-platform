const storageKey='trex_pending_order_intent_v1';
// API idempotency records live 30 days; drop the temporary browser copy before that expires.
const maxAge=28*24*60*60*1000;
const channels=new Set(['RETAIL','WHOLESALE','PUBLIC_WEB','INSTAGRAM','DEALER_PORTAL','MARKETPLACE']);
// Authentication failures can interrupt recovery before the API checks the original key.
export function isDefinitiveOrderRejection(status: number): boolean {
  return status >= 400 && status < 500 && ![401, 403, 408, 429, 499].includes(status);
}

export type PendingOrderEndpoint='/admin/orders'|'/dealer-portal/orders';
export type PendingOrderIntent={payload:string;key:string;channel:string;endpoint:PendingOrderEndpoint;subject:string;createdAt:number;uncertain:boolean};
function storageKeyFor(endpoint:PendingOrderEndpoint,subject:string){return `${storageKey}:${endpoint==='/admin/orders'?'manager':'dealer'}:${encodeURIComponent(subject)}`;}

export function clearPendingOrderIntent(key:string|undefined,subject:string,endpoint:PendingOrderEndpoint):boolean{
  try{
    const scopedKey=storageKeyFor(endpoint,subject),raw=window.sessionStorage.getItem(scopedKey);
    if(!raw)return true;
    if(!key){window.sessionStorage.removeItem(scopedKey);return window.sessionStorage.getItem(scopedKey)===null;}
    const stored=JSON.parse(raw);
    if(stored?.key===key&&stored?.subject===subject){window.sessionStorage.removeItem(scopedKey);return window.sessionStorage.getItem(scopedKey)===null;}
    return false;
  }catch{return false;}
}

export function storePendingOrderIntent(intent:PendingOrderIntent){
  const age=Date.now()-intent.createdAt;
  if(!Number.isFinite(age)||age<0||age>maxAge)return false;
  try{
    const scopedKey=storageKeyFor(intent.endpoint,intent.subject),existing=window.sessionStorage.getItem(scopedKey);
    if(existing){
      const stored=JSON.parse(existing);
      if(stored?.expired===true||stored?.key!==intent.key||stored?.payload!==intent.payload||stored?.createdAt!==intent.createdAt)return false;
    }
    window.sessionStorage.setItem(scopedKey,JSON.stringify({version:1,payload:intent.payload,key:intent.key,channel:intent.channel,endpoint:intent.endpoint,subject:intent.subject,createdAt:intent.createdAt}));
    return true;
  }catch{return false;}
}

export function restorePendingOrderIntent(subject:string,endpoint:PendingOrderEndpoint):{attempt:PendingOrderIntent|null;expired:boolean}{
  let raw:string|null=null;
  try{raw=window.sessionStorage.getItem(storageKeyFor(endpoint,subject));}catch{return {attempt:null,expired:false};}
  if(!raw)return {attempt:null,expired:false};
  try{
    const stored=JSON.parse(raw),age=Date.now()-Number(stored?.createdAt);
    if(stored?.subject!==subject){clearPendingOrderIntent(undefined,subject,endpoint);return {attempt:null,expired:false};}
    if(stored?.expired===true)return {attempt:null,expired:true};
    if(!Number.isFinite(age)||age<0||age>maxAge){
      try{window.sessionStorage.setItem(storageKeyFor(endpoint,subject),JSON.stringify({version:1,expired:true,endpoint,subject,createdAt:Date.now()}));}
      catch{clearPendingOrderIntent(stored?.key,subject,endpoint);}
      return {attempt:null,expired:true};
    }
    const dto=typeof stored.payload==='string'&&stored.payload.length<=200_000?JSON.parse(stored.payload):null;
    if(stored?.version!==1||stored.endpoint!==endpoint||typeof stored.key!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(stored.key)||typeof stored.channel!=='string'||!channels.has(stored.channel)||!dto||typeof dto.recipientName!=='string'||!Array.isArray(dto.items)||!dto.items.length||dto.items.length>100||!['TRY','EUR','USD'].includes(dto.currency)||!['TRANSFER','PAYTR','TREXTEA_SITE','HAND_CASH','COD_CARD','COD_CASH','COMMISSION'].includes(dto.paymentMethod)||endpoint==='/dealer-portal/orders'&&stored.channel!=='DEALER_PORTAL'){clearPendingOrderIntent(stored?.key,subject,endpoint);return {attempt:null,expired:false};}
    return {attempt:{payload:stored.payload,key:stored.key,channel:stored.channel,endpoint,subject,createdAt:Number(stored.createdAt),uncertain:true},expired:false};
  }catch{clearPendingOrderIntent(undefined,subject,endpoint);return {attempt:null,expired:false};}
}
