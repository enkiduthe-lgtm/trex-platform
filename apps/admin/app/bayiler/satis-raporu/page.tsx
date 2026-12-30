'use client';
import { PanelSymbol } from "../../components/panel-symbol";
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { AdminNav } from '../../components/admin-nav';
import { api } from '../../lib/api';
import { downloadXlsx } from '../../lib/xlsx';
import { countsTowardSales, currencyTotals } from '../../lib/report-totals';
import { financeDateTime } from '../../lib/finance-report';
import { DealerSale, groupDealerSales } from '../../lib/dealer-sales-report';

type Dealer={id:string;code:string;company_name:string;status:string};
type Filters={dateFrom:string;dateTo:string;dealerId:string;product:string;status:string};
const statusLabels:Record<string,string>={PENDING_PAYMENT:'Ödeme Bekliyor',PAID:'Onaylandı',PROCESSING:'Hazırlanıyor',REGISTERED:'Kargo Kaydı Hazır',SHIPPED:'Kargoda',DELIVERED:'Teslim Edildi',CARRIER_RETURN:'Kargo İadesi',CANCELLED:'İptal Edildi',REFUNDED:'İade Edildi'};
const paymentLabels:Record<string,string>={PENDING:'Bekliyor',SUCCEEDED:'Ödendi',FAILED:'Başarısız',REFUNDED:'İade Edildi'};
const money=(amount:string,currency:string)=>Number(amount).toLocaleString('tr-TR',{style:'currency',currency});
const date=(days=0)=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Istanbul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(Date.now()-days*86400000));
export default function DealerSalesReport(){
 const [dealers,setDealers]=useState<Dealer[]>([]),[rows,setRows]=useState<DealerSale[]>([]);
 const [filters,setFilters]=useState<Filters>({dateFrom:date(29),dateTo:date(),dealerId:'',product:'',status:''}),[loaded,setLoaded]=useState<Filters|null>(null);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');const requestId=useRef(0);
 async function load(snapshot:Filters){if(!snapshot.dateFrom||!snapshot.dateTo||snapshot.dateFrom>snapshot.dateTo){setMessage('Geçerli Bir Tarih Aralığı Seçin.');return;}const id=++requestId.current;setBusy(true);setRows([]);setLoaded(null);setMessage('');try{const items=await api<DealerSale[]>(`/admin/dealers/sales-report-detail?${new URLSearchParams(snapshot)}`);if(id===requestId.current){setRows(items);setLoaded(snapshot);}}catch(error){if(id===requestId.current)setMessage(error instanceof Error?error.message:'Bayi Satış Raporu Yüklenemedi.');}finally{if(id===requestId.current)setBusy(false);}}
 useEffect(()=>{void api<Dealer[]>('/admin/dealers').then(setDealers).catch(error=>setMessage(error instanceof Error?error.message:'Bayi Listesi Yüklenemedi.'));void load(filters);return ()=>{requestId.current++;};},[]);
 const valid=rows.filter(countsTowardSales),totals=currencyTotals(valid.map(row=>({currency:row.currency,amount:row.line_total})));
 const hasNet = rows.length > 0 && rows.every(row=>row.net_quantity!==undefined&&row.net_line_total!==undefined);
 const netTotals = hasNet ? currencyTotals(rows.map(row=>({currency:row.currency,amount:row.net_line_total??'0'}))) : [];
 const filtersChanged=loaded!==null && (Object.keys(filters) as (keyof Filters)[]).some(key=>filters[key]!==loaded[key]);
 const canExport=!busy && loaded!==null && !filtersChanged && rows.length>0;
 function exportReport(mode:'detail'|'dealer'|'product'|'day'){
  if(!canExport||!loaded)return;
  const metadata:(string|number)[][]=[['Başlangıç',loaded.dateFrom],['Bitiş',loaded.dateTo],['Bayi',loaded.dealerId?dealers.find(d=>d.id===loaded.dealerId)?.company_name??loaded.dealerId:'Tüm Bayiler'],['Ürün Filtresi',loaded.product],['Durum',statusLabels[loaded.status]??'Tüm Durumlar'],['Not','Net ürün adedi ve tutarından kesinleşmiş iadeler düşülür. Kargo ve hizmet bedelleri ürün tutarlarına dahil değildir.'],[]];
  const data:(string|number)[][]=mode==='detail'?
   [['Bayi','Siparişte Kaydedilmiş Seviye','Tarih','Sipariş','Ürün','SKU','Brüt Adet','Birim Fiyat','Brüt Ürün Tutarı','Net Adet','Net Ürün Tutarı','Para Birimi','Ödeme Durumu','Sipariş Durumu','Finans İadesi Bekleyen Adet'],...rows.map(r=>[r.company_name,r.dealer_level_name??'Sipariş Seviyesi Kaydedilmemiş',financeDateTime(r.created_at),r.order_number,r.product_name,r.sku,r.quantity,Number(r.unit_amount),Number(r.line_total),r.net_quantity??'',r.net_line_total===undefined?'':Number(r.net_line_total),r.currency,paymentLabels[r.payment_status]??r.payment_status,statusLabels[r.status]??r.status,r.pending_refund_quantity??''])]:
   [['Grup','Sipariş Seviyesi','Durum','Para Birimi','Sipariş Sayısı','Brüt Adet','Brüt Ürün Tutarı','Net Adet','Net Ürün Tutarı'],...groupDealerSales(rows,mode).map(r=>[r.label,r.level,statusLabels[r.status]??r.status,r.currency,r.orderCount,r.quantity,Number(r.amount),hasNet?r.netQuantity:'',hasNet?Number(r.netAmount):''])];
  data.push([],['İptal ve Tam İadeler Hariç Ürün Satış Toplamları','Para Birimi','Tutar'],...totals.map(t=>['Toplam',t.currency,Number(t.amount)]));
  if(hasNet)data.push([],['Net Ürün Tutarı','Para Birimi','Tutar'],...netTotals.map(t=>['Toplam',t.currency,Number(t.amount)]));
  downloadXlsx(`bayi-${mode}-${loaded.dateFrom}-${loaded.dateTo}.xlsx`,'Bayi Satış Raporu',[...metadata,...data]);
 }
 return <main><AdminNav/><section className="dealer-workspace"><h1><PanelSymbol name="chart"/>Bayi Satış Raporu</h1><p>Her Ürün Ayrı Satırdadır. Sipariş Anındaki Fiyatlar Kullanılır. Seviye Bilgisi Sipariş Kaydından Alınır; Bulunamayan Geçmiş Seviye Bugünkü Seviyeyle Doldurulmaz.</p><nav data-panel-box="tabs" className="finance-nav"><Link href="/bayiler"><PanelSymbol name="users"/>Bayiler</Link><Link href="/raporlar"><PanelSymbol name="chart"/>Rapor Merkezi</Link></nav>
 <form className="form-card" onSubmit={e=>{e.preventDefault();void load({...filters});}}><div className="form-grid">
 <label>Başlangıç Tarihi<input required type="date" value={filters.dateFrom} onChange={e=>setFilters(f=>({...f,dateFrom:e.target.value}))}/></label><label>Bitiş Tarihi<input required type="date" value={filters.dateTo} onChange={e=>setFilters(f=>({...f,dateTo:e.target.value}))}/></label>
 <label>Bayi<select value={filters.dealerId} onChange={e=>setFilters(f=>({...f,dealerId:e.target.value}))}><option value="">Tüm Bayiler</option>{dealers.map(d=><option key={d.id} value={d.id}>{d.company_name} · {d.code}{d.status==='ACTIVE'?'':' · Pasif / Başvuru'}</option>)}</select></label>
 <label>Ürün / SKU<input value={filters.product} onChange={e=>setFilters(f=>({...f,product:e.target.value}))}/></label><label>Sipariş Durumu<select value={filters.status} onChange={e=>setFilters(f=>({...f,status:e.target.value}))}><option value="">Tüm Durumlar</option>{Object.entries(statusLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label></div>
 <div className="button-row"><button disabled={busy}>{busy?'Rapor Yükleniyor…':'Raporu Getir'}</button>{([['detail','Bayi Bazlı Detay'],['dealer','Bayi Özeti'],['product','Ürün Bazlı Satış'],['day','Tarih Bazlı Satış']] as const).map(([mode,label])=><button type="button" key={mode} disabled={!canExport} onClick={()=>exportReport(mode)}>{label} · Excel</button>)}</div>
 {loaded&&!filtersChanged&&!rows.length&&<p role="status">Bu filtrede Excel’e aktarılacak satış kaydı yok.</p>}
 {filtersChanged&&<p role="status">Ekranda önceki sonuçlar görünüyor. Yeni filtreleri uygulamak ve Excel’e aktarmak için Raporu Getir’e basın.</p>}</form>
 {message&&<p role="alert">{message}</p>}{loaded&&<><p role="status">Gösterilen Dönem: {loaded.dateFrom} — {loaded.dateTo} · İstanbul Saati. Net adet ve tutardan yalnızca kesinleşmiş iadeler düşülür. Finans iadesi bekleyen adetler net satışa dahildir.</p><div className="cards"><article><p>Filtrelenen Sipariş Sayısı</p><strong>{new Set(rows.map(r=>r.order_id)).size}</strong></article><article><p>İptal ve Tam İadeler Hariç Ürün Adedi</p><strong>{valid.reduce((n,r)=>n+Number(r.quantity),0)}</strong></article>{totals.map(t=><article key={t.currency}><p>Brüt Satış · {t.currency}</p><strong>{money(t.amount,t.currency)}</strong></article>)}{hasNet&&<article><p>Net Ürün Adedi</p><strong>{rows.reduce((n,r)=>n+(r.net_quantity??0),0)}</strong></article>}{netTotals.map(t=><article key={'net-'+t.currency}><p>Net Ürün Tutarı · {t.currency}</p><strong>{money(t.amount,t.currency)}</strong></article>)}</div>
 <section className="table-card"><h2>Sipariş Ve Ürün Satırları</h2><div className="table-wrap"><table><thead><tr><th>Bayi / Sipariş Seviyesi</th><th>Tarih</th><th>Sipariş</th><th>Ürün / SKU</th><th>Brüt Adet</th><th>Birim Fiyat</th><th>Brüt Ürün Tutarı</th><th>Net Adet</th><th>Finans İadesi Bekleyen Adet</th><th>Net Ürün Tutarı</th><th>Ödeme</th><th>Durum</th></tr></thead><tbody>{rows.map(r=><tr key={r.item_id}><td><b>{r.company_name}</b><small>{r.dealer_level_name??'Sipariş Seviyesi Kaydedilmemiş'}</small></td><td>{financeDateTime(r.created_at)}</td><td><Link href={`/siparisler/${r.order_id}`}>{r.order_number}</Link></td><td><b>{r.product_name}</b><small>{r.sku}</small></td><td>{r.quantity}</td><td>{money(r.unit_amount,r.currency)}</td><td>{money(r.line_total,r.currency)}</td><td>{r.net_quantity??'—'}</td><td>{r.pending_refund_quantity ? <strong>{r.pending_refund_quantity} adet bekliyor</strong> : r.pending_refund_quantity??'—'}</td><td>{r.net_line_total===undefined?'—':money(r.net_line_total,r.currency)}</td><td>{(paymentLabels[r.payment_status]??r.payment_status)||'—'}</td><td>{statusLabels[r.status]??r.status}</td></tr>)}</tbody></table>{!rows.length&&<p className="empty-state">Bu Filtrede Bayi Satışı Yok.</p>}</div></section></>}
 </section></main>;
}
