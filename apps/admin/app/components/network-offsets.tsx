'use client';
import {useEffect,useRef,useState} from 'react';
import {apiInView} from '../lib/api';
import s from './dealer-team.module.css';

type Item={id:string;code:string;order_number:string;product_name:string;amount:string;created_at:string;reason:string|null;decision:string|null;decision_note:string|null};
type Result={items:Item[];available?:string};
const money=(n:string|number)=>Number(n).toLocaleString('tr-TR',{style:'currency',currency:'TRY'});
export function NetworkOffsets({director=false}:{director?:boolean}){
 const path=director?'/admin/dealer-payouts/offsets':'/dealer-portal/offsets';
 const [data,set]=useState<Result>(),[error,warn]=useState(''),[busy,lock]=useState(false);
 const [chosen,select]=useState(''),[note,write]=useState('');
 const mounted=useRef(false);
 useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false}},[]);
 const pending=useRef(false);
 async function refresh(item?:Item,decision?:string){
   if(pending.current)return;
   if(item&&decision&&!confirm(item.order_number+' · '+money(item.amount)+' kesinti için '+(decision==='ACCEPTED'?'itiraz kabul edilerek tutar bakiyeye eklensin mi?':'itiraz reddedilsin mi?')))return;
   pending.current=true;lock(true);warn('');
   let saved=false;
   try{
    if(item)await apiInView(()=>mounted.current,path+'/'+item.id,{method:'POST',body:JSON.stringify({note:note.trim(),decision})});
    saved=!!item;
    if(!mounted.current)return;
    const next=await apiInView<Result>(()=>mounted.current,path);
    if(!mounted.current)return;
    set(next);select('');write('');
   }catch(e){
     if(!mounted.current)return;
     set(undefined);select('');
     warn(saved?'İşlem kaydedildi. Güncel bakiyeyi görmek için listeyi yenileyin.':
       (e instanceof Error?e.message:'İşlem doğrulanamadı.')+' Devam etmeden önce listeyi yenileyin.');
   }
   finally{pending.current=false;lock(false)}
 }
 return <details className={s.card} onToggle={e=>{if(e.currentTarget.open&&!data)void refresh()}}>
 <summary>Alt bayi primleri · Kesintiler ve itirazlar</summary>
 <p>İade sonrası eksi bakiye sonraki primlerden düşülür. İtiraz kabul edilirse ilgili tutar bakiyeye bir kez geri eklenir.</p>
 <button type="button" disabled={busy} onClick={()=>void refresh()}>Listeyi yenile</button>
 {busy&&<p role="status">Kontrol ediliyor…</p>}
 {error&&<p role="alert">{error}</p>}
 {data?.available&&<p>Net bakiye <b>{money(data.available)}</b></p>}
 {data&&!data.items.length&&<p>Kesinti kaydı yok.</p>}
 {data?.items.map(i=><article className={s.card} key={i.id}>
  <strong>{i.code} · {i.order_number} · {money(i.amount)}</strong>
  <small>{i.product_name} · {new Date(i.created_at).toLocaleString('tr-TR',{timeZone:'Europe/Istanbul'})}</small>
  {i.reason&&<p>İtiraz · {i.reason}</p>}
  {i.decision?<p>{i.decision==='ACCEPTED'?'Kabul edildi · Bakiye düzeltildi':'Reddedildi'} · {i.decision_note}</p>:
    director===Boolean(i.reason)?chosen===i.id?<div>
     <label>{director?'Karar gerekçesi':'İtiraz gerekçesi'}<textarea maxLength={500} value={note} disabled={busy} onChange={e=>write(e.target.value)}/></label>
     <button type="button" disabled={busy||note.trim().length<5} onClick={()=>void refresh(i,director?'ACCEPTED':undefined)}>{director?'Kabul et ve bakiyeye ekle':'İtirazı gönder'}</button>
     {director&&<button type="button" disabled={busy||note.trim().length<5} onClick={()=>void refresh(i,'REJECTED')}>Reddet</button>}
     <button type="button" disabled={busy} onClick={()=>select('')}>Vazgeç</button>
    </div>:<button type="button" disabled={busy} onClick={()=>{select(i.id);write('')}}>{director?'İtirazı incele':'İtiraz et'}</button>
    :<p>{i.reason?'Müdür incelemesinde':'İtiraz yok'}</p>}
 </article>)}
 </details>
}
