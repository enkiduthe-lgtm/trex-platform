'use client';

import { PanelSymbol } from "../components/panel-symbol";
import { apiBaseUrl } from '../lib/api';
import { useState } from 'react';
import { dealerPackSummary } from '../lib/dealer-pack-summary';
import styles from './portal.module.css';

export type PortalProduct = {
  bulk?:{id:string;quantity:number;amount:string;decision?:string|null;kind:'QUOTE'|'TIER';expires:string}[];
  id:string;name:string;sku:string;amount:string|null;currency:string|null;
  available_quantity?:number;description?:string|null;image_url?:string|null;
  campaigns?:string[];
  packs?:{size:number;amount:string}[];
};
const money=(amount:string,currency:string)=>Number(amount).toLocaleString('tr-TR',{style:'currency',currency});

export function DealerPhoto({product}:{product:PortalProduct}){
  const [failed,setFailed]=useState('');
  const src=apiBaseUrl+'/assets/product/'+product.id+'?v='+encodeURIComponent(product.image_url??'');
  return <div className={styles.productImage}>
    {!product.image_url?<span>Ürün görseli eklenmemiş</span>:failed===src?
      <button type="button" className="secondary" onClick={()=>setFailed('')}>Görseli yeniden yükle</button>:
      <img key={src} src={src} alt={product.name} loading="lazy" onError={()=>setFailed(src)}/>}
  </div>;
}

export function ProductCatalog({products,currency,busy,onSingle,onPack,canOrder}:{
  canOrder:boolean;
  products:PortalProduct[];currency:string;busy:boolean;
  onSingle:(product:PortalProduct)=>void;onPack:(product:PortalProduct,size:number)=>void;
}) {
  const [search,setSearch]=useState('');
  const [campaignOnly,setCampaignOnly]=useState(false);
  const shown=products.filter(product=>(!campaignOnly||product.campaigns?.length)
    &&[product.name,product.sku,...(product.campaigns??[])].join(' ').toLocaleLowerCase('tr-TR').includes(search.trim().toLocaleLowerCase('tr-TR')));
  return <section className={styles.box}>
    <h2><PanelSymbol name="tag"/>Ürünler ve Bayi Fiyatları</h2>
    <label>Ürün ara<input type="search" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Ürün adı, SKU veya kampanya"/></label>
    <button type="button" className="secondary" aria-pressed={campaignOnly} onClick={()=>setCampaignOnly(current=>!current)}>Kampanya Ürünleri</button>
    <div className={styles.catalogGrid}>
      {shown.map(product=>{
        const priceCurrency=product.currency??currency;
        const hasStock=product.available_quantity===undefined||product.available_quantity>0;
        return <article className={styles.productCard} key={product.id}>
          <DealerPhoto product={product}/>
          <div className={styles.productContent}>
            <h3>{product.name}</h3><small>{product.sku}</small>
            {!!product.campaigns?.length&&<p className={styles.stockLabel}><strong>Kampanya</strong> · {product.campaigns.join(' · ')}</p>}
            {product.available_quantity!==undefined&&<p className={styles.stockLabel}>{hasStock?product.available_quantity+' adet stokta':'Stokta yok'}</p>}
            <div className={styles.table}><table aria-label="Seviyene özel alım fiyatları"><thead><tr><th>Alım</th><th>Fiyat</th><th>İşlem</th></tr></thead><tbody>
              <tr><th scope="row">Tekli alım</th><td><strong>{product.amount===null?'Fiyat tanımlanmamış':money(product.amount,priceCurrency)}</strong></td><td>
                <button type="button" disabled={!canOrder||busy||product.amount===null||!hasStock} onClick={()=>onSingle(product)}>1 Adet Ekle</button></td>
              </tr>
              </tbody></table>
            </div>
            {product.amount===null&&<p className={styles.stockLabel}>Sipariş için tekli bayi seviye fiyatı da tanımlanmalıdır. Fiyat tanımı için yöneticiyle iletişime geçin.</p>}
            <details className={styles.productDescription}><summary>Ürün bilgileri</summary><p>{product.description?.trim()||'Bu ürün için açıklama eklenmemiş.'}</p></details>
          </div>
        </article>;
      })}
    </div>
    {!shown.length&&<p role="status">Aramanıza uygun ürün bulunmuyor.</p>}
  </section>;
}
