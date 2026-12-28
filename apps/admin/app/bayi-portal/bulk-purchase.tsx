'use client';
import {useState} from 'react';
import {dateTime,tl} from '../components/team-model';
import type {PortalProduct} from './product-catalog';
import s from '../components/dealer-team.module.css';

export function BulkPurchase({products,disabled,add}:{products:PortalProduct[];disabled:boolean;add:(product:PortalProduct,quantity:number,id:string,amount:string)=>void}){
 const options=products.filter(p=>p.currency==='TRY'&&p.bulk?.length);
 const [id,setId]=useState(''),[count,setCount]=useState('');
 const product=options.find(p=>p.id===id);
 const qty=Number(count);
 const best=product?.bulk?.find(b=>Date.parse(b.expires)>Date.now()&&(b.kind==='QUOTE'?b.quantity===qty:b.quantity<=qty));
 if(!options.length)return null;
 return <details className={s.team}><summary>Toplu stok alımı · Özel fiyatlarım ({options.length} ürün)</summary>
   <section className={s.card}>
    <p>Stok alımını ayrı bir sepetle yapın. Ekip primi oluşmaz. Geçerli fiyatlar arasında en düşük birim fiyat uygulanır.</p>
    <label>Ürün<select value={id} onChange={e=>{setId(e.target.value);setCount('');}}>
      <option value="">Ürün seçin</option>
      {options.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
    </select></label>
    {product&&<>
      {product.bulk?.map(b=><div key={b.id} className={s.row}><div><b>{b.quantity} adet{b.kind==='TIER'?' ve üzeri':' · Tek seferlik teklif'} · {b.amount} TL / adet</b>
       <small>Son kullanım {dateTime(b.expires)}</small></div><button type="button" onClick={()=>setCount(String(b.quantity))}>Adedi seç</button></div>)}
      <label>Ürün adedi<input type="number" value={count} onChange={e=>setCount(e.target.value)}/></label>
      {best&&Number.isInteger(qty)&&qty<=100000?<><b>{qty} × {best.amount} TL · Toplam {tl(Math.round(Number(best.amount)*100)*qty)}</b>
        {best.kind==='QUOTE'&&<small>Teklif bu siparişte kullanılır. İptalde yeni teklif gerekir.</small>}
        <button type="button" disabled={disabled} onClick={()=>add(product,qty,best.id,best.amount)}>Toplu alımı sepete ekle</button></>:<small>Geçerli teklif adedini veya toplu fiyat sınırını seçin.</small>}
    </>}
   </section></details>;
}
