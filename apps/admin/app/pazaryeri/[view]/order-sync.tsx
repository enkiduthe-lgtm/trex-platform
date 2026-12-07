'use client';

import Link from 'next/link';
import { useEffect,useRef,useState } from 'react';
import { api } from '../../lib/api';
import { financeDateTime } from '../../lib/finance-report';
import styles from './marketplace-view.module.css';

type Run={id:string;status:'SUCCEEDED'|'PARTIAL'|'FAILED';source:'MANUAL'|'AUTOMATIC';operation?:'PULL'|'PREPARE';imported_count:number;message:string|null;finished_at:string};
type ImportedLine={external_id:string;order_number:string;package_number:string|null;ordered_at:string|null;remote_status:string|null;sku:string|null;product_name:string|null;matched_product:string|null;quantity:number;tracking_code:string|null;carrier_barcode:string|null};
type Inbox={environment:'sandbox'|'production';orders:ImportedLine[];hasNext:boolean;history:Run[];settings:{interval_minutes:number;last_attempt_at:string|null;last_success_at:string|null}};

const intervals=[0,5,15,30,60];
const states={SUCCEEDED:'Tamamlandı',PARTIAL:'Kısmi aktarım',FAILED:'Hata'};

export function OrderSync() {
  const [provider,setProvider]=useState('HEPSIBURADA'),[page,setPage]=useState(0),[revision,setRevision]=useState(0);
  const [data,setData]=useState<Inbox|null>(null),[minutes,setMinutes]=useState(0);
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
  const inFlight=useRef(false);
  const path='/admin/marketplace-connections/'+provider+'/orders';

  useEffect(()=>{
    let active=true;
    setData(null);
    void api<Inbox>(path+'?page='+page).then(result=>{
      if(!active)return;
      setData(result);setMinutes(result.settings.interval_minutes);
    }).catch(reason=>{if(active)setError(reason instanceof Error?reason.message:'Mağaza kayıtları yüklenemedi.');});
    return ()=>{active=false;};
  },[path,page,revision]);

  async function perform(action:'sync'|'settings'|'prepare',line?:ImportedLine) {
    if(!data||inFlight.current)return;
    if(action==='prepare'&&(!line||!window.confirm(line.order_number+' numaralı siparişin '+line.quantity+' adet ürün satırı n11’de hazırlığa alınacak. Devam edilsin mi?')))return;
    inFlight.current=true;setBusy(true);setMessage('');setError('');
    try {
      if(action==='prepare'&&line){
        const run=await api<Run>(path+'/prepare',{method:'POST',body:JSON.stringify({lineId:line.external_id})});
        if(run.status==='SUCCEEDED')setMessage('n11, sipariş satırının hazırlığa alındığını doğruladı.');
        else setError(run.message??'n11 sipariş onayını doğrulamadı.');
      }else if(action==='sync'){
        const run=await api<Run>(path+'/sync',{method:'POST'});
        const result=states[run.status]+' · '+run.imported_count+' sipariş satırı';
        if(run.status==='FAILED')setError(run.message??result);
        else setMessage([result,run.message].filter(Boolean).join('. '));
        setPage(0);
      }else{
        await api(path+'/settings',{method:'PUT',body:JSON.stringify({intervalMinutes:minutes})});
        setMessage(minutes?'Otomatik kontrol aralığı kaydedildi.':'Otomatik kontrol kapatıldı.');
      }
      setRevision(current=>current+1);
    }catch(reason){setError(reason instanceof Error?reason.message:'Pazaryeri işlemi tamamlanamadı.');}
    finally{inFlight.current=false;setBusy(false);}
  }

  return <>
    <div className={styles.heading}><div><h1>Pazaryeri sipariş aktarımı</h1><p>Mağaza siparişlerini alın ve SKU eşleştirmelerini kontrol edin. Aktarılan satırlar bu ekranda inceleme için tutulur.</p></div><Link href="/pazaryeri/eslestirmeler">Ürün Eşleştirme</Link></div>
    <section className="form-card">
      <div className="form-grid">
        <label>Mağaza<select value={provider} disabled={busy} onChange={event=>{setData(null);setMessage('');setError('');setPage(0);setProvider(event.target.value);}}><option value="HEPSIBURADA">Hepsiburada</option><option value="N11">n11</option></select></label>
        <label>Otomatik kontrol<select value={minutes} disabled={busy||!data} onChange={event=>setMinutes(Number(event.target.value))}>{intervals.map(interval=><option key={interval} value={interval}>{interval?interval+' dakikada bir':'Kapalı'}</option>)}</select></label>
      </div>
      {data && <p><strong>{data.environment==='sandbox'?'Test ortamı':'Canlı mağaza ortamı'}</strong> · Son başarılı senkronizasyon {data.settings.last_success_at?financeDateTime(data.settings.last_success_at):'henüz yok'}</p>}
      <div className="button-row"><button type="button" disabled={busy||!data} onClick={()=>void perform('sync')}>{busy?'İşleniyor…':'Siparişleri Çek'}</button><button type="button" className="secondary" disabled={busy||!data||minutes===data.settings.interval_minutes} onClick={()=>void perform('settings')}>Aralığı Kaydet</button><button type="button" className="secondary" disabled={busy} onClick={()=>{setError('');setRevision(current=>current+1);}}>Ekranı Yenile</button></div>
      {message && <p role="status">{message}</p>}
      {error && <p className="notice" role="alert">{error}</p>}
    </section>
    {!!data && <>
      <section className="table-card"><h2>Mağazadan alınan siparişler</h2>
        {data.orders.length?<div className={styles.tableWrap}><table>
          <thead><tr><th>Sipariş / Paket</th><th>Tarih</th><th>Durum</th><th>Mağaza ürünü</th><th>TREX eşleşmesi</th><th>Adet</th><th>Takip no / barkod</th>{provider==='N11'&&<th>İşlem</th>}</tr></thead>
          <tbody>{data.orders.map(row=><tr key={row.external_id}><td>{row.order_number}<small>{row.package_number??'—'}</small></td><td>{row.ordered_at?financeDateTime(row.ordered_at):'—'}</td><td>{row.remote_status??'—'}</td><td>{row.product_name??'—'}<small>{row.sku??'SKU yok'}</small></td><td>{row.matched_product??'Eşleştirme bekliyor'}</td><td>{row.quantity}</td><td>{row.tracking_code??'—'}{row.carrier_barcode&&<small>Barkod {row.carrier_barcode}</small>}</td>{provider==='N11'&&<td>{row.remote_status==='Created'&&<button type="button" disabled={busy} onClick={()=>void perform('prepare',row)}>Hazırlığa Al</button>}</td>}</tr>)}</tbody>
        </table></div>:<p>Bu sayfada sipariş kaydı bulunamadı.</p>}
        <div className="button-row"><button type="button" className="secondary" disabled={!page||busy} onClick={()=>setPage(current=>current-1)}>Önceki</button><span>Sayfa {page+1}</span><button type="button" className="secondary" disabled={!data.hasNext||busy} onClick={()=>setPage(current=>current+1)}>Sonraki</button></div>
      </section>
      <section className="table-card"><h2>İşlem geçmişi</h2>
        {data.history.length?<div className={styles.tableWrap}><table><thead><tr><th>Zaman</th><th>İşlem</th><th>Kaynak</th><th>Sonuç</th><th>Satır</th><th>Açıklama</th></tr></thead>
        <tbody>{data.history.map(run=><tr key={run.id}><td>{financeDateTime(run.finished_at)}</td><td>{run.operation==='PREPARE'?'Hazırlığa alma':'Sipariş çekme'}</td><td>{run.source==='AUTOMATIC'?'Otomatik':'Manuel'}</td><td>{states[run.status]}</td><td>{run.imported_count}</td><td>{run.message??'—'}</td></tr>)}</tbody></table></div>:<p>Henüz senkronizasyon işlemi yapılmadı.</p>}
      </section>
    </>}
  </>;
}
