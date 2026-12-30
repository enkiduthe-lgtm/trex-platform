'use client';

import { PanelSymbol } from "../../components/panel-symbol";
import Link from 'next/link';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { financeDateTime } from '../../lib/finance-report';
import { N11PackageLabel } from './n11-package-label';
import { HepsiburadaPackageCargo } from './hepsiburada-package-cargo';
import styles from './marketplace-view.module.css';

type Run={id:string;status:'SUCCEEDED'|'PARTIAL'|'FAILED';source:'MANUAL'|'AUTOMATIC';operation?:'PULL'|'PREPARE';imported_count:number;message:string|null;finished_at:string};
type ImportedLine={import_review_reason?:string|null;trex_order_id?:string|null;external_id:string;order_number:string;package_number:string|null;ordered_at:string|null;remote_status:string|null;sku:string|null;product_name:string|null;matched_product:string|null;matched_product_status?:string|null;quantity:number;tracking_code:string|null;carrier_barcode:string|null};
type Inbox={environment:'sandbox'|'production';orders:ImportedLine[];hasNext:boolean;history:Run[];settings:{interval_minutes:number;last_attempt_at:string|null;last_success_at:string|null}};

const intervals=[0,5,15,30,60];
const states={SUCCEEDED:'Tamamlandı',PARTIAL:'Kısmi aktarım',FAILED:'Hata'};

