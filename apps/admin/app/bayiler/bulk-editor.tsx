'use client';
import {useEffect,useState,useRef} from 'react';
import {PanelSymbol} from '../components/panel-symbol';
import {api} from '../lib/api';
import {dateTime,tl} from '../components/team-model';
import s from '../components/dealer-team.module.css';
type Product={id:string;name:string;amount:string|null};
type Entry={decision?:string|null;id:string;name:string;quantity:number;amount:string;expires_at:string;kind:string};
export function BulkEditor({dealers}:{dealers:{id:string;company_name:string;code:string;status:string}[]}){
 const [dealer,setDealer]=useState('');
 return <details className={s.team} data-offer-box="">
  <summary><PanelSymbol name="tag"/><span>Toplu alım fiyatları ve özel teklif<small>Tek sipariş için teklif verin veya tekrarlı alımlar için fiyat belirleyin.</small></span><b aria-hidden="true"/></summary>
  <section className={s.card}>
    <label>Teklif verilecek bayi<select value={dealer} onChange={e=>setDealer(e.target.value)}>
      <option value="">Aktif bayi seçin</option>
      {dealers.filter(d=>d.status==='ACTIVE').map(d=><option key={d.id} value={d.id}>{d.company_name} · {d.code}</option>)}
    </select></label>
    {dealer&&dealers.some(d=>d.id===dealer&&d.status==='ACTIVE')&&<Prices key={dealer} dealer={dealer}/>}
  </section></details>;
}
function Prices({dealer}:{dealer:string}){
 const base='/admin/prices/dealer-bulk/'+dealer;
 const [data,setData]=useState<{products:Product[];entries:Entry[]}>();
 const [error,setError]=useState(''),[status,setStatus]=useState(''),[busy,setBusy]=useState(false);
 const [kind,setKind]=useState('QUOTE'),[productId,setProduct]=useState(''),[amount,setAmount]=useState('');
 const [quantity,setQuantity]=useState('10'),[days,setDays]=useState('7');
 const lock=useRef(false);
 const product=data?.products.find(p=>p.id===productId);
 const cents=Math.round(Number(amount.replace(',','.'))*100);
 async function refresh(signal?:AbortSignal){
   const [catalog,entries]=await Promise.all([api<{products:Product[]}>('/admin/dealers/'+dealer+'/purchase-prices',{signal}),api<Entry[]>(base,{signal})]);
   if(!signal?.aborted)setData({products:catalog.products.filter(p=>p.amount!==null),entries});
 }
 useEffect(()=>{
   const ctrl=new AbortController();
   refresh(ctrl.signal).catch(e=>{if(!ctrl.signal.aborted)setError(e.message);});
   return ()=>ctrl.abort();
 },[dealer]);
 async function save(entry?:Entry){
   if(lock.current)return;
   if(!window.confirm(entry?'Bu fiyat geri çekilsin mi?':`${product?.name} · ${quantity} adet${kind==='TIER'?' ve üzeri':''} · Birim ${tl(cents)} · ${days} gün. Kaydedilsin mi?`))return;
   lock.current=true;setBusy(true);setError('');setStatus('');
   try{
     await api(base+(entry?'/'+entry.id+'/withdraw':''),entry?{method:'PATCH'}:{method:'POST',body:JSON.stringify({kind,productId,quantity:Number(quantity),amount,days:Number(days)})});
     setStatus(entry?'Fiyat geri çekildi.':'Fiyat bayinin Yeni Sipariş ekranına eklendi.');setAmount('');setData(undefined);
     await refresh();
   }catch(e){setError(e instanceof Error?e.message:'Bilgileri yenileyin.');}
   finally{setBusy(false);lock.current=false;}
 }
 return <>
  {error&&<p role="alert" className={s.warning}>{error}</p>}
  {status&&<p role="status">{status}</p>}
  {!data&&!error&&<p>Fiyatlar yükleniyor…</p>}
  {data&&<>
    <form onSubmit={e=>{e.preventDefault();void save();}}>
      <fieldset className={s.fields} disabled={busy}>
        <label>Fiyat türü<select value={kind} onChange={e=>setKind(e.target.value)}>
          <option value="QUOTE">Özel teklif · Tek sipariş</option><option value="TIER">Toplu fiyat · Tekrarlı alım</option>
        </select></label>
        <label>Ürün<select required value={productId} onChange={e=>{setProduct(e.target.value);setAmount('');}}>
          <option value="">Ürün seçin</option>
          {data.products.map(p=><option key={p.id} value={p.id}>{p.name} · {p.amount} TL</option>)}
        </select></label>
        <label>{kind==='QUOTE'?'Tam adet':'En az adet'}<input type="number" value={quantity} min={2} max={100000} required onChange={e=>setQuantity(e.target.value)}/></label>
        <label>Birim fiyat (TL)<input inputMode="decimal" value={amount} required maxLength={11} onChange={e=>setAmount(e.target.value)}/></label>
        <label>Geçerlilik (gün)<input type="number" value={days} min={1} max={365} required onChange={e=>setDays(e.target.value)}/></label>
        <button disabled={!product||!(/^(0|[1-9]\d{0,7})([.,]\d{1,2})?$/.test(amount))||!(cents>0&&cents<Number(product.amount)*100)}>{kind==='QUOTE'?'Teklif ver':'Toplu fiyatı kaydet'}</button>
      </fieldset>
    </form>
    <small className="dealer-tip"><strong>Fiyat ve prim</strong> Tekli bayi fiyatından düşük bir tutar girin. {product&&cents>0&&Number(quantity)>=2&&`${quantity} adet toplamı ${tl(cents*Number(quantity))}.`} İndirim farkı bayi priminden düşülmez. Teklif bayi kabulünden sonra tek siparişte kullanılır. İptalde yeni teklif gerekir.</small>
    <h3>Açık fiyatlar ({data.entries.length})</h3>
    {data.entries.map(e=><div className={s.row} key={e.id}>
      <div><b>{e.name} · {e.quantity} adet{e.kind==='QUOTE'?' · Tek sefer':' ve üzeri'}</b>
        <small>{e.kind==='QUOTE'&&(e.decision==='DECLINED'?'Reddedildi · ':e.decision==='ACCEPTED'?'Kabul edildi · ':'Yanıt bekliyor · ')}{e.amount} TL / adet · Son kullanım {dateTime(e.expires_at)}</small></div>
      {e.decision!=='DECLINED'&&<button type="button" className="secondary" disabled={busy} onClick={()=>void save(e)}>Geri çek</button>}
    </div>)}
  </>}
 </>;
}
