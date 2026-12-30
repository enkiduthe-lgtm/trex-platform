import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api, apiInView, ApiError, tokenKey } from './api';

const gatewayError=()=>new Response('Bad gateway',{status:502});
const json=(value:unknown,status=200)=>Response.json(value,{status});

test('retries panel reads once after a shared health check',async t=>{
  const reads=new Map<string,number>();
  let checks=0;
  t.mock.method(globalThis,'fetch',async (input:RequestInfo|URL)=>{
    const path=String(input);
    if(path==='/v1/health'){checks++;return json({status:'ok'});}
    const attempt=(reads.get(path)??0)+1;
    reads.set(path,attempt);
    return attempt===1?gatewayError():json({path});
  });
  await Promise.all(['/admin/orders','/dealer-portal/orders'].map(async path=>{
    assert.deepEqual(await api(path),{path:'/v1'+path});
  }));
  assert.equal(checks,1);
  assert.deepEqual([...reads.values()],[2,2]);
});

test('does not retry a write after a gateway error',async t=>{
  const request=t.mock.method(globalThis,'fetch',async ()=>gatewayError());
  await assert.rejects(api('/admin/orders',{method:'POST',body:'{}'}),(error:unknown)=>
    error instanceof ApiError&&error.status===502);
  assert.equal(request.mock.callCount(),1);
});

test('surfaces a server validation response without retrying the read',async t=>{
  const request=t.mock.method(globalThis,'fetch',async ()=>json({message:'Kayıt okunamadı'},500));
  await assert.rejects(api('/admin/orders'),{message:'Kayıt okunamadı'});
  assert.equal(request.mock.callCount(),1);
});

test('retains the active session if refresh is temporarily unavailable',async t=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'window');
  const session='header.'+Buffer.from(JSON.stringify({sub:'account'})).toString('base64url')+'.signature';
  const items=new Map([[tokenKey,session]]);
  let redirected=false;
  Object.defineProperty(globalThis,'window',{configurable:true,value:{
    localStorage:{getItem:(key:string)=>items.get(key)??null,removeItem:(key:string)=>items.delete(key)},
    location:{pathname:'/siparisler',search:'',replace:()=>{redirected=true;}},
  }});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'window',previous);else Reflect.deleteProperty(globalThis,'window');});
  const request=t.mock.method(globalThis,'fetch',async (input:RequestInfo|URL)=>
    String(input)==='/v1/auth/refresh'?gatewayError():json({message:'Oturum süresi doldu'},401));
  await assert.rejects(api('/admin/orders'),(error:unknown)=>error instanceof ApiError&&error.status===502);
  assert.equal(request.mock.callCount(),2);
  assert.equal(items.get(tokenKey),session);
  assert.equal(redirected,false);
});

test('does not replay a closed view action after session renewal',async t=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'window');
  const token='header.'+Buffer.from(JSON.stringify({sub:'account'})).toString('base64url');
  const items=new Map([[tokenKey,token+'.first']]);
  Object.defineProperty(globalThis,'window',{configurable:true,value:{
    localStorage:{getItem:(k:string)=>items.get(k),setItem:(k:string,v:string)=>items.set(k,v)},
    location:{pathname:'/siparisler',search:''}
  }});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'window',previous);else Reflect.deleteProperty(globalThis,'window')});
  let active=true;
  const req=t.mock.method(globalThis,'fetch',async (url:RequestInfo|URL)=>{
    if(String(url)==='/v1/auth/refresh'){active=false;return json({accessToken:token+'.second'})}
    return json({},401);
  });
  await assert.rejects(apiInView(()=>active,'/admin/orders/example/note',{method:'PATCH',body:'{}'}),{name:'AbortError'});
  assert.equal(req.mock.callCount(),2);
  assert.equal(items.get(tokenKey),token+'.second');
});
