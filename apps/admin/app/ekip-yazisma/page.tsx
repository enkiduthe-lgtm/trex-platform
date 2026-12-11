'use client';

import { type FormEvent, useEffect, useRef, useState } from 'react';
import { AdminNav } from '../components/admin-nav';
import { api } from '../lib/api';
import { financeDateTime } from '../lib/finance-report';

type Person={id:string;email:string;role:string};
type Message={id:string;body:string;own:boolean;created_at:string};
type Conversation={id:string;messages:Message[]};

export default function StaffChatPage() {
  const [people,setPeople]=useState<Person[]>([]);
  const [peer,setPeer]=useState('');
  const [conversation,setConversation]=useState<Conversation|null>(null);
  const [draft,setDraft]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const sending=useRef(false);
  const attempt=useRef<{id:string;peer:string;body:string}|null>(null);

  useEffect(()=>{
    const request=new AbortController();
    void api<Person[]>('/admin/staff-chat/people',{signal:request.signal}).then(setPeople).catch(reason=>{
      if(!request.signal.aborted)setError(reason instanceof Error?reason.message:'Ekip listesi alınamadı.');
    });
    return ()=>request.abort();
  },[]);
  useEffect(()=>{
    if(!peer)return;
    const request=new AbortController();
    let inFlight=false;
    async function refresh(){
      if(inFlight||document.visibilityState!=='visible')return;
      inFlight=true;
      try{
        const data=await api<Conversation>('/admin/staff-chat/'+peer,{signal:request.signal});
        if(!request.signal.aborted)setConversation(data);
      }catch(reason){
        if(!request.signal.aborted)setError(reason instanceof Error?reason.message:'Mesajlar alınamadı.');
      }finally{inFlight=false;}
    }
    void refresh();
    const timer=setInterval(()=>void refresh(),5000);
    return ()=>{request.abort();clearInterval(timer);};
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
      setDraft('');
      attempt.current=null;
      setRevision(value=>value+1);
    }catch(reason){
      setError(reason instanceof Error?reason.message:'Mesaj doğrulanamadı. Aynı mesajı güvenle yeniden deneyin.');
    }finally{sending.current=false;setBusy(false);}
  }

  return <main><AdminNav/><section className="dealer-workspace">
    <h1>Ekip Yazışması</h1>
    <p>Mesajları yalnızca görüşmenin iki katılımcısı görebilir.</p>
    <section className="form-card">
      <label>Alıcı<select value={peer} disabled={busy} onChange={event=>{setPeer(event.target.value);setConversation(null);setDraft('');setError('');}}>
        <option value="">Hesap seçin</option>
        {people.map(person=><option key={person.id} value={person.id}>{person.email} · {person.role==='SUPER_ADMIN'?'Müdür':'Yönetici'}</option>)}
      </select></label>
      {error&&<p role="alert">{error}</p>}
      {peer&&conversation?.id!==peer&&<p role="status">Konuşma yükleniyor…</p>}
      {conversation?.id===peer&&<>
        <section aria-label="Son 100 mesaj" role="log">
          {conversation.messages.length===0&&<p>Bu konuşmada henüz mesaj yok.</p>}
          <ul>{conversation.messages.map(message=><li key={message.id}>
            <strong>{message.own?'Siz':'Karşı taraf'}</strong> · <time dateTime={message.created_at}>{financeDateTime(message.created_at)}</time>
            <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{message.body}</p>
          </li>)}</ul>
        </section>
        <form onSubmit={send}>
          <label>Mesaj<textarea maxLength={2000} required value={draft} disabled={busy} onChange={event=>setDraft(event.target.value)}/></label>
          <button disabled={busy||!draft.trim()}>{busy?'Gönderiliyor…':'Mesajı Gönder'}</button>
        </form>
      </>}
    </section>
  </section></main>;
}
