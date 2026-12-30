'use client';
import { PanelSymbol } from "../../components/panel-symbol";
import { FormEvent, useEffect, useRef, useState } from 'react';
import { RefundAudit } from './refund-audit';
import Link from 'next/link';
import { AdminNav } from '../../components/admin-nav';
import { MetricChart } from '../../components/metric-chart';
import { api, apiInView, ApiError } from '../../lib/api';
import { downloadXlsx } from '../../lib/xlsx';
import styles from './prim.module.css';
import { createActionLock } from '../../lib/async-controls';
import { staffPaymentTotals } from '../../lib/staff-payment-totals';
import { staffProductSummary } from '../../lib/staff-summary';
import { useOrderPermissions } from '../../lib/use-order-permissions';
import { validateManagementCommissionData, validateStaffAccounts, reviewStaffRate, reviewStaffSettings, payableStaffAmount } from '../../lib/management-commission-data';

type Entry={refund_excess?:string|null;id:string;order_item_id:string;recipient_user_id:string;staff_role:string;staff_channel_group:string;staff_unit_amount:string;staff_share_count:number;amount:string;currency:string;status:string;entry_kind:string;created_at:string;paid_at:string|null;staff_paid_amount:string|null;staff_payable_amount?:string|null;note:string|null;order_number:string;product_name:string;sku:string;quantity:number;recipient_email:string};
type Rate={id:string;product_id:string;channel_group:string;executive_amount:string;director_amount:string;product_name:string;sku:string};
type Data={canManage:boolean;canSeeAll:boolean;settings:{executive_count:number;executive_ids:string[];director_id:string}|null;rates:Rate[];users:{id:string;email:string}[];products:{id:string;name:string;sku:string}[];entries:Entry[]};
const channels=[['RETAIL','Perakende (Instagram / Site / Pazaryeri)'],['WHOLESALE','Toptan'],['DEALER','Sistem Bayi']];
const labels:Record<string,string>={CONFIRMED:'Kesinleşti',PAID:'Ödendi',PENDING:'Bekliyor',REVERSED:'İade / Kesinti',EXECUTIVE:'Yönetici',DIRECTOR:'Müdür'};
const money=(amount:number|string)=>Number(amount).toLocaleString('tr-TR',{style:'currency',currency:'TRY'});
export default function ManagementCommissionPage({reportOnly=false}:{reportOnly?:boolean}){
 const {role,permissions,loading:accessLoading,checking:accessChecking,accessRef,error:accessError,refresh:refreshAccess}=useOrderPermissions();
 const [record,setRecord]=useState<{month:string;role:string;value:Data}|null>(null),[month,setMonth]=useState(()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Istanbul',year:'numeric',month:'2-digit'}).format(new Date())),[message,setMessage]=useState(''),[busy,setBusy]=useState('');
 const [messageKind,setMessageKind]=useState<'success'|'error'|'warning'>('success');
 const saveLock=useRef(createActionLock());
 const currentMonth=useRef(month);currentMonth.current=month;
 const currentRecord=useRef(record);currentRecord.current=record;
 const alive=useRef(true),writeEpoch=useRef(0);
 const data=record?.month===month&&record.role===role&&permissions.viewCommissions?record.value:null;
 const hasAccess=()=>accessRef.current.ready&&accessRef.current.role===role&&accessRef.current.permissions.viewCommissions;
 const currentView=()=>alive.current&&hasAccess()&&currentMonth.current===month&&record!==null&&currentRecord.current===record&&record.month===month&&record.role===role;
 const [people,setPeople]=useState({executiveCount:3,executiveIds:[] as string[],directorId:''});
 const [rate,setRate]=useState({productId:'',channelGroup:'RETAIL',executiveAmount:'',directorAmount:''});
 const [account,setAccount]=useState(''),[financeAccounts,setFinanceAccounts]=useState<{id:string;name:string;currency:string}[]>([]);
 const draft=useRef({people,rate,account,financeAccounts});draft.current={people,rate,account,financeAccounts};
 const [financeError,setFinanceError]=useState(''),[financeLoading,setFinanceLoading]=useState(false);const financeLock=useRef<number|null>(null);
 const [loading,setLoading]=useState(true),[loadError,setLoadError]=useState(''),[needsLogin,setNeedsLogin]=useState(false);const loadId=useRef(0);
 async function load(selectedMonth:string,confirmation=''){
  if(!alive.current||selectedMonth!==currentMonth.current)return;
  if(!hasAccess()){setRecord(null);setLoading(false);setLoadError(confirmation?`${confirmation} Güncel bilgileri yeniden yükleyin; tamamlanan işlemi tekrar göndermeyin.`:'İşlem sonucu henüz doğrulanamadı. Yetki kontrolü bitince güncel kayıtları yeniden yükleyin; işlemi tekrar göndermeyin.');return;}
  const id=++loadId.current;
  const current=()=>alive.current&&accessRef.current.role===role&&accessRef.current.permissions.viewCommissions&&id===loadId.current&&selectedMonth===currentMonth.current;
  setLoading(true);setLoadError('');setNeedsLogin(false);setRecord(null);try{
  const result=validateManagementCommissionData(await api<unknown>(`/admin/commissions/channel-pools${selectedMonth?`?month=${selectedMonth}`:''}`),role);
  if(!current())return;
  const finance=!reportOnly&&role==='SUPER_ADMIN'&&result.canSeeAll?await readFinanceAccounts().then(accounts=>({accounts,error:''}),error=>({accounts:[],error:error instanceof Error?error.message:'Ödeme hesapları alınamadı.'})):{accounts:[],error:''};
  if(!current())return;setRecord({month:selectedMonth,role,value:result});setFinanceAccounts(finance.accounts);setFinanceError(finance.error);setFinanceLoading(false);
  setAccount(current=>finance.accounts.some(a=>a.id===current)?current:'');
  if(result.settings)setPeople({executiveCount:result.settings.executive_count,executiveIds:result.settings.executive_ids,directorId:result.settings.director_id});else setPeople({executiveCount:3,executiveIds:[],directorId:''});
  if(confirmation)setMessage(confirmation);
 }catch(e){if(!current())return;const text=e instanceof Error?e.message:'Bilgiler Alınamadı';const expired=/invalid access token|invalid or expired|session.*expired|401/i.test(text);setNeedsLogin(expired);const failure=expired?'Oturumunuzun Süresi Doldu. Prim Ayarlarını Görmek İçin Yeniden Giriş Yapın.':text==='Insufficient role'?'Bu Hesabın Prim Paneline Erişim Yetkisi Yok.':text;setLoadError(confirmation?`${confirmation} Güncel bilgiler alınamadı: ${failure} Tamamlanan işlemi tekrar göndermeyin.`:failure);}finally{if(current())setLoading(false);}}
 async function readFinanceAccounts(){return validateStaffAccounts(await api<unknown>('/admin/commissions'));}
 async function refreshFinanceAccounts(){
  const id=loadId.current,selectedMonth=month;
  if(!currentView()||loading||saveLock.current.isLocked()||role!=='SUPER_ADMIN'||!data?.canSeeAll||financeLock.current===id)return;
  financeLock.current=id;
  const current=()=>alive.current&&accessRef.current.role==='SUPER_ADMIN'&&id===loadId.current&&selectedMonth===currentMonth.current;
  setFinanceLoading(true);
  try{const accounts=await readFinanceAccounts();if(!current())return;setFinanceAccounts(accounts);setFinanceError('');setAccount(current=>accounts.some(a=>a.id===current)?current:'');}
  catch(error){if(current()){setFinanceAccounts([]);setAccount('');setFinanceError(error instanceof Error?error.message:'Ödeme hesapları alınamadı.');}}
  finally{if(financeLock.current===id)financeLock.current=null;if(current())setFinanceLoading(false);}
 }
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;loadId.current++;writeEpoch.current++;};},[]);
 useEffect(()=>{setMessage('');if(!accessLoading&&hasAccess())void load(month);else if(!accessLoading){setRecord(null);setFinanceAccounts([]);setLoading(false);setLoadError('Yetki kontrolü tamamlanınca prim bilgilerini yeniden yükleyin.');}return()=>{loadId.current++;writeEpoch.current++;};},[month,role,accessLoading,permissions.viewCommissions]);
 async function save(path:string){
  if(reportOnly||!currentView()||loading||!data||accessRef.current.role!=='SUPER_ADMIN'||saveLock.current.isLocked()||financeLock.current===loadId.current)return;
  let body:unknown;
  try{
   if(path==='channel-pools/settings'){if(!data.canManage)return;body=reviewStaffSettings(draft.current.people,data);}
   else if(path==='channel-pools/rates'){if(!data.canManage)return;body=reviewStaffRate(draft.current.rate,data);}
   else {
    const entry=data.entries.find(row=>path===`entries/${row.id}/pay`),payable=entry&&payableStaffAmount(entry);
    if(!entry||entry.entry_kind!=='EARN'||entry.status!=='CONFIRMED'||payable===null||payable===undefined||Number(payable)<=0)throw new Error('Bu prim için ödenebilir bakiye yok veya tutar doğrulanamadı. Bilgileri yenileyin.');
    if(!data.canSeeAll||financeError||financeLoading||!draft.current.financeAccounts.some(row=>row.id===draft.current.account))throw new Error('Ödeme kaydı için kullanılabilir bir TL hesabı seçin. Hesaplar alınamadıysa önce yeniden yükleyin.');
    body={accountId:draft.current.account};
   }
  }catch(error){setMessageKind('error');setMessage(error instanceof Error?error.message:'Prim bilgilerini kontrol edin.');return;}
  if(!saveLock.current.acquire())return;
  const selectedMonth=month,epoch=writeEpoch.current;
  const current=()=>alive.current&&accessRef.current.role==='SUPER_ADMIN'&&selectedMonth===currentMonth.current&&epoch===writeEpoch.current;
  setBusy(path);setMessage('');try{await apiInView(current,`/admin/commissions/${path}`,{method:'POST',body:JSON.stringify(body)});if(!current())return;const confirmation=path.startsWith('entries/')?'Prim Ödemesi Kaydedildi.':'Kaydedildi. Yeni Ayarlar Sonraki Siparişlerde Geçerli; Geçmiş Hakedişler Korundu.';setMessageKind('success');setMessage(confirmation);await load(selectedMonth,confirmation);}catch(e){if(current()){const explanation=e instanceof Error?e.message:'İşlem Tamamlanamadı';if(e instanceof ApiError&&e.status>=400&&e.status<500&&e.status!==408){setMessageKind('error');setMessage(explanation);}else{setMessageKind('warning');setRecord(null);setMessage(`İşlem sonucu doğrulanamadı. ${explanation} Güncel kayıtları kontrol edin; işlem otomatik tekrarlanmadı.`);await load(selectedMonth);}}}finally{saveLock.current.release();if(alive.current)setBusy('');}
 }
 const entries=data?.entries??[];
 const {net,paid,unpaid}=staffPaymentTotals(entries);
 function refreshData(){if(!alive.current||!hasAccess()||saveLock.current.isLocked()||financeLock.current===loadId.current)return;void load(month);}
 function exportReport(){if(!currentView()||!data||loading||saveLock.current.isLocked())return;downloadXlsx('trex-prim-hakedisleri.xlsx','Prim Hakedişleri',[
  ['Dönem',month||'Tüm Dönemler'],['Saat Dilimi','Europe/Istanbul'],['Net Hakediş',Number(net)],['Ödendi Olarak Kaydedilen',Number(paid)],['Ödenmemiş Net Bakiye',Number(unpaid)],[],
  ['Tarih','Sipariş','Ürün','SKU','Ürün Adedi','Satış Kanalı',...(data.canSeeAll?['Alıcı','Görev']:[]),'Hakediş (TL)','Durum','Kayıt Türü','Ödeme Tarihi','Ödenen Tutar (TL)','Güncel Kesinti Sonrası Tutar (TL)','Not'],
  ...entries.map(e=>[new Date(e.created_at).toLocaleString('tr-TR',{timeZone:'Europe/Istanbul'}),e.order_number,e.product_name,e.sku,e.quantity,channels.find(c=>c[0]===e.staff_channel_group)?.[1]??e.staff_channel_group,...(data.canSeeAll?[e.recipient_email,labels[e.staff_role]??e.staff_role]:[]),Number(e.amount),labels[e.status]??e.status,e.entry_kind==='REVERSAL'?'Prim Ters Kaydı':'Prim',e.paid_at?new Date(e.paid_at).toLocaleString('tr-TR',{timeZone:'Europe/Istanbul'}):'',e.staff_paid_amount===null?null:Number(e.staff_paid_amount),payableStaffAmount(e)===null?null:Number(payableStaffAmount(e)),e.note??'']),
  [],['Açıklama','Her Satır Bir Kişiye Ait Hakediş Hareketidir. Ürün Adedi Kişiler Arasında Tekrar Edebilir; Satış Adedi İçin Kanal Özetini Kullanın. Güncel Kesinti Sonrası Tutar, Dönem Dışındaki İadeleri De İçerir.'],
 ]);}
 function editRate(row:Rate){if(!currentView()||role!=='SUPER_ADMIN'||!data?.canManage||saveLock.current.isLocked()||loading||!data.rates.includes(row))return;setRate({productId:row.product_id,channelGroup:row.channel_group,executiveAmount:row.executive_amount,directorAmount:row.director_amount});document.getElementById('rate-form')?.scrollIntoView({behavior:'smooth',block:'center'});}
 const controlsDisabled=accessChecking||!!busy;
 if(!accessLoading&&!permissions.viewCommissions)return <main className={styles.page}><AdminNav/><section className={styles.content}><article className={styles.card}><h1><PanelSymbol name="award"/>Prim Hakedişleri</h1><p role="alert" className={`${styles.notice} ${styles.errorNotice}`}>{accessError||'Bu hesabın prim ekranına erişim yetkisi bulunmuyor.'}</p><button type="button" disabled={accessChecking} onClick={()=>void refreshAccess()}>Yetkileri Yeniden Kontrol Et</button></article></section></main>;
 const pending=accessLoading||loading||!data&&!loadError;
 if(pending||!data)return <main className={styles.page}><AdminNav/><section className={styles.content}><article className={styles.card}><h1><PanelSymbol name="award"/>Prim Ayarları Ve Hakedişler</h1><div className={`${styles.notice} ${loadError?styles.errorNotice:''}`} role={loadError?'alert':'status'}>{pending?'Prim Bilgileri Yükleniyor…':loadError||'Prim Bilgileri Alınamadı.'}</div>{!pending&&<nav data-panel-box="tabs" className={styles.actions}>{needsLogin?<Link href={reportOnly?"/giris?next=%2Fraporlar%2Fprim-hakedisleri":"/giris?next=%2Fprimler%2Fyonetim"}>Yeniden Giriş Yap</Link>:<button type="button" disabled={accessChecking||!!busy} onClick={refreshData}>Tekrar Dene</button>}</nav>}</article></section></main>;
 return <main className={styles.page}><AdminNav/><section className={styles.content}>
  <header className={styles.header}><div><h1><PanelSymbol name="chart"/>{reportOnly?'Prim Hakedişleri Raporu':data.canManage?'Prim Ayarları':data.canSeeAll?'Yönetici Ve Müdür Primleri':'Prim Hakedişlerim'}</h1></div><nav data-panel-box="tabs" className={styles.actions}><button type="button" disabled={controlsDisabled||loading} onClick={refreshData}><PanelSymbol name="refresh"/>Bilgileri Yenile</button>{reportOnly&&<Link href="/raporlar"><PanelSymbol name="chart"/>Rapor Merkezi</Link>}{!reportOnly&&data.canManage&&<a href="#rate-form"><PanelSymbol name="award"/>Ürün Ve Kanal Primini Ayarla</a>}{!reportOnly&&<Link href="/primler"><PanelSymbol name="award"/>Önceki Prim Kayıtları</Link>}{!reportOnly&&data.canSeeAll&&<Link href="/primler/bayi"><PanelSymbol name="award"/>Bayi Primleri</Link>}</nav></header>
  {!data.canManage&&<div className={styles.notice}>Bu Ekranda Yetkiniz Kapsamındaki Hakedişler Gösterilir. Ürün, Kanal Ve Paylaşım Ayarlarını Yetkili Ana Hesap Düzenler.</div>}
  {accessError&&<p role="alert" className={`${styles.notice} ${styles.errorNotice}`}>{accessError}<button type="button" onClick={()=>void refreshAccess()}>Yetkileri Yeniden Kontrol Et</button></p>}
  {accessChecking&&<p role="status" className={styles.notice}>Yetkiler kontrol ediliyor; bilgileriniz korunuyor, işlem düğmeleri kısa süreliğine kapalı.</p>}
  {message&&<div className={`${styles.notice} ${messageKind==='error'?styles.errorNotice:messageKind==='warning'?styles.warningNotice:styles.successNotice}`} role={messageKind==='error'?'alert':'status'}>{message}</div>}
  <div className={styles.summary}><article><span>Seçilen Dönem Net Hakediş</span><strong>{money(net)}</strong></article><article><span>Ödendi Olarak Kaydedilen</span><strong>{money(paid)}</strong></article><article><span>Ödenmemiş Net Bakiye</span><strong>{money(unpaid)}</strong></article><article><label>Hakediş Ayı<input aria-label="Hakediş Ayı" type="month" value={month} onChange={e=>setMonth(e.target.value)}/></label><button type="button" onClick={()=>setMonth('')}>Tüm Dönemler</button><button type="button" disabled={controlsDisabled||loading||!entries.length} onClick={exportReport}>Excel&apos;e Aktar</button></article></div>
  <div className="analytics-grid"><MetricChart title="Kanal Bazında Net Hakediş" description="Seçili Dönem · Yalnız Erişim Yetkiniz Olan TL Hakedişleri · Ters Kayıtlar Dahil" currency="TRY" data={channels.map(([key,label])=>({label:label.split(' (')[0],value:entries.filter(row=>row.currency==='TRY'&&row.staff_channel_group===key).reduce((sum,row)=>sum+Number(row.amount),0)}))}/><MetricChart title="Hakediş Durumları" description="Seçili Dönem · Erişim Yetkiniz Olan Hakediş Kayıtlarının Adedi" variant="ring" data={Object.entries(entries.reduce<Record<string,number>>((map,row)=>{const key=labels[row.status]??row.status;map[key]=(map[key]??0)+1;return map;},{})).map(([label,value])=>({label,value}))}/></div>
  {role==='SUPER_ADMIN'&&data.canManage&&<RefundAudit/>}
  {!reportOnly&&data?.canManage&&<>
   <form className={styles.card} onSubmit={(e:FormEvent)=>{e.preventDefault();void save('channel-pools/settings');}}><h2>Prim Paylaşım Ayarları</h2><fieldset disabled={controlsDisabled} className={`${styles.grid} ${styles.formFields}`}>
    <label>Yönetici Paylaşım Sayısı<input required type="number" min="1" max="100" value={people.executiveCount} onChange={e=>setPeople(p=>({...p,executiveCount:Number(e.target.value)}))}/></label>
    <fieldset><legend>Pay Alacak Yöneticiler ({people.executiveIds.length} / {people.executiveCount})</legend><div className={styles.people}>{data.users.map(user=><label key={user.id}><input type="checkbox" checked={people.executiveIds.includes(user.id)} onChange={e=>setPeople(p=>({...p,executiveIds:e.target.checked?[...p.executiveIds,user.id]:p.executiveIds.filter(id=>id!==user.id)}))}/>{user.email}</label>)}</div></fieldset>
    <label>Müdür Hesabı<select required value={people.directorId} onChange={e=>setPeople(p=>({...p,directorId:e.target.value}))}><option value="">Müdürü Seçin</option>{data.users.filter(u=>!people.executiveIds.includes(u.id)).map(user=><option key={user.id} value={user.id}>{user.email}</option>)}</select></label>
   </fieldset><footer className={styles.actions}><button disabled={controlsDisabled||people.executiveIds.length!==people.executiveCount}>Paylaşım Ayarlarını Kaydet</button><span>Yönetici Toplamı Eşit Paylaşılır. Müdür Hakedişi Bölünmez.</span></footer></form>
   <form id="rate-form" className={styles.card} onSubmit={(e:FormEvent)=>{e.preventDefault();void save('channel-pools/rates');}}><h2>Ürün Ve Kanal Prim Tutarları</h2><fieldset disabled={controlsDisabled} className={`${styles.grid} ${styles.formFields}`}>
    <label>Ürün<select required value={rate.productId} onChange={e=>setRate(r=>({...r,productId:e.target.value}))}><option value="">Ürün Seçin</option>{data.products.map(p=><option key={p.id} value={p.id}>{p.name} · {p.sku}</option>)}</select></label>
    <label>Satış Kanalı<select value={rate.channelGroup} onChange={e=>setRate(r=>({...r,channelGroup:e.target.value}))}>{channels.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
    <label>Yönetici Toplam Prim / Adet (TL)<input required type="number" min="0" step="0.01" value={rate.executiveAmount} onChange={e=>setRate(r=>({...r,executiveAmount:e.target.value}))}/></label>
    <label>Müdür Prim / Adet (TL)<input required type="number" min="0" step="0.01" value={rate.directorAmount} onChange={e=>setRate(r=>({...r,directorAmount:e.target.value}))}/></label>
   </fieldset><footer className={styles.actions}><button disabled={controlsDisabled}>Prim Tutarlarını Kaydet</button><span>Tutarlar Sipariş Tarihindeki Ayarlara Göre Hesaplanır Ve Teslimatta Kesinleşir.</span></footer></form>
   {channels.map(([group,title])=><article className={styles.card} key={group}><h2>{title} · Prim Ayarları</h2><div className={styles.table}><table><thead><tr><th>Ürün Adı</th><th>Yönetici Toplam Prim / Adet</th><th>Müdür Prim / Adet</th><th>İşlem</th></tr></thead><tbody>{data.rates.filter(r=>r.channel_group===group).map(r=><tr key={r.id}><td>{r.product_name}<small>{r.sku}</small></td><td>{money(r.executive_amount)}</td><td>{money(r.director_amount)}</td><td><button type="button" disabled={controlsDisabled} onClick={()=>editRate(r)}>Prim Tutarlarını Düzenle</button></td></tr>)}{!data.rates.some(r=>r.channel_group===group)&&<tr><td colSpan={4}>Bu Kanal İçin Henüz Prim Tutarı Girilmedi.</td></tr>}</tbody></table></div></article>)}
  </>}
  {channels.map(([group,title])=>{
   const products=staffProductSummary(entries.filter(e=>e.staff_channel_group===group));
   return <article key={group} className={styles.card}><h2>{title} · Hakediş Dökümü</h2><div className={styles.table}><table><thead><tr><th>Ürün Adı</th><th>Teslim Edilen Satış Adedi</th>{data?.canSeeAll?<><th>Yönetici Net Toplam Hakediş</th><th>Müdür Net Hakediş</th></>:<th>Net Hakedişim</th>}</tr></thead><tbody>{[...products].map(([key,row])=><tr key={key}><td>{row.name}<small>{row.sku}</small></td><td>{row.quantity}</td>{data?.canSeeAll?<><td>{money(row.executive)}</td><td>{money(row.director)}</td></>:<td>{money(row.executive+row.director)}</td>}</tr>)}{!products.size&&<tr><td colSpan={data?.canSeeAll?4:3}>Seçilen Dönemde Prim Kaydı Yok.</td></tr>}</tbody></table></div></article>;
  })}
  <article className={styles.card}><h2>Sipariş Ve Ürün Bazlı Prim Hareketleri</h2>
  {!reportOnly&&role==='SUPER_ADMIN'&&data.canSeeAll&&<>
   <p>Bu işlem banka havalesi yapmaz. Ödemeyi yaptıktan sonra hesabı seçip ödendi kaydı oluşturun. Kesinti sonrası tutar, seçili ay dışındaki iadeleri de içerir.</p>
   {financeError&&<div className={`${styles.notice} ${styles.errorNotice}`} role="alert">Ödeme hesapları alınamadı: {financeError} Hakedişler ve prim ayarları kullanılabilir; ödeme kaydı için hesapları yeniden yükleyin.</div>}
   <div className={styles.actions}><label>Ödeme Hesabı<select disabled={controlsDisabled||financeLoading||!!financeError} value={account} onChange={e=>setAccount(e.target.value)}><option value="">Hesap Seçin</option>{financeAccounts.map(a=><option value={a.id} key={a.id}>{a.name}</option>)}</select></label><button type="button" disabled={controlsDisabled||financeLoading} onClick={()=>void refreshFinanceAccounts()}>{financeLoading?'Hesaplar Yükleniyor…':'Ödeme Hesaplarını Yenile'}</button>{!financeError&&!financeLoading&&!financeAccounts.length&&<p role="status">Kullanılabilir TL ödeme hesabı bulunmuyor.</p>}</div>
  </>}
  <div className={styles.table}><table><thead><tr><th>Tarih</th><th>Sipariş</th><th>Ürün</th><th>Adet</th><th>Kanal</th>{data?.canSeeAll&&<th>Alıcı / Görev</th>}<th>Hakediş</th><th>Durum</th><th>Ödeme Tarihi</th>{!reportOnly&&role==='SUPER_ADMIN'&&data.canSeeAll&&<th>İşlem</th>}</tr></thead><tbody>{entries.map(e=><tr key={e.id}><td>{new Date(e.created_at).toLocaleDateString('tr-TR',{timeZone:'Europe/Istanbul'})}</td><td>{e.order_number}</td><td>{e.product_name}<small>{e.sku}</small></td><td>{e.quantity}</td><td>{channels.find(c=>c[0]===e.staff_channel_group)?.[1]}</td>{data?.canSeeAll&&<td>{e.recipient_email}<small>{labels[e.staff_role]}</small></td>}<td>{money(e.amount)}{Number(e.refund_excess)>0?<strong role="alert">İade farkı {money(e.refund_excess!)} · Kesintiyi kontrol edin</strong>:e.entry_kind==='EARN'&&e.status==='CONFIRMED'&&<small>Kesinti Sonrası Ödenebilir: {payableStaffAmount(e)===null?'Doğrulanamadı':money(payableStaffAmount(e)!)}</small>}{e.status==='PAID'&&<small>Ödenen: {money(e.staff_paid_amount??e.amount)}</small>}{e.staff_role==='EXECUTIVE'&&<small>{e.staff_share_count} Eşit Paydan Biri</small>}</td><td>{labels[e.status]??e.status}{e.entry_kind==='REVERSAL'&&<small>{e.note}</small>}</td><td>{e.paid_at?new Date(e.paid_at).toLocaleDateString('tr-TR',{timeZone:'Europe/Istanbul'}):'—'}</td>{!reportOnly&&role==='SUPER_ADMIN'&&data.canSeeAll&&<td>{e.status==='CONFIRMED'&&e.entry_kind==='EARN'&&<button disabled={Number(e.refund_excess)>0||controlsDisabled||!account||financeLoading||!!financeError||!payableStaffAmount(e)||Number(payableStaffAmount(e))<=0} onClick={()=>void save(`entries/${e.id}/pay`)}>Ödendi Kaydet</button>}</td>}</tr>)}{!entries.length&&<tr><td colSpan={data.canSeeAll?(role==='SUPER_ADMIN'?10:9):8}>Seçilen Dönemde Prim Hareketi Yok.</td></tr>}</tbody></table></div></article>
 </section></main>;
}
