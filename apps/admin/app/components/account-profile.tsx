'use client';
import {useEffect,useState} from 'react';
import {api} from '../lib/api';
export const icons=['🌿','🍃','🌱','🌻','🍀','🪻','🌳','🌷','🦋','🌞'];
export function AccountProfile(){
 const [profile,setProfile]=useState({avatar:0,name:'',email:''}),[note,setNote]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{api<typeof profile>('/auth/profile').then(p=>setProfile({...p,name:p.name||''})).catch(()=>setNote('Profil yüklenemedi.'));},[]);
 return <details className="account-profile"><summary aria-label="Profilimi aç">{icons[profile.avatar]} Profilim</summary><form onSubmit={async e=>{
 e.preventDefault();setBusy(true);try{await api('/auth/profile',{method:'POST',body:JSON.stringify({name:profile.name,avatar:profile.avatar})});setNote('Profil kaydedildi.');}catch{setNote('Profil kaydedilemedi.');}finally{setBusy(false);}
 }}><strong>{profile.email}</strong><label>Görünen ad<input required maxLength={60} value={profile.name} onChange={e=>setProfile({...profile,name:e.target.value})}/></label><fieldset><legend>Profil simgesi</legend>{icons.map((icon,i)=><button key={i} type="button" aria-pressed={i===profile.avatar} onClick={()=>setProfile({...profile,avatar:i})}>{icon}</button>)}</fieldset><button disabled={busy}>Kaydet</button><span role="status">{note}</span></form></details>;
}
