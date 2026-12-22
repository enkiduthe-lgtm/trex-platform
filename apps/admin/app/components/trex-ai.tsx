'use client';
import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { apiInView, getTokenSubject, tokenKey } from '../lib/api';
import { answer, topics, type Access, type Answer } from '../lib/trex-ai';
import css from './trex-ai.module.css';

export function TrexAI({busy}:{busy:boolean}){
 const path=usePathname();
 const [open,setOpen]=useState(false);
 const launcher=useRef<HTMLButtonElement>(null);
 useEffect(()=>setOpen(false),[busy,path]);
 if(!path||['/','/giris','/sifre-sifirla','/bayi','/bayi-basvuru'].includes(path)||busy)return null;
 return <>
  <button type="button" ref={launcher} className={css.launch} aria-expanded={open} onClick={()=>setOpen(!open)}>✦ TREX AI</button>
  {open&&<Assistant key={path} close={()=>{setOpen(false);launcher.current?.focus()}}/>}
 </>;
}

function Assistant({close}:{close:()=>void}){
 const [access,setAccess]=useState<Access>();
 const [input,setInput]=useState('');
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState('');
 const [entry,setEntry]=useState<{q:string;reply:Answer}>();
 const mounted=useRef(false),subject=useRef(getTokenSubject()),lock=useRef(false);
 const body=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(body.current)body.current.scrollTop=0},[entry,error]);
 const field=useRef<HTMLInputElement>(null);
 const current=()=>mounted.current&&!!subject.current&&getTokenSubject()===subject.current;
 const read=<T,>(path:string)=>apiInView<T>(current,path,{method:'GET',cache:'no-store'});
 async function permissions():Promise<Access>{
  if(!current())throw Error();
  const {user}=await read<{user:{role:string}}>('/auth/me');
  if(user.role==='SUPER_ADMIN'||user.role==='DEALER')return {role:user.role};
  if(user.role!=='ADMIN')throw Error();
  const profile=await read<{configured:boolean;grants:string[]|null}>('/admin/access/me');
  if(profile.configured===true)return {role:'ADMIN',grants:profile.grants??[]};
  if(profile.configured!==false)throw Error();
  return {role:'ADMIN',menu:await read<Record<string,boolean>>('/admin/settings/manager-menu')};
 }
 useEffect(()=>{
  mounted.current=true;
  let active=true;
  void permissions().then(a=>{if(active&&current())setAccess(a)}).catch(()=>{if(active)setError('Yetkiniz doğrulanamadı. Panel oturumunuzu kontrol edin.')}).finally(()=>{if(active)setLoading(false)});
  const reset=(e:StorageEvent)=>{if(!e.key||e.key===tokenKey)close()};
  const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')close()};
  window.addEventListener('storage',reset);window.addEventListener('keydown',escape);
  return ()=>{active=false;mounted.current=false;window.removeEventListener('storage',reset);window.removeEventListener('keydown',escape)};
 },[]);
 useEffect(()=>{if(access)field.current?.focus()},[access]);
 async function ask(value:string){
  const q=value.trim();if(!q||!access||lock.current)return;
  lock.current=true;setLoading(true);setEntry(undefined);setError('');
  try{
   const fresh=await permissions();
   if(!current())return;
   setAccess(fresh);
   const reply=await answer(q,fresh,read);
   if(current()){setEntry({q,reply});setInput('')}
  }catch{if(mounted.current)setError('Bilgi alınamadı. Yetkinizi ve bağlantınızı kontrol edin.')}
  finally{lock.current=false;if(mounted.current)setLoading(false)}
 }
 return <section className={css.card} role="dialog" aria-label="TREX AI">
  <header><strong>✦ TREX AI</strong><span>{access?{DEALER:'Bayi',ADMIN:'Yönetici',SUPER_ADMIN:'Müdür'}[access.role]:'Panel'} · Salt okunur</span><button type="button" aria-label="Asistanı kapat" onClick={close}>×</button></header>
  <div ref={body} className={css.body} aria-live="polite">
   {loading&&<p>Kontrol ediyorum…</p>}
   {error&&<p role="alert">{error}</p>}
   {access&&!entry&&!loading&&!error&&<><strong>Nasıl yardımcı olabilirim?</strong><p>Bir konu seçin veya sorunuzu yazın. Bu asistan kayıtları değiştiremez.</p></>}
   {entry&&<><div className={css.question}>{entry.q}</div><p>{entry.reply.text}</p>
    {access?.role==='SUPER_ADMIN'&&entry.reply.period&&<div className={css.periods} role="group" aria-label="Nakit özeti dönemi">
     {([['day','Bugün'],['week','Bu hafta'],['month','Bu ay']] as const).map(([key,label])=>
      <button type="button" key={key} aria-pressed={entry.reply.period===key}
       onClick={()=>void ask(label+' nakit özeti')}>{label}</button>)}
    </div>}
    {entry.reply.rows?.map(([label,value],i)=><div className={css.row} key={i}><span>{label}</span><b>{value}</b></div>)}
    {entry.reply.href&&<a href={entry.reply.href} onClick={close}>İlgili ekranı aç →</a>}
   </>}
   {access&&!loading&&<div className={css.topics}>{topics(access).map(t=><button key={t.title} type="button" onClick={()=>void ask(t.title)}>{t.title}</button>)}</div>}
  </div>
  {access&&<form onSubmit={e=>{e.preventDefault();void ask(input)}}><input aria-label="TREX AI sorusu" maxLength={240} placeholder="Sorunuzu yazın…" value={input} ref={field} onChange={e=>setInput(e.target.value)}/><button disabled={loading||!input.trim()}>Sor</button></form>}
 </section>;
}
