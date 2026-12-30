'use client';
import { PanelSymbol } from "./panel-symbol";
import {useCallback,useEffect,useRef,useState} from 'react';
import {apiFile,apiInView} from '../lib/api';
import {ProfileAvatar} from './profile-avatar';
import s from './dealer-chat.module.css';

type Room={key:string;name:string;write:boolean;unread:number};
type Inbox={me:string;rooms:Room[];people:{id:string;name:string}[]};
type Line={id:string;cursor:string;body:string;sender:string;sender_role:string;name:string;avatar:number;photo:boolean;created_at:string;mime:string|null;sent:number;seen:number;unread:boolean};
type Snapshot<T>={version:string;value?:T};
const base='/dealer-portal/chat';
const errorText=(e:unknown)=>e instanceof Error?e.message:'Bağlantıyı kontrol edin.';
const kind=(k:string)=>k==='company'?'Duyuru':k.startsWith('staff-')?'Özel':k.startsWith('dm-')?'Özel':k.startsWith('group-')?'Grup':k.startsWith('news-')?'Duyuru':'Ekip';

export function useDealerInbox(enabled:boolean,active:boolean){
 const [data,set]=useState<Inbox>(),[error,warn]=useState(''),[sound,show]=useState(false);
 const audio=useRef<AudioContext|null>(null),last=useRef<Record<string,number>>({});
 const version=useRef(0),known=useRef('');
 const currentInbox=useRef<Inbox|undefined>(undefined);
 const refresh=useCallback(async()=>{
   if(!enabled||document.hidden)return;
   const n=++version.current,current=()=>n===version.current;
   try{
    const response=await apiInView<Snapshot<Inbox>>(current,base+'?known='+known.current);
    if(!current())return;
    known.current=response.version;
    const next=response.value??currentInbox.current;
    if(!next)return;
    currentInbox.current=next;
    set(next);warn('');
    const ping=next.rooms.some(r=>r.unread>(last.current[r.key]??0));
    const initialized=Object.keys(last.current).length>0;
    last.current=Object.fromEntries(next.rooms.map(r=>[r.key,r.unread]));
    const ctx=audio.current;
    if(ping&&initialized&&ctx?.state==='running'){
      const tone=ctx.createOscillator(),gain=ctx.createGain();
      tone.frequency.value=740;gain.gain.value=.04;
      gain.gain.exponentialRampToValueAtTime(.001,ctx.currentTime+.17);
      tone.connect(gain).connect(ctx.destination);tone.start();tone.stop(ctx.currentTime+.18);
    }
   }catch(e){if(current()){set(undefined);known.current='';currentInbox.current=undefined;warn(errorText(e))}}
 },[enabled]);
 useEffect(()=>{
   if(!enabled){set(undefined);known.current='';currentInbox.current=undefined;last.current={};return}
   void refresh();
   const timer=setInterval(refresh,active?12000:60000);
   document.addEventListener('visibilitychange',refresh);
   return ()=>{version.current++;clearInterval(timer);document.removeEventListener('visibilitychange',refresh)};
 },[refresh,active,enabled]);
 useEffect(()=>()=>{void audio.current?.close()},[]);
 async function toggle(){
   if(audio.current){void audio.current.close();audio.current=null;show(false);return}
   try{audio.current=new AudioContext();await audio.current.resume();show(true)}
   catch{warn('Bu tarayıcı sesli bildirimi açamadı.')}
 }
 return {data,error,sound,toggle,refresh,count:data?.rooms.reduce((n,r)=>n+r.unread,0)??0};
}
export type ChatState=ReturnType<typeof useDealerInbox>;

