'use client';

import { capturePanelFeedbackScope, notifyPanelError, type PanelFeedbackScope } from './panel-feedback';

// Keep refresh cookies first-party on both the custom domain and Render preview host.
export const apiBaseUrl = '/v1';
export const tokenKey = 'trex_admin_access_token';
export class ApiError extends Error {
  constructor(message:string,readonly status:number){super(message);this.name='ApiError';}
}
export class SessionChangedError extends Error {
  constructor(){super('Oturum değişti. İşlem sonucunu kendi hesabınızda yeniden kontrol edin.');this.name='SessionChangedError';}
}
let boundSubject:string|null=null;
let sessionGeneration=0;
// This binds the current page to an account; server-side JWT validation remains authoritative.
function tokenSubject(token:string|null):string|null {
  if(!token)return null;
  try {
    const payload=token.split('.')[1];if(!payload)return null;
    const base64=payload.replace(/-/g,'+').replace(/_/g,'/');
    const claims=JSON.parse(atob(base64.padEnd(Math.ceil(base64.length/4)*4,'=')));
    return typeof claims.sub==='string'&&claims.sub?claims.sub:null;
  }catch{return null;}
}
function returnToLogin(){
  if(typeof window==='undefined')return;
  const path=window.location.pathname;
  if(path==='/giris')return;
  window.location.replace(/^\/bayi-portal(?:\/|$)/.test(path)?'/giris?rol=bayi':'/giris');
}
if(typeof window!=='undefined')window.addEventListener('storage',event=>{
  if(event.key!==tokenKey&&event.key!==null)return;
  if(boundSubject&&tokenSubject(event.newValue)!==boundSubject){sessionGeneration++;returnToLogin();}
});
export function getToken() { return typeof window === 'undefined' ? null : window.localStorage.getItem(tokenKey); }
export function getTokenSubject() { return tokenSubject(getToken()); }
export function setToken(token: string,resetBinding=true) {
  if(resetBinding)sessionGeneration++;
  boundSubject=resetBinding?tokenSubject(token):boundSubject??tokenSubject(token);
  window.localStorage.setItem(tokenKey, token);
}
export function clearToken() { sessionGeneration++;boundSubject=null;window.localStorage.removeItem(tokenKey); }
export async function logout() {
  const generation=sessionGeneration;
  try{
    await api<void>('/auth/logout', { method: 'POST' });
    if(generation!==sessionGeneration)throw new SessionChangedError();
    clearToken();
  }catch(error){
    if(generation!==sessionGeneration)throw new SessionChangedError();
    throw error;
  }
}
let refreshInFlight:Promise<boolean>|null=null;
let refreshGeneration:number|null=null;
let readinessInFlight:Promise<boolean>|null=null;
const serverUnavailable='Sunucuya geçici olarak ulaşılamıyor. Biraz sonra bilgileri yeniden yükleyin.';

function isGatewayFailure(response:Response){
  return [502,503,504].includes(response.status)
    || (response.status===500&&!response.headers.get('content-type')?.includes('json'));
}

function waitForPanelApi(){
  if(!readinessInFlight){
    readinessInFlight=(async()=>{
      const deadline=Date.now()+55_000;
      while(Date.now()<deadline){
        try{
          const response=await fetch(`${apiBaseUrl}/health`,{
            cache:'no-store',signal:AbortSignal.timeout(Math.min(5000,Math.max(1,deadline-Date.now()))),
          });
          const ready=response.ok&&response.headers.get('content-type')?.includes('json');
          void response.body?.cancel().catch(()=>{});
          if(ready)return true;
        }catch{}
        const remaining=deadline-Date.now();
        if(remaining>0)await new Promise(resolve=>setTimeout(resolve,Math.min(2200,remaining)));
      }
      return false;
    })().finally(()=>{readinessInFlight=null;});
  }
  return readinessInFlight;
}
function refreshAccessToken(){
  if(!refreshInFlight||refreshGeneration!==sessionGeneration){
    const generation=sessionGeneration;
    const current=performRefresh(generation).finally(()=>{if(refreshInFlight===current){refreshInFlight=null;refreshGeneration=null;}});
    refreshInFlight=current;refreshGeneration=generation;
  }
  return refreshInFlight;
}
async function performRefresh(generation:number) {
  const startingToken=getToken(),expectedSubject=boundSubject??tokenSubject(startingToken);
  const response=await fetch(`${apiBaseUrl}/auth/refresh`,{method:'POST',credentials:'include',cache:'no-store'})
    .catch(()=>{throw new ApiError(serverUnavailable,503);});
  if(response.status===401||response.status===403)return false;
  if(!response.ok)throw new ApiError(serverUnavailable,response.status);
  const body = await response.json().catch(() => null);
  if(generation!==sessionGeneration||getToken()!==startingToken)return false;
  if(typeof body?.accessToken!=='string'||!body.accessToken)throw new ApiError(serverUnavailable,503);
  if(expectedSubject&&tokenSubject(body.accessToken)!==expectedSubject)return false;
  setToken(body.accessToken,false);
  return true;
}

