'use client';
import {useState} from 'react';
import {api} from '../lib/api';
import {dateTime,tl} from './team-model';
import s from './dealer-team.module.css';

type Result={purpose:string;number:string;recordedAt:string;pending:boolean;items:{
  name:string;units:number;remaining:number;total:number;shares:{name:string;net:number;reversal:number}[]
}[]};
export function TeamOrderCheck(){
  const [number,setNumber]=useState(''),[purpose,setPurpose]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [result,setResult]=useState<Result>();
  function clear(){setResult(undefined);setError('');}
  async function load(){
    if(busy)return;
    clear();setBusy(true);
    try {setResult(await api<Result>('/admin/dealer-network/order-preview',{method:'POST',body:JSON.stringify({number:number.trim(),purpose})}));}
    catch(e){setError(e instanceof Error?e.message:'Sipariş kontrol edilemedi.');}
    finally{setBusy(false);}
  }
  return <section className={s.card}>
    <h3>Sipariş anındaki paylar</h3>
    <p>Satış türünü deneme için seçin. Hesap, sipariş sırasında kaydedilen payları ve tamamlanan iadeleri kullanır. Ödeme oluşturmaz.</p>
    <form onSubmit={e=>{e.preventDefault();void load();}}><fieldset className={s.fields} disabled={busy}>
      <label>Sipariş numarası<input required maxLength={80} value={number} onChange={e=>{clear();setNumber(e.target.value);}}/></label>
      <label>Deneme türü<select required value={purpose} onChange={e=>{clear();setPurpose(e.target.value);}}>
        <option value="">Seçin</option><option value="CUSTOMER">Müşteriye satış</option><option value="OWN_STOCK">Bayi stok alımı</option>
      </select></label>
      <button disabled={!number.trim()||!purpose}>Siparişi kontrol et</button>
    </fieldset></form>
    {error&&<p role="alert" className={s.warning}>{error}</p>}
    {result&&<div aria-live="polite"><strong>{result.number} · {dateTime(result.recordedAt)}</strong>
      {result.purpose==='OWN_STOCK'&&<p>Stok alımı için ekip primi oluşmaz.</p>}
      {result.pending&&<p>Henüz teslim edilmedi. Tutarlar tahminidir.</p>}
      {result.items.map((item,i)=><article className={s.card} key={i}>
        <b>{item.name} · {item.units} adetten {item.remaining} kaldı · {tl(item.total)}</b>
        {item.shares.map((r,j)=><div className={s.row} key={j}><span>{r.name}</span>
          <small>İptal ve iade farkı {tl(r.reversal)}</small><strong>{tl(r.net)}</strong></div>)}
      </article>)}</div>}
  </section>;
}