export function DealerChat({chat}:{chat:ChatState}){
 const [selected,choose]=useState(''),[search,find]=useState(''),[name,title]=useState(''),[ids,select]=useState<string[]>([]);
 const [error,warn]=useState(''),[busy,lock]=useState(false);
 const mounted=useRef(false),intent=useRef('');
 useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false}},[]);
 const data=chat.data,room=data?.rooms.find(r=>r.key===selected);
 async function create(){
   if(busy||!name.trim()||!ids.length)return;
   lock(true);warn('');
   try{
     intent.current||=crypto.randomUUID();
     const group=await apiInView<{key:string}>(()=>mounted.current,base+'/groups',{method:'POST',body:JSON.stringify({id:intent.current,name,members:ids})});
     intent.current='';title('');select([]);await chat.refresh();choose(group.key);
   }catch(e){warn(errorText(e))}finally{lock(false)}
 }
 return <section className={s.chat} aria-label="Bayi mesajları">
   <div className={s.bar}><h3><PanelSymbol name="chat"/>Mesajlar · {chat.count} okunmamış</h3>
   <button type="button" aria-pressed={chat.sound} onClick={chat.toggle}>Ses {chat.sound?'açık':'kapalı'}</button>
   <button type="button" onClick={chat.refresh}>Yenile</button></div>
   {(chat.error||error)&&<p role="alert">{chat.error||error}</p>}
   {data&&<div className={s.layout}>
   <aside>
     <label>Sohbet ara<input type="search" value={search} onChange={e=>find(e.target.value)}/></label>
     {data.people.length>0&&<details key={selected}><summary>Yeni grup oluştur</summary>
       <label>Grup adı<input maxLength={60} disabled={busy} value={name} onChange={e=>{intent.current='';title(e.target.value)}}/></label>
       {!data.people.length&&<p>Ekibinizde aktif üye yok.</p>}
       {data.people.map(p=><label key={p.id}><input type="checkbox" checked={ids.includes(p.id)} disabled={busy||(!ids.includes(p.id)&&ids.length>=50)} onChange={e=>{intent.current='';select(e.target.checked?[...ids,p.id]:ids.filter(id=>id!==p.id))}}/>{p.name}</label>)}
       <button type="button" onClick={create} disabled={busy||!ids.length||!name.trim()}>Grubu aç ({ids.length})</button>
     </details>}
     <div className={s.list}>{data.rooms.filter(r=>(kind(r.key)+' '+r.name).toLocaleLowerCase('tr-TR').includes(search.trim().toLocaleLowerCase('tr-TR'))).map(r=>
       <button key={r.key} type="button" disabled={busy} aria-pressed={selected===r.key} onClick={()=>{choose(r.key);warn('')}}>
        <small>{kind(r.key)}</small>{r.name}{r.unread>0&&<b>{r.unread}</b>}</button>)}</div>
   </aside>
   {room?<Thread key={room.key} room={room} me={data.me} refresh={chat.refresh}/>:
    <section><h3>Bir sohbet seçin</h3><p>Özel mesajlar yalnızca iki hesap arasında kalır. Ekip odasına yazdıklarınızı o bayinin tüm aktif alt bayileri görebilir.</p><p>Dekontları yalnızca ilgili kişiyle özel sohbetten paylaşın.</p></section>}
   </div>}
 </section>
}

function Portrait({line,path}:{line:Line;path:string}){
 const [url,set]=useState('');
 useEffect(()=>{
   if(!line.photo)return;
   const controller=new AbortController();
   let src='';
   void apiFile(path+'/'+line.id+'/photo',controller.signal).then(blob=>{
     if(!controller.signal.aborted){src=URL.createObjectURL(blob);set(src)}
   }).catch(()=>{});
   return ()=>{controller.abort();if(src)URL.revokeObjectURL(src)};
 },[line.photo,path,line.id]);
 return url&&line.photo?<img alt="" width={34} height={34} src={url}/>:<ProfileAvatar index={line.avatar} size={34}/>;
}

