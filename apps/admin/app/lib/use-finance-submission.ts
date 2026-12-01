'use client';

import {useEffect,useRef,useState} from 'react';
import {api,ApiError,getTokenSubject} from './api';

type Intent={body:string;key:string;endpoint:string;subject?:string;createdAt?:number};
type Receipt={id?:string;transferGroupId?:string;replayed?:boolean};
type RecoveryOptions={storageScope:string;restoreWhen:boolean};
const recoveryMaxAge=28*24*60*60*1000;
const recoveryEndpoints:Record<string,string|RegExp>={
 'support-ticket-create':'/admin/support-tickets/idempotent',
 'support-message':/^\/admin\/support-tickets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/messages\/idempotent$/i,
 'campaign-create':'/admin/campaigns/idempotent',
 'coupon-create':/^\/admin\/campaigns\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/coupons\/idempotent$/i,
 'notification-create':'/admin/notifications/idempotent',
 'finance-transaction':'/admin/finance/transactions/idempotent',
 'finance-expense':'/admin/finance/transactions/idempotent',
 'finance-collection':'/admin/finance/transactions/idempotent',
 'finance-transfer':'/admin/finance/transfers/idempotent',
 'current-account-entry':'/admin/current-accounts/entries/idempotent',
 'carrier-settlement':'/admin/finance/carrier-settlements/idempotent',
};
function recoveryStorageKey(scope:string){return `trex_pending_write_v1:${scope}`;}
function clearStoredIntent(scope:string,intent?:Pick<Intent,'key'|'subject'>){
 try{
  const key=recoveryStorageKey(scope),raw=window.sessionStorage.getItem(key);
  if(!raw)return;
  if(!intent){window.sessionStorage.removeItem(key);return;}
  const stored=JSON.parse(raw);
  if(stored?.key===intent.key&&stored?.subject===intent.subject)window.sessionStorage.removeItem(key);
 }catch{/* Geçici kayıt temizlenemediğinde ana işlem sonucu etkilenmez. */}
}
function acknowledgeStoredExpiredIntent(scope:string,subject:string){
 try{
  const key=recoveryStorageKey(scope),raw=window.sessionStorage.getItem(key);if(!raw)return false;
  const stored=JSON.parse(raw);
  if(stored?.version!==1||stored?.expired!==true||stored?.subject!==subject)return false;
  window.sessionStorage.removeItem(key);return window.sessionStorage.getItem(key)===null;
 }catch{return false;}
}
function persistIntent(scope:string,intent:Intent){
 try{
  if(!intent.subject||!intent.createdAt)return false;
  const key=recoveryStorageKey(scope),existing=window.sessionStorage.getItem(key);
  if(existing&&JSON.parse(existing)?.expired===true)return false;
  window.sessionStorage.setItem(key,JSON.stringify({version:1,...intent}));
  return true;
 }catch{return false;}
}
function restoreIntent(scope:string,subject:string):{intent:Intent|null;expired:boolean}{
 let raw:string|null=null;
 try{raw=window.sessionStorage.getItem(recoveryStorageKey(scope));}catch{return {intent:null,expired:false};}
 if(!raw)return {intent:null,expired:false};
 try{
  const stored=JSON.parse(raw),age=Date.now()-Number(stored?.createdAt);
  if(stored?.subject!==subject){clearStoredIntent(scope);return {intent:null,expired:false};}
  if(stored?.version===1&&stored?.expired===true)return {intent:null,expired:true};
  if(!Number.isFinite(age)||age<0||age>recoveryMaxAge){
   try{window.sessionStorage.setItem(recoveryStorageKey(scope),JSON.stringify({version:1,expired:true,subject,createdAt:Date.now()}));}
   catch{clearStoredIntent(scope,{key:stored?.key,subject});}
   return {intent:null,expired:true};
  }
  const expectedEndpoint=recoveryEndpoints[scope];
  const validEndpoint=typeof expectedEndpoint==='string'?stored?.endpoint===expectedEndpoint:expectedEndpoint instanceof RegExp&&typeof stored?.endpoint==='string'&&expectedEndpoint.test(stored.endpoint);
  if(stored?.version!==1||typeof stored.body!=='string'||stored.body.length>200_000||typeof stored.key!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(stored.key)||!validEndpoint){clearStoredIntent(scope);return {intent:null,expired:false};}
  return {intent:{body:stored.body,key:stored.key,endpoint:stored.endpoint,subject,createdAt:Number(stored.createdAt)},expired:false};
 }catch{clearStoredIntent(scope);return {intent:null,expired:false};}
}

