'use client';

import { PanelSymbol } from "../components/panel-symbol";
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { AdminNav } from '../components/admin-nav';
import { api } from '../lib/api';
import { financeDateTime } from '../lib/finance-report';

import styles from './chat.module.css';

type Person={id:string;email:string;role:string;name?:string|null};
type Message={sender?:string;id:string;body:string;own:boolean;created_at:string};
type Conversation={id:string;messages:Message[]};

export default function StaffChatPage() {
  const [people,setPeople]=useState<Person[]>([]);
  const [peer,setPeer]=useState('team');
  const [conversation,setConversation]=useState<Conversation|null>(null);
  const [draft,setDraft]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const [syncError,setSyncError]=useState('');
  const [directoryError,setDirectoryError]=useState('');
  const [lastSync,setLastSync]=useState<string|null>(null);
  const feed=useRef<HTMLElement>(null);
  const followLatest=useRef(true);
  const latestMessage=conversation?.messages.at(-1)?.id;
  useEffect(()=>{
    if(followLatest.current&&feed.current)feed.current.scrollTop=feed.current.scrollHeight;
  },[peer,latestMessage]);
  const sending=useRef(false);
  const attempt=useRef<{id:string;peer:string;body:string}|null>(null);

  useEffect(()=>{
    const request=new AbortController();
    void api<Person[]>('/admin/staff-chat/people',{signal:request.signal}).then(setPeople).catch(reason=>{
      if(!request.signal.aborted)setDirectoryError(reason instanceof Error?reason.message:'Ekip listesi alınamadı.');
    });
    return ()=>request.abort();
  },[]);
  useEffect(()=>{
    if(!peer)return;
    const request=new AbortController();
    let inFlight=false;
    async function refresh(){
      if(request.signal.aborted||inFlight||document.visibilityState!=='visible')return;
      inFlight=true;
      try{
        const data=await api<Conversation>('/admin/staff-chat/'+peer,{signal:request.signal});
        if(!request.signal.aborted){
          setConversation(data);
          setSyncError('');
          setLastSync(new Date().toISOString());
        }
      }catch(reason){
        if(!request.signal.aborted)setSyncError(reason instanceof Error?reason.message:'Mesajlar alınamadı.');
      }finally{inFlight=false;}
    }
    void refresh();
    const resume=()=>void refresh();
    const timer=setInterval(resume,3000);
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('online',resume);
    return ()=>{
      request.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange',resume);
      window.removeEventListener('online',resume);
    };
  },[peer,revision]);

  async function send(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const body=draft.trim();
    if(!peer||!body||sending.current||conversation?.id!==peer)return;
    sending.current=true;
    setBusy(true);
    setError('');
    const message=attempt.current?.peer===peer&&attempt.current.body===body
      ? attempt.current : {id:crypto.randomUUID(),peer,body};
    attempt.current=message;
    try{
      await api('/admin/staff-chat/'+peer,{method:'POST',body:JSON.stringify({id:message.id,body})});
      followLatest.current=true;
      setDraft('');
      attempt.current=null;
      setRevision(value=>value+1);
    }catch(reason){
      setError(reason instanceof Error?reason.message:'Mesaj doğrulanamadı. Aynı mesajı güvenle yeniden deneyin.');
    }finally{sending.current=false;setBusy(false);}
  }

  function openConversation(next:string){
    if(next===peer||busy)return;
    followLatest.current=true;
    setPeer(next);
    setConversation(null);
    setLastSync(null);
    setDraft('');
    setError('');
    setSyncError('');
  }

  const recipient=people.find(person=>person.id===peer);
  const title=peer==='team'?'Tüm Ekip':recipient?.name?.trim()||recipient?.email||'Özel konuşma';
  return <main><AdminNav/><section className={"dealer-workspace "+styles.workspace}>
    <header className={styles.intro}>
      <h1><PanelSymbol name="chat"/>Ekip Yazışması</h1>
      <p>Müdür ve yöneticiler için ortak sohbet ve özel konuşmalar.</p>
    </header>
    <div className={styles.columns}>
      <aside className={styles.rooms} aria-label="Konuşmalar">
        <button type="button" className={styles.roomButton} aria-pressed={peer==='team'} disabled={busy} onClick={()=>openConversation('team')}>
          <strong>Tüm Ekip</strong>
          <span>Ortak sohbet odası</span>
        </button>
        <label>Özel konuşma
          <select value={peer==='team'?'':peer} disabled={busy||!people.length} onChange={event=>openConversation(event.target.value||'team')}>
            <option value="">Kişi seçin</option>
            {people.map(person=><option key={person.id} value={person.id}>{person.name?.trim() || person.email} · {person.role==='SUPER_ADMIN'?'Müdür':'Yönetici'}</option>)}
          </select>
        </label>
        {directoryError&&<small role="status">{directoryError}</small>}
      </aside>
      <section className={styles.chat} aria-labelledby="active-chat">
        <header className={styles.chatHeader}>
          <div><h2 id="active-chat">{title}</h2><p>{peer==='team'?'Tüm müdür ve yöneticiler bu odada yazışabilir.':'Bu konuşmayı yalnızca katılımcılar görebilir.'}</p></div>
          {lastSync&&<small>Son kontrol <time dateTime={lastSync}>{new Date(lastSync).toLocaleTimeString('tr-TR',{hour:'2-digit',minute:'2-digit',second:'2-digit'})}</time></small>}
        </header>
        {error&&<p className={styles.error} role="alert">{error}</p>}
        {syncError&&<div className={styles.error} role="status"><p>Mesajlar güncellenemedi. {syncError}</p><button type="button" className="secondary" onClick={()=>setRevision(value=>value+1)}>Yeniden dene</button></div>}
        {!syncError&&conversation?.id!==peer&&<p data-panel-box="empty" className={styles.empty} role="status">Konuşma yükleniyor…</p>}
        {conversation?.id===peer&&<>
          <section ref={feed} className={styles.feed} aria-label="Son 100 mesaj" role="log" onScroll={event=>{
            const panel=event.currentTarget;
            followLatest.current=panel.scrollHeight-panel.scrollTop-panel.clientHeight<48;
          }}>
            {conversation.messages.length===0&&<p data-panel-box="empty" className={styles.empty}>Bu konuşmada henüz mesaj yok.</p>}
            <ul>{conversation.messages.map(message=><li key={message.id} data-own={message.own}>
              <strong>{message.own?'Siz':message.sender??(recipient?.name?.trim()||recipient?.email||'Karşı taraf')}</strong> · <time dateTime={message.created_at}>{financeDateTime(message.created_at)}</time>
              <p>{message.body}</p>
            </li>)}</ul>
          </section>
          <form className={styles.compose} onSubmit={send}>
            <label>Mesaj<textarea rows={3} maxLength={2000} required value={draft} disabled={busy} onChange={event=>setDraft(event.target.value)}/></label>
            <button disabled={busy||!draft.trim()}>{busy?'Gönderiliyor…':'Mesajı Gönder'}</button>
          </form>
        </>}
      </section>
    </div>
  </section></main>;
}