function Thread({room,me,refresh}:{room:Room;me:string;refresh:()=>Promise<void>}){
 const path=base+'/'+room.key;
 const [lines,set]=useState<Line[]>([]),[error,warn]=useState(''),[text,write]=useState('');
 const [file,attach]=useState<File>(),[busy,lock]=useState(false),[older,more]=useState(false);
 const live=useRef(false),sending=useRef(false),intent=useRef(''),serial=useRef(0);
 const box=useRef<HTMLDivElement>(null),input=useRef<HTMLInputElement>(null);
 const known=useRef('');
 const [offline,disconnected]=useState(false);
 const load=useCallback(async(before='',force=false)=>{
   if(!live.current||document.hidden)return;
   const n=++serial.current,here=()=>live.current&&serial.current===n;
   try{
     const response=await apiInView<Snapshot<Line[]>>(here,path+(before?'?before='+before:'?known='+known.current));
     if(!here())return;
     if(!before)known.current=response.version;
     const rows=response.value;
     if(!rows)return;
     const el=box.current;
     const bottom=force||!el||el.scrollHeight-el.clientHeight-el.scrollTop<60;
     const height=el?.scrollHeight??0;
     disconnected(false);
     if(before||!el?.querySelector("article"))more(rows.length===50);
     set(old=>{
       const all=new Map(old.map(r=>[r.id,r]));
       rows.forEach(r=>all.set(r.id,r));
       return [...all.values()].sort((a,b)=>a.cursor.length-b.cursor.length||a.cursor.localeCompare(b.cursor));
     });
     requestAnimationFrame(()=>{
       if(!here()||!box.current)return;
       if(before)box.current.scrollTop+=box.current.scrollHeight-height;
       else if(bottom)box.current.scrollTop=box.current.scrollHeight;
     });
   }catch{if(here()){known.current="";disconnected(true);set([])}}
 },[path]);
 useEffect(()=>{
   live.current=true;void load();
   const timer=setInterval(()=>void load(),8000);
   const wake=()=>{known.current='';void load()};
   document.addEventListener('visibilitychange',wake);window.addEventListener('focus',wake);
   return ()=>{live.current=false;serial.current++;clearInterval(timer);document.removeEventListener('visibilitychange',wake);window.removeEventListener('focus',wake)};
 },[load]);
 useEffect(()=>{
   if(!box.current||!lines.some(m=>m.unread))return;
   const visible=new Set<string>();
   let timer:ReturnType<typeof setTimeout>;
   const observer=new IntersectionObserver(entries=>{
     for(const e of entries){const id=(e.target as HTMLElement).dataset.message!;
       if(e.isIntersecting&&e.intersectionRatio>=0.05)visible.add(id);else visible.delete(id)}
     clearTimeout(timer);
     timer=setTimeout(async()=>{
       if(!live.current||document.hidden||!document.hasFocus()||!visible.size)return;
       const ids=[...visible].slice(0,50);
       try{
         await apiInView(()=>live.current,path+'/seen',{method:'POST',body:JSON.stringify({ids})});
         if(live.current){set(old=>old.map(m=>ids.includes(m.id)?{...m,unread:false}:m));void refresh()}
       }catch{/* next visible refresh retries */}
     },500);
   },{threshold:0.05});
   box.current.querySelectorAll('[data-message]').forEach(el=>observer.observe(el));
   return ()=>{clearTimeout(timer);observer.disconnect()};
 },[lines,path,refresh]);
 async function send(){
   if(sending.current||!room.write||(!text.trim()&&!file))return;
   if(room.key==='company'&&!confirm('Bu duyuru ve varsa eki tüm aktif bayilere gönderilsin mi?'))return;
   if(file&&room.key!=='company'&&kind(room.key)!=='Özel'&&!confirm('Bu dosyayı sohbetin tüm üyeleri görebilecek. Gönderilsin mi?'))return;
   sending.current=true;lock(true);warn('');
   try{
     const body=new FormData();
     intent.current||=crypto.randomUUID();
     body.append('id',intent.current);body.append('text',text.trim());
     if(file)body.append('file',file);
     await apiInView(()=>live.current,path+'/send',{method:'POST',body});
     if(!live.current)return;
     intent.current='';write('');attach(undefined);if(input.current)input.current.value='';
     await load('',true);void refresh();
   }catch(e){warn(errorText(e))}finally{sending.current=false;lock(false)}
 }
 async function download(m:Line){
   try{
     const blob=await apiFile(path+'/'+m.id+'/file');
     if(!live.current)return;
     const a=document.createElement('a');a.href=URL.createObjectURL(blob);
     a.download='TREX-'+m.id+'.'+(m.mime==='application/pdf'?'pdf':m.mime==='image/png'?'png':'jpg');
     a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
   }catch(e){warn(errorText(e))}
 }
 return <section className={s.thread}>
   <header><small>{kind(room.key)}</small><h3>{room.name}</h3></header>
   {offline&&<p role="alert">Sohbet güncellenemedi. Erişim ve bağlantı yeniden kontrol ediliyor.</p>}
   {older&&lines.length>0&&<button type="button" onClick={()=>void load(lines[0].cursor)}>Önceki mesajlar</button>}
   <div className={s.feed} ref={box} role="log" aria-label={room.name}>
    {!offline&&!lines.length&&<p>Burada henüz mesaj görünmüyor.</p>}
    {lines.map(m=><article key={m.id} data-message={m.unread?m.id:undefined} className={m.sender===me?s.mine:undefined}>
     <header><Portrait line={m} path={path}/><strong>{m.name}</strong><small>{m.sender_role==='SUPER_ADMIN'?'Müdür':m.sender_role==='ADMIN'?'Yönetici':'Bayi'}</small></header>
     {m.body&&<p>{m.body}</p>}
     {m.mime&&<button type="button" onClick={()=>void download(m)}>{m.mime==='application/pdf'?'PDF':'Görsel'} indir</button>}
     <small>{new Date(m.created_at).toLocaleString('tr-TR',{dateStyle:'short',timeStyle:'short'})}
     {m.sender===me&&(' · '+(m.seen?m.seen+'/'+m.sent+' okudu':'Gönderildi'))}</small>
    </article>)}
   </div>
   {error&&<p role="alert">{error}</p>}
   {room.write?<div className={s.compose}>
    <label>Mesaj<textarea disabled={busy} maxLength={2000} rows={2} placeholder="Mesajınızı yazın…" value={text} onChange={e=>{intent.current='';write(e.target.value)}}/></label>
    <label>Fotoğraf veya PDF · En fazla 3 MB<input ref={input} type="file" accept="image/png,image/jpeg,application/pdf" disabled={busy} onChange={e=>{
       const f=e.target.files?.[0];intent.current='';warn('');
       if(f&&f.size>3145728){warn('En fazla 3 MB dosya seçin.');e.target.value='';attach(undefined)}else attach(f)
    }}/></label>
    <button type="button" disabled={busy||offline||(!text.trim()&&!file)} onClick={send}>{busy?'Gönderiliyor…':kind(room.key)==='Duyuru'?'Duyuru gönder':'Gönder'}</button>
   </div>:<small>Bu alan yalnızca duyurular içindir.</small>}
 </section>
}
