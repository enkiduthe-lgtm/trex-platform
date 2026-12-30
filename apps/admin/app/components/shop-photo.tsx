'use client';
import {useState} from 'react';
import s from './shop.module.css';

export function ShopPhoto({product}:{product:{id:string;name:string}}){
  const [failed,setFailed]=useState(false);
  const [attempt,retry]=useState(0);
  const src='/v1/assets/product/'+encodeURIComponent(product.id);
  return <div className={s.photo}>
    {failed ? <>
      <small>Görsel yüklenemedi</small>
      <button type="button" onClick={()=>{retry(n=>n+1);setFailed(false)}}>Tekrar dene</button>
    </> : <img src={attempt?src+'?retry='+attempt:src} alt={product.name}
      width="180" height="180" loading="lazy" decoding="async" onError={()=>setFailed(true)}/>}
  </div>
}
