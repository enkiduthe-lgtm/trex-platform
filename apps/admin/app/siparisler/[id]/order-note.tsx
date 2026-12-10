'use client';

import { type FormEvent, useEffect, useRef, useState } from 'react';
import { apiInView } from '../../lib/api';
import { createActionLock } from '../../lib/async-controls';
import styles from '../orders.module.css';

export function OrderNote({id,note,editable,blocked,onSaved,onRefresh}:{
  id:string;note:string|null;editable:boolean;blocked:boolean;
  onSaved:(note:string|null)=>void;onRefresh:()=>void;
}){
  const [draft,setDraft]=useState<string|null>(null);
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);
  const active=useRef(true);
  const lock=useRef(createActionLock());
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);

  async function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!editable||blocked||draft===null||draft.trim()===(note??'')||!lock.current.acquire())return;
    setSaving(true);setStatus('');setError('');
    try{
      const result=await apiInView<{id:string;admin_note:string|null}>(()=>active.current,`/admin/orders/${id}/note`,{
        method:'PATCH',body:JSON.stringify({note:draft,expectedNote:note}),
      });
      if(!active.current)return;
      if(result?.id!==id||!(result.admin_note===null||typeof result.admin_note==='string')){
        throw new Error('Kaydedilen açıklama doğrulanamadı.');
      }
      onSaved(result.admin_note);setDraft(null);setStatus('Sipariş açıklaması kaydedildi.');
    }catch(reason){
      if(active.current)setError(reason instanceof Error?reason.message:'Açıklama kaydedilemedi.');
    }finally{
      lock.current.release();
      if(active.current)setSaving(false);
    }
  }
  return <section className={styles.detailCard} aria-labelledby="siparis-aciklamasi">
    <div className={styles.cardHeader}><h2 id="siparis-aciklamasi">Sipariş açıklaması</h2></div>
    <p className={styles.savedNote}>{note||'Henüz açıklama girilmemiş.'}</p>
    {editable&&draft===null&&<div className={styles.cardActions}>
      <button type="button" className={styles.secondaryAction} disabled={blocked} onClick={()=>{setStatus('');setDraft(note??'');}}>{note?'Açıklamayı düzenle':'Açıklama ekle'}</button>
    </div>}
    {editable&&draft!==null&&<form onSubmit={event=>void save(event)}>
      <label className={styles.noteField}>Yeni açıklama<textarea rows={3} maxLength={1000} value={draft} onChange={event=>setDraft(event.target.value)} disabled={saving}/></label>
      <div className={styles.cardActions}>
        <button disabled={blocked||saving||draft.trim()===(note??'')}>{saving?'Kaydediliyor…':'Açıklamayı Kaydet'}</button>
        <button type="button" className={styles.secondaryAction} disabled={saving} onClick={()=>{setDraft(null);setError('');}}>Vazgeç</button>
        {error&&<button type="button" className={styles.secondaryAction} disabled={saving} onClick={onRefresh}>Güncel Açıklamayı Yükle</button>}
      </div>
    </form>}
    {status&&<p role="status">{status}</p>}
    {error&&<p className="notice" role="alert">{error} Taslağınız korunuyor.</p>}
  </section>;
}
