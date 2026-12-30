'use client';
import {useEffect,useRef,useState} from 'react';
import {NetworkOffsets} from './network-offsets';
import {apiInView} from '../lib/api';
import {dateTime,tl} from './team-model';
import s from './dealer-team.module.css';

type Result={purpose:string;number:string;recordedAt:string;pending:boolean;held:boolean;eligible:boolean;posted:boolean;
 funding?:{required:number;available:number|null;used:number;shortage:number|null};items:{
  name:string;units:number;remaining:number;total:number;shares:{name:string;net:number;reversal:number}[]
}[]};
export function TeamOrderCheck(){
  const [number,setNumber]=useState(''),[purpose,setPurpose]=useState('');
  const [available,setAvailable]=useState(''),[company,setCompany]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [result,setResult]=useState<Result>();
  const [queue,setQueue]=useState<{enabled:boolean;numbers:string[]}>();
 const mounted=useRef(false);
 useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false}},[]);
  async function list(){
    setBusy(true);setError('');
    try{setQueue(await apiInView<{enabled:boolean;numbers:string[]}>(()=>mounted.current,'/admin/dealer-network/award-queue'));}
    catch{setQueue(undefined);setError('Bekleyen siparişler alınamadı.');}
    finally{setBusy(false);}
  }
  async function approve(){
    if(busy||!result?.eligible||!result.funding||result.posted||result.held||result.funding.shortage!==0)return;
    if(!confirm(result.number+' için '+tl(result.funding.required)+' bayi bakiyelerine işlensin mi? Şirket katkısı '+tl(result.funding.used)+'.'))return;
    setBusy(true);setError('');
    try{
      await apiInView(()=>mounted.current,'/admin/dealer-network/award',{method:'POST',body:JSON.stringify({number:result.number,required:result.funding.required,available:available.trim(),company:company.trim()||'0'})});
      setResult({...result,posted:true});setQueue(undefined);
    }catch(e){setQueue(undefined);setResult(undefined);setError(e instanceof Error?e.message:'Onay sonucu alınamadı. Siparişi yeniden kontrol edin.');}
    finally{setBusy(false);}
  }
  function clear(){setResult(undefined);setError('');}
  async function load(){
    if(busy)return;
    clear();setBusy(true);
    try {setResult(await apiInView<Result>(()=>mounted.current,'/admin/dealer-network/order-preview',{method:'POST',body:JSON.stringify({
      number:number.trim(),purpose,...(purpose==='CUSTOMER'?{available:available.trim()||undefined,company:company.trim()||undefined}:{})
    })}));}
    catch(e){setError(e instanceof Error?e.message:'Sipariş kontrol edilemedi.');}
    finally{setBusy(false);}
  }
  return <section className={s.card}>
    <h3>Sipariş anındaki paylar</h3>
    <NetworkOffsets director/>
    <button type="button" disabled={busy} onClick={list}>Onay bekleyen teslimatları getir</button>
    {queue&&<div>
      <p>{queue.enabled?'Gerçek prim kaydı açık. Hakediş için müdür onayı gerekir.':'Gerçek prim kaydı kapalı.'}</p>
      {!queue.numbers.length?<p>Bekleyen teslimat yok.</p>:<p>En eski 100 teslimata kadar listelenir.</p>}
      {queue.numbers.map(n=><button type="button" key={n} disabled={busy} onClick={()=>{clear();setNumber(n);setAvailable('');setCompany('');setPurpose('CUSTOMER');setQueue(undefined)}}>{n}</button>)}
    </div>}
    <p>Satış türünü deneme için seçin. Hesap, sipariş sırasında kaydedilen payları ve tamamlanan iadeleri kullanır. Ödeme oluşturmaz.</p>
    <form onSubmit={e=>{e.preventDefault();void load();}}><fieldset className={s.fields} disabled={busy}>
      <label>Sipariş numarası<input required maxLength={80} value={number} onChange={e=>{clear();setAvailable('');setCompany('');setNumber(e.target.value);}}/></label>
      <label>Deneme türü<select required value={purpose} onChange={e=>{clear();setAvailable('');setCompany('');setPurpose(e.target.value);}}>
        <option value="">Seçin</option><option value="CUSTOMER">Müşteriye satış</option><option value="OWN_STOCK">Bayi stok alımı</option>
      </select></label>
      {purpose==='CUSTOMER'&&<>
        <label>İndirim ve iadeler sonrası prim bütçesi (TL)<input inputMode="decimal" placeholder="İsteğe bağlı" value={available} onChange={e=>{clear();setAvailable(e.target.value);}}/></label>
        <label>Şirketin ek katkı sınırı (TL)<input inputMode="decimal" placeholder="0" value={company} onChange={e=>{clear();setCompany(e.target.value);}}/></label>
        <small>Tüm sipariş için kalan bütçeyi girin. Şirket katkısı yalnızca deneme hesabına dahil edilir.</small>
      </>}
      <button disabled={!number.trim()||!purpose}>Siparişi kontrol et</button>
    </fieldset></form>
    {error&&<p role="alert" className={s.warning}>{error}</p>}
    {result&&<div aria-live="polite"><strong>{result.number} · {dateTime(result.recordedAt)}</strong>
      {result.purpose==='OWN_STOCK'&&<p>Stok alımı için ekip primi oluşmaz.</p>}
      {result.pending&&<p>Henüz teslim edilmedi. Tutarlar tahminidir.</p>}
      {result.held&&<p className={s.warning}>İade incelemesi sürüyor. Paylar henüz kesinleşmedi.</p>}
      {result.posted&&<p role="status">Prim kaydı daha önce oluşturuldu. Yeniden işlenemez.</p>}
      {result.purpose==='CUSTOMER'&&result.funding&&<article className={s.card}>
        <h4>Kampanya bütçesi · deneme</h4>
        <p>Toplam bayi payı <strong>{tl(result.funding.required)}</strong></p>
        {result.funding.shortage===null?<p>Bütçe girilmediği için açık hesaplanmadı.</p>:<>
          <p>Gereken şirket katkısının karşılanan kısmı <strong>{tl(result.funding.used)}</strong></p>
          {result.funding.shortage>0?<p className={s.warning}>Kalan açık {tl(result.funding.shortage)}. Bayi payları değiştirilmedi.</p>:<p>Girilen bütçe ve katkı yeterli.</p>}
        </>}
      </article>}
      {result.items.map((item,i)=><article className={s.card} key={i}>
        <b>{item.name} · {item.units} adetten {item.remaining} kaldı · {tl(item.total)}</b>
        {item.shares.map((r,j)=><div className={s.row} key={j}><span>{r.name}</span>
          <small>İptal ve iade farkı {tl(r.reversal)}</small><strong>{tl(r.net)}</strong></div>)}
      </article>)}
      {!result.posted&&result.eligible&&!result.held&&result.funding?.shortage===0&&result.funding.required>0&&
        <button type="button" disabled={busy} onClick={approve}>Payları onayla ve bayi bakiyelerine işle</button>}
      </div>}
  </section>;
}
