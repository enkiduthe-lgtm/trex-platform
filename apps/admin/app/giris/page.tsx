'use client';
import { FormEvent, Suspense, useEffect, useRef, useState } from 'react';
import { LoginChallenge } from './login-challenge';
import { useRouter, useSearchParams } from 'next/navigation';
import { createActionLock } from '../lib/async-controls';
import { api, apiBaseUrl, setToken } from '../lib/api';

type Mode = 'LOGIN' | 'DEALER_APPLICATION' | 'STAFF_APPLICATION';
const emptyApplication = { companyName:'', contactName:'', email:'', password:'', phone:'', city:'', district:'', address:'', iban:'', accountHolder:'', taxNumber:'', taxOffice:'', monthlySalesTarget:'' };

export default function LoginPage() {
  return <Suspense fallback={<main className="login-page"><p role="status">Giriş ekranı yükleniyor…</p></main>}><LoginEntry /></Suspense>;
}

function LoginEntry() {
  const dealerOnly = useSearchParams().get('rol') === 'bayi';
  return <LoginWorkspace key={dealerOnly ? 'dealer' : 'shared'} dealerOnly={dealerOnly} />;
}

function LoginWorkspace({ dealerOnly }: { dealerOnly: boolean }) {
  const [invitation,setInvitation]=useState<string|null>(null);
  const [inviteInvalid,setInviteInvalid]=useState(false);
  const submitLock=useRef(createActionLock());
  const router = useRouter(); const [mode,setMode]=useState<Mode>('LOGIN'); const [loginAudience,setLoginAudience]=useState<'MASTER'|'ADMIN'|'DEALER'>(dealerOnly ? 'DEALER' : 'MASTER'); const [email,setEmail]=useState(''); const [password,setPassword]=useState(''); const [mfaCode,setMfaCode]=useState('');
  const [staff,setStaff]=useState({fullName:'',email:'',password:''}); const [application,setApplication]=useState(emptyApplication); const [error,setError]=useState(''); const [message,setMessage]=useState(''); const [busy,setBusy]=useState(false);
  const [challenge, setChallenge] = useState<{ siteKey: string | null }>();
  const [challengeError, setChallengeError] = useState(false);
  const [challengeLoad, setChallengeLoad] = useState(0);
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [challengeAttempt, setChallengeAttempt] = useState(0);
  useEffect(()=>{
    if(!dealerOnly) return;
    const readInvite=()=>{
      const token=new URLSearchParams(window.location.hash.slice(1)).get('davet');
      if(token===null){ setInvitation(null);setInviteInvalid(false);return; }
      const valid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(token);
      setInviteInvalid(!valid);
      setInvitation(valid?token:null);
      setMode('DEALER_APPLICATION');
    };
    readInvite();
    window.addEventListener('hashchange',readInvite);
    return ()=>window.removeEventListener('hashchange',readInvite);
  },[dealerOnly]);
  useEffect(() => {
    if (mode !== 'LOGIN') return;
    let active = true;
    setChallenge(undefined);
    setChallengeError(false);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 65_000);
    void api<{siteKey?:unknown}>('/auth/login-challenge',{signal:controller.signal}).then(result => {
      if (result.siteKey !== null && (typeof result.siteKey !== 'string' || !result.siteKey)) {
        throw new Error('Invalid login challenge configuration');
      }
      if (active) setChallenge({ siteKey: result.siteKey });
    }).catch(() => { if (active) setChallengeError(true); }).finally(() => window.clearTimeout(timeout));
    return () => { active = false; window.clearTimeout(timeout); controller.abort(); };
  }, [challengeLoad, mode]);
  const change=(next:Mode)=>{if(submitLock.current.isLocked())return;setChallengeToken(null);setMode(next);setError('');setMessage('');};
  async function waitForApiReady(){
    const deadline=Date.now()+60_000;
    let attempt=0;
    while(Date.now()<deadline){
      try{
        const response=await fetch(`${apiBaseUrl}/health`,{cache:'no-store',signal:AbortSignal.timeout(8_000)});
        if(response.ok)return;
      }catch{}
      setMessage('Sunucu hazırlanıyor. Giriş bilgilerin gönderilmeden önce bağlantı kuruluyor…');
      attempt++;
      await new Promise(resolve=>setTimeout(resolve,Math.min(1500+attempt*500,5000)));
    }
    throw new Error('Sunucu şu anda başlatılamadı. Bir dakika sonra tekrar deneyin; giriş isteğiniz gönderilmedi.');
  }
  async function login(e:FormEvent){e.preventDefault();if(!challenge||(challenge.siteKey&&!challengeToken)||!submitLock.current.acquire())return;setBusy(true);setError('');setMessage('');try{await waitForApiReady();setMessage('');const r=await api<{accessToken:string}>('/auth/login',{method:'POST',body:JSON.stringify({email:email.trim(),password,audience:loginAudience,...(mfaCode?{mfaCode}:{}),...(challengeToken?{challengeToken}:{})})});setToken(r.accessToken);if(loginAudience==='DEALER'){window.location.replace('/bayi-portal');return;}const s=await api<{user:{role:string}}>('/auth/me');window.location.replace(s.user.role==='DEALER'?'/bayi-portal':'/panel');}catch(x){setMessage('');setError(x instanceof Error?x.message:'Giriş yapılamadı');}finally{setChallengeToken(null);setChallengeAttempt(value=>value+1);submitLock.current.release();setBusy(false)}}
  async function submitStaff(e:FormEvent){e.preventDefault();if(!submitLock.current.acquire())return;setBusy(true);setError('');try{const r=await api<{message:string}>('/staff-applications',{method:'POST',body:JSON.stringify(staff)});setMessage(r.message);setStaff({fullName:'',email:'',password:''});}catch(x){setError(x instanceof Error?x.message:'Başvuru gönderilemedi');}finally{submitLock.current.release();setBusy(false)}}
  async function apply(e:FormEvent){e.preventDefault();if(inviteInvalid)return;if(!submitLock.current.acquire())return;setBusy(true);setError('');try{await api('/dealer-applications',{method:'POST',body:JSON.stringify({...application,invitation:invitation??undefined,monthlySalesTarget:Number(application.monthlySalesTarget)})});setMessage('Bayi başvurunuz alındı. Onaydan sonra seçtiğiniz e-posta ve şifreyle giriş yapabilirsiniz.');setApplication(emptyApplication);if(invitation){window.history.replaceState(null,'',window.location.pathname+window.location.search);setInvitation(null);setMode('LOGIN');}}catch(x){setError(x instanceof Error?x.message:'Başvuru gönderilemedi');}finally{submitLock.current.release();setBusy(false)}}
  return <main className="login-page"><section><img className="login-brand" src="/brand/trex-tea-logo.png" alt="TREX Tea"/><h1>{mode==='LOGIN'?(loginAudience==='MASTER'?'Müdür (Admin) Girişi':loginAudience==='ADMIN'?'Yönetici Girişi':'Bayi Girişi'):mode==='STAFF_APPLICATION'?'Yönetici Başvurusu':'Bayi Başvurusu'}</h1>
    {mode==='LOGIN'?<>{!dealerOnly&&<div className="login-role-switch"><button type="button" className={loginAudience==='MASTER'?'selected':''} disabled={busy} onClick={()=>setLoginAudience('MASTER')}>Müdür (Admin) Girişi</button><button type="button" className={loginAudience==='ADMIN'?'selected':''} disabled={busy} onClick={()=>setLoginAudience('ADMIN')}>Yönetici Girişi</button><button type="button" className={loginAudience==='DEALER'?'selected':''} disabled={busy} onClick={()=>setLoginAudience('DEALER')}>Bayi Girişi</button></div>}<p>{loginAudience==='MASTER'?'Müdür Hesabınızla Tüm Paneli Ve Yetkileri Yönetin.':loginAudience==='ADMIN'?'Yönetici Hesabınızla İzin Verilen İşlemleri Yönetin.':'Bayi hesabınızla fiyatlarınızı, siparişlerinizi ve cari durumunuzu görüntüleyin.'}</p><form onSubmit={login} className="form-card"><label className="login-field"><span className="login-field-caption">E-Posta</span><input type="email" autoComplete="username" required disabled={busy} value={email} onChange={e=>setEmail(e.target.value)}/></label><label className="login-field"><span className="login-field-caption">Şifre</span><input type="password" autoComplete="current-password" required disabled={busy} value={password} onChange={e=>setPassword(e.target.value)}/></label><label className="login-field"><span className="login-field-caption">Doğrulama Kodu<small>(İki Aşamalı Doğrulama Açıksa)</small></span><input autoComplete="one-time-code" disabled={busy} inputMode="numeric" maxLength={6} value={mfaCode} onChange={e=>setMfaCode(e.target.value.replace(/\D/g,''))}/></label>{challenge?.siteKey&&<LoginChallenge siteKey={challenge.siteKey} attempt={challengeAttempt} onToken={setChallengeToken}/>}
    {!challenge&&!challengeError&&<p role="status">Giriş güvenliği kontrol ediliyor…</p>}{challengeError&&<div role="alert"><p className="error">Giriş güvenlik ayarları yüklenemedi.</p><button type="button" className="secondary" onClick={()=>setChallengeLoad(value=>value+1)}>Tekrar Dene</button></div>}
    {message&&<p role="status">{message}</p>}{error&&<p className="error" role="alert">{error}</p>}<button disabled={busy||!challenge||Boolean(challenge.siteKey&&!challengeToken)}>{busy?message?'Sunucu Hazırlanıyor…':'Giriş Yapılıyor…':loginAudience==='MASTER'?'Müdür Paneline Gir':loginAudience==='ADMIN'?'Yönetici Paneline Gir':'Bayi Paneline Gir'}</button><button className="secondary" type="button" disabled={busy} onClick={()=>router.push(loginAudience==='DEALER'?'/sifre-sifirla?rol=bayi':'/sifre-sifirla')}>Şifremi Unuttum</button></form><div className="login-choices">{!dealerOnly&&<button className="secondary" type="button" onClick={()=>change('STAFF_APPLICATION')}>Yönetici Başvurusu Yap</button>}<button className="secondary" type="button" onClick={()=>change('DEALER_APPLICATION')}>Bayi Olmak İçin Başvur</button></div></>
    :mode==='STAFF_APPLICATION'?<><p>Başvurunuz onay olmadan panele erişim sağlamaz.</p><form onSubmit={submitStaff} className="form-card"><label>Ad Soyad<input required value={staff.fullName} onChange={e=>setStaff(v=>({...v,fullName:e.target.value}))}/></label><label>E-posta<input type="email" required value={staff.email} onChange={e=>setStaff(v=>({...v,email:e.target.value}))}/></label><label>Şifre<input type="password" minLength={12} required value={staff.password} onChange={e=>setStaff(v=>({...v,password:e.target.value}))}/></label>{error&&<p className="error">{error}</p>}{message&&<p role="status">{message}</p>}<button disabled={busy}>{busy?'Gönderiliyor…':'Başvuruyu Gönder'}</button></form><button className="secondary" type="button" onClick={()=>change('LOGIN')}>Girişe Dön</button></>
    :<>{invitation&&<aside className="notice"><strong>Alt bayi başvurusu</strong><p>Bu davetle başvurunuz, sizi davet eden bayinin ekibine bağlanır. Başvuru onayından ve sözleşmeyi kabul ettikten sonra sipariş verebilirsiniz.</p></aside>}{inviteInvalid&&<p role="alert">Davet bağlantısı eksik. Üst bayinizden yeni bir bağlantı isteyin.</p>}<p>Onaydan sonra kendi girişiniz açılır. IBAN, firma ve vergi bilgilerinizi isterseniz sonradan ekleyebilirsiniz; bunlar sipariş vermenize engel değildir.</p><form onSubmit={apply} className="form-card"><label>Firma Adı <small>(İsteğe Bağlı)</small><input value={application.companyName} onChange={e=>setApplication(v=>({...v,companyName:e.target.value}))}/></label><label>Yetkili Adı Soyadı<input required value={application.contactName} onChange={e=>setApplication(v=>({...v,contactName:e.target.value}))}/></label><label>E-posta<input type="email" required value={application.email} onChange={e=>setApplication(v=>({...v,email:e.target.value}))}/></label><label>Şifre<input type="password" minLength={12} required value={application.password} onChange={e=>setApplication(v=>({...v,password:e.target.value}))}/></label><label>Telefon<input required value={application.phone} onChange={e=>setApplication(v=>({...v,phone:e.target.value}))}/></label><label>İl<input required value={application.city} onChange={e=>setApplication(v=>({...v,city:e.target.value}))}/></label><label>İlçe<input required value={application.district} onChange={e=>setApplication(v=>({...v,district:e.target.value}))}/></label><label className="full">Açık Adres<textarea required value={application.address} onChange={e=>setApplication(v=>({...v,address:e.target.value}))}/></label><label>Vergi Kimlik No <small>(İsteğe Bağlı)</small><input value={application.taxNumber} onChange={e=>setApplication(v=>({...v,taxNumber:e.target.value}))}/></label><label>Vergi Dairesi <small>(İsteğe Bağlı)</small><input value={application.taxOffice} onChange={e=>setApplication(v=>({...v,taxOffice:e.target.value}))}/></label><label>IBAN <small>(İsteğe Bağlı)</small><input value={application.iban} onChange={e=>setApplication(v=>({...v,iban:e.target.value}))}/></label><label>Hesap Adı <small>(İsteğe Bağlı)</small><input value={application.accountHolder} onChange={e=>setApplication(v=>({...v,accountHolder:e.target.value}))}/></label><label>Aylık Hedef Ciro (TL)<input type="number" min="0" required value={application.monthlySalesTarget} onChange={e=>setApplication(v=>({...v,monthlySalesTarget:e.target.value}))}/></label>{error&&<p className="error">{error}</p>}{message&&<p role="status">{message}</p>}<button disabled={busy}>{busy?'Gönderiliyor…':'Bayi Başvurusunu Gönder'}</button></form><button className="secondary" type="button" onClick={()=>change('LOGIN')}>Girişe Dön</button></>}</section></main>;
}
