'use client';
import {useState} from 'react';
import {api} from '../../lib/api';
import styles from './prim.module.css';

import {type Row,roles,inspect,amount,money,differences} from '../../lib/refund-review';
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
  const visible=rows?.filter(r=>r.order_number.includes(search.trim())&&(!flagged||inspect(r).review))??[];
  const totals=differences(visible);
  return <article className={styles.card}>
    <h2>İptal, iade ve prim denetimi</h2>
    <p>Arşiv dahil tüm dönemler taranır. İptalde prim yazılmış ürünün tüm adedi, iadede yalnız kesinleşen adet hesaba girer. Bekleyen talepler kesilmez. Ödeme farkı, kayıtlı personel ödemesinin kalan hakedişi aşan kısmıdır. Sonraki mahsupları ayrıca kontrol edin. Farkları toplamayın.</p>
    <button type="button" disabled={busy} onClick={refresh}>{busy?'Kontrol ediliyor…':'İptal ve iadeleri kontrol et'}</button>
    {error&&<p role="alert">{error}</p>}
    {rows&&<>
      <label>Sipariş numarası <input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label>
      <label><input type="checkbox" checked={flagged} onChange={e=>setFlagged(e.target.checked)}/> Yalnız kontrol gerekenler</label>
      <p role="status">{new Set(visible.map(r=>r.order_number)).size} sipariş · {visible.length} satır · {visible.filter(r=>inspect(r).review).length} kontrol gerektiren satır · {visible.filter(r=>r.invalid_quantity).length} adet uyarısı</p>
      {totals.length>0&&<div className={styles.table}><table>
        <caption>Seçili kayıtlardaki bilinen farklar · Adet uyarısı olan satırlar hariç</caption>
        <thead><tr><th>Prim sahibi</th><th>Eksik kesinti</th><th>Fazla kesinti</th><th>Ödeme farkı</th></tr></thead>
        <tbody>{totals.map(t=><tr key={t.role+'/'+t.currency}><td>{roles[t.role]??t.role}</td>
          <td>{t.missing?money(t.missing,t.currency):'—'}</td><td>{t.extra?money(t.extra,t.currency):'—'}</td>
          <td>{t.payment?money(t.payment,t.currency):'—'}</td></tr>)}</tbody>
      </table></div>}
      {!visible.length?<p>Gösterilecek satır yok.</p>:<div className={styles.table}><table>
        <thead><tr>{['Sipariş / SKU','Prim sahibi','Kesinleşen / Bekleyen adet','İlk prim','Eksik kesinti','Fazla kesinti','Ödenen','Ödeme farkı','Sonuç'].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{visible.map((r,i)=><tr key={i}>
          <td>{r.order_number}{r.archived?' · Arşiv':''}<small>{r.sku} · {r.cancelled?'İptal':'İade'}</small></td>
          <td>{r.role?roles[r.role]??r.role:'—'}<small>{r.recipient}</small></td>
          <td>{r.settled} / {r.pending}</td>
          <td>{amount(r.earned,r.currency)}{r.status==='PAID'&&<small>Ödendi kaydı var</small>}</td>
          <td>{amount(r.excess,r.currency)}</td>
          <td>{amount(r.over_deducted??null,r.currency)}</td>
          <td>{amount(r.paid??null,r.currency)}</td>
          <td>{amount(r.paid_excess??null,r.currency)}</td>
          <td>{inspect(r).review?<strong>{inspect(r).label}</strong>:inspect(r).label}</td>
        </tr>)}</tbody>
      </table><small>Adetler her prim sahibi için aynı ürün satırını gösterir. Satırları toplamayın.</small></div>}
    </>}
  </article>;
}
