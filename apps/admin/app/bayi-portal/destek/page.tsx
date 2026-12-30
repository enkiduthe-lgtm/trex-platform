'use client';

import { PanelSymbol } from "../../components/panel-symbol";
import Link from 'next/link';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { financeDateTime } from '../../lib/finance-report';

import styles from '../../ekip-yazisma/chat.module.css';

type Ticket={id:string;ticket_number:string;subject:string;status:string;updated_at:string};
type Detail=Ticket&{messages:{id:string;body:string;staff:boolean;created_at:string}[]};
const statuses:Record<string,string>={OPEN:'Açık',IN_PROGRESS:'İnceleniyor',WAITING_CUSTOMER:'Yanıt bekliyor',RESOLVED:'Çözüldü',CLOSED:'Kapalı'};
const path='/dealer/support-tickets';

export default function DealerSupportPage(){
  const [rows,setRows]=useState<Ticket[]>([]);
  const [selected,setSelected]=useState('');
  const [detail,setDetail]=useState<Detail|null>(null);
  const [subject,setSubject]=useState('');
  const [message,setMessage]=useState('');
  const [reply,setReply]=useState('');
  const replyAttempt=useRef<{id:string;body:string;key:string}|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [revision,setRevision]=useState(0);
  const attempt=useRef<{key:string;payload:string}|null>(null);
  const lock=useRef(false);

  useEffect(()=>{
    const controller=new AbortController();
    void api<Ticket[]>(path,{signal:controller.signal}).then(rows=>{if(!controller.signal.aborted)setRows(rows);}).catch(reason=>{
      if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'Talepler alınamadı.');
    });
    return ()=>controller.abort();
  },[revision]);

  useEffect(()=>{
    if(!selected)return;
    const controller=new AbortController();
    void api<Detail>(path+'/'+selected,{signal:controller.signal}).then(data=>{if(!controller.signal.aborted)setDetail(data);}).catch(reason=>{
      if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'Talep açılamadı.');
    });
    return ()=>controller.abort();
  },[selected,revision]);

  async function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(lock.current)return;
    const payload=JSON.stringify({subject:subject.trim(),message:message.trim()});
    if(subject.trim().length<3||message.trim().length<2){setError('Konu ve açıklamayı doldurun.');return;}
    const key=attempt.current?.payload===payload?attempt.current.key:crypto.randomUUID();
    attempt.current={key,payload};
    lock.current=true;
    setBusy(true);
    setError('');
    try{
      const result=await api<{id:string}>(path,{method:'POST',headers:{'Idempotency-Key':key},body:payload});
      attempt.current=null;
      setSubject('');
      setMessage('');
      setReply('');
      setDetail(null);
      setSelected(result.id);
      setRevision(value=>value+1);
    }catch(reason){setError(reason instanceof Error?reason.message:'Talep kaydedilemedi.');}
    finally{lock.current=false;setBusy(false);}
  }

  async function sendReply(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const body=reply.trim();
    if(lock.current||body.length<2||detail?.id!==selected||['CLOSED','RESOLVED'].includes(detail.status))return;
    const previous=replyAttempt.current;
    const key=previous?.id===selected&&previous.body===body?previous.key:crypto.randomUUID();
    replyAttempt.current={id:selected,body,key};
    lock.current=true;
    setBusy(true);
    setError('');
    try {
      await api(path+'/'+selected+'/messages',{method:'POST',headers:{'Idempotency-Key':key},body:JSON.stringify({body})});
      replyAttempt.current=null;
      setReply('');
      setRevision(value=>value+1);
    } catch(reason) {
      setError(reason instanceof Error?reason.message:'Yanıt kaydedilemedi.');
    } finally {
      lock.current=false;
      setBusy(false);
    }
  }

  return <main><section className={"dealer-workspace "+styles.workspace}>
    <nav data-panel-box="tabs" className="finance-nav"><Link href="/bayi-portal"><PanelSymbol name="users"/>Bayi Paneli</Link></nav>
    <header className={styles.intro}><h1><PanelSymbol name="chat"/>Destek Taleplerim</h1></header>
    {error&&<p className={styles.error} role="alert">{error}</p>}
    <div className={styles.columns}>
      <aside className={styles.rooms} aria-label="Bayi talepleri">
        <strong>Bayi Talepleri</strong>
        <button type="button" className="secondary" disabled={busy} onClick={()=>setRevision(value=>value+1)}>Talepleri Yenile</button>
        {!rows.length&&<p>Gösterilecek talep yok.</p>}
        {rows.map(row=><button type="button" className={styles.roomButton} key={row.id} disabled={busy} aria-pressed={selected===row.id} onClick={()=>{if(selected!==row.id)setReply('');setSelected(row.id);setError('');}}><strong>{row.ticket_number} · {row.subject}</strong><span>{statuses[row.status]??row.status}</span></button>)}
      </aside>
      <div className={styles.supportStack}>
        {detail?.id===selected&&<section className={styles.chat}>
          <header className={styles.chatHeader}><div><h2>{detail.subject}</h2><p>{detail.ticket_number} · {statuses[detail.status]??detail.status}</p></div></header>
          <div className={styles.feed} role="log" aria-label="Destek mesajları"><ul>
            {detail.messages.map(row=><li key={row.id} data-own={!row.staff}><strong>{row.staff?'Destek Ekibi':'Bayi'}</strong> · <time dateTime={row.created_at}>{financeDateTime(row.created_at)}</time><p>{row.body}</p></li>)}
          </ul></div>
          {!['CLOSED','RESOLVED'].includes(detail.status)&&<form className={styles.compose} onSubmit={sendReply}>
            <label>Yanıtınız<textarea required minLength={2} maxLength={5000} disabled={busy} value={reply} onChange={event=>setReply(event.target.value)}/></label>
            <button disabled={busy||reply.trim().length<2}>{busy?'Gönderiliyor…':'Yanıtı Gönder'}</button>
          </form>}
        </section>}
        <form className={styles.chat+' '+styles.compose} onSubmit={create}>
          <h2><PanelSymbol name="chat"/>Yeni Destek Talebi</h2>
          <label>Konu<input required minLength={3} maxLength={200} disabled={busy} value={subject} onChange={event=>setSubject(event.target.value)}/></label>
          <label>Açıklama<textarea required minLength={2} maxLength={5000} disabled={busy} value={message} onChange={event=>setMessage(event.target.value)}/></label>
          <button disabled={busy}>{busy?'Kaydediliyor…':'Talebi Gönder'}</button>
        </form>
      </div>
    </div>
  </section></main>;
}
