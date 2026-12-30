'use client';
import {useParams} from 'next/navigation';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {ShopPhoto} from '../../components/shop-photo';
import s from '../../components/shop.module.css';

type Catalog={products:{id:string;name:string;amount:string}[];code:string;legal:{code:string;title:string;version:string;body:string}[];warehouse:string;cod:string;card:boolean};
const money=(n:number)=>(n/100).toLocaleString('tr-TR',{style:'currency',currency:'TRY'});
class Rejected extends Error {}
async function request(path:string,body?:unknown,headers:Record<string,string>={}){
 const res=await fetch('/v1/'+path,{method:body?'POST':'GET',credentials:'omit',cache:'no-store',
  headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
 if([400,403,404,409,422].includes(res.status))throw new Rejected();
 if(!res.ok)throw new Error('İşlem doğrulanamadı. Fiyatı ve stok durumunu kontrol edin.');
 return res.json();
}
export default function Page(){
 const {token}=useParams<{token:string}>();
 return <Shop key={token} token={token}/>;
}
function Shop({token}:{token:string}){
 const [catalog,set]=useState<Catalog>(),[qty,change]=useState<Record<string,number>>({});
 const [method,pay]=useState('TRANSFER'),[error,warn]=useState(''),[order,finish]=useState(''),[busy,lock]=useState(false);
 const storageKey='trex-store-card-'+token;
 const [awaitingTransfer,setAwaitingTransfer]=useState(false);
 const checking=useRef(false),paying=useRef(false);
 function remember(){
   try{sessionStorage.setItem(storageKey,JSON.stringify({...attempt.current,method}))}catch{/* keep in memory */}
 }
 const [recovery,restore]=useState('');
 function forget(){try{sessionStorage.removeItem(storageKey)}catch{/* private browser */}}
 async function inspect(){
   if(!attempt.current||checking.current)return;
   checking.current=true;lock(true);warn('');restore('CHECKING');
   try{
     const result=await request('payments/store-status',attempt.current);
     if(result.status==='PAID'&&result.orderNumber){finish(result.orderNumber);forget();return}
     if(result.status==='ORDER_CREATED'&&result.orderNumber){
       pay(result.method);setAwaitingTransfer(result.awaitingTransfer===true);
       finish(result.orderNumber);forget();return;
     }
     restore(result.status||'REVIEW');
   }catch{restore('UNKNOWN')}
   finally{checking.current=false;lock(false)}
 }
 const pending=useRef<{key:string;body:Record<string,unknown>;guestKey:string}|null>(null);
 const attempt=useRef<{checkoutId:string;guestKey:string}|null>(null),sending=useRef(false);
 useEffect(()=>{
  let here=true;
  const path='shops/'+encodeURIComponent(token);
  const recover=()=>{
    try{
      const saved=JSON.parse(sessionStorage.getItem(storageKey)||'null');
      if(saved?.checkoutId&&saved?.guestKey){
        attempt.current={checkoutId:saved.checkoutId,guestKey:saved.guestKey};
        pay(['TRANSFER','COD'].includes(saved.method)?saved.method:'CARD');void inspect();
      }
    }catch{/* session storage unavailable */}
  };
  recover();
  const back=(e:PageTransitionEvent)=>{if(e.persisted)recover()};
  window.addEventListener('pageshow',back);
  request(path).then((v:Catalog)=>{
    if(!here)return;
    set(v);
    const chosen=new URLSearchParams(location.search).get('urun');
    if(chosen&&v.products.some(p=>p.id===chosen))change({[chosen]:1});
    else if(chosen)warn('Paylaşılan ürün şu anda satışta değil.');
    void request(path+'/visit',{}).catch(()=>{});
  }).catch(()=>{if(here)warn('Mağaza açılamadı. Bağlantıyı kontrol edin.')});
  return ()=>{here=false;window.removeEventListener('pageshow',back)};
 },[token]);
 const products=catalog?.products||[];
 const subtotal=products.reduce((a,p)=>a+Math.round(Number(p.amount)*100)*(qty[p.id]||0),0);
 const fee=method==='COD'?Math.round(Number(catalog?.cod)*100):0;
 async function openCard(){
   if(!attempt.current)return;
   if(paying.current)return;
   paying.current=true;remember();
   lock(true);
   try{
    const {redirectUrl}=await request('payments/initialize',attempt.current);
    if(typeof redirectUrl!=='string'||!/^https:\/\/www\.paytr\.com\/odeme\/guvenli\/[\w-]+$/.test(redirectUrl))throw new Error();
    location.assign(redirectUrl);
   }catch{await inspect()}
   finally{paying.current=false;lock(false)}
 }
 async function completeManual(){
   if(!attempt.current||paying.current||checking.current||!['TRANSFER','COD'].includes(method))return;
   paying.current=true;lock(true);warn('');remember();
   try{
     const result=await request('payments/manual',{...attempt.current,method});
     if(!result.orderNumber)throw new Error();
     if(result.replayed){await inspect();return}
     setAwaitingTransfer(method==='TRANSFER');finish(result.orderNumber);forget();
   }catch{await inspect()}
   finally{paying.current=false;lock(false)}
 }
 async function submit(event:FormEvent<HTMLFormElement>){
   event.preventDefault();
   if(!catalog||sending.current||busy||recovery||order||!subtotal)return;
   const fields=Object.fromEntries(new FormData(event.currentTarget));
   sending.current=true;lock(true);warn('');
   try{
    if(!attempt.current){
     if(!pending.current){
       const {id,guestKey}=await request('carts/guest',{});
       for(const p of products)if(qty[p.id])await request('carts/'+id+'/items',{productId:p.id,quantity:qty[p.id]},{'x-guest-key':guestKey});
       pending.current={key:crypto.randomUUID(),guestKey,body:{...fields,guestKey,cartId:id,warehouseId:catalog.warehouse,storeToken:token,
         storeTotal:(subtotal/100).toFixed(2),reservationMinutes:20,legalAcceptances:catalog.legal.map(({code,version})=>({code,version}))}};
     }
     const {key,body,guestKey}=pending.current;
     const {checkoutId}=await request('checkout',body,{'Idempotency-Key':key});
     if(!checkoutId)throw new Error();
     attempt.current={checkoutId,guestKey};
     pending.current=null;
    }
    if(method==='CARD'){
     await openCard();return;
    }
    await completeManual();
   }catch(e){
    if(e instanceof Rejected&&!attempt.current)pending.current=null;
    warn(pending.current?'Sepet yanıtı alınamadı. Sayfayı yenilemeden aynı işlemi kontrol edin.':attempt.current?'Ödeme sonucu doğrulanamadı. Yeni sipariş açmadan aynı işlemi tekrar kontrol edin.':'Sepet oluşturulamadı. Stok, fiyat ve teslimat bilgilerini kontrol edin.');
   }finally{sending.current=false;lock(false)}
 }
 return <main className={s.page}><form className={s.card} onSubmit={submit}>
 <strong>TREX TEA</strong>
 {order?<section role="status"><h1>Siparişiniz alındı</h1><p>{order}</p>{awaitingTransfer&&<p>Havale onayı bekleniyor. Açıklamaya sipariş numaranızı yazın.</p>}</section>:recovery?<section aria-live="polite">
 <h1>{method==='CARD'?'Online ödeme':method==='COD'?'Kapıda ödeme':'Havale'} · Sipariş kontrolü</h1>
 <p>{({
   CHECKING:'Ödeme kaydı kontrol ediliyor…',
   NOT_STARTED:'Bu sepet için ödeme kaydı yok. Aynı sepetten devam edebilirsiniz.',
   FAILED:'Ödeme başarısız oldu. Yeni bir sepet hazırlayabilirsiniz.',
   EXPIRED:'Ödeme başlamadan sepetin süresi doldu.',
   PENDING:'PayTR sonucu bekleniyor. Tekrar ödeme yapmayın.',
   REVIEW:'Ödemeniz için destek ekibiyle görüşün. Tekrar ödeme yapmayın.'
 } as Record<string,string>)[recovery]||'Ödeme bilgisi alınamadı. Yeni sipariş vermeden tekrar kontrol edin.'}</p>
 {['FAILED','EXPIRED'].includes(recovery)?
 <button type="button" onClick={()=>{forget();location.reload()}}>Ürünlere dön</button>:
 recovery==='NOT_STARTED'&&method!=='CARD'?<button type="button" disabled={busy} onClick={completeManual}>Aynı sepetle siparişi tamamla</button>:
 recovery==='NOT_STARTED'?<button type="button" disabled={busy} onClick={openCard}>Aynı sepetle PayTR’ye geç</button>:
 <button type="button" disabled={busy} onClick={inspect}>Sipariş durumunu kontrol et</button>}
 </section>:catalog?<>
 <h1>Ürün seçimi</h1><p>Bu sipariş {catalog.code} kodlu bayinin yönlendirmesiyle kaydedilir.</p>
 <fieldset disabled={busy||!!attempt.current||!!pending.current}>
 {products.length===0&&<p>Şu an satışta ürün yok.</p>}
 <div className={s.shopGrid}>{products.map(p=><article key={p.id}><ShopPhoto product={p}/><label>{p.name} · {money(Math.round(Number(p.amount)*100))} / adet
 <input type="number" min={0} max={99} step={1} aria-label={p.name+' adet'} value={qty[p.id]||''} placeholder="0" onChange={e=>change({...qty,[p.id]:Number(e.target.value)})}/></label></article>)}</div>
 <h2>Teslimat</h2>
 {Object.entries({recipientName:'Ad soyad',contactEmail:'E-posta',phone:'Telefon',city:'İl',district:'İlçe'}).map(([k,label])=><label key={k}>{label}<input name={k} required pattern={k==='contactEmail'?undefined:'.*\\S.*'} maxLength={k==='phone'?40:100} type={k==='contactEmail'?'email':k==='phone'?'tel':'text'}/></label>)}
 <label>Adres<textarea name="addressLine" required minLength={6} maxLength={500}/></label>
 <label>Ödeme yöntemi<select value={method} onChange={e=>pay(e.target.value)}><option value="TRANSFER">Havale</option><option value="COD">Kapıda nakit (+{catalog.cod} TL)</option>{catalog.card&&<option value="CARD">Online öde · PayTR</option>}</select></label>
 {catalog.legal.map(d=><article key={d.code}><details><summary>{d.title}</summary>{d.body}</details><label><input type="checkbox" required/>{d.title} metnini okudum ve kabul ediyorum.</label></article>)}
 </fieldset>
 <strong>Toplam {money(subtotal+fee)}</strong>
 <button disabled={!subtotal||busy}>{busy?'İşleniyor…':attempt.current||pending.current?'Aynı işlemi kontrol et':method==='CARD'?'Ödemeye geç':'Ödeme yükümlülüğüyle sipariş ver'}</button>
 </>:!error&&'Mağaza açılıyor…'}
 {error&&<p role="alert">{error}</p>}</form></main>
}
