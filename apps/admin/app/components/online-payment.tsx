'use client';
import {useState} from 'react';
import {api} from '../lib/api';
export function OnlinePayment({orderId,dealer=false}:{orderId:string;dealer?:boolean}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 async function open(){
   setBusy(true);setError('');
   try {
     const result=await api<{redirectUrl:string}>(`/${dealer?'dealer-portal':'admin'}/orders/${orderId}/online-payment`,{method:'POST'});
     window.location.assign(result.redirectUrl);
   } catch(e){setError(e instanceof Error?e.message:'PayTR açılamadı.');setBusy(false);}
 }
 return <div><button type="button" disabled={busy} onClick={open}>{busy?'PayTR açılıyor…':'Online Öde (PayTR)'}</button>{error&&<p role="alert">{error}</p>}</div>;
}
