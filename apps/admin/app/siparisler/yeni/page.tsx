'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { AdminNav } from '../../components/admin-nav';
import { useOrderPermissions } from '../../lib/use-order-permissions';
import { api, apiInView, ApiError } from '../../lib/api';
import { reviewAdminOrder, verifyAdminOrderOptions, type AdminOrderOptions as Options } from '../../lib/admin-order-review';
import styles from '../orders.module.css';
import { customerDeliveryFields } from '../../lib/customer-selection';
import { matchesCustomer } from '../../lib/customer-search';

const money = (value:number,currency='TRY') => value.toLocaleString('tr-TR',{style:'currency',currency});
const emptyOrderForm={salesChannel:'',customerId:'',warehouseId:'',recipientName:'',contactEmail:'',phone:'',city:'',district:'',addressLine:'',postalCode:'',paymentMethod:'TRANSFER',currency:'TRY',priceChangeReason:''};
export default function NewOrder() {
  const router = useRouter();
  const { permissions, checking: accessLoading, error: accessError, accessRef, refresh:refreshAccess } = useOrderPermissions();
  const [optionsRecord,setOptionsRecord] = useState<{key:string;value:Options}|null>(null);
  const [optionsRevision,setOptionsRevision]=useState(0);
  const [readState,setReadState]=useState({key:'',loading:false,error:''});
  const [message,setMessage] = useState('');
  const [customerSearch,setCustomerSearch] = useState('');
  const [recentCustomerId,setRecentCustomerId] = useState('');
  useEffect(() => {
    try { setRecentCustomerId(window.localStorage.getItem('trex_recent_order_customer') ?? ''); } catch { /* Tarayıcı depolaması kapalıysa müşteri araması çalışmaya devam eder. */ }
  }, []);
  const [busy,setBusy] = useState(false);
  const lock = useRef(false),completed=useRef(false);
  type Attempt={payload:string;key:string;channel:string;uncertain:boolean};
  const attempt = useRef<Attempt|null>(null);
  const [uncertain,setUncertain]=useState(false),[receipt,setReceipt]=useState<{id:string;channel:string}|null>(null);
  const alive=useRef(false),lifetime=useRef(0);
  const [form,setForm] = useState(emptyOrderForm);
  const [codServiceFee,setCodServiceFee] = useState('75');
  const [items,setItems] = useState([{ productId:'',quantity:1,unitAmount:'' }]);
  const optionsKey=form.salesChannel+':'+optionsRevision;
  const options=permissions.create&&optionsRecord?.key===optionsKey?optionsRecord.value:null;
  const optionsError=readState.key===optionsKey?readState.error:'';
  const optionsLoading=!!form.salesChannel&&permissions.create&&(readState.key!==optionsKey||readState.loading);
  const matchedCustomers=options?.customers.filter(customer=>matchesCustomer(customer,customerSearch)).slice(0,8)??[];
  const recentCustomer=options?.customers.find(customer=>customer.id===recentCustomerId);
  const view={form,items,codServiceFee,options,optionsKey};const current=useRef(view);current.current=view;
  const mayCreate=()=>accessRef.current.ready&&accessRef.current.permissions.create;
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;lifetime.current++;};},[]);
  useEffect(() => {
    if (!permissions.create || !form.salesChannel) {setOptionsRecord(null);setReadState({key:'',loading:false,error:''});return;}
    let cancelled=false;
    setReadState({key:optionsKey,loading:true,error:''});
    api<unknown>(`/admin/orders/creation-options?channel=${encodeURIComponent(form.salesChannel)}`).then(result=>{if(!cancelled)setOptionsRecord({key:optionsKey,value:verifyAdminOrderOptions(result)});}).catch(error => {if(!cancelled)setReadState({key:optionsKey,loading:false,error:error instanceof Error?error.message:'Sipariş bilgileri yüklenemedi.'});}).finally(()=>{if(!cancelled)setReadState(previous=>previous.key===optionsKey?{...previous,loading:false}:previous);});
    return ()=>{cancelled=true;};
  },[form.salesChannel,permissions.create,optionsRevision]);
  function chooseCustomer(id:string) {
    if(!alive.current||!mayCreate()||lock.current||!current.current.options||current.current.optionsKey!==optionsKey)return;
    if(id&&!current.current.options.customers.some(item=>item.id===id))return;
    const customer = options?.customers.find(item => item.id===id);
    if (customer) {
      setRecentCustomerId(customer.id);
      try { window.localStorage.setItem('trex_recent_order_customer', customer.id); } catch { /* Seçim depolama olmadan da siparişe uygulanır. */ }
    }
    setForm(current => ({ ...current,...customerDeliveryFields(current,id),customerId:id,recipientName:customer ? `${customer.first_name} ${customer.last_name}` : '',contactEmail:customer?.email ?? '',phone:customer?.phone ?? '' }));
  }
  async function submit(event:FormEvent) {
    event.preventDefault();
    if(!alive.current||lock.current||completed.current||!mayCreate()||current.current.optionsKey!==optionsKey)return;
    const latest=current.current;
    if(!latest.options||optionsLoading||unavailable){setMessage('Ürün ve depo bilgileri hazır olmadan sipariş oluşturulamaz.');return;}
    let payload:string;
    try{payload=JSON.stringify(reviewAdminOrder(latest.form,latest.items,latest.codServiceFee,latest.options));}catch(error){setMessage(error instanceof Error?error.message:'Sipariş bilgilerini kontrol edin.');return;}
    if(attempt.current?.uncertain&&attempt.current.payload!==payload){setMessage('Önceki siparişin sonucu belirsiz. Bilgileri değiştirip yeni kayıt göndermeden önce aşağıdaki düğmeyle aynı siparişi kontrol edin.');return;}
    if(attempt.current?.payload!==payload)attempt.current={payload,key:crypto.randomUUID(),channel:latest.form.salesChannel,uncertain:false};
    await sendAttempt(attempt.current);
  }
  async function sendAttempt(intent:Attempt){
    if(!alive.current||lock.current||completed.current||!mayCreate()||attempt.current!==intent)return;
    const epoch=lifetime.current,active=()=>alive.current&&lifetime.current===epoch;
    const inView=()=>active()&&current.current.form.salesChannel===intent.channel;
    lock.current=true;setBusy(true);setMessage('');
    let acknowledged=false;
    try {
      const result=await apiInView<{id:string}>(inView,'/admin/orders',{method:'POST',headers:{'Idempotency-Key':intent.key},body:intent.payload});
      if(!active())return;
      if(!result||typeof result.id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result.id))throw new Error('Sipariş kaydı yanıtı doğrulanamadı. Aynı işlem numarasıyla yeniden kontrol edin.');
      acknowledged=true;intent.uncertain=false;completed.current=true;setUncertain(false);setReceipt({id:result.id,channel:intent.channel});
      if(inView()&&mayCreate())router.push('/siparisler/'+result.id);
    } catch(error) {
      if(!active())return;
      if(acknowledged){setMessage('Sipariş kaydedildi. Kaydedilen Siparişi Aç bağlantısını kullanın.');return;}
      intent.uncertain=!(error instanceof ApiError&&error.status>=400&&error.status<500&&error.status!==408);setUncertain(intent.uncertain);
      setMessage((error instanceof Error?error.message:'Sipariş oluşturulamadı.')+(intent.uncertain?' Kayıt sonucunu doğrulamak için aynı siparişi yeniden kontrol edin.':''));
    }finally{if(active()){lock.current=false;setBusy(false);}}
  }
  function startNew(){if(!alive.current||lock.current||!mayCreate())return;completed.current=false;attempt.current=null;setReceipt(null);setUncertain(false);setMessage('');setForm(emptyOrderForm);setItems([{productId:'',quantity:1,unitAmount:''}]);setCodServiceFee('75');setCustomerSearch('');}
  const total = items.reduce((sum,item) => sum+Number(item.unitAmount!==''?item.unitAmount:(form.currency==='TRY'?options?.products.find(product => product.id===item.productId)?.amount:0) ?? 0)*item.quantity,0);
  const unavailable = !options || !options.warehouses.length || !options.products.some(product => product.amount!==null&&product.currency?.trim()==='TRY');
  return <main><AdminNav/><section className={styles.page}>{accessLoading ? <p role="status">İşlem Yetkileri Kontrol Ediliyor…</p> : (accessError || !permissions.create) && <p role="alert">{accessError || 'Yeni Sipariş Oluşturma Yetkiniz Yok.'}</p>}
    <Link href="/siparisler">← Siparişler</Link><h1>Yeni yönetici siparişi</h1>
    <p className={styles.notice}>Stok sipariş için ayrılır. Havale ve elden nakit siparişleri tahsilat onayını bekler. Elden nakit seçmek, para alındığı anlamına gelmez. Kapıda ödeme siparişleri depoya hazırlanmak üzere gönderilir; ödeme, teslimatta tahsil edilip finans tarafından onaylanana kadar bekliyor görünür.</p>
    {message&&<p role={receipt?'status':'alert'} className={receipt?styles.notice:styles.errorNotice}>{message}</p>}
    {uncertain&&<section className={styles.warningNotice} role="alert"><p>Önceki kaydın sonucu henüz doğrulanmadı. Kayıt varsa aynı sipariş açılır; yoksa önce gönderdiğiniz bilgilerle tamamlanır. Formda sonradan yapılan değişiklikler bu işlemde kullanılmaz.</p><div className="button-row"><button type="button" disabled={busy||accessLoading||!permissions.create} onClick={()=>{if(attempt.current)void sendAttempt(attempt.current);}}>Kaydı Kontrol Et / Tamamla</button><Link href="/siparisler">Sipariş Listesini Aç</Link></div></section>}
    {receipt&&!accessLoading&&permissions.viewOrders&&<section className={styles.notice} role="status"><p>Sipariş kaydı oluşturuldu.</p><div className="button-row"><Link href={'/siparisler/'+receipt.id}>Kaydedilen Siparişi Aç</Link><button type="button" disabled={busy||!permissions.create} onClick={startNew}>Yeni Siparişe Başla</button></div></section>}
    {accessError&&<button type="button" onClick={()=>void refreshAccess()}>Yetkileri Yeniden Kontrol Et</button>}
    <section className={styles.notice}><label>Satış kanalı<select required value={form.salesChannel} disabled={busy||accessLoading||!permissions.create||!!receipt} onChange={event=>{setMessage('');setForm({...form,salesChannel:event.target.value});setItems([{productId:'',quantity:1,unitAmount:''}]);}}><option value="">Kanal seçin</option><option value="RETAIL">Perakende Satış</option><option value="WHOLESALE">Toptan Satış</option><option value="PUBLIC_WEB">Site Satış</option><option value="INSTAGRAM">Instagram Satış</option><option value="DEALER_PORTAL">Bayi Satış</option><option value="MARKETPLACE">Pazaryeri Satış</option></select></label><p>Seçim, sipariş raporları ve kanal bazlı fiyatlandırmada kullanılır. Pazaryeri entegrasyonu bağlandığında kayıtlar otomatik bu kanala düşer.</p></section>
    {optionsLoading&&<p role="status">Ürün Ve Depo Seçenekleri Yükleniyor…</p>}{optionsError&&<section className={styles.errorNotice}><p role="alert">{optionsError}</p><button type="button" disabled={busy||optionsLoading||accessLoading||!permissions.create} onClick={()=>setOptionsRevision(value=>value+1)}>Tekrar Dene</button></section>}
    {options&&<form onSubmit={submit} className={styles.newOrder}>
      <fieldset disabled={accessLoading||!permissions.create||busy||unavailable||!!receipt}><legend>Müşteri ve teslimat</legend><div className={styles.formGrid}>
        <div className="customer-picker">{recentCustomer && !form.customerId && <div className="customer-suggestions"><button type="button" onClick={()=>chooseCustomer(recentCustomer.id)}><small>Son Kullanılan Müşteri</small><strong>{recentCustomer.first_name} {recentCustomer.last_name}</strong><span>{recentCustomer.email} · {recentCustomer.phone??'Telefon Yok'}</span><small>Bu Müşteriyi Siparişe Ata</small></button></div>}<label>Kayıtlı Müşteri Ara<input value={customerSearch} onChange={event=>setCustomerSearch(event.target.value)} placeholder="Ad, Telefon Veya E-Posta" autoComplete="off" /></label>{customerSearch.trim() && <div className="customer-suggestions">{!matchedCustomers.length&&<p role="status">Eşleşen Müşteri Bulunamadı.</p>}{matchedCustomers.map(customer=><button type="button" key={customer.id} onClick={()=>{chooseCustomer(customer.id);setCustomerSearch('');}}><strong>{customer.first_name} {customer.last_name}</strong><span>{customer.email} · {customer.phone??'Telefon Yok'}</span><small>Bu Müşteriyi Siparişe Ata</small></button>)}</div>}<label>Seçilen Müşteri<select value={form.customerId} onChange={event=>chooseCustomer(event.target.value)}><option value="">Yeni / Misafir Müşteri</option>{options.customers.map(customer=><option key={customer.id} value={customer.id}>{customer.first_name} {customer.last_name} · {customer.email}</option>)}</select></label></div>
        <label>Depo<select required value={form.warehouseId} onChange={event=>setForm({...form,warehouseId:event.target.value})}><option value="">Depo seçin</option>{options.warehouses.map(warehouse=><option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select></label>
        <label>Alıcı adı<input required maxLength={160} value={form.recipientName} onChange={event=>setForm({...form,recipientName:event.target.value})}/></label>
        <label>E-posta<input required type="email" maxLength={254} value={form.contactEmail} onChange={event=>setForm({...form,contactEmail:event.target.value})}/></label>
        <label>Telefon<input required type="tel" maxLength={40} value={form.phone} onChange={event=>setForm({...form,phone:event.target.value})}/></label>
        <label>İl<input required maxLength={100} value={form.city} onChange={event=>setForm({...form,city:event.target.value})}/></label>
        <label>İlçe<input required maxLength={100} value={form.district} onChange={event=>setForm({...form,district:event.target.value})}/></label>
        <label>Posta kodu<input maxLength={20} value={form.postalCode} onChange={event=>setForm({...form,postalCode:event.target.value})}/></label>
        <label className={styles.fullWidth}>Teslimat adresi<textarea required maxLength={500} value={form.addressLine} onChange={event=>setForm({...form,addressLine:event.target.value})}/></label>
      </div></fieldset>
      {unavailable&&<p role="alert">Önce aktif bir depo ve TL fiyatı olan aktif ürün ekleyin.</p>}
      <fieldset disabled={accessLoading || !permissions.create || busy||unavailable}><legend>Ürünler</legend>
        {items.map((item,index)=>{const product=options.products.find(value=>value.id===item.productId);return <div key={index} className={styles.itemRow}>
          <label>Ürün<select required value={item.productId} onChange={event=>setItems(current=>current.map((value,i)=>i===index?{...value,productId:event.target.value,unitAmount:''}:value))}><option value="">Ürün seçin</option>{options.products.filter(value=>value.amount!==null&&value.currency?.trim()==='TRY').map(value=><option key={value.id} value={value.id} disabled={items.some((line,i)=>i!==index&&line.productId===value.id)}>{value.name} · {value.sku} · {money(Number(value.amount))}</option>)}</select></label>
          <label>Adet<input required type="number" min={1} max={100000} step={1} value={item.quantity} onChange={event=>setItems(current=>current.map((value,i)=>i===index?{...value,quantity:Number(event.target.value)}:value))}/></label>
          <label>Özel birim fiyat ({form.currency})<input required={form.currency!=='TRY'} type="number" min={0} max={9999999999.99} step="0.01" placeholder={form.currency==='TRY'?(product?.amount??'Sistem fiyatı'):'Döviz tutarını girin'} value={item.unitAmount} onChange={event=>setItems(current=>current.map((value,i)=>i===index?{...value,unitAmount:event.target.value}:value))}/></label>
          <span>{money(Number(item.unitAmount!==''?item.unitAmount:(form.currency==='TRY'?product?.amount:0) ?? 0)*item.quantity,form.currency)}</span>
          <button type="button" disabled={items.length===1} onClick={()=>setItems(current=>current.filter((_,i)=>i!==index))}>Kaldır</button>
        </div>})}
        <button type="button" disabled={items.length>=100} onClick={()=>setItems(current=>[...current,{productId:'',quantity:1,unitAmount:''}])}>+ Ürün ekle</button>
        <p>TL için özel fiyat boşsa sistem fiyatı kullanılır. Dövizde her tutarı elle girin; otomatik kur dönüşümü yapılmaz. Buradaki fiyat yalnız bu siparişi etkiler.</p>
        {items.some(item=>item.unitAmount!=='')&&<label>Fiyat değişiklik nedeni<input required maxLength={500} value={form.priceChangeReason} onChange={event=>setForm({...form,priceChangeReason:event.target.value})}/></label>}
      </fieldset>
      <fieldset disabled={accessLoading || !permissions.create || busy||unavailable}><legend>Ödeme</legend><label>Ödeme yöntemi<select value={form.paymentMethod} onChange={event=>{const method=event.target.value;setForm({...form,paymentMethod:method,currency:method.startsWith('COD_')?'TRY':form.currency});if(method.startsWith('COD_')&&form.currency!=='TRY')setItems(current=>current.map(item=>({...item,unitAmount:''})))}}><option value="TRANSFER">Havale / EFT</option><option value="HAND_CASH">Elden nakit</option><option value="COD_CARD">Kapıda ödeme — kart</option><option value="COD_CASH">Kapıda ödeme — nakit</option></select></label><label>Para birimi<select value={form.currency} disabled={form.paymentMethod.startsWith('COD_')} onChange={event=>{setForm({...form,currency:event.target.value});setItems(current=>current.map(item=>({...item,unitAmount:''})))}}><option value="TRY">TL — Türk lirası</option><option value="EUR">EUR — Euro</option><option value="USD">USD — Dolar</option></select></label>{form.paymentMethod.startsWith('COD_')&&<label>Kapıda Ödeme Hizmet Bedeli (TL)<input type="number" min="0" max="9999999999.99" step="0.01" required value={codServiceFee} onChange={event=>setCodServiceFee(event.target.value)}/></label>}<p>Ürün Toplamı: <strong>{money(total,form.currency)}</strong></p><p>Hizmet Bedeli: <strong>{money(form.paymentMethod.startsWith('COD_')?Number(codServiceFee):0,form.currency)}</strong></p>{form.paymentMethod.startsWith('COD_')&&<div role="note" style={{gridColumn:'1 / -1',padding:16,border:'1px solid #cbd5e1',borderRadius:8,background:'#f8fafc',color:'#0f172a'}}><strong>Aras Kapıda Ödeme</strong><p>Tahsilat: {form.paymentMethod==='COD_CARD'?'Kredi Kartı':'Nakit'} · Kargo Ücreti: Gönderici Ödemeli</p><p>Ürünler Ve Hizmet Bedeli Müşteriden Birlikte Tahsil Edilir.</p></div>}<p>Tahmini toplam: <strong>{money(total+(form.paymentMethod.startsWith('COD_')?Number(codServiceFee):0),form.currency)}</strong> · Kesin fiyat ve stok kayıt sırasında doğrulanır.</p><button type="submit">{busy?'Kaydediliyor…':'Siparişi oluştur'}</button></fieldset>
    </form>}
  </section></main>;
}
