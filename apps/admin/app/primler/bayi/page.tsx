'use client';
import { PanelSymbol } from "../../components/panel-symbol";
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { AdminNav } from '../../components/admin-nav';
import { api, apiInView } from '../../lib/api';
import { createRequestGate } from '../../lib/async-controls';
type Row={id:string;company_name:string;dealer_code:string;amount:string;currency:string;status:string;due_date:string;scheduled_date?:string;dealer_active?:boolean;payment_allowed?:boolean;balance_sufficient?:boolean|null;account_holder:string;iban:string;created_at:string;paid_at:string|null;reference_number:string|null;note:string|null};
type Account={id:string;name:string;currency:string};
const statuses:Record<string,string>={REQUESTED:'Talep Edildi',APPROVED:'Onaylı · Havale Bekliyor',PAID:'Bankaya Yatırıldı',REJECTED:'Reddedildi',CANCELLED:'İptal Edildi'};
const money=(amount:string,currency:string)=>Number(amount).toLocaleString('tr-TR',{style:'currency',currency});
const records=(value:unknown,keys:string[]):value is Record<string,string>[]=>Array.isArray(value)&&value.every(row=>!!row&&typeof row==='object'&&keys.every(key=>typeof row[key]==='string'));
export default function DealerPayouts(){
 const [rows,setRows]=useState<Row[]>([]),[accounts,setAccounts]=useState<Account[]>([]),[role,setRole]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const [selectedAccounts,setSelectedAccounts]=useState<Record<string,string>>({}),[references,setReferences]=useState<Record<string,string>>({}),[notes,setNotes]=useState<Record<string,string>>({});
 const [filter,setFilter]=useState('OPEN'),[dueMonth,setDueMonth]=useState('');
 const actionLock=useRef(false);
 const alive=useRef(false),readLock=useRef(false),lifetime=useRef(0);
 const loadGate=useRef(createRequestGate());
 const [loading,setLoading]=useState(true),[loaded,setLoaded]=useState(false);
 const [checkedAt,setCheckedAt]=useState<number|null>(null);
 const [canApprove,setCanApprove]=useState(false);
 const current=useRef({loading,loaded,role,canApprove,rows,accounts,selectedAccounts,references,notes});
 current.current={loading,loaded,role,canApprove,rows,accounts,selectedAccounts,references,notes};
 async function load(afterWrite=false){
  if(!alive.current||readLock.current||actionLock.current&&!afterWrite)return false;
  readLock.current=true;
  const ticket=loadGate.current.begin();
  const active=()=>alive.current&&loadGate.current.isCurrent(ticket);
  current.current.loading=true;current.current.loaded=false;
  setLoading(true);
  setLoaded(false);setCanApprove(false);
  try {
   const {user}=await api<{user:{role:string}}>('/auth/me');
   if(!active())return false;
   if(!['SUPER_ADMIN','ADMIN','FINANCE'].includes(user?.role))throw new Error('Bu alan için yetkiniz bulunmuyor.');
   const profile=user.role==='ADMIN' ? await api<{configured:boolean;grants:string[]|null}>('/admin/access/me') : undefined;
   if(!active())return false;
   if(user.role==='ADMIN'&&(!profile||typeof profile.configured!=='boolean'||!(profile.grants===null||Array.isArray(profile.grants)&&profile.grants.every(value=>typeof value==='string'))))throw new Error('Yönetici yetkileri doğrulanamadı. Bilgileri yeniden yükleyin.');
   const allowed=(action:string)=>user.role!=='ADMIN'||!profile?.configured||
     Boolean(profile.grants?.includes('COMMISSIONS.VIEW')&&profile.grants.includes(`COMMISSIONS.${action}`));
   const approve=allowed('APPROVE');
   const [list,bank]=await Promise.allSettled([
    api<Row[]>('/admin/dealer-payouts'),
    approve ? api<Account[]>('/admin/dealer-payouts/payment-accounts') : Promise.resolve([]),
   ]);
   if(!active())return false;
   const invalidList=list.status==='fulfilled'&&(!records(list.value,['id','company_name','dealer_code','amount','currency','status','due_date','account_holder','iban','created_at'])||!list.value.every(row=>row.id&&Object.hasOwn(statuses,row.status)&&/^\d+(?:\.\d{1,2})?$/.test(row.amount)&&Number.isFinite(Number(row.amount))&&/^[A-Z]{3}$/.test(row.currency)));
   const invalidAccounts=bank.status==='fulfilled'&&!records(bank.value,['id','name','currency']);
   if(invalidList||invalidAccounts)throw new Error('Prim talepleri ve işlem seçenekleri doğrulanamadı.');
   setRows(list.status==='fulfilled'?list.value:[]);
   setAccounts(bank.status==='fulfilled'?bank.value:[]);
   setRole(user.role);
   setCanApprove(approve);
   setLoaded(list.status==='fulfilled');
   setCheckedAt(list.status==='fulfilled'?Date.now():null);
   const unavailable=[list,bank].flatMap((result,index)=>result.status==='rejected'?[['prim talepleri','ödeme hesapları'][index]]:[]);
   if(unavailable.length)throw new Error(`Yüklenemeyen bilgiler: ${unavailable.join(', ')}.`);
   return true;
  } catch(error){if(active())throw error;return false;} finally {
   if(active()){readLock.current=false;current.current.loading=false;setLoading(false);}
  }
 }
 useEffect(()=>{
  const gate=loadGate.current;
  alive.current=true;
  const epoch=lifetime.current;
  void load().catch(e=>{if(alive.current&&epoch===lifetime.current)setMessage(e instanceof Error?e.message:'Talepler Yüklenemedi.');});
  const recheck=()=>{if(document.visibilityState==='visible'&&!actionLock.current&&!readLock.current){
    void load().catch(error=>{if(alive.current&&epoch===lifetime.current)setMessage(error instanceof Error?error.message:'Bakiye doğrulanamadı.');});
  }};
  document.addEventListener('visibilitychange',recheck);
  return ()=>{document.removeEventListener('visibilitychange',recheck);alive.current=false;lifetime.current++;readLock.current=false;gate.invalidate();};
 },[]);
 async function refresh(){
  if(!alive.current||actionLock.current||readLock.current)return;
  const epoch=lifetime.current;setMessage('');
  try{await load();}catch(error){if(alive.current&&epoch===lifetime.current)setMessage(error instanceof Error?error.message:'Talepler yüklenemedi.');}
 }
 async function act(path:string,body:unknown){
  const view=current.current;
  if(!alive.current||actionLock.current||readLock.current||view.loading||!view.loaded)return;
  if(!body||typeof body!=='object'||Array.isArray(body))return;
  const value=body as Record<string,unknown>;
  const match=path.match(/^\/admin\/dealer-payouts\/([^/]+)\/(decision|paid)$/);
  const row=match&&view.rows.find(row=>row.id===match[1]);
  if(!match||!row||!view.canApprove)return;
  if(match[2]==='decision'){
   if(!['SUPER_ADMIN','ADMIN'].includes(view.role)||value.note!==view.notes[row.id]||!(value.status==='APPROVED'&&row.status==='REQUESTED'&&row.dealer_active===true&&row.balance_sufficient===true||value.status==='REJECTED'&&['REQUESTED','APPROVED'].includes(row.status)))return;
  }else if(row.status!=='APPROVED'||row.dealer_active!==true||row.balance_sufficient!==true||row.payment_allowed!==true||value.accountId!==view.selectedAccounts[row.id]||value.referenceNumber!==view.references[row.id]||!view.accounts.some(account=>account.id===value.accountId&&account.currency===row.currency)||typeof value.referenceNumber!=='string'||!value.referenceNumber.trim()||value.referenceNumber.length>160)return;
  const epoch=lifetime.current;
  const active=()=>alive.current&&epoch===lifetime.current;
  actionLock.current=true;setBusy(true);setMessage('');
  let saved=false;
  try{
   await apiInView(active,path,{method:'POST',body:JSON.stringify(body)});
   if(!active())return;
   saved=true;await load(true);if(active())setMessage('İşlem Kaydedildi.');
  }catch(e){
   if(!active())return;
   const explanation=e instanceof Error?e.message:'İşlem tamamlanamadı.';
   if(!saved){try{await load(true);}catch{}}
   if(active())setMessage([saved?'İşlem kaydedildi.': 'İşlem sonucu doğrulanamadı; güncel kayıtları kontrol edin.',explanation].join(' '));
  }
  finally{actionLock.current=false;if(active())setBusy(false);}
 }
 const shown=(loaded ? rows : []).filter(row=>(filter==='ALL'||(filter==='OPEN'?['REQUESTED','APPROVED'].includes(row.status):row.status===filter))&&(!dueMonth||(row.scheduled_date ?? row.due_date).slice(0,7)===dueMonth));
 return <main><AdminNav/><section className="finance-workspace"><h1><PanelSymbol name="award"/>Bayi Prim Talepleri Ve Ödemeler</h1><nav data-panel-box="tabs" className="finance-nav"><Link href="/primler"><PanelSymbol name="award"/>Personel Ve Yönetici Primleri</Link><Link href="/bayiler"><PanelSymbol name="users"/>Bayiler</Link></nav><p>Önceki Ay Kesinleşen Primler İçin Ödeme Günü Ayın 5’idir. Havale Bu Ekrandan Gönderilmez. Havale Yapıldıktan Sonra Hesap Ve Referans Girilerek Ödendi Kaydı Oluşturulur. Ödenmeyen Talepler Ve Talep Edilmeyen Primler Korunur. İade kargo ücreti bayiden kesilmez.</p>{message&&<p role="status" className="notice">{message}</p>}<section className="form-card dealer-toolbar"><label>Talep Durumu<select value={filter} onChange={e=>setFilter(e.target.value)}><option value="OPEN">Bekleyen Talepler</option><option value="ALL">Tüm Talepler</option>{Object.entries(statuses).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label><label>Planlanan Ödeme Ayı<input type="month" value={dueMonth} onChange={e=>setDueMonth(e.target.value)}/></label><button disabled={busy||loading} onClick={()=>void refresh()}>Bakiyeleri Yenile</button>
 {loaded&&checkedAt&&<small>Son kontrol {new Date(checkedAt).toLocaleString('tr-TR',{timeZone:'Europe/Istanbul'})} · Havale öncesinde bakiyeleri yenileyin.</small>}</section>
 <section className="table-card"><div className="table-wrap"><table><thead><tr>{['Bayi','Talep Tarihi','Ödeme Günü','Tutar','Hesap Adı / IBAN','Durum','İşlemler'].map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>{shown.map(row=><tr key={row.id}><td>{row.company_name}<small>{row.dealer_code}</small></td><td>{new Date(row.created_at).toLocaleString('tr-TR')}</td><td>{row.scheduled_date ?? row.due_date.slice(0,10)}</td><td>{money(row.amount,row.currency)}</td><td>{row.account_holder}<small>{row.iban}</small></td><td>{statuses[row.status]??row.status}{['REQUESTED','APPROVED'].includes(row.status)&&row.dealer_active!==true&&<strong role="alert">{row.dealer_active===false?'Bayi pasif veya arşivlenmiş.':'Bayi durumu doğrulanamadı.'} Havale yapmayın.</strong>}{['REQUESTED','APPROVED'].includes(row.status)&&typeof row.balance_sufficient!=='boolean'&&<strong role="alert">Bakiye doğrulanamadı. Havale yapmayın.</strong>}{row.balance_sufficient===false&&<strong role="alert">Güncel prim bakiyesi yetersiz. Havale yapmayın. İade ve kesintileri kontrol edin.</strong>}{row.paid_at&&<small>{new Date(row.paid_at).toLocaleString('tr-TR')} · {row.reference_number}</small>}</td><td><div className="button-row">{['REQUESTED','APPROVED'].includes(row.status)&&canApprove&&['ADMIN','SUPER_ADMIN'].includes(role)&&<><input aria-label="Talep Notu" maxLength={500} placeholder="Not" value={notes[row.id]??''} onChange={e=>setNotes({...notes,[row.id]:e.target.value})}/>{row.status==='REQUESTED'&&<button disabled={busy||row.dealer_active!==true||row.balance_sufficient!==true} onClick={()=>void act(`/admin/dealer-payouts/${row.id}/decision`,{status:'APPROVED',note:notes[row.id]})}>Talebi Onayla</button>}<button disabled={busy} className="secondary" onClick={()=>void act(`/admin/dealer-payouts/${row.id}/decision`,{status:'REJECTED',note:notes[row.id]})}>Reddet / Ayrılan Primi Serbest Bırak</button></>}{row.status==='APPROVED' && row.dealer_active===true&&row.balance_sufficient===true && row.payment_allowed === false && <small>Ödeme için {row.scheduled_date ?? row.due_date.slice(0,10)} bekleniyor.</small>}{row.status==='APPROVED' && row.dealer_active===true&&row.balance_sufficient===true && canApprove && row.payment_allowed === true && <><select aria-label="Ödeme Yapılan Hesap" value={selectedAccounts[row.id]??''} onChange={e=>setSelectedAccounts({...selectedAccounts,[row.id]:e.target.value})}><option value="">Ödeme Yapılan Hesap</option>{accounts.filter(a=>a.currency===row.currency).map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select><input aria-label="Havale Referansı" maxLength={160} placeholder="Havale Referansı / Dekont No" value={references[row.id]??''} onChange={e=>setReferences({...references,[row.id]:e.target.value})}/><button disabled={busy||loading||!loaded||!accounts.some(account=>account.id===selectedAccounts[row.id]&&account.currency===row.currency)||!references[row.id]?.trim()} onClick={()=>void act(`/admin/dealer-payouts/${row.id}/paid`,{accountId:selectedAccounts[row.id],referenceNumber:references[row.id]})}>Havaleyi Yaptım · Ödendi Kaydet</button></>}</div></td></tr>)}{!shown.length&&<tr><td colSpan={7}>{loading ? "Prim talepleri yükleniyor…" : loaded ? "Bu filtrede prim talebi yok." : "Prim talepleri yüklenemedi."}</td></tr>}</tbody></table></div></section>

 </section></main>;
}
