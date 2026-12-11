'use client';

import Link from 'next/link';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { financeDateTime } from '../../lib/finance-report';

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
      setDetail(null);
      setSelected(result.id);
      setRevision(value=>value+1);
    }catch(reason){setError(reason instanceof Error?reason.message:'Talep kaydedilemedi.');}
    finally{lock.current=false;setBusy(false);}
  }

  return <main><section className="dealer-workspace">
    <nav className="finance-nav"><Link href="/bayi-portal">Bayi Paneli</Link></nav>
    <h1>Destek Taleplerim</h1>
    {error&&<p role="alert">{error}</p>}
    <form className="form-card" onSubmit={create}>
      <h2>Yeni Destek Talebi</h2>
      <label>Konu<input required minLength={3} maxLength={200} disabled={busy} value={subject} onChange={event=>setSubject(event.target.value)}/></label>
      <label>Açıklama<textarea required minLength={2} maxLength={5000} disabled={busy} value={message} onChange={event=>setMessage(event.target.value)}/></label>
      <button disabled={busy}>{busy?'Kaydediliyor…':'Talebi Gönder'}</button>
    </form>
    <section className="table-card">
      <h2>Bayi Talepleri</h2>
      <button type="button" className="secondary" onClick={()=>setRevision(value=>value+1)}>Talepleri Yenile</button>
      {!rows.length&&<p>Gösterilecek talep yok.</p>}
      <ul>{rows.map(row=><li key={row.id}><button type="button" className="secondary" aria-pressed={selected===row.id} onClick={()=>{setSelected(row.id);setError('');}}>{row.ticket_number} · {row.subject} · {statuses[row.status]??row.status}</button></li>)}</ul>
    </section>
    {detail?.id===selected&&<section className="form-card">
      <h2>{detail.subject}</h2><p>{detail.ticket_number} · {statuses[detail.status]??detail.status}</p>
      {detail.messages.map(row=><article key={row.id}><strong>{row.staff?'Destek Ekibi':'Bayi'}</strong> · {financeDateTime(row.created_at)}<p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{row.body}</p></article>)}
    </section>}
  </section></main>;
}
