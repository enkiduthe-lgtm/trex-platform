'use client';
import { PanelSymbol } from "../../components/panel-symbol";
import {useEffect,useState} from 'react';
import Link from 'next/link';
import {AdminNav} from '../../components/admin-nav';
import {api,ApiError} from '../../lib/api';
import {downloadXlsx} from '../../lib/xlsx';
import {useOrderPermissions} from '../../lib/use-order-permissions';
import s from './report.module.css';

type Detail={gross:number|null;fee:number|null;paid:number|null;paidOn:string|null;due:string|null;method:string;payer:string;cancelled:boolean|null};
type Row={id:string;order_id:string;order_number:string;provider_reference:string;tracking_number:string|null;status:string;created:string;delivered:string|null;details:Detail|null;issue:string|null;checked_at:string|null;settlement_id:string|null;bank_ref:string|null;bank_day:string|null;returned:boolean;cancelled:boolean;changed:boolean;archived:boolean};
type Bank={id:string;name:string;reference_number:string|null;paid_at:string;gross:string;shipping:string;other:string;net:string};
type Report={rows:Row[];payments:Bank[];configured:boolean;automatic:boolean};
const money=(n?:number|null)=>n==null?'—':(n/100).toLocaleString('tr-TR',{style:'currency',currency:'TRY'});
const date=(d?:string|null)=>d?d.slice(0,10).split('-').reverse().join('.'):'—';
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Istanbul'}).format(new Date());
const shift=(d:string,n:number)=>new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10);
const diff=(d?:Detail|null)=>d?.gross!=null&&d.paid!=null&&d.paidOn?d.gross-d.paid:null;
function state(r:Row,now:string){
 const d=r.details;
 if(r.issue||r.changed)return 'Kontrol gerekli';
 if(r.cancelled||r.returned||d?.cancelled)return 'İptal / iade';
 if(!d)return 'Sorgulanmadı';
 if(r.settlement_id)return 'Eşleşti';
 if(d.paidOn)return d.paid&&d.gross&&d.paid<=d.gross&&d.cancelled===false?'Banka bekleniyor':'Kontrol gerekli';
 if(!d.gross)return 'Tahsilat bildirilmedi';
 if(!d.due)return 'Vade yok';
 return d.due<now?'Vadesi geçti':d.due===now?'Bugün vadeli':'Bekleniyor';
}
const fields=['Sipariş','Takip no','Durum','Gönderi kaydı','Teslim','Vade','Aras ödeme','Banka kaydı','Tahsilat türü','Ödeyen','Brüt TL','Kargo KDV hariç TL','Aras ödeme TL','Brüt farkı TL','Banka referansı','Uyarı'];
const value=(v?:number|null)=>v==null?null:v/100;
export default function ArasFinance(){
 const {role,loading}=useOrderPermissions();
 const [data,set]=useState<Report|null>(null),[busy,wait]=useState(false),[msg,say]=useState('');
 const [from,start]=useState(''),[to,end]=useState(''),[by,field]=useState('created'),[search,find]=useState(''),[status,filter]=useState('');
 const [ids,pick]=useState<string[]>([]),[bank,choose]=useState('');
 const now=today();
 async function load(){
   const next=await api<Report>('/admin/finance/aras');
   set(next);pick([]);choose('');
 }
 useEffect(()=>{if(role!=='SUPER_ADMIN'){set(null);return;}
   let live=true;
   api<Report>('/admin/finance/aras').then(d=>{if(live)set(d);}).catch(()=>{if(live)say('Rapor alınamadı. Tekrar deneyin.');});
   return ()=>{live=false;};
 },[role]);
 if(loading||role!=='SUPER_ADMIN')return <main><AdminNav/><p>{loading?'Yükleniyor…':'Bu raporu yalnızca müdür görüntüleyebilir.'}</p></main>;
 const all=data?.rows??[];
 const rows=all.filter(r=>{
   const d=by==='due'?r.details?.due:by==='paid'?r.details?.paidOn:by==='delivered'?r.delivered:by==='bank'?r.bank_day:r.created;
   return (!from||!!d&&d>=from)&&(!to||!!d&&d<=to)&&(!status||state(r,now)===status)&&
    [r.order_number,r.tracking_number,r.provider_reference,r.bank_ref].some(x=>x?.toLowerCase().includes(search.trim().toLowerCase()));
 });
 const chosen=rows.filter(r=>ids.includes(r.id));
 const payment=data?.payments.find(p=>p.id===bank);
 const sum=(list:Row[],key:'gross'|'fee'|'paid')=>list.reduce((n,r)=>n+(r.details?.[key]??0),0);
 const valid=rows.filter(r=>!r.issue&&!r.changed&&!r.cancelled&&!r.returned&&!r.details?.cancelled);
 const due=valid.filter(r=>r.details?.due&&!r.details.paidOn&&!r.settlement_id);
 const eligible=chosen.length>0&&chosen.every(r=>state(r,now)==='Banka bekleniyor'&&r.status==='DELIVERED');
 const matches=eligible&&payment&&Math.round(Number(payment.net)*100)===sum(chosen,'paid')&&Math.round(Number(payment.gross)*100)===sum(chosen,'gross');
 function clear(){pick([]);choose('');}
 async function action(kind:'refresh'|'match'|'load'){
   if(busy)return;
   if(kind==='match'&&(!matches||!window.confirm(chosen.length+' gönderiyi '+money(sum(chosen,'paid'))+' tutarındaki banka kaydıyla eşleştiriyorsunuz. Dekontu kontrol ettiniz mi?')))return;
   wait(true);say('');
   try{
     let message='Rapor yenilendi.';
     if(kind!=='load'){
       const res=await api<{updated:number;failed:number;matched:number}>('/admin/finance/aras/'+kind,{method:'POST',body:JSON.stringify({ids:chosen.map(r=>r.id),...(kind==='match'?{settlement:bank}:{})})});
       message=kind==='match'?res.matched+' gönderi eşleşti. Yeni gelir yazılmadı.':res.updated+' güncellendi · '+res.failed+' kontrol gerekli';
     }
     await load();say(message);
   }catch(e){say(e instanceof ApiError?e.message:'Sonuç doğrulanamadı. Raporu yenileyin.');}
   finally{wait(false);}
 }
 function cells(r:Row){
   const d=r.details;
   return [r.order_number,r.tracking_number,state(r,now),date(r.created),date(r.delivered),date(d?.due),date(d?.paidOn),date(r.bank_day),
     d?.method==='1'?'Nakit':d?.method==='6'?'Kart':d?.method||'—',d?.payer||'—',value(d?.gross),value(d?.fee),value(d?.paid),value(diff(d)),r.bank_ref,r.issue||(r.changed?'Eşleşme sonrası veri değişti':'')];
 }
 return <main><AdminNav/><div className={s.wrap}>
 <header><small>FİNANS / ARAS KARGO</small><h1><PanelSymbol name="bank"/>Finans ve mutabakat</h1>
 <p>Aras ödeme bildirimi bankaya para girdiğini doğrulamaz. Bankada gördüğünüz ödemeyi <Link href="/finans/kargo-tahsilat">Kargo Tahsilat Planı</Link> üzerinden kaydedin.</p>
 <b>{!data?'':!data.configured?'Aras bağlantı ayarları eksik':data.automatic?'Otomatik sorgu açık':'Manuel sorgu'}</b></header>
 <section className={s.filters}>
 <label>Tarih ölçütü<select value={by} onChange={e=>{field(e.target.value);clear();}}><option value="created">Gönderi kaydı</option><option value="delivered">Teslim</option><option value="due">Vade</option><option value="paid">Aras ödeme</option><option value="bank">Banka kaydı</option></select></label>
 <label>Başlangıç<input type="date" value={from} onChange={e=>{start(e.target.value);clear();}}/></label>
 <label>Bitiş<input type="date" value={to} onChange={e=>{end(e.target.value);clear();}}/></label>
 <label>Durum<select value={status} onChange={e=>{filter(e.target.value);clear();}}><option value="">Tümü</option>{Array.from(new Set(all.map(r=>state(r,now)))).map(v=><option key={v}>{v}</option>)}</select></label>
 <label>Sipariş / takip / MÖK<input value={search} onChange={e=>{find(e.target.value);clear();}}/></label>
 <button onClick={()=>{start(now);end(now);clear();}}>Bugün</button>
 <button onClick={()=>{start(now.slice(0,7)+'-01');end(shift(new Date(Date.UTC(+now.slice(0,4),+now.slice(5,7),1)).toISOString().slice(0,10),-1));clear();}}>Bu ay</button>
 <button onClick={()=>{start('');end('');filter('');find('');clear();}}>Tüm dönemler</button>
 </section>
 {from&&to&&from>to&&<p role="alert">Başlangıç tarihi bitişten sonra olamaz.</p>}
 <div className={s.cards}>{[
 ['Bugün vadeli',sum(due.filter(r=>r.details?.due===now),'gross')],
 ['Yarın vadeli',sum(due.filter(r=>r.details?.due===shift(now,1)),'gross')],
 ...[7,30].map(n=>[n+' gün içinde',sum(due.filter(r=>r.details!.due!>=now&&r.details!.due!<shift(now,n)),'gross')]),
 ['Vadesi geçmiş',sum(due.filter(r=>r.details!.due!<now),'gross')],
 ['Aras ödeme bildirimi',sum(valid.filter(r=>r.details?.paidOn),'paid')],
 ['Kargo · KDV hariç',sum(valid.filter(r=>/^(ÜG|UG)$/i.test(r.details?.payer??'')),'fee')]
 ].map(([label,n])=><article key={label}><small>{label}</small><strong>{data?money(Number(n)):'—'}</strong></article>)}</div>
 <p>Vadeler seçili kayıtlardaki brüt tutarlardır. 7 ve 30 gün bugünü içerir. Kargo toplamına yalnız gönderici ödemeli (ÜG) bedeller girer. Eksik bilgiler, hatalı kayıtlar ve iptaller toplamlara katılmaz. Brüt farkı tüm kesintileri içerebilir.</p>
 <div className={s.actions}>
 <button disabled={busy} onClick={()=>action('load')}>Raporu yenile</button>
 <button disabled={busy||!rows.length} onClick={()=>pick(rows.slice(0,20).map(r=>r.id))}>İlk 20 kaydı seç</button>
 <button disabled={busy||!data?.configured||!chosen.length||chosen.length>20} onClick={()=>action('refresh')}>Aras’tan sorgula ({chosen.length}/20)</button>
 <button disabled={!rows.length} onClick={()=>downloadXlsx('aras-finans.xlsx','Aras Finans',[fields,...rows.map(cells)])}><PanelSymbol name="download"/>Excel indir</button>
 <button onClick={()=>window.print()}>Yazdır / PDF</button>
 </div>
 {msg&&<p role="status">{msg}</p>}
 {chosen.length>0&&<section className={s.actions}><b>{chosen.length} seçili · Brüt {money(sum(chosen,'gross'))} · Ödeme {money(sum(chosen,'paid'))}</b>
 <select aria-label="Banka tahsilatı" value={bank} onChange={e=>choose(e.target.value)}><option value="">Aras banka kaydı seçin</option>{data?.payments.map(p=><option key={p.id} value={p.id}>{p.name} · {date(p.paid_at)} · {p.reference_number} · {money(Math.round(+p.net*100))}</option>)}</select>
 <button disabled={!matches||busy} onClick={()=>action('match')}>Banka kaydıyla eşleştir</button><button onClick={clear}>Seçimi temizle</button>
 {payment&&<small>Banka planı · Brüt {payment.gross} TL · Kargo {payment.shipping} TL · Diğer {payment.other} TL · Net {payment.net} TL</small>}
 {!eligible?<small>Yalnız teslim edilmiş ve Aras ödemesi bildirilmiş gönderiler eşleştirilebilir.</small>:payment&&!matches?<small>Brüt veya net tutar uyuşmuyor.</small>:null}</section>}
 <h2>Gönderiler · {rows.length}</h2>
 <div className={s.scroll}><table><thead><tr><th>Seç</th>{fields.map(h=><th key={h}>{h}</th>)}<th>Son sorgu</th></tr></thead><tbody>
 {rows.map(r=><tr key={r.id} data-warn={!!r.issue||r.changed||state(r,now)==='Vadesi geçti'}><td><input aria-label={r.order_number} type="checkbox" checked={ids.includes(r.id)} onChange={e=>pick(e.target.checked?[...ids,r.id]:ids.filter(x=>x!==r.id))}/></td>
 {cells(r).map((v,i)=><td key={i}>{i===0?<Link href={'/siparisler/'+r.order_id}>{v}{r.archived?' · Arşiv':''}</Link>:typeof v==='number'?money(Math.round(v*100)):v??'—'}</td>)}
 <td>{r.checked_at?new Date(r.checked_at).toLocaleString('tr-TR',{timeZone:'Europe/Istanbul'}):'—'}</td></tr>)}
 </tbody></table></div>{!rows.length&&<p>{data?'Filtreye uygun gönderi yok.':'Rapor bekleniyor.'}</p>}
 </div></main>;
}
