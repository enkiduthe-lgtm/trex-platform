'use client';
import {useState} from 'react';
import {api} from '../../lib/api';
import styles from './prim.module.css';

type Row = {
  order_number:string; archived:boolean; sku:string; pending:number; settled:number;
  role:string|null; recipient:string|null; currency:string|null; earned:string|null;
  paid?:string|null; paid_excess?:string|null; excess:string|null; status:string|null;
};
const roles:Record<string,string>={DEALER:'Bayi',EXECUTIVE:'Yönetici',DIRECTOR:'Müdür',LEGACY:'Eski kural'};
function result(row:Row){
  if(row.earned==null)return 'Prim kaydı yok';
  if(!row.settled)return 'İade bekliyor';
  if(row.status==='PAID'&&row.paid_excess==null)return 'Elle kontrol';
  if(row.excess==null||!Number.isFinite(Number(row.excess)))return 'Elle kontrol';
  if(Number(row.paid_excess)>0)return Number(row.excess)>0?'Eksik kesinti ve ödeme farkı':'Ödeme farkı';
  return Number(row.excess)>0?'Eksik kesinti':'Eksik kesinti yok';
}
function amount(value:string|null,currency:string|null){
  return value==null?'—':Number(value).toLocaleString('tr-TR',{minimumFractionDigits:2})+' '+(currency??'');
}
export function RefundAudit(){
  const [rows,setRows]=useState<Row[]|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [search,setSearch]=useState('');
  const [flagged,setFlagged]=useState(false);
  async function refresh(){
    if(busy)return;
    setBusy(true);setRows(null);setError('');
    try{
      const list=await api<Row[]>('/admin/commissions/refund-audit');
      if(!Array.isArray(list))throw new Error();
      setRows(list);
    }catch{setError('İade denetimi alınamadı. Lütfen tekrar deneyin.');}
    finally{setBusy(false);}
  }
  const review=(row:Row)=>Number(row.excess)>0||Number(row.paid_excess)>0||result(row)==='Elle kontrol';
  const visible=rows?.filter(r=>(!flagged||review(r))&&r.order_number.includes(search.trim()))??[];
  return <article className={styles.card}>
    <h2>İade ve prim denetimi</h2>
    <p>Arşiv dahil tüm dönemler taranır. Yalnız kesinleşmiş iadeler kesinti hesabına girer. Ödeme farkı, kayıtlı personel ödemesinin iade sonrası hakedişi aşan kısmıdır. Sonraki mahsupları ayrıca kontrol edin. İki farkı toplamayın.</p>
    <button type="button" disabled={busy} onClick={refresh}>{busy?'Kontrol ediliyor…':'Geçmiş iadeleri kontrol et'}</button>
    {error&&<p role="alert">{error}</p>}
    {rows&&<>
      <p role="status">{new Set(rows.map(r=>r.order_number)).size} sipariş · {rows.filter(r=>Number(r.excess)>0).length} eksik kesinti · {rows.filter(r=>Number(r.paid_excess)>0).length} ödeme farkı · {rows.filter(r=>result(r)==='Elle kontrol').length} elle kontrol</p>
      <label>Sipariş numarası <input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label>
      <label><input type="checkbox" checked={flagged} onChange={e=>setFlagged(e.target.checked)}/> Yalnız kontrol gerekenler</label>
      {!visible.length?<p>Gösterilecek satır yok.</p>:<div className={styles.table}><table>
        <thead><tr>{['Sipariş / SKU','Prim sahibi','Kesinleşen / Bekleyen adet','İlk prim','Eksik kesinti','Ödenen','Ödeme farkı','Sonuç'].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{visible.map((r,i)=><tr key={i}>
          <td>{r.order_number}{r.archived?' · Arşiv':''}<small>{r.sku}</small></td>
          <td>{r.role?roles[r.role]??r.role:'—'}<small>{r.recipient}</small></td>
          <td>{r.settled} / {r.pending}</td>
          <td>{amount(r.earned,r.currency)}{r.status==='PAID'&&<small>Ödendi kaydı var</small>}</td>
          <td>{amount(r.excess,r.currency)}</td>
          <td>{amount(r.paid??null,r.currency)}</td>
          <td>{amount(r.paid_excess??null,r.currency)}</td>
          <td>{review(r)?<strong>{result(r)}</strong>:result(r)}</td>
        </tr>)}</tbody>
      </table><small>Adetler her prim sahibi için aynı ürün satırını gösterir. Satırları toplamayın.</small></div>}
    </>}
  </article>;
}
