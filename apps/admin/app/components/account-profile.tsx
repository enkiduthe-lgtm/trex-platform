'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { ProfileAvatar, avatarNames } from './profile-avatar';
import styles from './profile-card.module.css';

type Profile = {
  avatar: number;
  name: string;
  email: string;
  role?: string;
  is_active?: boolean;
  created_at?: string;
  mfa_enabled?: boolean;
  photo?: string | null;
};

const empty: Profile = { avatar: 0, name: '', email: '', photo: null };
const roles: Record<string,string> = { SUPER_ADMIN:'Müdür', ADMIN:'Yönetici', DEALER:'Bayi' };

async function profilePhoto(file: File): Promise<string> {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024) {
    throw new Error('8 MB veya daha küçük bir JPG, PNG ya da WebP seçin.');
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 240;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Fotoğraf işlenemedi.');
    const side = Math.min(bitmap.width, bitmap.height);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 240, 240);
    ctx.drawImage(bitmap, (bitmap.width-side)/2, (bitmap.height-side)/2, side, side, 0, 0, 240, 240);
    const photo = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
    if (!photo || photo.length > 95000) throw new Error('Fotoğraf işlenemedi. Başka bir fotoğraf deneyin.');
    return photo;
  } finally {
    bitmap.close();
  }
}

function Picture({ profile, size }: { profile: Profile; size: number }) {
  return profile.photo
    ? <img className={styles.photo} alt="" src={'data:image/jpeg;base64,' + profile.photo} width={size} height={size} />
    : <ProfileAvatar index={profile.avatar} size={size} />;
}

export function AccountProfile({role='Panel'}:{role?:string}) {
  const host = useRef<HTMLDetailsElement>(null);
  const [saved,setSaved] = useState(empty), [draft,setDraft] = useState(empty);
  const [busy,setBusy] = useState(false), [ready,setReady] = useState(false);
  const [note,setNote] = useState(''), [error,setError] = useState('');
  const [attempt,setAttempt] = useState(0);
  const roleName = roles[saved.role ?? ''] ?? role;

  useEffect(() => {
    let active = true;
    setError('');
    api<Profile>('/auth/profile').then(result => {
      if (!active) return;
      const profile = { ...result, name: result.name ?? '' };
      setSaved(profile);
      setDraft(profile);
      setReady(true);
    }).catch(() => { if (active) setError('Profil yüklenemedi.'); });
    return () => { active = false; };
  }, [attempt]);

  useEffect(() => {
    function close(event: PointerEvent) {
      if (host.current && !host.current.contains(event.target as Node)) host.current.open = false;
    }
    document.addEventListener('pointerdown',close);
    return () => document.removeEventListener('pointerdown',close);
  }, []);

  return <details ref={host} className={styles.profile} onKeyDown={event => {
    if (event.key === 'Escape' && host.current) {
      host.current.open = false;
      host.current.querySelector('summary')?.focus();
    }
  }}>
    <summary aria-label="Profilimi aç"><Picture profile={saved} size={34}/><span>{saved.name || 'Profilim'}</span><b aria-hidden="true">⌄</b></summary>
    <form onSubmit={async event => {
      event.preventDefault();
      if (busy || !ready || !draft.name.trim()) return;
      setBusy(true);setNote('');setError('');
      try {
        const profile = await api<Profile>('/auth/profile', {method:'POST',body:JSON.stringify({name:draft.name.trim(),avatar:draft.avatar,...(draft.photo===saved.photo?{}:{photo:draft.photo})})});
        setSaved(profile);setDraft(profile);setNote('Profil kaydedildi.');
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'Profil kaydedilemedi.');
      } finally { setBusy(false); }
    }}>
      <header><Picture profile={draft} size={64}/><div><small>{roleName} Profili</small><strong>{draft.name || 'Profilim'}</strong></div></header>
      {ready && <dl className={styles.facts}>
        <div><dt>E-posta</dt><dd>{saved.email}</dd></div>
        <div><dt>Hesap durumu</dt><dd>{saved.is_active===undefined?'—':saved.is_active?'Aktif':'Pasif'}</dd></div>
        <div><dt>Katılım</dt><dd>{saved.created_at?new Date(saved.created_at).toLocaleDateString('tr-TR',{timeZone:'Europe/Istanbul'}):'—'}</dd></div>
        <div><dt>İki adımlı doğrulama</dt><dd>{saved.mfa_enabled===undefined?'—':saved.mfa_enabled?'Açık':'Kapalı'}</dd></div>
      </dl>}
      <fieldset disabled={!ready || busy}>
        <legend className={styles.sr}>Profil bilgileri</legend>
        <label>Görünen ad<input required maxLength={60} value={draft.name} onChange={event=>setDraft({...draft,name:event.target.value})}/></label>
        <label className={styles.upload}>Kendi fotoğrafını yükle
          <input type="file" accept="image/jpeg,image/png,image/webp" onChange={async event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            setBusy(true);setNote('');setError('');
            try {
              const photo = await profilePhoto(file);
              setDraft(current=>({...current,photo}));
            } catch (reason) {
              setError(reason instanceof Error ? reason.message : 'Fotoğraf açılamadı.');
            } finally { setBusy(false); }
          }}/>
        </label>
        <p>Hazır portre seç</p>
        <div className={styles.options}>{avatarNames.map((name,index)=><button type="button" key={name} aria-pressed={!draft.photo && index===draft.avatar} onClick={()=>{setNote('');setDraft({...draft,avatar:index,photo:null});}}><ProfileAvatar size={42} index={index}/><span>{name}</span></button>)}</div>
        <button type="submit" className={styles.save} disabled={!draft.name.trim()}>{busy?'İşleniyor…':'Profili Kaydet'}</button>
      </fieldset>
      {note && <span role="status">{note}</span>}
      {error && <span role="alert">{error}{!ready && <button type="button" onClick={()=>setAttempt(value=>value+1)}>Yeniden Yükle</button>}</span>}
    </form>
  </details>;
}
