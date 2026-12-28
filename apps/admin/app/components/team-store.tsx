'use client';
import {useEffect,useState} from 'react';
import {apiInView} from '../lib/api';
import {InvitationCode} from './team-invitation';
import s from './shop.module.css';

type Info={accepted:boolean;token:string|null;visits:string;orders:number;delivered:number;products:{id:string;name:string}[];sales:{order_number:string;status:string;created_at:string}[]};
const path='/dealer-portal/shop';
export function TeamStore(){
 const [info,set]=useState<Info>(),[selected,choose]=useState(''),[message,show]=useState(''),[busy,lock]=useState(false);
 useEffect(()=>{
   let here=true;
   void apiInView<Info>(()=>here,path).then(v=>{if(here)set(v)}).catch(()=>{if(here)show('Mağaza bilgileri alınamadı.')});
   return ()=>{here=false};
 },[]);
 async function toggle(){
   if(!info||busy)return;
   if(info.token&&!confirm('Paylaşılan bağlantılar kalıcı olarak kapatılsın mı?'))return;
   lock(true);show('');
   try{
    await apiInView(()=>true,path,{method:'POST',body:JSON.stringify({enabled:!info.token})});
    choose('');set(await apiInView<Info>(()=>true,path));
   }catch{show('Durum doğrulanamadı. Yeniden paylaşmadan önce sayfayı yenileyin.')}
   finally{lock(false)}
 }
 const url=info?.token?location.origin+'/magaza/'+info.token+(selected?'?urun='+selected:''):'';
 const statuses:Record<string,string>={PENDING_PAYMENT:'Ödeme bekliyor',PAID:'Ödendi',PROCESSING:'Hazırlanıyor',SHIPPED:'Kargoda',DELIVERED:'Teslim edildi',CANCELLED:'İptal',REFUNDED:'İade edildi'};
 return <section className={s.card}>
 <h3>Perakende mağazam</h3>
 <p>Müşteriniz TREX üzerinden sipariş verir. Bu bağlantıdan gelen satışlar pilot pay hesabında izlenir.</p>
 {info&&<>
 <p>{info.visits} açılış · {info.orders} sipariş · {info.delivered} teslimat</p>
 {!info.accepted&&<p>Mağazanızı açmak için bayilik sözleşmesini onaylayın.</p>}
 <button type="button" disabled={busy||(!info.accepted&&!info.token)} onClick={toggle}>{info.token?'Bağlantıyı kapat':'Mağazamı aç'}</button>
 {url&&info.accepted&&<>
 <label>Paylaşılacak ürün<select value={selected} onChange={e=>{choose(e.target.value);show('')}}><option value="">Tüm ürünler</option>{info.products.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
 <InvitationCode url={url} label="Perakende mağazası karekodu"/>
 <input readOnly aria-label="Mağaza adresi" value={url} onFocus={e=>e.target.select()}/>
 <button type="button" onClick={async()=>{try{await navigator.clipboard.writeText(url);show('Bağlantı kopyalandı.')}catch{show('Adresi seçip kopyalayın.')}}}>Bağlantıyı kopyala</button>
 <a href={'https://wa.me/?text='+encodeURIComponent(url)} target="_blank" rel="noreferrer">WhatsApp ile paylaş</a>
 </>}
 {info.sales.length>0&&<h4>Son siparişler</h4>}
 {info.sales.map(o=><div key={o.order_number}>{new Date(o.created_at).toLocaleDateString('tr-TR')} · {o.order_number} · {statuses[o.status]||o.status}</div>)}
 </>}
 <span role="status">{message}</span></section>
}
