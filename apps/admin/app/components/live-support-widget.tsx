'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { TrexAI } from './trex-ai';
import { usePathname, useSearchParams } from 'next/navigation';
import styles from './live-support-widget.module.css';

import {ProfileAvatar} from "./profile-avatar";
type Message={staff_name?:string;staff_avatar?:number;id:string;body:string;created_at:string;sender:'CUSTOMER'|'STAFF'};
type Conversation={id:string;ticket_number:string;status:string;subject:string;messages:Message[]};
type CreateBody={contactName:string;contactEmail?:string;contactPhone?:string;subject:string;message:string;conversationToken:string;website:string};
type PendingCreate={key:string;body:CreateBody;createdAt:number};
type PendingMessage={key:string;body:string;createdAt:number};
type StoredSession={token:string;id?:string;ticketNumber?:string;subject?:string;pendingCreate?:PendingCreate;pendingMessage?:PendingMessage;pendingExpired?:boolean};
const storageKey='trex_live_support_session_v1';
const maxPendingAge=24*60*60*1000;
const statusLabels:Record<string,string>={OPEN:'Yeni talep',IN_PROGRESS:'Destek ekibi inceliyor',WAITING_CUSTOMER:'Sizden yanıt bekliyor',RESOLVED:'Çözüldü',CLOSED:'Kapandı'};
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function token(){const bytes=crypto.getRandomValues(new Uint8Array(32));return [...bytes].map(value=>value.toString(16).padStart(2,'0')).join('');}
function store(value:StoredSession){try{sessionStorage.setItem(storageKey,JSON.stringify(value));return true;}catch{return false;}}
function validateConversation(value:unknown):Conversation|null{
 if(!value||typeof value!=='object')return null;const row=value as Partial<Conversation>;
 if(typeof row.id!=='string'||!uuidPattern.test(row.id)||typeof row.ticket_number!=='string'||typeof row.status!=='string'||typeof row.subject!=='string'||!Array.isArray(row.messages))return null;
 if(!row.messages.every(message=>message&&typeof message.id==='string'&&typeof message.body==='string'&&typeof message.created_at==='string'&&(message.sender==='CUSTOMER'||message.sender==='STAFF')))return null;
 return row as Conversation;
}
async function readError(response:Response){try{const value=await response.json();return typeof value?.message==='string'?value.message:'İşlem tamamlanamadı. Tekrar deneyin.';}catch{return 'İşlem tamamlanamadı. Tekrar deneyin.';}}

export function LiveSupportWidget(){
 const pathname=usePathname();
 const params=useSearchParams();
 const isDealerEntry=(pathname==='/giris'||pathname==='/sifre-sifirla')&&params.get('rol')==='bayi';
 return isDealerEntry||pathname?.startsWith("/magaza/")?null:<SupportDock />;
}