export async function api<T>(path: string, init: RequestInit = {}, retried = false): Promise<T> {
  return performApi<T>(path, init, retried, capturePanelFeedbackScope());
}

// Internal tabs can unmount without changing the URL. Keep their late write
// failures out of the next workspace while still returning the request outcome.
export async function apiInView<T>(isCurrent: () => boolean, path: string, init: RequestInit = {}): Promise<T> {
  return performApi<T>(path, init, false, capturePanelFeedbackScope(), isCurrent);
}

export async function apiFile(path:string,signal?:AbortSignal) {
  return performApi<Blob>(path,{signal},false,capturePanelFeedbackScope(),()=>!signal?.aborted,true);
}

async function performApi<T>(path: string, init: RequestInit, retried: boolean, feedbackScope: PanelFeedbackScope | null, isFeedbackCurrent: () => boolean = () => true,binary=false): Promise<T> {
  const changesData = !['GET', 'HEAD', 'OPTIONS'].includes((init.method ?? 'GET').toUpperCase());
  const generation=sessionGeneration;
  const token = getToken();
  const subject=tokenSubject(token);
  if(subject){
    if(boundSubject&&subject!==boundSubject){sessionGeneration++;returnToLogin();throw new ApiError('Hesap oturumu değişti. Kendi hesabınızla yeniden giriş yapın.',401);}
    boundSubject??=subject;
  }
  const assertSession=()=>{
    if(generation!==sessionGeneration)throw new SessionChangedError();
    if(subject&&tokenSubject(getToken())!==subject){sessionGeneration++;returnToLogin();throw new SessionChangedError();}
  };
  const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;
  const request=()=>fetch(`${apiBaseUrl}${path}`,{
    ...init,credentials:'include',cache:'no-store',
    headers:{...(init.body&&!isFormData?{'Content-Type':'application/json'}:{}),...(token?{Authorization:`Bearer ${token}`}:{}),...init.headers},
  });
  const mayRetryRead=()=>!changesData&&!init.signal?.aborted&&isFeedbackCurrent();
  const retryRead=async()=>{
    const ready=await waitForPanelApi();assertSession();
    init.signal?.throwIfAborted();
    if(!isFeedbackCurrent())throw new DOMException('Ekran değişti.','AbortError');
    if(!ready)throw new ApiError(serverUnavailable,503);
    return request();
  };
  let response:Response;
  let repeatedRead=false;
  try{
    try{response=await request();}catch(error){
      assertSession();
      if(!mayRetryRead()||!(error instanceof TypeError))throw error;
      repeatedRead=true;response=await retryRead();
    }
    assertSession();
    if(!repeatedRead&&mayRetryRead()&&isGatewayFailure(response)){
      void response.body?.cancel().catch(()=>{});
      response=await retryRead();
    }
  }catch(error){
    assertSession();
    if(changesData&&isFeedbackCurrent())notifyPanelError('Sunucuya ulaşılamadı. İşlemin kaydedilip kaydedilmediğini kontrol etmeden tekrar göndermeyin.',undefined,feedbackScope);
    if(!changesData&&error instanceof TypeError)throw new ApiError(serverUnavailable,503);
    throw error;
  }
  assertSession();
  // Access tokens are intentionally short-lived. Renew once through the secure
  // refresh-cookie flow so an active panel session does not appear empty.
  const assertRetryAllowed=()=>{
    init.signal?.throwIfAborted();
    if(!isFeedbackCurrent())throw new DOMException('Ekran değişti.','AbortError');
  };
  if(response.status===401)assertRetryAllowed();
  if(response.status===401&&getToken()!==token){
    if(!retried&&getToken())return performApi<T>(path,init,true,feedbackScope,isFeedbackCurrent,binary);
    throw new SessionChangedError();
  }
  if(response.status===401&&!retried&&!['/auth/refresh','/auth/login','/auth/login-challenge'].includes(path)){
    let refreshed:boolean;
    try{refreshed=await refreshAccessToken();}finally{assertSession();}
    assertRetryAllowed();
    if(refreshed||getToken()!==token&&getToken())return performApi<T>(path,init,true,feedbackScope,isFeedbackCurrent,binary);
  }
  if (response.status === 401 && !['/auth/login','/auth/login-challenge','/auth/refresh','/auth/logout'].includes(path)) {
    clearToken();
    returnToLogin();
  }
  if (!response.ok) {
    const failureGeneration=sessionGeneration;
    const body = await response.json().catch(() => null);
    if(failureGeneration!==sessionGeneration)throw new SessionChangedError();
    const message=Array.isArray(body?.message)?body.message.join(' · '):body?.message;
    const explanation=String(message??(isGatewayFailure(response)?serverUnavailable:`İşlem tamamlanamadı (${response.status})`));
    if(changesData&&isFeedbackCurrent())notifyPanelError(explanation,response.status,feedbackScope);
    throw new ApiError(explanation,response.status);
  }
  let result:unknown;
  try{result=response.status===204?undefined:binary?await response.blob():await response.json();}catch(error){assertSession();throw error;}
  assertSession();return result as T;
}
