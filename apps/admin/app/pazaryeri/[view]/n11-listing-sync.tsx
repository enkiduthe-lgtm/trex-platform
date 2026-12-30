'use client';

import { PanelSymbol } from "../../components/panel-symbol";
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { financeDateTime } from '../../lib/finance-report';
import styles from './marketplace-view.module.css';

const endpoint='/admin/marketplace-connections/N11/listing-sync';
const labels={SENDING:'Gönderiliyor',QUEUED:'n11 işliyor',SUCCEEDED:'n11 doğruladı',FAILED:'Reddedildi',UNKNOWN:'Kontrol gerekli',REVIEWED:'Mağazadan kontrol edildi'};
type Run={id:string;external_sku:string;status:keyof typeof labels;task_id:string|null;detail:string|null;created_at:string;quantity:number|null;list_price:string|null;sale_price:string|null};
type Target={external_sku:string;product_id:string;name:string;quantity:number|null};
type Data={targets:Target[];history:Run[]};
const money=new Intl.NumberFormat('tr-TR',{style:'currency',currency:'TRY'});

export function N11ListingSync() {
  const [data,setData]=useState<Data|null>(null),[revision,setRevision]=useState(0);
  const [sku,setSku]=useState(''),[syncStock,setSyncStock]=useState(false);
  const [list,setList]=useState(''),[sale,setSale]=useState('');
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
  const active=useRef(false),inFlight=useRef(false);
  const target=data?.targets.find(item=>item.external_sku===sku);
  const quantity=target?.quantity??null;

  useEffect(()=>{
    active.current=true;
    return ()=>{active.current=false;};
  },[]);
  useEffect(()=>{
    let current=true;
    void api<Data>(endpoint).then(result=>{if(current)setData(result);})
      .catch(reason=>{if(current){setData(null);setError(reason instanceof Error?reason.message:'n11 eşleşmeleri alınamadı.');}});
    return ()=>{current=false;};
  },[revision]);

  async function action(path:string,body?:object) {
    if(inFlight.current)return;
    inFlight.current=true;setBusy(true);setError('');setMessage('');
    try {
      const result=await api<Run|{id:string}>(path,{method:'POST',body:body?JSON.stringify(body):undefined});
      if(!active.current)return;
      if('status' in result){
        if(['FAILED','UNKNOWN'].includes(result.status))setError(result.detail??labels[result.status]);
        else setMessage(labels[result.status]+(result.task_id?' · İşlem '+result.task_id:''));
      }else setMessage('Mağazadan kontrol kaydedildi.');
      setRevision(current=>current+1);
    }catch(reason){if(active.current)setError(reason instanceof Error?reason.message:'n11 işlemi tamamlanamadı.');}
    finally{inFlight.current=false;if(active.current)setBusy(false);}
  }

  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!target||busy||syncStock&&quantity===null||!syncStock&&!sale)return;
    const summary=[syncStock?quantity+' adet stok':'',sale?money.format(Number(sale))+' satış fiyatı':''].filter(Boolean).join(' ve ');
    if(!window.confirm(target.name+' · '+summary+' n11 canlı mağazasına gönderilecek. Devam edilsin mi?'))return;
    void action(endpoint,{sku,syncStock,expectedQuantity:syncStock?quantity:undefined,listPrice:list?Number(list):undefined,salePrice:sale?Number(sale):undefined});
  }

  return <>
    <div data-panel-box="heading" className={styles.heading}><div><h1><PanelSymbol name="tag"/>n11 stok ve fiyat</h1><p>Eşleştirilen bir ürünün sevk deposundaki satılabilir stoğunu ve seçtiğiniz TL fiyatlarını gönderin.</p></div><Link href="/pazaryeri/eslestirmeler">Ürün Eşleştir</Link></div>
    <section className="form-card">
      {error&&<p className="notice" role="alert">{error}</p>}
      {message&&<p role="status">{message}</p>}
      {!data?<button type="button" className="secondary" onClick={()=>{setError('');setRevision(current=>current+1);}}>n11 Kayıtlarını Yükle</button>
        :<form onSubmit={submit}><fieldset disabled={busy}>
        <div className="form-grid">
          <label>Eşleşen ürün<select required value={sku} onChange={event=>{setSku(event.target.value);setSyncStock(false);setList('');setSale('');}}>
          <option value="">Ürün seçin</option>{data.targets.map(row=><option key={row.external_sku} value={row.external_sku}>{row.name} · {row.external_sku}</option>)}</select></label>
          <label>Liste fiyatı (TL)<input type="number" required={!!sale} min="0.01" step="0.01" value={list} onChange={event=>setList(event.target.value)}/></label>
          <label>Satış fiyatı (TL)<input type="number" required={!!list} min="0.01" step="0.01" value={sale} onChange={event=>setSale(event.target.value)}/></label>
        </div>
        <label><input type="checkbox" checked={syncStock} disabled={quantity===null} onChange={event=>setSyncStock(event.target.checked)}/> Satılabilir stoku gönder {quantity===null?'':'('+quantity+' adet)'}</label>
        <div className="button-row"><button disabled={!target||!syncStock&&!sale}>n11’e Gönder</button><button type="button" className="secondary" onClick={()=>{setError('');setRevision(current=>current+1);}}>Stoku ve Geçmişi Yenile</button></div>
      </fieldset></form>}
    </section>
    {data&&<section className="table-card"><h2>n11 işlem geçmişi</h2>
      {data.history.length?<div className={styles.tableWrap}><table><thead><tr><th>Tarih</th><th>SKU</th><th>Stok</th><th>Liste / Satış</th><th>Sonuç</th><th>İşlem</th></tr></thead>
      <tbody>{data.history.map(run=><tr key={run.id}><td>{financeDateTime(run.created_at)}</td><td>{run.external_sku}</td><td>{run.quantity??'—'}</td><td>{run.list_price&&run.sale_price?money.format(Number(run.list_price))+' / '+money.format(Number(run.sale_price)):'—'}</td><td>{labels[run.status]}{run.task_id&&<small>n11 İşlem {run.task_id}</small>}{run.detail&&<small>{run.detail}</small>}</td>
        <td>{run.status==='QUEUED'&&<button type="button" disabled={busy} onClick={()=>void action(endpoint+'/'+run.id+'/check')}>Sonucu Sorgula</button>}{run.status==='UNKNOWN'&&<button type="button" className="secondary" disabled={busy} onClick={()=>{if(window.confirm('Değişikliğin sonucunu n11 satıcı ekranında kontrol ettiniz mi?'))void action(endpoint+'/'+run.id+'/review');}}>Mağazada Kontrol Ettim</button>}</td></tr>)}</tbody></table></div>:<p>Henüz stok veya fiyat işlemi yok.</p>}
    </section>}
  </>;
}
