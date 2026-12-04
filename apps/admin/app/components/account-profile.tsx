'use client';
import {useEffect,useRef,useState} from 'react';
import {api} from '../lib/api';
import {ProfileAvatar,avatarNames} from './profile-avatar';
import styles from './profile-card.module.css';

export function AccountProfile({role='Panel'}:{role?:string}){
 const host=useRef<HTMLDetailsElement>(null);
 const [saved,setSaved]=useState({avatar:0,name:'',email:''});
 const [draft,setDraft]=useState(saved),[busy,setBusy]=useState(false),[ready,setReady]=useState(false),[note,setNote]=useState('');
 useEffect(()=>{api<typeof saved>('/auth/profile').then(p=>{const row={...p,name:p.name||''};setSaved(row);setDraft(row);setReady(true)}).catch(()=>setNote('Profil yüklenemedi.'));},[]);
 useEffect(()=>{function close(e:PointerEvent){if(host.current&&!host.current.contains(e.target as Node))host.current.open=false}document.addEventListener('pointerdown',close);return()=>document.removeEventListener('pointerdown',close)},[]);
 return <details ref={host} className={styles.profile} onKeyDown={e=>{if(e.key==='Escape'&&host.current){host.current.open=false;host.current.querySelector('summary')?.focus()}}}>
 <summary aria-label="Profilimi aç"><ProfileAvatar index={saved.avatar}/><span>{saved.name||'Profilim'}</span><b aria-hidden="true">⌄</b></summary>
 <form onSubmit={async e=>{e.preventDefault();setBusy(true);try{const row=await api<typeof saved>('/auth/profile',{method:'POST',body:JSON.stringify({name:draft.name.trim(),avatar:draft.avatar})});setSaved(row);setDraft(row);setNote('Profil kaydedildi.')}catch{setNote('Profil kaydedilemedi.')}finally{setBusy(false)}}}>
 <header><ProfileAvatar index={draft.avatar} size={58}/><div><small>{role} profili</small><strong>{draft.name||'Profilim'}</strong><span>{saved.email}</span></div></header>
 <fieldset disabled={!ready||busy}><legend className={styles.sr}>Profil bilgileri</legend><label>Görünen ad<input required maxLength={60} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
 <p>Profil resmini seç</p><div className={styles.options}>{avatarNames.map((name,i)=><button type="button" key={name} title={name} aria-label={name} aria-pressed={i===draft.avatar} onClick={()=>setDraft({...draft,avatar:i})}><ProfileAvatar size={36} index={i}/></button>)}</div>
 <button type="submit" className={styles.save} disabled={!draft.name.trim()}>{busy?'Kaydediliyor…':'Profili kaydet'}</button></fieldset><span role="status">{note}</span></form></details>
}