function SupportDock(){
 const [open,setOpen]=useState(false),[saved,setSaved]=useState<StoredSession|null>(null),[conversation,setConversation]=useState<Conversation|null>(null);
 const [form,setForm]=useState({contactName:'',contactEmail:'',contactPhone:'',subject:'',message:''});
 const [reply,setReply]=useState(''),[busy,setBusy]=useState(false),[recovering,setRecovering]=useState(false),[recoveryNotFound,setRecoveryNotFound]=useState(false),[conversationNotFound,setConversationNotFound]=useState(false),[message,setMessage]=useState('');
 const messagesRef=useRef<HTMLDivElement>(null),createLock=useRef(false),messageLock=useRef(false);
 useEffect(()=>{
  try{
   const raw=sessionStorage.getItem(storageKey);if(!raw)return;
   const parsed=JSON.parse(raw) as StoredSession;
   if(typeof parsed.token!=='string'||!/^[0-9a-f]{64}$/i.test(parsed.token))return;
   const next={...parsed};
   if(next.pendingCreate&&Date.now()-next.pendingCreate.createdAt>maxPendingAge){delete next.pendingCreate;next.pendingExpired=true;}
   setSaved(next);if(next.pendingCreate)setForm({contactName:next.pendingCreate.body.contactName,contactEmail:next.pendingCreate.body.contactEmail??'',contactPhone:next.pendingCreate.body.contactPhone??'',subject:next.pendingCreate.body.subject,message:next.pendingCreate.body.message});
   if(next.pendingExpired)store(next);
  }catch{/* Bu tarayıcıda önceki destek oturumu yok. */}
 },[]);
 useEffect(()=>{
  if(!open)return;
  const closeOnEscape=(event:KeyboardEvent)=>{if(event.key==='Escape')setOpen(false);};
  window.addEventListener('keydown',closeOnEscape);
  return()=>window.removeEventListener('keydown',closeOnEscape);
 },[open]);
 async function loadConversation(session:StoredSession){
  const path=session.id?`/api/live-support/conversations/${session.id}`:'/api/live-support/conversations/recover';
  const response=await fetch(path,{headers:{'X-Support-Token':session.token},cache:'no-store'});
  if(response.status===404){if(session.id)setConversationNotFound(true);else setRecoveryNotFound(true);return null;}
  if(!response.ok)throw new Error(await readError(response));
  const value=validateConversation(await response.json());if(!value)throw new Error('Destek konuşması doğrulanamadı.');
  const next={...session,id:value.id,ticketNumber:value.ticket_number,subject:value.subject};delete next.pendingCreate;delete next.pendingExpired;
  if(!store(next))throw new Error('Destek konuşması bu sekmede güvenle saklanamadı.');
  setSaved(next);setConversation(value);setRecoveryNotFound(false);setConversationNotFound(false);return value;
 }
 useEffect(()=>{
  if(!open||!saved||saved.id||recovering||saved.pendingExpired)return;
  let active=true;setRecovering(true);
  void loadConversation(saved).catch(error=>{if(active)setMessage(error instanceof Error?error.message:'Konuşma bulunamadı.');}).finally(()=>{if(active)setRecovering(false);});
  return()=>{active=false;};
 },[open,saved?.token,saved?.id,saved?.pendingExpired]);
 useEffect(()=>{
  if(!saved?.id||!open||conversationNotFound)return;
  let active=true,inFlight=false;
  const refresh=async()=>{
   if(!active||inFlight||document.visibilityState!=='visible')return;inFlight=true;
   try{const response=await fetch(`/api/live-support/conversations/${saved.id}`,{headers:{'X-Support-Token':saved.token},cache:'no-store'});if(response.status===404){if(active)setConversationNotFound(true);return;}if(response.ok){const value=validateConversation(await response.json());if(value&&active){setConversation(value);setConversationNotFound(false);}}}
   catch{/* Son görünen mesajlar korunur; sonraki tur yeniden dener. */}
   finally{inFlight=false;}
  };
  void refresh();const timer=window.setInterval(()=>void refresh(),7000);
  return()=>{active=false;window.clearInterval(timer);};
 },[saved?.id,saved?.token,open,conversationNotFound]);
 useEffect(()=>{if(messagesRef.current)messagesRef.current.scrollTop=messagesRef.current.scrollHeight;},[conversation?.messages.length,open]);
 async function sendCreateAttempt(attempt:PendingCreate,session:StoredSession){
  if(createLock.current)return;createLock.current=true;setBusy(true);setMessage('');
  try{
   const response=await fetch('/api/live-support/conversations',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':attempt.key},body:JSON.stringify(attempt.body),cache:'no-store'});
   if(!response.ok){
    const errorMessage=await readError(response);
    if(response.status>=400&&response.status<500&&response.status!==409&&response.status!==429){
     try{sessionStorage.removeItem(storageKey);setSaved(null);}catch{/* Bekleyen güvenli gönderim korunur. */}
    }
    throw new Error(errorMessage);
   }
   const value=validateConversation(await response.json());if(!value)throw new Error('Canlı destek kaydı doğrulanamadı.');
   const next={token:session.token,id:value.id,ticketNumber:value.ticket_number,subject:value.subject};
   if(!store(next))throw new Error('Destek konuşması bu sekmede güvenle saklanamadı.');
   setSaved(next);setConversation(value);setRecoveryNotFound(false);setForm(current=>({...current,message:''}));setMessage('Talebiniz açıldı. Mesajlarınız aynı pencerede güncellenecek.');
  }catch(error){setMessage(error instanceof Error?error.message:'Canlı destek talebi gönderilemedi.');}
  finally{createLock.current=false;setBusy(false);}
 }
 async function create(event:FormEvent){
  event.preventDefault();if(createLock.current)return;
  if(!form.contactEmail.trim()&&!form.contactPhone.trim()){setMessage('Size ulaşabilmemiz için e-posta veya telefon girin.');return;}
  const nextToken=token(),body:CreateBody={contactName:form.contactName.trim(),contactEmail:form.contactEmail.trim()||undefined,contactPhone:form.contactPhone.trim()||undefined,subject:form.subject.trim(),message:form.message.trim(),conversationToken:nextToken,website:''};
  const attempt={key:crypto.randomUUID(),body,createdAt:Date.now()},session:StoredSession={token:nextToken,pendingCreate:attempt};
  if(!store(session)){setMessage('Güvenli konuşma anahtarı bu sekmede saklanamadı. Destek talebi gönderilmedi.');return;}
  setSaved(session);setConversation(null);await sendCreateAttempt(attempt,session);
 }
 async function sendMessageAttempt(session:StoredSession,attempt:PendingMessage){
  if(messageLock.current)return;messageLock.current=true;setBusy(true);setMessage('');
  try{
   const response=await fetch(`/api/live-support/conversations/${session.id}`,{method:'POST',headers:{'Content-Type':'application/json','X-Support-Token':session.token,'Idempotency-Key':attempt.key},body:JSON.stringify({body:attempt.body}),cache:'no-store'});
   if(!response.ok)throw new Error(await readError(response));
   const result=await response.json();if(typeof result?.id!=='string')throw new Error('Mesaj sonucu doğrulanamadı.');
   const next={...session};delete next.pendingMessage;if(!store(next))throw new Error('Mesaj sonucu bu sekmede güvenle güncellenemedi.');
   setSaved(next);setReply('');await loadConversation(next);setMessage('Mesajınız destek ekibine iletildi.');
  }catch(error){setMessage(error instanceof Error?error.message:'Mesaj gönderilemedi. Aynı mesajı güvenle yeniden deneyebilirsiniz.');}
  finally{messageLock.current=false;setBusy(false);}
 }
 async function sendReply(event:FormEvent){
  event.preventDefault();if(!saved?.id||!reply.trim())return;
  if(saved.pendingMessage&&saved.pendingMessage.body!==reply.trim()){setMessage('Önce sonucu belirsiz mesajı aynı içerikle kontrol edin.');return;}
  const attempt=saved.pendingMessage??{key:crypto.randomUUID(),body:reply.trim(),createdAt:Date.now()},next={...saved,pendingMessage:attempt};
  if(!store(next)){setMessage('Mesajın güvenli tekrar anahtarı saklanamadı; mesaj gönderilmedi.');return;}
  setSaved(next);await sendMessageAttempt(next,attempt);
 }
 function startAnotherConversation(){
  if(!recoveryNotFound&&!conversationNotFound)return;
  try{sessionStorage.removeItem(storageKey);}catch{setMessage('Önceki konuşma oturumu temizlenemedi.');return;}
  setSaved(null);setConversation(null);setRecoveryNotFound(false);setConversationNotFound(false);setMessage('');setReply('');
 }
 const pendingCreate=saved?.pendingCreate;
 const pendingMessage=saved?.pendingMessage;
 const statusText=conversation?statusLabels[conversation.status]??conversation.status:'Bağlanıyor…';
 return <>
  <aside className={styles.dock} aria-label="Destek kanalları">
  <TrexAI busy={open}/>
  <a className={styles.whatsappLauncher} href="https://wa.me/905380402084?text=Merhaba%2C%20Trex%20Tea%20hakk%C4%B1nda%20destek%20almak%20istiyorum." target="_blank" rel="noopener noreferrer" aria-label="WhatsApp üzerinden Trex Tea müşteri hizmetlerine yaz">
   <svg className={styles.whatsappIcon} viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20.5 3.5A11.8 11.8 0 0 0 12.1 0C5.5 0 .2 5.3.2 11.9c0 2.1.6 4.2 1.6 6L0 24l6.2-1.6a12 12 0 0 0 5.9 1.5h.1c6.5 0 11.8-5.3 11.8-11.9 0-3.2-1.2-6.2-3.5-8.5ZM12.1 21.9a9.9 9.9 0 0 1-5-1.3l-.4-.2-3.7 1 1-3.6-.3-.4a9.8 9.8 0 0 1-1.5-5.3c0-5.5 4.4-9.9 9.9-9.9 2.6 0 5.1 1 7 2.9a9.8 9.8 0 0 1 2.9 7c0 5.4-4.5 9.8-9.9 9.8Zm5.4-7.4c-.3-.1-1.6-.8-1.9-.9-.3-.1-.5-.1-.7.2-.2.3-.7.9-.9 1.1-.2.2-.3.2-.6.1-.3-.1-1.2-.5-2.3-1.4-.8-.7-1.4-1.6-1.6-1.8-.2-.3 0-.4.1-.6l.4-.5.3-.5c.1-.2 0-.4 0-.5s-.7-1.6-1-2.2c-.2-.6-.5-.5-.7-.5h-.6c-.2 0-.5.1-.8.4-.3.3-1 1-1 2.4s1 2.8 1.2 3c.1.2 2 3.1 4.9 4.3.7.3 1.3.5 1.7.6.7.2 1.4.2 1.9.1.6-.1 1.6-.7 1.8-1.3.2-.7.2-1.2.2-1.3-.1-.2-.3-.3-.6-.4Z"/></svg>
   <span>WhatsApp Destek</span>
  </a>
  <button type="button" className={styles.launcher} aria-expanded={open} aria-controls="trex-live-support" onClick={()=>setOpen(value=>!value)}><span aria-hidden="true">●</span> Canlı Yardım</button>
  </aside>
  {open&&<section id="trex-live-support" className={styles.panel} role="dialog" aria-label="Trex Tea canlı yardım">
   <header className={styles.header}>
    <Image className={styles.headerAvatar} src="/support/trex-customer-service.svg" width={44} height={44} alt="" priority />
    <div className={styles.headerText}><strong>Canlı Yardım</strong><small>{conversation?`${statusText} · ${conversation.ticket_number}`:'Trex Tea Müşteri Hizmetleri'}</small></div>
    <button type="button" className={styles.close} aria-label="Canlı yardımı kapat" onClick={()=>setOpen(false)}>×</button>
   </header>
   {message&&<p className={styles.notice} role="status">{message}</p>}
   {recovering&&<p className={styles.loading} role="status">Önceki konuşma aranıyor…</p>}
   {saved?.pendingExpired&&<div className={styles.warning} role="alert"><p>Önceki destek isteğinin yanıtı alınamamış. Aynı konuşma anahtarı artık bu sekmede saklanmıyor; önce mevcut konuşmayı bulmayı deneyin.</p><button type="button" disabled={recovering} onClick={()=>{setRecoveryNotFound(false);void loadConversation(saved).catch(error=>setMessage(error instanceof Error?error.message:'Konuşma bulunamadı.'));}}>Konuşmayı Bul</button>{recoveryNotFound&&<><p>Bu anahtarla açılmış bir konuşma bulunmadı.</p><button type="button" onClick={startAnotherConversation}>Yeni destek talebi aç</button></>}</div>}
   {conversationNotFound&&<div className={styles.warning} role="alert"><p>Önceki canlı yardım konuşması artık bulunamıyor. Yeni bir destek talebi açabilirsiniz.</p><button type="button" onClick={startAnotherConversation}>Yeni destek talebi aç</button></div>}
   {!saved&&!recovering&&<form className={styles.form} onSubmit={create}>
    <p>Mesajını bırak; destek ekibi yanıtını bu pencereden görebilirsin.</p>
    <label>Adınız<input required minLength={2} maxLength={160} autoComplete="name" value={form.contactName} onChange={event=>setForm({...form,contactName:event.target.value})}/></label>
    <label>E-posta<input type="email" maxLength={254} autoComplete="email" value={form.contactEmail} onChange={event=>setForm({...form,contactEmail:event.target.value})}/></label>
    <label>Telefon<input type="tel" maxLength={40} autoComplete="tel" value={form.contactPhone} onChange={event=>setForm({...form,contactPhone:event.target.value})}/></label>
    <small>E-posta veya telefon alanlarından birini doldurun.</small>
    <label>Konu<input required minLength={3} maxLength={200} value={form.subject} onChange={event=>setForm({...form,subject:event.target.value})}/></label>
    <label>Mesajınız<textarea required minLength={2} maxLength={5000} rows={4} value={form.message} onChange={event=>setForm({...form,message:event.target.value})}/></label>
    <small>İletişim bilgin destek talebine yanıt vermek için kullanılır. Konuşma erişim anahtarı bu tarayıcı sekmesinde saklanır.</small>
    <label className={styles.trap} aria-hidden="true">Website<input tabIndex={-1} autoComplete="off" value="" onChange={()=>undefined}/></label>
    <button type="submit" disabled={busy}>{busy?'Gönderiliyor…':'Destek ekibine yaz'}</button>
   </form>}
   {pendingCreate&&<div className={styles.warning} role="alert"><p>İlk mesajın sonucu henüz doğrulanmadı. Yeni talep oluşturulmadı; aynı güvenli kayıt anahtarıyla kontrol et.</p><button type="button" disabled={busy} onClick={()=>void sendCreateAttempt(pendingCreate,saved!)}>{busy?'Kontrol Ediliyor…':'Talebi Doğrula / Yeniden Dene'}</button></div>}
   {saved?.id&&conversation&&<>
    <div className={styles.conversationInfo}><strong>{conversation.subject}</strong><span>Yanıtlar yaklaşık birkaç saniyede bir güncellenir.</span></div>
    <div className={styles.messages} ref={messagesRef} aria-live="polite" aria-label="Mesaj geçmişi">{conversation.messages.map(item=><article key={item.id} className={item.sender==='CUSTOMER'?styles.customerMessage:styles.staffMessage}>{item.sender==='STAFF'?<div className={styles.staffIdentity}><ProfileAvatar index={item.staff_avatar??0} size={28}/><strong> {item.staff_name||"Müşteri Hizmetleri"}</strong></div>:<strong>Siz</strong>}<p>{item.body}</p><time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString('tr-TR',{timeZone:'Europe/Istanbul'})}</time></article>)}</div>
    {conversationNotFound?null:pendingMessage?<div className={styles.warning} role="alert"><p>Mesajın sonucu belirsiz. Yeni mesaj göndermeden önce aynı mesajı kontrol et.</p><button type="button" disabled={busy} onClick={()=>void sendMessageAttempt(saved,pendingMessage)}>Mesajı Doğrula / Yeniden Dene</button></div>:<form className={styles.reply} onSubmit={sendReply}><label htmlFor="live-support-reply">Yanıtınız</label><textarea id="live-support-reply" minLength={2} maxLength={5000} required rows={3} value={reply} onChange={event=>setReply(event.target.value)}/><button type="submit" disabled={busy||!reply.trim()}>{busy?'Gönderiliyor…':'Mesajı Gönder'}</button></form>}
   </>}
  </section>}
 </>;
}
