'use client';
import { PanelSymbol } from "./panel-symbol";
import {useEffect,useRef,useState} from 'react';
import {apiInView} from '../lib/api';
import {InvitationCode} from './team-invitation';
import {ShopPhoto} from './shop-photo';
import s from './shop.module.css';

type Info={accepted:boolean;token:string|null;visits:string;orders:number;delivered:number;products:{id:string;name:string}[];sales:{order_number:string;status:string;created_at:string}[]};
const path='/dealer-portal/shop';
export function TeamStore(){
 const [info,set]=useState<Info>(),[selected,choose]=useState(''),[message,show]=useState(''),[busy,lock]=useState(false);
 const [query,search]=useState(''),[status,filter]=useState(''),[revision,reload]=useState(0);
 const mounted=useRef(false);
 useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false}},[]);
 useEffect(()=>{
   let here=true;
   void apiInView<Info>(()=>here,path).then(v=>{if(here)set(v)}).catch(()=>{if(here)show('Mağaza bilgileri alınamadı.')});
   return ()=>{here=false};
 },[revision]);
 async function toggle(){
   if(!info||busy)return;
   if(info.token&&!confirm('Paylaşılan bağlantılar kalıcı olarak kapatılsın mı?'))return;
   lock(true);show('');
   try{
    await apiInView(()=>mounted.current,path,{method:'POST',body:JSON.stringify({enabled:!info.token})});
    if(!mounted.current)return;
    choose('');set(await apiInView<Info>(()=>mounted.current,path));
   }catch{set(undefined);show('Durum doğrulanamadı. Yeniden paylaşmadan önce sayfayı yenileyin.')}
   finally{lock(false)}
 }
 const url=info?.token?location.origin+'/magaza/'+info.token+(selected?'?urun='+selected:''):'';
 const statuses:Record<string,string>={PENDING_PAYMENT:'Ödeme bekliyor',PAID:'Ödendi',PROCESSING:'Hazırlanıyor',SHIPPED:'Kargoda',DELIVERED:'Teslim edildi',CANCELLED:'İptal',REFUNDED:'İade edildi'};
 const sales=info?.sales.filter(o=>(!status||o.status===status)&&o.order_number.toLowerCase().includes(query.trim().toLowerCase()))??[];
 function refresh(){set(undefined);show('');choose('');filter('');search('');reload(n=>n+1)}
 return <section className={s.store} aria-label="Perakende mağazam">
   <header className={s.hero}>
     <div><small>TREX TEA · PERAKENDE</small><h2><PanelSymbol name="store"/>Mağazam</h2>
       <p>Müşteriniz bağlantınızdan sipariş verir. Bu satışlar pilot pay hesabında izlenir.</p></div>
     <button type="button" disabled={busy||(!info&&!message)} onClick={refresh}>Yenile</button>
   </header>
   {!info&&<p role="status">{message||'Mağaza yükleniyor…'}</p>}
   {info&&<>
     <div className={s.numbers}>
       <div>Açılış<strong>{info.visits}</strong></div>
       <div>Sipariş<strong>{info.orders}</strong></div>
       <div>Teslimat<strong>{info.delivered}</strong></div>
     </div>
     <div className={s.columns}>
       <section className={s.card}>
         <h3>{!info.accepted?'Sözleşme bekleniyor':info.token?'Mağaza açık':'Mağaza kapalı'}</h3>
         {!info.accepted&&<p>Yeni Sipariş bölümünden bayilik sözleşmesini onaylayın.</p>}
         {busy&&<p role="status">Mağaza durumu güncelleniyor…</p>}
         {url&&info.accepted&&!busy&&<>
           <label>Paylaşılacak ürün<select disabled={busy} value={selected} onChange={e=>{choose(e.target.value);show('')}}><option value="">Tüm ürünler</option>{info.products.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
           <div className={s.gallery} aria-label="Ürün görselleri">
             {info.products.map(p=><article key={p.id}>
               <ShopPhoto product={p}/>
               <button type="button" aria-pressed={selected===p.id} disabled={busy} onClick={()=>{choose(selected===p.id?'':p.id);show('')}}>{p.name}{selected===p.id?' ✓':''}</button>
             </article>)}
           </div>
           <input readOnly aria-label="Mağaza adresi" value={url} onFocus={e=>e.target.select()}/>
           <div className={s.actions}>
             <button type="button" disabled={busy} onClick={async()=>{try{await navigator.clipboard.writeText(url);show('Bağlantı kopyalandı.')}catch{show('Adresi seçip kopyalayın.')}}}><PanelSymbol name="copy"/>Bağlantıyı kopyala</button>
             <a href={'https://wa.me/?text='+encodeURIComponent(url)} target="_blank" rel="noreferrer">WhatsApp ile paylaş</a>
           </div>
           <output>{message}</output>
           <a className={s.preview} href={url} target="_blank" rel="noreferrer">Müşteri görünümünü aç ↗</a>
           <details><summary>Karekodu göster</summary><InvitationCode key={url} url={url} label="Perakende mağazası karekodu"/></details>
         </>}
         <button className={info.token?s.close:undefined} type="button" disabled={busy||(!info.accepted&&!info.token)} onClick={toggle}>{info.token?'Bağlantıyı kapat':'Mağazamı aç'}</button>
       </section>
       <section className={s.card}>
         <h3><PanelSymbol name="bag"/>Son siparişler</h3>
         {info.sales.length===0?<p>Mağaza bağlantınızdan henüz sipariş gelmedi.</p>:<>
           <div className={s.actions}>
             <label>Sipariş numarası<input type="search" value={query} onChange={e=>search(e.target.value)}/></label>
             <label>Durum<select value={status} onChange={e=>filter(e.target.value)}><option value="">Tümü</option>{Array.from(new Set(info.sales.map(o=>o.status))).map(k=><option key={k} value={k}>{statuses[k]||k}</option>)}</select></label>
           </div>
           <small role="status">{sales.length} / {info.sales.length} kayıt</small>
           {(status||query)&&<button type="button" className={s.preview} onClick={()=>{filter('');search('')}}>Filtreleri temizle</button>}
           {!sales.length&&<p>Aramanızla eşleşen sipariş yok.</p>}
           {sales.map(o=><article key={o.order_number}><strong>{o.order_number}</strong><small>{new Date(o.created_at).toLocaleDateString('tr-TR')}</small><span>{statuses[o.status]||o.status}</span></article>)}
         </>}
       </section>
     </div>
   </>}
 </section>
}