export function useFinanceSubmission(endpoint='/admin/finance/transactions/idempotent',receiptField:'id'|'transferGroupId'='id',label='Para hareketi',recovery?:RecoveryOptions){
 const intent=useRef<Intent|null>(null),lock=useRef(false),alive=useRef(true),recoveryHandled=useRef(false);
 const expiredSubject=useRef(''),expiredAcknowledgedSubject=useRef('');
 const [pending,setPending]=useState<Intent|null>(null),[busy,setBusy]=useState(false),[recoveryExpired,setRecoveryExpired]=useState(false),[expiredAcknowledged,setExpiredAcknowledged]=useState(false);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 useEffect(()=>{
  if(!recovery?.storageScope||!recovery.restoreWhen||recoveryHandled.current)return;
  const subject=getTokenSubject();if(!subject)return;
  const restored=restoreIntent(recovery.storageScope,subject);
  if(restored.intent){intent.current=restored.intent;setPending(restored.intent);}
  if(restored.expired){expiredSubject.current=subject;setRecoveryExpired(true);setExpiredAcknowledged(false);}
  recoveryHandled.current=true;
 },[recovery?.storageScope,recovery?.restoreWhen]);

 async function perform(body:string,recover=false){
  if(!alive.current||lock.current)throw new Error(`${label} için işlem zaten devam ediyor.`);
  const currentSubject=getTokenSubject();
  if(recovery?.storageScope&&recoveryExpired&&(!expiredAcknowledged||expiredAcknowledgedSubject.current!==currentSubject||expiredSubject.current!==currentSubject))throw new Error(`Güvenli tekrar süresi dolmuş ${label.toLocaleLowerCase('tr-TR')} kaydı olabilir. Yeni kayıt oluşturmadan önce mevcut geçmişi kontrol edin.`);
  if(intent.current?.subject&&intent.current.subject!==currentSubject){
   if(recovery?.storageScope)clearStoredIntent(recovery.storageScope,intent.current);
   intent.current=null;if(alive.current)setPending(null);
   throw new Error('Oturum hesabı değişti. Eski işlem temizlendi; yeni işlemden önce mevcut kayıtları kontrol edin.');
  }
  if(intent.current&&(intent.current.body!==body||!recover&&intent.current.endpoint!==endpoint))throw new Error(`Önce sonucu doğrulanamayan ${label.toLocaleLowerCase('tr-TR')} kaydını kontrol edin.`);
  lock.current=true;if(alive.current)setBusy(true);
  let attempt:Intent|null=null,submitted=false;
  try{
   if(!alive.current)throw new Error('Ekran kapatıldı. Yeni işlem gönderilmedi.');
   attempt=intent.current??{body,key:crypto.randomUUID(),endpoint};
   if(recovery?.storageScope){
    const expectedEndpoint=recoveryEndpoints[recovery.storageScope];
    const endpointAllowed=typeof expectedEndpoint==='string'?attempt.endpoint===expectedEndpoint:expectedEndpoint instanceof RegExp&&expectedEndpoint.test(attempt.endpoint);
    if(!endpointAllowed)throw new Error('Güvenli tekrar için işlem adresi doğrulanamadı. Kayıt gönderilmedi.');
    const subject=attempt.subject??getTokenSubject();
    if(!subject)throw new Error('Hesap doğrulanamadı. Yeniden giriş yapıp tekrar deneyin.');
    attempt={...attempt,subject,createdAt:attempt.createdAt??Date.now()};
    if(!persistIntent(recovery.storageScope,attempt))throw new Error('Bu gönderimin güvenli tekrar bilgisi aynı sekmede saklanamadı. İşlem gönderilmedi; sekme depolama iznini kontrol edip yeniden deneyin.');
   }
   intent.current=attempt;submitted=true;
   const result=await api<Receipt>(attempt.endpoint,{method:'POST',headers:{'Idempotency-Key':attempt.key},body:attempt.body});
   if(!result||typeof result[receiptField]!=='string'||!result[receiptField])throw new Error(`${label} yanıtı doğrulanamadı. Aynı işlemi yeniden kontrol edin.`);
   if(recovery?.storageScope)clearStoredIntent(recovery.storageScope,attempt);
   intent.current=null;if(alive.current)setPending(null);return result;
  }catch(error){
   const rejected=error instanceof ApiError&&error.status>=400&&error.status<500&&![408,429,499].includes(error.status);
   if(rejected){if(recovery?.storageScope&&attempt)clearStoredIntent(recovery.storageScope,attempt);intent.current=null;if(alive.current)setPending(null);}
   else if(attempt&&submitted&&alive.current)setPending(attempt);
   throw error;
  }finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 async function retry(){if(!intent.current)throw new Error(`Kontrol edilecek ${label.toLocaleLowerCase('tr-TR')} bulunmuyor.`);return perform(intent.current.body,true);}
 function acknowledgeExpiredRecovery():boolean{
  if(!recovery?.storageScope){setExpiredAcknowledged(true);return true;}
  const subject=getTokenSubject();
  if(!subject||subject!==expiredSubject.current||!acknowledgeStoredExpiredIntent(recovery.storageScope,subject)){setExpiredAcknowledged(false);expiredAcknowledgedSubject.current='';return false;}
  expiredAcknowledgedSubject.current=subject;setExpiredAcknowledged(true);return true;
 }
 return {send:(body:string)=>perform(body),retry,pending,busy,recoveryExpired,expiredAcknowledged,acknowledgeExpiredRecovery};
}

export function validFinanceAmount(value:string){
 if(!/^\d+(?:\.\d{1,2})?$/.test(value))return false;
 const [whole,fraction='']=value.split('.'),amount=BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
 return amount>0n&&amount<=999999999999n;
}
