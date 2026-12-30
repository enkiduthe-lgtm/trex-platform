'use client';
import {useState} from 'react';
import {dateTime,tl} from '../components/team-model';
import type {PortalProduct} from './product-catalog';
import s from '../components/dealer-team.module.css';

export function BulkPurchase({products,disabled,add,reply}:{reply:(id:string,decision:'ACCEPTED'|'DECLINED')=>void;products:PortalProduct[];disabled:boolean;add:(product:PortalProduct,quantity:number,id:string,amount:string)=>void}){
 const options=products.filter(p=>p.currency==='TRY'&&p.bulk?.length);
 const [id,setId]=useState(''),[count,setCount]=useState('');
 const product=options.find(p=>p.id===id);
 const qty=Number(count);
 const best=product?.bulk?.find(b=>Date.parse(b.expires)>Date.now()&&(b.kind==='QUOTE'?b.decision==='ACCEPTED'&&b.quantity===qty:b.quantity<=qty));
 if(!options.length)return null;
 return <details className={s.team} id="toplu-alim"><summary style={{background:'#12583e',color:'white',borderRadius:14,padding:'16px 20px',cursor:'pointer',fontWeight:700}}>Toplu alım ve özel fiyatlarım · {options.length} ürün <span style={{display:'inline-block',background:'#d6f7d8',color:'#12492e',padding:'6px 12px',borderRadius:20}}>Teklifleri ve fiyatları incele</span></summary>
   <section className={s.card}>
    <p>Stok alımını ayrı bir sepetle yapın. İndirim farkı prim bakiyenizden düşülmez. Stok alımı ekip primi oluşturmaz. Geçerli fiyatlar arasında en düşük birim fiyat uygulanır.</p>
    <label>Ürün<select value={id} onChange={e=>{setId(e.target.value);setCount('');}}>
      <option value="">Ürün seçin</option>
      {options.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
    </select></label>
    {product&&<>
      {product.bulk?.map(b=>{
        const total=Math.round(Number(b.amount)*100)*b.quantity;
        const normal=Math.round(Number(product.amount)*100)*b.quantity;
        const pending=b.kind==='QUOTE'&&!b.decision;
        const expired=Date.parse(b.expires)<=Date.now();
        return <div key={b.id} className={s.row}><div>
          <b>{b.quantity} adet{b.kind==='TIER'?' ve üzeri':' · Tek seferlik teklif'} · {tl(Math.round(Number(b.amount)*100))} / adet</b>
          <small>{b.quantity} adet için normal toplam {tl(normal)} · Özel toplam {tl(total)}</small>
          <strong>Tasarruf {tl(normal-total)}</strong>
          <small>{b.decision==='ACCEPTED'?'Kabul edildi · ':''}Son kullanım {dateTime(b.expires)}</small>
        </div>
        {expired?<small>Süresi doldu</small>:pending?<div className={s.actions}>
          <button type="button" disabled={disabled} onClick={()=>{
            if(window.confirm(product.name+' · '+b.quantity+' adet · '+tl(total)+' teklifini kabul ediyor musunuz? Bu adım sipariş oluşturmaz.')){
              setCount(String(b.quantity));reply(b.id,'ACCEPTED');
            }
          }}>Kabul et</button>
          <button type="button" className="secondary" disabled={disabled} onClick={()=>{
            if(window.confirm(product.name+' · '+b.quantity+' adet · '+tl(total)+' teklifi reddedilsin mi?'))reply(b.id,'DECLINED');
          }}>Reddet</button></div>:<button type="button" disabled={disabled} onClick={()=>setCount(String(b.quantity))}>Adedi seç</button>}</div>
      })}
      <label>Ürün adedi<input type="number" value={count} onChange={e=>setCount(e.target.value)}/></label>
      {best&&Number.isInteger(qty)&&qty<=100000?<><b>{qty} × {best.amount} TL · Toplam {tl(Math.round(Number(best.amount)*100)*qty)}</b>
        {best.kind==='QUOTE'&&<small>Teklif bu siparişte kullanılır. İptalde yeni teklif gerekir.</small>}
        <button type="button" disabled={disabled} onClick={()=>add(product,qty,best.id,best.amount)}>Toplu alımı sepete ekle</button></>:<small>Tek seferlik teklif için önce kabul edin. Toplu fiyat için geçerli adedi seçin.</small>}
    </>}
   </section></details>;
}
