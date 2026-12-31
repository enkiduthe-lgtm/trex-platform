'use client';

import { PanelSymbol } from "../components/panel-symbol";
import Link from 'next/link';
import { FormEvent, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { AdminNav } from '../components/admin-nav';
import { useOrderPermissions } from '../lib/use-order-permissions';
import { api, apiInView } from '../lib/api';
import { RemovalLink } from '../components/removal-link';
import { DealerLevelBadge } from '../components/dealer-level-badge';
import { BulkEditor } from './bulk-editor';
import { LevelEditor } from './level-editor';
import {DealerGuide} from '../components/dealer-guide';
import levelStyles from './level-prices.module.css';

type Level = { id: string; code: string; name: string; sort_order: number };
type PriceGroup = { id: string; code: string; name: string };
type Dealer = { id: string; code: string; company_name: string; status: string; dealer_level_id: string | null; dealer_level_name: string | null; parent_dealer_id?:string|null; parent_dealer_name: string | null; price_group_id: string | null; contact_name?: string | null; contact_email?: string | null; city?: string | null; region?: string | null };
type Commercial = { bankAccounts: { id: string; account_holder: string; iban: string; is_primary: boolean }[]; balances: { currency: string; balance: string }[] };
const labels: Record<string, string> = { RECEIVED: 'Alındı', REVIEWING: 'İnceleniyor', DOCUMENTS_REQUESTED: 'Belge Bekleniyor', ACTIVE: 'Onaylandı', REJECTED: 'Reddedildi', SUSPENDED: 'Askıda', PENDING: 'Alındı' };
const openStatuses = new Set(['RECEIVED', 'PENDING', 'REVIEWING', 'DOCUMENTS_REQUESTED']);

function DealersContent() {
  const access=useOrderPermissions();
  const { permissions, checking: accessLoading, error: accessError, accessRef } = access;
  const params=useSearchParams(),urlTab=params.get('sekme')==='basvurular'?'APPLICATIONS':'DEALERS';
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const actionLock = useRef(false);
  const [levels, setLevels] = useState<Level[]>([]); const [dealers, setDealers] = useState<Dealer[]>([]); const [commercial, setCommercial] = useState<Record<string, Commercial>>({});
  const [message, setMessage] = useState(''); const [tabChoice,setTabChoice]=useState<{key:string;value:'DEALERS'|'APPLICATIONS'}>({key:urlTab,value:urlTab});
  const tab=tabChoice.key===urlTab?tabChoice.value:urlTab;
  const setTab=(value:'DEALERS'|'APPLICATIONS')=>setTabChoice({key:urlTab,value});
  useEffect(()=>setTabChoice({key:urlTab,value:urlTab}),[urlTab]);
  const [query, setQuery] = useState(''); const [applicationStatus, setApplicationStatus] = useState('OPEN'); const [levelFilter, setLevelFilter] = useState('');
  const [levelDrafts, setLevelDrafts] = useState<Record<string, {saved: string; selected: string}>>({});
  const [dealerStatus, setDealerStatus] = useState('ACTIVE');
  const [dealer, setDealer] = useState({ code: '', companyName: '', taxNumber: '', dealerLevelId: '' });
  const [loadError,setLoadError]=useState(''),[commercialLoading,setCommercialLoading]=useState<Record<string,boolean>>({}),[commercialErrors,setCommercialErrors]=useState<Record<string,string>>({});
  const alive=useRef(false),epoch=useRef(0),readyRef=useRef(false),generation=useRef(0),fullLoad=useRef<Promise<boolean>|null>(null);
  const dataRef=useRef({levels,dealers}),current=useRef({dealer,tab,query,applicationStatus,levelFilter,dealerStatus});current.current={dealer,tab,query,applicationStatus,levelFilter,dealerStatus};
  const bankReads=useRef(new Map<string,object>());
  const mayView=()=>accessRef.current.ready&&accessRef.current.permissions.viewDealer;
  const mayWrite=(key:'createDealer'|'editDealer'|'approveDealer')=>mayView()&&accessRef.current.permissions[key];
  const viewKey=()=>JSON.stringify([current.current.tab,current.current.query,current.current.applicationStatus,current.current.levelFilter,current.current.dealerStatus]);
  function visibleRow(row:Dealer){
    const view=current.current,needle=view.query.trim().toLocaleLowerCase('tr-TR');
    if(needle&&![row.company_name,row.code,row.contact_name,row.contact_email,row.city].filter(Boolean).join(' ').toLocaleLowerCase('tr-TR').includes(needle))return false;
    if(view.tab==='APPLICATIONS'){
      if(['ACTIVE','SUSPENDED'].includes(row.status))return false;
      return view.applicationStatus==='ALL'||(view.applicationStatus==='OPEN'?openStatuses.has(row.status):row.status===view.applicationStatus);
    }
    return ['ACTIVE','SUSPENDED'].includes(row.status)&&(view.dealerStatus==='ALL'||view.dealerStatus===row.status)&&(!view.levelFilter||(view.levelFilter==='ARCHIVED'?!!row.dealer_level_id&&!dataRef.current.levels.some(level=>level.id===row.dealer_level_id):view.levelFilter===row.dealer_level_id));
  }
  function beginAction(){if(!alive.current||!readyRef.current||!mayView()||actionLock.current)return false;actionLock.current=true;setBusy(true);return true;}
  function endAction(){actionLock.current=false;if(alive.current)setBusy(false);}
  async function load():Promise<boolean> {
    if(!alive.current)return false;
    if(fullLoad.current)return fullLoad.current;
    const version=++generation.current,lifetime=epoch.current;
    const active=()=>alive.current&&lifetime===epoch.current&&version===generation.current;
    readyRef.current=false;bankReads.current.clear();setCommercial({});setCommercialLoading({});setCommercialErrors({});
    setLoading(true);setLoaded(false);setLoadError('');
    const work=(async()=>{try {
      const [nextLevels, nextDealers] = await Promise.all([
        api<Level[]>('/admin/dealers/levels'), api<Dealer[]>('/admin/dealers'),
      ]);
      if(!active())return false;
      if(!Array.isArray(nextLevels)||nextLevels.some(level=>!level||typeof level.id!=='string'||typeof level.name!=='string'||!Number.isInteger(level.sort_order))||!Array.isArray(nextDealers)||nextDealers.some(row=>!row||typeof row.id!=='string'||typeof row.code!=='string'||typeof row.company_name!=='string'||typeof row.status!=='string'||!(row.dealer_level_id===null||typeof row.dealer_level_id==='string')))throw new Error('Bayi ve seviye listesi doğrulanamadı.');
      dataRef.current={levels:nextLevels,dealers:nextDealers};
      setLevels(nextLevels);
      setDealers(nextDealers);
      readyRef.current=true;setLoaded(true);return true;
    }catch(error){if(active())setLoadError(error instanceof Error?error.message:'Bayi kayıtları yüklenemedi.');return false;}
    finally {if(active())setLoading(false);}})();
    fullLoad.current=work;try{return await work;}finally{if(fullLoad.current===work)fullLoad.current=null;}
  }
  useEffect(() => {
    alive.current=true;void load();
    return()=>{alive.current=false;epoch.current++;generation.current++;readyRef.current=false;fullLoad.current=null;bankReads.current.clear();};
  }, []);
  const applications = useMemo(() => dealers.filter(item => item.status !== 'ACTIVE' && item.status !== 'SUSPENDED'), [dealers]); const activeDealers = useMemo(() => dealers.filter(item => item.status === 'ACTIVE'), [dealers]); const pendingCount = applications.filter(item => openStatuses.has(item.status)).length;
  const needle = query.trim().toLocaleLowerCase('tr-TR'); const matches = (item: Dealer) => !needle || [item.company_name, item.code, item.contact_name, item.contact_email, item.city].filter(Boolean).join(' ').toLocaleLowerCase('tr-TR').includes(needle);
  const shownApplications = applications.filter(item => matches(item) && (applicationStatus === 'ALL' || (applicationStatus === 'OPEN' ? openStatuses.has(item.status) : item.status === applicationStatus)));
  const managedDealers = dealers.filter(item => item.status === 'ACTIVE' || item.status === 'SUSPENDED');
  const shownDealers = managedDealers.filter(item => matches(item) && (dealerStatus === 'ALL' || item.status === dealerStatus) && (!levelFilter || (levelFilter === 'ARCHIVED' ? !!item.dealer_level_id && !levels.some(level=>level.id===item.dealer_level_id) : item.dealer_level_id === levelFilter)));
  async function save(work: (active:()=>boolean) => Promise<unknown>, confirmation: string,afterSave?:()=>void) {
    if (current.current.tab!==tab||!beginAction()) return;
    const lifetime=epoch.current,startedIn=viewKey();
    const active=()=>alive.current&&lifetime===epoch.current;
    const inView=()=>active()&&viewKey()===startedIn;
    setMessage('');
    try {
      await work(inView);if(!active())return;afterSave?.();
      const refreshed=await load();if(inView())setMessage(confirmation+(refreshed?'':' Güncel liste yüklenemedi. İşlemi tekrarlamadan listeyi yenileyin.'));
    } catch (error) {if(!active())return;await load();if(inView())setMessage('İşlem sonucu doğrulanamadı. Tekrar göndermeden güncel bayi kaydını kontrol edin. '+(error instanceof Error?error.message:'İşlem tamamlanamadı.'));}
    finally {if(active())endAction();}
  }
  async function addDealer(event: FormEvent) {
    event.preventDefault();
    const draft=current.current.dealer;
    if (!mayWrite('createDealer')||!draft.code||draft.code.length>50||!/^[A-Z0-9_-]+$/.test(draft.code)||draft.companyName.trim().length>240||draft.taxNumber.trim().length>30||draft.dealerLevelId&&!dataRef.current.levels.some(level=>level.id===draft.dealerLevelId)) return;
    await save(active=>apiInView(active,'/admin/dealers',{method:'POST',body:JSON.stringify({...draft,companyName:draft.companyName.trim(),taxNumber:draft.taxNumber.trim()||undefined,dealerLevelId:draft.dealerLevelId||undefined})}),'Bayi Başvurusu Alındı.',()=>{if(current.current.dealer===draft)setDealer({code:'',companyName:'',taxNumber:'',dealerLevelId:''});});
  }
  async function status(item:Dealer,next:string) {
    const row=dataRef.current.dealers.find(row=>row.id===item.id);
    if (!mayWrite('approveDealer')||!row||!visibleRow(row)||row.status!==item.status||next===row.status) return;
    if(row.status==='ACTIVE'?next!=='SUSPENDED':row.status==='SUSPENDED'?next!=='ACTIVE':!['ACTIVE','REVIEWING','REJECTED'].includes(next))return;
    if(next==='ACTIVE'&&row.status!=='SUSPENDED'&&!dataRef.current.levels.some(level=>level.id===row.dealer_level_id))return;
    await save(active=>apiInView(active,'/admin/dealers/'+row.id+'/status',{method:'PATCH',body:JSON.stringify({status:next})}),'Bayi Durumu Güncellendi.');
  }
  async function setLevelForDealer(item:Dealer,dealerLevelId:string) {
    const row=dataRef.current.dealers.find(row=>row.id===item.id);
    if (!mayWrite('editDealer')||!row||!visibleRow(row)||row.dealer_level_id!==item.dealer_level_id||row.status!==item.status||dealerLevelId===(row.dealer_level_id??'')||dealerLevelId&&!dataRef.current.levels.some(level=>level.id===dealerLevelId)) return;
    await save(active=>apiInView(active,'/admin/dealers/'+row.id+'/level',{method:'PATCH',body:JSON.stringify({dealerLevelId:dealerLevelId||null})}),'Bayi Seviyesi Güncellendi. Yeni Fiyatlar Sonraki Siparişlerde Kullanılacak.');
  }
  function levelSelection(item: Dealer) {
    if(item.parent_dealer_id){
      const parent=item.parent_dealer_id;
      const draft=levelDrafts[item.id];
      const target=levels.find(l=>draft?.saved===parent&&draft.selected===l.id);
      return <><small>Alt bayi · {item.dealer_level_name??"Üst bayi onayı bekleniyor"}</small>
        {access.role==='SUPER_ADMIN'&&item.status==='ACTIVE'&&<details>
          <summary>Ekibiyle ana bayi yap</summary>
          <p className="dealer-tip caution"><strong>Onaydan önce</strong> Alt bayiler ve kabul edilmiş ürün payları korunur. Eski üst bayinin bekleyen teklifleri kapanır. Özel fiyat grubu kaldırılır. Yeni seviye sadece bu bayiye uygulanır.</p>
          <select aria-label={item.code+' Yeni ana bayi seviyesi'} disabled={busy} value={target?.id??''} onChange={e=>{
            const selected=e.target.value;
            setLevelDrafts(prev=>({...prev,[item.id]:{saved:parent,selected}}));
          }}><option value="">Seviye seçin</option>{levels.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select>
          <button type="button" disabled={!target||busy||accessLoading||!loaded} onClick={()=>{
            if(!target||!window.confirm(item.company_name+' ekibiyle birlikte '+target.name+' seviyesinde bağımsız ana bayi olsun mu? Yeni siparişlerde eski üst bayi pay almayacak. Mevcut ürün paylarını firma üstlenecek.'))return;
            void save(active=>apiInView(active,'/admin/dealers/'+item.id+'/make-root',{method:'PATCH',body:JSON.stringify({currentId:parent,nextId:target.id})}),'Ana bayiye geçiş tamamlandı · '+target.name);
          }}>Ana bayi yap</button>
        </details>}</>;
    }
    const saved = item.dealer_level_id ?? '';
    const current=levels.find(l=>l.id===saved);
    const next=current&&levels.filter(l=>l.sort_order>current.sort_order).sort((a,b)=>a.sort_order-b.sort_order)[0];
    const draft = levelDrafts[item.id];
    const selected = draft?.saved === saved ? draft.selected : saved;
    const disabled = busy || accessLoading || !loaded || !permissions.editDealer;
    return <>
      <DealerLevelBadge name={item.dealer_level_name}/>
      {access.role==='SUPER_ADMIN'&&item.status==='ACTIVE'&&current&&(next?
        <button type="button" disabled={disabled||selected!==saved} onClick={()=>{
          if(!window.confirm(item.company_name+' · '+current.name+' → '+next.name+'\nYeni fiyatlar sonraki siparişlerde geçerli olacak.'+(item.price_group_id?' Özel fiyat grubu kaldırılacak.':'')+' Onaylıyor musunuz?')) return;
          void save(active=>apiInView(active,'/admin/dealers/'+item.id+'/promote',{method:'PATCH',body:JSON.stringify({currentId:saved,nextId:next.id})}),'Yeni seviye · '+next.name);
        }}>Bir üst seviyeye yükselt · {next.name}</button>:<small>En üst seviyede</small>)}
      {permissions.editDealer && <>
        <select aria-label={item.code+' Bayi Seviyesi'} value={selected} disabled={disabled} onChange={event=>{
          const selectedLevel = event.target.value;
          setLevelDrafts(previous=>({...previous,[item.id]:{saved,selected:selectedLevel}}));
        }}>
          <option value="">Seviye Seçin</option>
          {saved && !levels.some(level=>level.id===saved) && <option value={saved} disabled>{item.dealer_level_name || 'Önceki Seviye'} (Arşiv)</option>}
          {levels.map(level=><option key={level.id} value={level.id}>{level.name}</option>)}
        </select>
        <button type="button" disabled={disabled || selected===saved} onClick={()=>void setLevelForDealer(item,selected)}>Seviyeyi Kaydet</button>
      </>}
    </>;
  }
  async function showCommercial(id:string){
    if(!alive.current||!readyRef.current||!mayView()||actionLock.current||bankReads.current.has(id)||current.current.tab!=='DEALERS'||!dataRef.current.dealers.some(row=>row.id===id&&visibleRow(row)))return;
    const token={},lifetime=epoch.current,version=generation.current;bankReads.current.set(id,token);
    const active=()=>alive.current&&lifetime===epoch.current&&version===generation.current&&bankReads.current.get(id)===token;
    setCommercial(previous=>{const next={...previous};delete next[id];return next;});setCommercialLoading(previous=>({...previous,[id]:true}));setCommercialErrors(previous=>({...previous,[id]:''}));
    try{const data=await api<Commercial&{id:string}>('/admin/dealers/'+id+'/commercial');if(!active()||!mayView())return;
      if(!data||typeof data.id!=='string'||data.id.toLowerCase()!==id.toLowerCase()||!Array.isArray(data.bankAccounts)||data.bankAccounts.some(row=>!row||typeof row.id!=='string'||typeof row.iban!=='string')||!Array.isArray(data.balances)||data.balances.some(row=>!row||typeof row.currency!=='string'||!/^[A-Z]{3}$/.test(row.currency)||typeof row.balance!=='string'||!/^[-]?\d+(\.\d{1,2})?$/.test(row.balance)||!Number.isFinite(Number(row.balance))))throw new Error('Cari bilgi yanıtı bu bayiyle eşleşmedi veya doğrulanamadı.');
      setCommercial(previous=>({...previous,[id]:data}));
    }catch(error){if(active()&&mayView())setCommercialErrors(previous=>({...previous,[id]:error instanceof Error?error.message:'Cari bilgi alınamadı.'}));}
    finally{if(active()){bankReads.current.delete(id);setCommercialLoading(previous=>({...previous,[id]:false}));}}
  }
  if(!accessLoading&&!permissions.viewDealer)return <main><AdminNav/><section className="dealer-workspace"><h1><PanelSymbol name="users"/>Bayiler Ve Başvurular</h1><p role="alert">{accessError||'Bayi yönetimini görüntüleme yetkiniz bulunmuyor.'}</p><button type="button" onClick={()=>void access.refresh()}>Yetkileri Yeniden Kontrol Et</button></section></main>;
  return <main><AdminNav /><section className="dealer-workspace"><p>Bayi Yönetimi</p><h1><PanelSymbol name="users"/>Bayiler Ve Başvurular</h1>{accessError && <p role="alert">{accessError}</p>}{accessLoading&&<p role="status">Bayi işlem yetkileri kontrol ediliyor…</p>}{loading&&<p role="status">Bayi listesi yükleniyor…</p>}{loadError&&<p className={levelStyles.errorNotice} role="alert">{loadError} Güncel liste doğrulanana kadar kayıt işlemleri kapalıdır.</p>}<div className="dealer-actions"><button type="button" className="secondary" disabled={busy||loading} onClick={()=>void load()}><PanelSymbol name="refresh"/>Listeyi Yenile</button>{(access.role==='SUPER_ADMIN'||access.role==='ADMIN')&&permissions.viewDealer&&<Link className="button" href="/bayiler/ekip">Bayi ağı ve ürün payları</Link>}<RemovalLink href="/yonetim/hesap-sil?kind=dealer">Bayi Sil / Silinenler</RemovalLink></div><p className="dealer-tip"><strong>Başvuru bilgileri</strong> Bekleyen kayıtları Bayi Başvuruları sekmesinden inceleyin. Firma, IBAN ve vergi bilgileri isteğe bağlıdır.</p>{message && <p className="notice" role="status">{message}</p>}
    <div data-panel-box="tabs" className="dealer-tabs" role="tablist" aria-label="Bayi Yönetimi Sekmeleri"><button className={tab === 'DEALERS' ? 'active' : 'secondary'} onClick={() => setTab('DEALERS')} role="tab" aria-selected={tab === 'DEALERS'}><PanelSymbol name="users"/>Bayiler ({managedDealers.length})</button><button className={tab === 'APPLICATIONS' ? 'active' : 'secondary'} onClick={() => setTab('APPLICATIONS')} role="tab" aria-selected={tab === 'APPLICATIONS'}>Bayi Başvuruları <span>{pendingCount}</span></button></div>
    {tab==='DEALERS'&&loaded&&!accessLoading&&permissions.viewPrices&&<BulkEditor dealers={managedDealers}/>}
    <DealerGuide/>
    <section className="form-card dealer-toolbar"><label>Arama<input value={query} onChange={event => setQuery(event.target.value)} placeholder="Bayi, kod, yetkili veya e-posta ara" /></label>{tab === 'DEALERS' ? <><label>Bayi Durumu<select value={dealerStatus} onChange={event=>setDealerStatus(event.target.value)}><option value="ACTIVE">Aktif Bayiler</option><option value="SUSPENDED">Askıdaki Bayiler</option><option value="ALL">Aktif Ve Askıdaki Bayiler</option></select></label><label>Bayi Seviyesi<select value={levelFilter} onChange={event => setLevelFilter(event.target.value)}><option value="">Tüm Seviyeler</option><option value="ARCHIVED">Arşiv Seviyeleri</option>{levels.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></> : <label>Başvuru Durumu<select value={applicationStatus} onChange={event => setApplicationStatus(event.target.value)}><option value="OPEN">Bekleyen Ve İncelenenler</option><option value="ALL">Tüm Başvurular</option><option value="REJECTED">Reddedilenler</option></select></label>}</section>
    {tab === 'APPLICATIONS' ? <><div className="cards dealer-summary-cards"><article><p>Bekleyen Başvurular</p><strong>{loaded?pendingCount:"—"}</strong><p>Onay veya inceleme bekleyen kayıt</p></article><article><p>Onaylı Bayiler</p><strong>{loaded?activeDealers.length:"—"}</strong><p>Portal ve fiyat yönetimine hazır bayi</p></article><article><p>Reddedilen Başvurular</p><strong>{loaded?applications.filter(item => item.status === 'REJECTED').length:'—'}</strong><p>Tekrar incelenebilir kayıtlar</p></article></div><section className="table-card"><p>Başvuru İnceleme Alanı</p><h2><PanelSymbol name="file"/>Bayi Başvuruları ({shownApplications.length})</h2><div className="table-wrap"><table><thead><tr><th>Bayi / Kod</th><th>Yetkili</th><th>E-Posta</th><th>İl / İlçe</th><th>Bayi Seviyesi</th><th>Durum</th><th>İşlemler</th></tr></thead><tbody>{shownApplications.map(item=><tr key={item.id}><td><Link href={'/bayiler/'+item.id}><b>{item.company_name || 'Firma Adı Girilmemiş'}</b></Link><small>{item.code}</small>{item.parent_dealer_name&&<small>Üst bayi · {item.parent_dealer_name}</small>}</td><td>{item.contact_name || '—'}</td><td>{item.contact_email || '—'}</td><td>{item.city || '—'} / {item.region || '—'}</td><td>{levelSelection(item)}</td><td>{labels[item.status] ?? item.status}</td><td><div className="button-row">{item.parent_dealer_id?<small>Karar doğrudan üst bayiye aittir.</small>:<><button disabled={busy||accessLoading||!loaded||!permissions.approveDealer||item.status==='REVIEWING'} className="secondary" onClick={()=>void status(item,'REVIEWING')}>İncele</button><button disabled={busy||accessLoading||!loaded||!permissions.approveDealer||!levels.some(level=>level.id===item.dealer_level_id)} onClick={()=>void status(item,'ACTIVE')}>Onayla</button>{!levels.some(level=>level.id===item.dealer_level_id)&&<small>Onay için aktif bayi seviyesi kaydedilmeli.</small>}<button disabled={busy||accessLoading||!loaded||!permissions.approveDealer||item.status==='REJECTED'} className="secondary" onClick={()=>void status(item,'REJECTED')}>Reddet</button></>}</div></td></tr>)}</tbody></table>{!shownApplications.length&&<p className="empty-state">{loaded?'Bu Filtrede Başvuru Yok.':'Başvurular Henüz Yüklenemedi.'}</p>}</div></section>{permissions.createDealer && <form className="form-card dealer-application-form" onSubmit={addDealer}><h2>Yeni Bayi Başvurusu</h2><p>Firma ve vergi alanları isteğe bağlıdır; eksik olmaları bayi siparişini engellemez.</p><div className="two-columns"><label>Firma Adı <small>(İsteğe Bağlı)</small><input disabled={busy||accessLoading||!loaded} maxLength={240} value={dealer.companyName} onChange={event => setDealer(current => ({ ...current, companyName: event.target.value }))} /></label><label>Bayi Kodu<input disabled={busy||accessLoading||!loaded} maxLength={50} pattern="[A-Z0-9_-]+" required value={dealer.code} onChange={event => setDealer(current => ({ ...current, code: event.target.value.toUpperCase() }))} /></label><label>Vergi No <small>(İsteğe Bağlı)</small><input disabled={busy||accessLoading||!loaded} maxLength={30} value={dealer.taxNumber} onChange={event => setDealer(current => ({ ...current, taxNumber: event.target.value }))} /></label><label>Başlangıç Seviyesi<select disabled={busy||accessLoading||!loaded} value={dealer.dealerLevelId} onChange={event => setDealer(current => ({ ...current, dealerLevelId: event.target.value }))}><option value="">Sonra Seç</option>{levels.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></div><button disabled={busy||accessLoading||!loaded}>Başvuruyu Kaydet</button></form>}</> : <><section className="table-card"><p>Operasyon Alanı</p><h2>Bayiler ({shownDealers.length})</h2><p className="dealer-tip"><strong>Portal erişimi</strong> Askıya alınan bayinin kayıtları korunur. Yeniden etkinleştirdiğinizde bayi panele tekrar girebilir.</p><div className="dealer-directory"><table><thead><tr><th>Bayi / Kod</th><th>Yetkili / E-Posta</th><th>Bayi Seviyesi</th><th>Durum</th><th>İşlemler</th><th>Cari Bilgiler</th></tr></thead><tbody>{shownDealers.map(item=><tr key={item.id}><td><span className="dealer-caption">Bayi / Kod</span><Link href={'/bayiler/'+item.id}><b>{item.company_name || 'Firma Adı Girilmemiş'}</b></Link><small>{item.code}</small></td><td><span className="dealer-caption">Yetkili / E-posta</span>{item.contact_name || '—'}<small>{item.contact_email || '—'}</small></td><td><span className="dealer-caption">Bayi seviyesi</span>{levelSelection(item)}</td><td><span className="dealer-caption">Durum</span><span className="dealer-state" data-active={item.status==="ACTIVE"}>{labels[item.status] ?? item.status}</span></td><td><span className="dealer-caption">İşlemler</span><div className="button-row"><Link className="secondary" href={'/bayiler/'+item.id}>Detayları Aç</Link><button disabled={busy||accessLoading||!loaded||commercialLoading[item.id]} className="secondary" onClick={()=>void showCommercial(item.id)}>{commercialLoading[item.id]?'Cari Bilgi Yükleniyor…':'Cari / IBAN'}</button>{item.status === 'ACTIVE' ? <button disabled={busy||accessLoading||!loaded||!permissions.approveDealer} className="secondary" onClick={()=>void status(item,'SUSPENDED')}>Askıya Al</button> : <button disabled={busy||accessLoading||!loaded||!permissions.approveDealer} onClick={()=>void status(item,'ACTIVE')}>Yeniden Etkinleştir</button>}</div></td><td><span className="dealer-caption">Cari bilgiler</span>{commercialErrors[item.id]&&<p className={levelStyles.errorNotice} role="alert">{commercialErrors[item.id]}</p>}{commercial[item.id]?<><b>{commercial[item.id].balances.map(balance=>balance.balance+' '+balance.currency).join(' · ') || 'Cari Hareket Bulunmuyor'}</b><small>{commercial[item.id].bankAccounts.map(account=>account.iban).join(', ') || 'IBAN Kayıtlı Değil'}</small></>:'Bakiyeyi ve hesap bilgilerini görmek için Cari / IBAN’ı seçin.'}</td></tr>)}</tbody></table>{!shownDealers.length&&<p className="empty-state">{loaded?'Bu Filtrede Bayi Yok.':'Bayi Kayıtları Henüz Yüklenemedi.'}</p>}</div></section></>}
  <div hidden={tab!=='DEALERS'}><LevelEditor levels={levels} onSaved={load} access={access} workspace={{ready:loaded,busy,beginAction,endAction,isReady:()=>alive.current&&readyRef.current&&mayView(),isVisible:()=>current.current.tab==='DEALERS',getLevels:()=>dataRef.current.levels}} /></div></section></main>;
}

export default function Dealers(){return <Suspense fallback={<main><AdminNav/><p role="status">Bayi yönetimi yükleniyor…</p></main>}><DealersContent/></Suspense>;}
