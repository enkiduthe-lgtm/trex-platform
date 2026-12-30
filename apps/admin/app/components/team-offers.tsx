'use client';

import {useState} from 'react';
import {dateTime,offerPreview,stateLabel,tl,type TeamData,type TeamRequest} from './team-model';
import s from './dealer-team.module.css';

type Props={data:TeamData;busy:boolean;run:TeamRequest};
export function TeamOffers({data,busy,run}:Props) {
  const [child,setChild]=useState('');
  const [entries,setEntries]=useState<Record<string,string>>({});
  const [confirm,setConfirm]=useState('');
  const options=data.members.filter(m=>m.direct&&m.status==='ACTIVE');
  const sent=data.terms.filter(t=>t.state==='OFFERED'&&t.outgoing);
  const incoming=data.terms.filter(t=>t.incoming&&t.state==='OFFERED');
  const current=data.terms.filter(t=>t.state==='ACCEPTED');
  const draft=data.products.map(product=>{
    const value=entries[product.id]??'';
    return {product,value,...offerPreview(data,child,product.id,value)};
  });
  const changed=draft.filter(x=>x.value);
  const canSend=data.canAct&&options.some(m=>m.id===child)&&changed.length>0&&changed.length<=50&&!changed.some(x=>x.error);
  const title=data.ownerId?'Alt bayiye ürün payı teklif et':'Ana bayiye ürün bütçesi teklif et';
  async function send() {
    if(!canSend) return;
    const saved=await run('/offers','POST',{entries:changed.map(x=>({
      productId:x.product.id,dealerId:child,amount:x.value,previousId:x.accepted?.id,
    }))},'Teklif kaydedildi. Bayinin kabulü bekleniyor.');
    if(saved) { setEntries({});setConfirm(''); }
  }
  async function answer(id:string,decision:'ACCEPTED'|'DECLINED'|'WITHDRAWN') {
    const message=decision==='ACCEPTED'?'Yeni ürün payı kabul edildi.':decision==='WITHDRAWN'?'Teklif geri çekildi.':'Teklif reddedildi.';
    await run('/offers/'+id+(data.ownerId?'':'/withdraw'),'PATCH',data.ownerId?{decision}:{},message);
    setConfirm('');
  }
  return <>
    {incoming.length>0&&<section className={s.card}><h3>Yanıtınız bekleniyor</h3>
      {incoming.map(t=>{
        const old=current.find(c=>c.incoming&&c.product_id===t.product_id);
        return <article key={t.id} className={s.row}><div>
          <b>{t.product_name}</b><small>{t.partner} · {dateTime(t.created_at)}</small>
          <span>{old?tl(old.unit_cents):'İlk teklif'} → <b>{tl(t.unit_cents)} / adet</b></span>
        </div>
        <div className={s.actions}>
          {confirm===t.id?<><span>Yeni pay kabulden sonraki uygun siparişlerde geçerli olur.</span>
            <button type="button" disabled={busy||!data.canAct} onClick={()=>void answer(t.id,'ACCEPTED')}>Kabulü onayla</button>
            <button type="button" className="secondary" disabled={busy} onClick={()=>setConfirm('')}>Vazgeç</button></>:
          <><button type="button" disabled={busy||!data.canAct} onClick={()=>setConfirm(t.id)}>Kabul et</button>
            <button type="button" className="secondary" disabled={busy} onClick={()=>void answer(t.id,'DECLINED')}>Reddet</button></>}
        </div></article>;
      })}
    </section>}
    {(data.ownerId||data.canAct)&&<section className={s.card}>
      <h3>{title}</h3>
      <p>Her ürün için tek adet üzerinden TL girin. Boş bıraktığınız satırlar korunur. Kabul edilene kadar önceki pay geçerlidir.</p>
      {!options.length?<p className={s.muted}>Teklif verebileceğiniz aktif bayi yok.</p>:
        !data.products.length?<p className={s.muted}>Paylaşım için önce size tanımlanan ürün payını kabul edin.</p>:
        <>
          <label>Bayi seçin<select value={child} disabled={busy} onChange={e=>{setChild(e.target.value);setEntries({});setConfirm('');}}>
            <option value="">Bayi seçin</option>
            {options.map(m=><option key={m.id} value={m.id}>{m.company_name} · {m.code}</option>)}
          </select></label>
          {child&&<>
            <div className={s.products}>{draft.map(({product,value,amount,error,current,active,ceiling})=>
              <div className={s.offer} key={product.id}>
                <div><b>{product.name}</b><small>{product.sku}</small></div>
                <div><small>Mevcut pay</small><b>{tl(current)}</b></div>
                {data.ownerId&&<div><small>Hakkım</small><b>{tl(active)}</b>{ceiling<active&&<small>Bekleyen sınır {tl(ceiling)}</small>}</div>}
                <label>Yeni pay (TL)<input type="text" inputMode="decimal" maxLength={11}
                  aria-label={product.name+' için TL'} placeholder="0,00" value={value}
                  disabled={busy||!data.canAct||error==='Teklif bekliyor'||error.startsWith('Önce')} onChange={e=>{setEntries({...entries,[product.id]:e.target.value});setConfirm('');}}/>
                </label>
                {error?<small className={s.warning}>{error}</small>:data.ownerId?<div><small>Bana kalan</small><b>{tl(active-(amount??current))}</b></div>:null}
              </div>)}</div>
            <div className={s.actions}>
              {changed.length>50&&<span>En fazla 50 ürün seçin.</span>}
              {confirm==='send'&&canSend?<><div><b>{options.find(m=>m.id===child)?.company_name} için {changed.length} ürün seçtiniz.</b>
                  {changed.map(x=><div key={x.product.id}>{x.product.name} · {x.product.sku} · {tl(x.current)} → {tl(x.amount??0)} / adet</div>)}
                  <small>Yeni tutarlar karşı taraf kabul ettiğinde geçerli olur. Eski siparişlerdeki paylar korunur.</small></div>
                <button type="button" disabled={busy} onClick={()=>void send()}>Teklifi gönder</button>
                <button type="button" className="secondary" disabled={busy} onClick={()=>setConfirm('')}>Vazgeç</button></>:
                <button type="button" disabled={!canSend||busy} onClick={()=>setConfirm('send')}>Teklifi gözden geçir ({changed.length})</button>}
            </div>
          </>}
        </>}
    </section>}
    {!!sent.length&&<section className={s.card}><h3>Gönderdiğiniz teklifler</h3>{sent.map(t=>
      <div key={t.id} className={s.row}><div><b>{t.partner} · {t.product_name}</b><small>{dateTime(t.created_at)} · {tl(t.unit_cents)} / adet</small></div>
        {data.canAct&&<button type="button" className="secondary" disabled={busy} onClick={()=>void answer(t.id,'WITHDRAWN')}>Geri çek</button>}
      </div>)}</section>}
    <section className={s.card}><h3>Kabul edilen ürün payları</h3>
      {!current.length&&<p>Henüz kabul edilmiş pay bulunmuyor.</p>}
      {current.map(t=><div className={s.row} key={t.id}><div><b>{t.product_name}</b>
        <small>{t.incoming?'Hakkım':t.outgoing?'Verdiğim pay':'Alt ekip'} · {t.partner} · {dateTime(t.decided_at!)}</small></div><strong>{tl(t.unit_cents)} / adet</strong></div>)}
      {!!data.history.length&&<details><summary>Geçmiş kararlar · Son {data.history.length} kayıt</summary>
        {data.history.map((t,i)=><div className={s.row} key={i}><div><b>{t.partner} · {t.product_name}</b>
          <small>{stateLabel[t.state]} · {dateTime(t.ended_at??t.decided_at??t.created_at)}</small></div><strong>{tl(t.unit_cents)}</strong></div>)}
      </details>}
    </section>
  </>;
}