export function OrderSync({ inOrders = false }: { inOrders?: boolean } = {}) {
  const [provider,setProvider]=useState('HEPSIBURADA'),[page,setPage]=useState(0),[revision,setRevision]=useState(0);
  const [data,setData]=useState<Inbox|null>(null),[minutes,setMinutes]=useState(0);
  const [searchText,setSearchText]=useState(''),[search,setSearch]=useState('');
  const [match,setMatch]=useState('');
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
  const [olderRuns,setOlderRuns]=useState<Run[]>([]),[historyEnd,setHistoryEnd]=useState(false),[historyBusy,setHistoryBusy]=useState(false),[historyError,setHistoryError]=useState('');
  const historyRequest=useRef<AbortController|null>(null);
  const inFlight=useRef(false);
  const path='/admin/marketplace-connections/'+provider+'/orders';

  useEffect(()=>{
    let active=true;
    setData(null);
    const params=new URLSearchParams({page:String(page)});
    if(search)params.set('search',search);
    if(match)params.set('match',match);
    void api<Inbox>(path+'?'+params).then(result=>{
      if(!active)return;
      setData(result);setMinutes(result.settings.interval_minutes);
    }).catch(reason=>{if(active)setError(reason instanceof Error?reason.message:'Mağaza kayıtları yüklenemedi.');});
    return ()=>{active=false;};
  },[path,page,revision,search,match]);

  useEffect(()=>{
    setOlderRuns([]);setHistoryEnd(false);setHistoryBusy(false);setHistoryError('');
    return ()=>{historyRequest.current?.abort();historyRequest.current=null;};
  },[path,revision]);

  async function loadOlderRuns(){
    const before=(olderRuns.at(-1)??data?.history.at(-1))?.id;
    if(!before||historyRequest.current||historyEnd)return;
    const request=new AbortController();
    historyRequest.current=request;setHistoryBusy(true);setHistoryError('');
    try{
      const result=await api<{history:Run[];next:string|null}>(path+'/history?'+new URLSearchParams({before}),{signal:request.signal});
      if(request.signal.aborted)return;
      setOlderRuns(current=>[...current,...result.history]);
      setHistoryEnd(!result.next);
    }catch(reason){
      if(!request.signal.aborted)setHistoryError(reason instanceof Error?reason.message:'Önceki işlemler alınamadı.');
    }finally{
      if(historyRequest.current===request){historyRequest.current=null;setHistoryBusy(false);}
    }
  }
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

  function searchOrders(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setPage(0);
    setSearch(searchText.trim());
  }

  const grouped=new Map<string,ImportedLine[]>();
  for(const line of data?.orders??[]){
    const lines=grouped.get(line.order_number);
    if(lines)lines.push(line);
    else grouped.set(line.order_number,[line]);
  }

  return <>
    <div data-panel-box="heading" className={styles.heading}><div><h1><PanelSymbol name="store"/>Pazaryeri sipariş aktarımı</h1><p>Mağaza siparişlerini, ürün eşleşmelerini ve kargo bilgilerini kontrol edin.</p></div><div className="button-row"><Link href={inOrders?"/siparisler":"/siparisler?view=pazaryeri"}>{inOrders?"TREX Siparişleri":"Siparişler Ekranında Aç"}</Link><Link href="/pazaryeri/eslestirmeler">Ürün Eşleştirme</Link></div></div>
    {provider === "N11" && data?.environment === "production" && <N11PackageLabel />}
    {provider === "HEPSIBURADA" && data && <HepsiburadaPackageCargo key={data.environment} />}
    <section className="form-card">
      <div className="form-grid">
        <label>Mağaza<select value={provider} disabled={busy} onChange={event=>{setData(null);setMessage('');setError('');setPage(0);setSearch('');setSearchText('');setProvider(event.target.value);}}><option value="HEPSIBURADA">Hepsiburada</option><option value="N11">n11</option></select></label>
        <label>Otomatik kontrol<select value={minutes} disabled={busy||!data} onChange={event=>setMinutes(Number(event.target.value))}>{intervals.map(interval=><option key={interval} value={interval}>{interval?interval+' dakikada bir':'Kapalı'}</option>)}</select></label>
      </div>
      <label>Ürün eşleşmesi<select value={match} disabled={busy} onChange={event=>{setPage(0);setError('');setMatch(event.target.value);}}>
        <option value="">Tüm siparişler</option><option value="needs-match">Eşleşme kontrolü gerekenler</option><option value="matched">Tüm ürünleri eşleşenler</option>
      </select></label>
      {data && <p><strong>{data.environment==='sandbox'?'Test ortamı':'Canlı mağaza ortamı'}</strong> · Son başarılı senkronizasyon {data.settings.last_success_at?financeDateTime(data.settings.last_success_at):'henüz yok'}</p>}
      {data?.settings.last_attempt_at&&<p>Son deneme {financeDateTime(data.settings.last_attempt_at)}</p>}
      <div className="button-row"><button type="button" disabled={busy||!data} onClick={()=>void perform('sync')}>{busy?'İşleniyor…':'Siparişleri Çek'}</button><button type="button" className="secondary" disabled={busy||!data||minutes===data.settings.interval_minutes} onClick={()=>void perform('settings')}>Aralığı Kaydet</button><button type="button" className="secondary" disabled={busy} onClick={()=>{setError('');setRevision(current=>current+1);}}>Ekranı Yenile</button></div>
        <form className={styles.matchToolbar} onSubmit={searchOrders} role="search" aria-label="Pazaryeri siparişlerinde ara">
          <label>Sipariş ara<input type="search" maxLength={200} value={searchText} onChange={event=>setSearchText(event.target.value)} placeholder="Sipariş, paket, takip no, barkod veya SKU"/></label>
          <button type="submit" disabled={busy}>Ara</button>
          {search&&<button type="button" className="secondary" disabled={busy} onClick={()=>{setSearchText('');setSearch('');setPage(0);setError('');}}>Aramayı Temizle</button>}
        </form>
      {message && <p role="status">{message}</p>}
      {error && <p className="notice" role="alert">{error}</p>}
    </section>
    {!!data && <>
      <section className="table-card"><h2>Mağazadan alınan siparişler</h2>
        {provider==="N11"&&<p><a href="https://so.n11.com/" target="_blank" rel="noreferrer">n11 Mağaza Panelinde Kargo Şablonunu Aç</a></p>}
        <p>{provider==="N11"?"n11 mağaza panelinden ilgili paketin Kargo Şablonu çıktısını alın. Şubeye şablonu veya şablondaki kampanya kodunu verin.":"Hepsiburada mağaza panelinden ilgili paketin kargo etiketini alın. Şubeye pakete ait mağaza etiketini verin."} TREX iç paket barkodu depo işlemleri içindir.</p>
        {grouped.size ? [...grouped].map(([orderNumber,lines])=>{
          const packageCount=new Set(lines.map(line=>line.package_number).filter(Boolean)).size;
          const unmatched=lines.filter(line=>!line.matched_product||(line.matched_product_status!==undefined&&line.matched_product_status!=='ACTIVE')).length;
          return <article className={styles.inboxOrder} key={orderNumber}>
            <header className={styles.inboxOrderHeader}>
              <div>
                <h3>{orderNumber}</h3>
                {lines[0].trex_order_id ? <Link href={"/siparisler/"+lines[0].trex_order_id}>TREX Siparişini Aç</Link> : <small>{data.environment==="sandbox"?"Test kaydı":lines[0].import_review_reason || "TREX aktarımı bekliyor"}</small>}
                <span>{lines[0].ordered_at?financeDateTime(lines[0].ordered_at):'Tarih yok'} · {lines.length} ürün satırı{packageCount?' · '+packageCount+' paket':''}</span>
              </div>
              <span className={unmatched?styles.waiting:styles.ok}>{unmatched?unmatched+' satırda eşleşme kontrolü gerekli':'Tüm satırlar eşleşti'}</span>
            </header>
            <div className={styles.tableWrap}><table>
              <thead><tr><th>{provider==="N11"?"Paket / Kampanya Kodu":"Paket"}</th><th>Mağaza durumu</th><th>Mağaza ürünü</th><th>TREX eşleşmesi</th><th>Adet</th><th>Mağazadan Gelen Kargo Bilgisi</th>{provider==='N11'&&<th>İşlem</th>}</tr></thead>
              <tbody>{lines.map(row=><tr key={row.external_id}>
                <td>{row.package_number??'—'}</td>
                <td>{row.remote_status??'—'}</td>
                <td>{row.product_name??'—'}<small>{row.sku??'Mağaza SKU’su yok'}</small></td>
                <td>{row.matched_product??'Eşleştirme bekliyor'}{row.matched_product&&row.matched_product_status!==undefined&&row.matched_product_status!=='ACTIVE'&&<small>TREX ürünü aktif değil</small>}
                  {row.sku&&(!row.matched_product||row.matched_product_status!==undefined&&row.matched_product_status!=='ACTIVE')&&<small>
                    <Link href={{pathname:'/pazaryeri/eslestirmeler',query:{provider,sku:row.sku}}}>Ürünü Eşleştir</Link>
                  </small>}
                </td>
                <td>{row.quantity}</td>
                <td>{row.tracking_code??'—'}{row.carrier_barcode&&<small>Mağaza kargo kodu {row.carrier_barcode}</small>}</td>
                {provider==='N11'&&<td>{row.remote_status==='Created'&&<button type="button" disabled={busy} onClick={()=>void perform('prepare',row)}>n11’de Hazırlığa Al</button>}</td>}
              </tr>)}</tbody>
            </table></div>
          </article>;
        }):<p>{search||match?'Filtreye uyan sipariş bulunamadı.':'Bu sayfada sipariş kaydı bulunamadı.'}</p>}
        <div className="button-row"><button type="button" className="secondary" disabled={!page||busy} onClick={()=>setPage(current=>current-1)}>Önceki</button><span>Sayfa {page+1}</span><button type="button" className="secondary" disabled={!data.hasNext||busy} onClick={()=>setPage(current=>current+1)}>Sonraki</button></div>
      </section>
      <section className="table-card"><h2>İşlem geçmişi</h2>
        {data.history.length?<div className={styles.tableWrap}><table><thead><tr><th>Zaman</th><th>İşlem</th><th>Kaynak</th><th>Sonuç</th><th>Satır</th><th>Açıklama</th></tr></thead>
        <tbody>{[...new Map([...data.history,...olderRuns].map(run=>[run.id,run])).values()].map(run=><tr key={run.id}><td>{financeDateTime(run.finished_at)}</td><td>{run.operation==='PREPARE'?'Hazırlığa alma':'Sipariş çekme'}</td><td>{run.source==='AUTOMATIC'?'Otomatik':'Manuel'}</td><td>{states[run.status]}</td><td>{run.imported_count}</td><td>{run.message??'—'}</td></tr>)}</tbody></table></div>:<p>Henüz senkronizasyon işlemi yapılmadı.</p>}
        {historyError&&<p className="notice" role="alert">{historyError}</p>}
        {data.history.length===20&&!historyEnd&&<button type="button" className="secondary" disabled={historyBusy||busy} onClick={()=>void loadOlderRuns()}>{historyBusy?'Yükleniyor…':'Önceki İşlemleri Yükle'}</button>}
      </section>
    </>}
  </>;
}
