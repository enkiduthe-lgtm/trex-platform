'use client';
import { PanelSymbol } from "./panel-symbol";
import {useEffect,useState} from 'react';
import {apiInView} from '../lib/api';
import {tl} from './team-model';
import s from './dealer-team.module.css';

type Group={orders:number;remaining:number;delivered:number;pending:number;held:number;reversed:number;review:number;stock:number};
type Statement={month:string;own:Group;team:Group};

function currentMonth(){
  return new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',timeZone:'Europe/Istanbul'}).format(new Date());
}

function exportMonth(data:Statement){
  const rows=['Pilot pay hesabı;Ay;Sipariş;Net ürün;Teslim edilen TL;Bekleyen TL;İncelemede TL;Düşülen TL;Doğrulanamayan sipariş;Stok alımı'];
  for(const k of ['own','team'] as const){
    const v=data[k];
    rows.push([k==='own'?'Kendi satışlarım':'Ekip satışları',data.month,v.orders,v.remaining,
      ...[v.delivered,v.pending,v.held,v.reversed].map(t=>(t/100).toFixed(2).replace('.',',')),v.review,v.stock].join(';'));
  }
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\ufeff'+rows.join('\r\n')],{type:'text/csv;charset=utf-8'}));
  a.download='TREX-pilot-pay-'+data.month+'.csv';a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}

export function TeamStatement(){
  const [month,setMonth]=useState(currentMonth);
  const [data,setData]=useState<Statement>();
  const [error,setError]=useState('');
  const [reload,setReload]=useState(0);
  useEffect(()=>{
    let here=true;
    const controller=new AbortController();
    setError('');setData(undefined);
    if(month)void apiInView<Statement>(()=>here,'/dealer-portal/network/statement/'+encodeURIComponent(month),{signal:controller.signal})
      .then(result=>{if(here)setData(result);})
      .catch(e=>{if(here)setError(e instanceof Error?e.message:'Özet alınamadı.');});
    return ()=>{here=false;controller.abort();};
  },[month,reload]);
  return <section className={s.card}>
    <h3>Aylık paylarım · Önizleme</h3>
    <p>Siparişin kaydedildiği aya göre yalnız sizin payınız gösterilir. İade sonuçları ilgili siparişin ayına yansır. Çekilebilir bakiye için Primlerim bölümüne bakın.</p>
    <div className={s.actions}>
      <label>Sipariş ayı<input type="month" min="2000-01" max={currentMonth()} value={month} onChange={e=>setMonth(e.target.value)}/></label>
      <button type="button" onClick={()=>setReload(x=>x+1)}>Özeti yenile</button>
      {data&&data.month===month&&!error&&<button type="button" onClick={()=>exportMonth(data)}><PanelSymbol name="download"/>Excel için indir (CSV)</button>}
    </div>
    {error?<p role="alert" className={s.warning}>{error}</p>:!month?<p>Ay seçin.</p>:!data||month!==data.month?<p role="status">Paylar hesaplanıyor…</p>:
      (['own','team'] as const).map(key=>{
        const v=data[key];
        return <article key={key} className={s.card}>
          <h3>{key==='own'?'Kendi satışlarımdan':'Ekibimin satışlarından'}</h3>
          <small>{v.orders} sipariş · {v.remaining} net ürün</small>
          <div className={s.stats}>
            <div><small>Teslim edilen</small><b>{tl(v.delivered)}</b></div>
            <div><small>Teslimat bekleyen</small><b>{tl(v.pending)}</b></div>
            <div><small>İade incelemesinde</small><b>{tl(v.held)}</b></div>
          </div>
          <p>İptal ve iade nedeniyle düşülen pay <b>{tl(v.reversed)}</b></p>
          {v.review>0&&<p className={s.warning}>{v.review} sipariş için pay veya ürün bilgisi doğrulanamadı. Bu siparişler toplama katılmadı.</p>}
          {v.stock>0&&<small>{v.stock} stok alımı prim hesabı dışında.</small>}
        </article>;
      })}
  </section>;
}
