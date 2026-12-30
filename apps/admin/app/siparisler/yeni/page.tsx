'use client';

import { PanelSymbol } from "../../components/panel-symbol";
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { AdminNav } from '../../components/admin-nav';
import { useOrderPermissions } from '../../lib/use-order-permissions';
import { api, apiInView, ApiError, getTokenSubject } from '../../lib/api';
import { reviewAdminOrder, verifyAdminOrderOptions, type AdminOrderOptions as Options } from '../../lib/admin-order-review';
import styles from '../orders.module.css';
import { customerDeliveryFields } from '../../lib/customer-selection';
import { matchesCustomer } from '../../lib/customer-search';
import { clearPendingOrderIntent, isDefinitiveOrderRejection, restorePendingOrderIntent, storePendingOrderIntent, type PendingOrderIntent } from '../../lib/pending-order-intent';

const money = (value:number,currency='TRY') => value.toLocaleString('tr-TR',{style:'currency',currency});
const emptyOrderForm={salesChannel:'',dealerId:'',customerId:'',warehouseId:'',recipientName:'',contactEmail:'',phone:'',city:'',district:'',addressLine:'',postalCode:'',paymentMethod:'TRANSFER',currency:'TRY',priceChangeReason:'',whatsappOrderUpdates:false,note:''};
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
  const [busy,setBusy] = useState(false),[recoveryReady,setRecoveryReady]=useState(false);
  const [expiredRecovery,setExpiredRecovery]=useState(false),[expiredHistoryChecked,setExpiredHistoryChecked]=useState(false);
  const lock = useRef(false),completed=useRef(false);
  const attempt = useRef<PendingOrderIntent|null>(null),recoveryHandled=useRef(false);
  const expiredSubject=useRef('');
  const [uncertain,setUncertain]=useState(false),[receipt,setReceipt]=useState<{id:string;channel:string}|null>(null);
  const alive=useRef(false),lifetime=useRef(0);
  const [form,setForm] = useState(emptyOrderForm);
  const [codServiceFee,setCodServiceFee] = useState('75');
  const [items,setItems] = useState([{ productId:'',quantity:1,unitAmount:'' }]);
  const dealerSale=form.salesChannel==='DEALER_PORTAL';
  const optionsKey=form.salesChannel+':'+form.dealerId+':'+optionsRevision;
  const options=permissions.create&&optionsRecord?.key===optionsKey?optionsRecord.value:null;
  const optionsError=readState.key===optionsKey?readState.error:'';
  const optionsLoading=!!form.salesChannel&&permissions.create&&(readState.key!==optionsKey||readState.loading);
  const matchedCustomers=options?.customers.filter(customer=>matchesCustomer(customer,customerSearch)).slice(0,8)??[];
  const recentCustomer=options?.customers.find(customer=>customer.id===recentCustomerId);
  const view={form,items,codServiceFee,options,optionsKey};const current=useRef(view);current.current=view;
  const mayCreate=()=>accessRef.current.ready&&accessRef.current.permissions.create;
  const expiredRecoveryHold=expiredRecovery&&(!expiredHistoryChecked||getTokenSubject()!==expiredSubject.current);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;lifetime.current++;};},[]);
  useEffect(()=>{
    if(accessLoading||recoveryHandled.current)return;
    if(accessError){setRecoveryReady(true);return;}
    if(!permissions.create){recoveryHandled.current=true;setRecoveryReady(true);return;}
    const subject=getTokenSubject();
    if(subject){
      const restored=restorePendingOrderIntent(subject,'/admin/orders');
      if(restored.attempt){attempt.current=restored.attempt;setForm({...emptyOrderForm,salesChannel:restored.attempt.channel});setUncertain(true);setMessage('Önceki sipariş gönderiminin yanıtı alınamamış. Sipariş bilgileri bu sekmede geçici olarak korundu; aynı işlem güvenle kontrol edilebilir.');}
      else if(restored.expired){expiredSubject.current=subject;setExpiredRecovery(true);setMessage('Önceki sipariş kontrol kaydının süresi dolmuş. Yeni siparişten önce mevcut siparişleri kontrol edin.');}
    }
    recoveryHandled.current=true;setRecoveryReady(true);
  },[accessLoading,accessError,permissions.create]);
  function acknowledgeExpiredOrderHistory(){
    const subject=getTokenSubject();
    if(!subject||subject!==expiredSubject.current){setMessage('Giriş hesabı değişti. Eski oturumun sipariş geçmişi kontrol edilmeden yeni kayıt açılmadı.');return;}
    if(!clearPendingOrderIntent(undefined,subject,'/admin/orders')){setMessage('Geçmiş kontrol işareti güvenle temizlenemedi. Sayfayı yenileyip tekrar deneyin.');return;}
    setExpiredHistoryChecked(true);setMessage('Sipariş geçmişi kontrolü onaylandı. Yeni sipariş oluşturabilirsiniz.');
  }
  useEffect(() => {
    if (!permissions.create || !form.salesChannel) {setOptionsRecord(null);setReadState({key:'',loading:false,error:''});return;}
    let cancelled=false;
    setReadState({key:optionsKey,loading:true,error:''});
    const { salesChannel, dealerId } = form;
    const params = new URLSearchParams({ channel: salesChannel });
    if (dealerId) params.set('dealerId',dealerId);
    api<unknown>(`/admin/orders/creation-options?${params}`).then(result=>{
      if(cancelled)return;
      const value=verifyAdminOrderOptions(result);
      setOptionsRecord({key:optionsKey,value});
      if(dealerId)setForm(previous=>previous.salesChannel===salesChannel&&previous.dealerId===dealerId
        ?{...previous,warehouseId:value.warehouses[0]?.id??''}:previous);
    }).catch(error => {if(!cancelled)setReadState({key:optionsKey,loading:false,error:error instanceof Error?error.message:'Sipariş bilgileri yüklenemedi.'});}).finally(()=>{if(!cancelled)setReadState(previous=>previous.key===optionsKey?{...previous,loading:false}:previous);});
    return ()=>{cancelled=true;};
  },[form.salesChannel,form.dealerId,permissions.create,optionsRevision]);
  function chooseCustomer(id:string) {
    if(!alive.current||!mayCreate()||lock.current||!current.current.options||current.current.optionsKey!==optionsKey)return;
    if(id&&!current.current.options.customers.some(item=>item.id===id))return;
    const customer = options?.customers.find(item => item.id===id);
    if (customer) {
      setRecentCustomerId(customer.id);
      try { window.localStorage.setItem('trex_recent_order_customer', customer.id); } catch { /* Seçim depolama olmadan da siparişe uygulanır. */ }
    }
    setForm(current => ({ ...current,...customerDeliveryFields(current,id),customerId:id,recipientName:customer ? `${customer.first_name} ${customer.last_name}` : '',contactEmail:customer?.email ?? '',phone:customer?.phone ?? '',whatsappOrderUpdates:false }));
  }
  async function submit(event:FormEvent) {
    event.preventDefault();
    if(expiredRecoveryHold){setMessage('Yeni siparişten önce siparişler listesini açıp önceki kaydın oluşup oluşmadığını kontrol edin.');return;}
    if(!alive.current||lock.current||completed.current||!mayCreate()||current.current.optionsKey!==optionsKey)return;
    const latest=current.current;
    if(!latest.options||optionsLoading||unavailable){setMessage('Ürün ve depo bilgileri hazır olmadan sipariş oluşturulamaz.');return;}
    let payload:string;
    try{payload=JSON.stringify(reviewAdminOrder(latest.form,latest.items,latest.codServiceFee,latest.options));}catch(error){setMessage(error instanceof Error?error.message:'Sipariş bilgilerini kontrol edin.');return;}
    if(attempt.current?.uncertain&&attempt.current.payload!==payload){setMessage('Önceki siparişin sonucu belirsiz. Bilgileri değiştirip yeni kayıt göndermeden önce aşağıdaki düğmeyle aynı siparişi kontrol edin.');return;}
    const subject=getTokenSubject();
    if(!subject){setMessage('Hesap doğrulanamadı. Yeniden giriş yapıp sipariş bilgilerini kontrol edin.');return;}
    if(attempt.current?.payload!==payload)attempt.current={payload,key:crypto.randomUUID(),channel:latest.form.salesChannel,endpoint:'/admin/orders',subject,createdAt:Date.now(),uncertain:false};
    await sendAttempt(attempt.current);
  }
  async function sendAttempt(intent:PendingOrderIntent){
    if(!alive.current||lock.current||completed.current||!mayCreate()||attempt.current!==intent)return;
    if(getTokenSubject()!==intent.subject){setMessage('Hesap değişti. Bu sipariş güvenlik için gönderilmedi; doğru hesapla yeniden giriş yapın.');return;}
    if(!storePendingOrderIntent(intent)){setMessage('Güvenli tekrar kaydı doğrulanamadı. Yeni sipariş açmadan önce Siparişler bölümünde önceki kaydı kontrol edin.');return;}
    const epoch=lifetime.current,active=()=>alive.current&&lifetime.current===epoch;
    const inView=()=>active()&&current.current.form.salesChannel===intent.channel;
    lock.current=true;setBusy(true);setMessage('');
    let acknowledged=false;
    try {
      const result=await apiInView<{id:string}>(inView,intent.endpoint,{method:'POST',headers:{'Idempotency-Key':intent.key},body:intent.payload});
      if(!active())return;
      if(!result||typeof result.id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result.id))throw new Error('Sipariş kaydı yanıtı doğrulanamadı. Aynı işlem numarasıyla yeniden kontrol edin.');
      acknowledged=true;clearPendingOrderIntent(intent.key,intent.subject,intent.endpoint);intent.uncertain=false;completed.current=true;setUncertain(false);setReceipt({id:result.id,channel:intent.channel});
      if(inView()&&mayCreate())router.push('/siparisler/'+result.id);
    } catch(error) {
      if(!active())return;
      if(acknowledged){setMessage('Sipariş kaydedildi. Kaydedilen Siparişi Aç bağlantısını kullanın.');return;}
      intent.uncertain=!(error instanceof ApiError&&isDefinitiveOrderRejection(error.status));if(!intent.uncertain)clearPendingOrderIntent(intent.key,intent.subject,intent.endpoint);setUncertain(intent.uncertain);
      setMessage((error instanceof Error?error.message:'Sipariş oluşturulamadı.')+(intent.uncertain?' Kayıt sonucunu doğrulamak için aynı siparişi yeniden kontrol edin.':''));
    }finally{if(active()){lock.current=false;setBusy(false);}}
  }
  function startNew(){if(!alive.current||lock.current||!mayCreate()||expiredRecoveryHold)return;if(attempt.current)clearPendingOrderIntent(attempt.current.key,attempt.current.subject,attempt.current.endpoint);completed.current=false;attempt.current=null;setReceipt(null);setUncertain(false);setMessage('');setForm(emptyOrderForm);setItems([{productId:'',quantity:1,unitAmount:''}]);setCodServiceFee('75');setCustomerSearch('');}
  const total = items.reduce((sum,item) => sum+Number(item.unitAmount!==''?item.unitAmount:(form.currency==='TRY'?options?.products.find(product => product.id===item.productId)?.amount:0) ?? 0)*item.quantity,0);
  const unavailable = !options || !options.warehouses.length || !options.products.some(product => product.amount!==null&&product.currency?.trim()==='TRY');
  const retrySummary=uncertain&&attempt.current?(()=>{try{const dto=JSON.parse(attempt.current!.payload);const lines=dto.items.map((item:{productId:string;quantity:number})=>`${options?.products.find(product=>product.id===item.productId)?.name??'Ürün'} × ${item.quantity}`).join(' · ');return [dto.recipientName,dto.city,lines].filter(Boolean).join(' · ');}catch{return '';}})():'';
  return <main><AdminNav/><section className={styles.page}>{accessLoading ? <p role="status">İşlem Yetkileri Kontrol Ediliyor…</p> : (accessError || !permissions.create) && <p role="alert">{accessError || 'Yeni Sipariş Oluşturma Yetkiniz Yok.'}</p>}
    <Link href="/siparisler">← Siparişler</Link><h1><PanelSymbol name="bag"/>Yeni yönetici siparişi</h1>
    <p className={styles.notice}>Stok sipariş için ayrılır. Havale ve elden nakit siparişleri tahsilat onayını bekler. Elden nakit seçmek, para alındığı anlamına gelmez. Kapıda ödeme siparişleri depoya hazırlanmak üzere gönderilir; ödeme, teslimatta tahsil edilip finans tarafından onaylanana kadar bekliyor görünür.</p>
    {message&&<p role={receipt?'status':'alert'} className={receipt?styles.notice:styles.errorNotice}>{message}</p>}
    {expiredRecovery&&<section className={styles.warningNotice} role="alert"><h2>Yeni siparişten önce geçmişi kontrol edin</h2><p>Önceki güvenli tekrar süresi dolmuş. Siparişler listesinde aynı alıcı ve tutara ait bir kayıt oluşup oluşmadığını kontrol edin.</p><div className="button-row"><Link href="/siparisler">Sipariş Listesini Aç</Link>{expiredHistoryChecked?<strong>Geçmiş kontrolü onaylandı.</strong>:<button type="button" disabled={!recoveryReady||accessLoading||!permissions.create} onClick={acknowledgeExpiredOrderHistory}>Sipariş geçmişini kontrol ettim, devam et</button>}</div></section>}
    {uncertain&&<section className={styles.warningNotice} role="alert"><p>Önceki kaydın sonucu henüz doğrulanmadı. Kayıt varsa aynı sipariş açılır; yoksa önce gönderdiğiniz bilgilerle tamamlanır. Formda sonradan yapılan değişiklikler bu işlemde kullanılmaz. Bekleyen işlem bilgisi aynı tarayıcı sekmesinde geçici olarak saklanır ve sonuç alınınca silinir.</p>{retrySummary&&<p><strong>Bekleyen kayıt:</strong> {retrySummary}</p>}<div className="button-row"><button type="button" disabled={busy||accessLoading||!recoveryReady||!permissions.create} onClick={()=>{if(attempt.current)void sendAttempt(attempt.current);}}>Kaydı Kontrol Et / Tamamla</button><Link href="/siparisler">Sipariş Listesini Aç</Link></div></section>}
    {receipt&&!accessLoading&&permissions.viewOrders&&<section className={styles.notice} role="status"><p>Sipariş kaydı oluşturuldu.</p><div className="button-row"><Link href={'/siparisler/'+receipt.id}>Kaydedilen Siparişi Aç</Link><button type="button" disabled={busy||!permissions.create} onClick={startNew}>Yeni Siparişe Başla</button></div></section>}
    {accessError&&<button type="button" onClick={()=>void refreshAccess()}>Yetkileri Yeniden Kontrol Et</button>}
    <section className={styles.notice}>
      <label>Satış kanalı<select required value={form.salesChannel} disabled={busy||accessLoading||!recoveryReady||!permissions.create||!!receipt||uncertain||expiredRecoveryHold} onChange={event=>{
        const channel=event.target.value;
        const isDealer=channel==='DEALER_PORTAL';
        setMessage('');
        setForm({...form,salesChannel:channel,dealerId:'',warehouseId:isDealer||dealerSale?'':form.warehouseId,customerId:isDealer?'':form.customerId,currency:isDealer?'TRY':form.currency,paymentMethod:isDealer&&form.paymentMethod==='HAND_CASH'?'TRANSFER':form.paymentMethod});
        setItems([{productId:'',quantity:1,unitAmount:''}]);
      }}>
        <option value="">Kanal seçin</option>
        <option value="RETAIL">Perakende Satış</option>
        <option value="WHOLESALE">Toptan Satış</option>
        <option value="PUBLIC_WEB">Site Satış</option>
        <option value="INSTAGRAM">Instagram Satış</option>
        <option value="DEALER_PORTAL">Bayi Satış</option>
        <option value="MARKETPLACE">Pazaryeri Satış</option>
      </select></label>
      {dealerSale&&<label>İlgili bayi<select required value={form.dealerId} disabled={busy||accessLoading||!recoveryReady||!permissions.create||!!receipt||uncertain||expiredRecoveryHold} onChange={event=>{
        setMessage('');
        setForm({...form,dealerId:event.target.value,warehouseId:''});
        setItems([{productId:'',quantity:1,unitAmount:''}]);
      }}>
        <option value="">Bayi seçin</option>
        {optionsRecord?.value.dealers?.map(dealer=><option key={dealer.id} value={dealer.id}>{dealer.company_name} · {dealer.code} · {dealer.level_name}</option>)}
      </select></label>}
      {dealerSale&&options?.dealers?.length===0&&<p role="status">Aktif fiyat seviyesi olan bayi bulunamadı.</p>}
      {dealerSale&&<p>Bayi seviyesine göre alış fiyatı uygulanır. Sipariş hem ana listede hem ilgili bayinin panelinde görünür.</p>}
    </section>
    {optionsLoading&&<p role="status">Ürün Ve Depo Seçenekleri Yükleniyor…</p>}{optionsError&&<section className={styles.errorNotice}><p role="alert">{optionsError}</p><button type="button" disabled={busy||optionsLoading||accessLoading||!permissions.create} onClick={()=>setOptionsRevision(value=>value+1)}>Tekrar Dene</button></section>}
    {options&&(!dealerSale||form.dealerId)&&<form onSubmit={submit} className={styles.newOrder}>
      <fieldset disabled={accessLoading||!recoveryReady||!permissions.create||busy||unavailable||!!receipt||uncertain||expiredRecoveryHold}><legend>Müşteri ve teslimat</legend><div className={styles.formGrid}>
        {!dealerSale&&<div className="customer-picker">{recentCustomer && !form.customerId && <div className="customer-suggestions"><button type="button" onClick={()=>chooseCustomer(recentCustomer.id)}><small>Son Kullanılan Müşteri</small><strong>{recentCustomer.first_name} {recentCustomer.last_name}</strong><span>{recentCustomer.email} · {recentCustomer.phone??'Telefon Yok'}</span><small>Bu Müşteriyi Siparişe Ata</small></button></div>}<label>Kayıtlı Müşteri Ara<input value={customerSearch} onChange={event=>setCustomerSearch(event.target.value)} placeholder="Ad, Telefon Veya E-Posta" autoComplete="off" /></label>{customerSearch.trim() && <div className="customer-suggestions">{!matchedCustomers.length&&<p role="status">Eşleşen Müşteri Bulunamadı.</p>}{matchedCustomers.map(customer=><button type="button" key={customer.id} onClick={()=>{chooseCustomer(customer.id);setCustomerSearch('');}}><strong>{customer.first_name} {customer.last_name}</strong><span>{customer.email} · {customer.phone??'Telefon Yok'}</span><small>Bu Müşteriyi Siparişe Ata</small></button>)}</div>}<label>Seçilen Müşteri<select value={form.customerId} onChange={event=>chooseCustomer(event.target.value)}><option value="">Yeni / Misafir Müşteri</option>{options.customers.map(customer=><option key={customer.id} value={customer.id}>{customer.first_name} {customer.last_name} · {customer.email}</option>)}</select></label></div>}
        <label>Depo<select required value={form.warehouseId} onChange={event=>setForm({...form,warehouseId:event.target.value})}><option value="">Depo seçin</option>{options.warehouses.map(warehouse=><option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select></label>
        <label>Alıcı adı<input required maxLength={160} value={form.recipientName} onChange={event=>setForm({...form,recipientName:event.target.value})}/></label>
        <label>E-posta<input required type="email" maxLength={254} value={form.contactEmail} onChange={event=>setForm({...form,contactEmail:event.target.value})}/></label>
        <label>Telefon<input required type="tel" maxLength={40} value={form.phone} onChange={event=>setForm({...form,phone:event.target.value,whatsappOrderUpdates:false})}/></label>
        <label>İl<input required maxLength={100} value={form.city} onChange={event=>setForm({...form,city:event.target.value})}/></label>
        <label>İlçe<input required maxLength={100} value={form.district} onChange={event=>setForm({...form,district:event.target.value})}/></label>
        <label>Posta kodu<input maxLength={20} value={form.postalCode} onChange={event=>setForm({...form,postalCode:event.target.value})}/></label>
        <label className={styles.fullWidth}>Teslimat adresi<textarea required maxLength={500} value={form.addressLine} onChange={event=>setForm({...form,addressLine:event.target.value})}/></label>
        <label className={styles.fullWidth}>Sipariş açıklaması (isteğe bağlı)<textarea maxLength={1000} value={form.note} onChange={event=>setForm({...form,note:event.target.value})}/></label>
      </div><label style={{display:'flex',alignItems:'center',gap:8}}><input style={{width:'auto'}} type="checkbox" checked={form.whatsappOrderUpdates} onChange={event=>setForm({...form,whatsappOrderUpdates:event.target.checked})}/> Müşteri bu numaraya WhatsApp sipariş bildirimleri gönderilmesini onayladı.</label></fieldset>
      {unavailable&&<p role="alert">Önce aktif bir depo ve TL fiyatı olan aktif ürün ekleyin.</p>}
      <fieldset disabled={accessLoading||!recoveryReady||!permissions.create||busy||unavailable||!!receipt||uncertain||expiredRecoveryHold}><legend>Ürünler</legend>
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
      <fieldset disabled={accessLoading||!recoveryReady||!permissions.create||busy||unavailable||!!receipt||uncertain||expiredRecoveryHold}><legend>Ödeme</legend><label>Ödeme yöntemi<select value={form.paymentMethod} onChange={event=>{const method=event.target.value;setForm({...form,paymentMethod:method,currency:method.startsWith('COD_')?'TRY':form.currency});if(method.startsWith('COD_')&&form.currency!=='TRY')setItems(current=>current.map(item=>({...item,unitAmount:''})))}}><option value="TRANSFER">Havale / EFT</option><option value="PAYTR">Online Öde (PayTR)</option>{!dealerSale&&<option value="HAND_CASH">Elden nakit</option>}<option value="TREXTEA_SITE">Trextea.tr Site Sipariş</option><option value="COD_CARD">Kapıda ödeme — kart</option><option value="COD_CASH">Kapıda ödeme — nakit</option></select></label><label>Para birimi<select value={form.currency} disabled={form.paymentMethod.startsWith('COD_')} onChange={event=>{setForm({...form,currency:event.target.value});setItems(current=>current.map(item=>({...item,unitAmount:''})))}}><option value="TRY">TL — Türk lirası</option><option value="EUR">EUR — Euro</option><option value="USD">USD — Dolar</option></select></label>{form.paymentMethod.startsWith('COD_')&&<label>Kapıda Ödeme Hizmet Bedeli (TL)<input type="number" min="0" max="9999999999.99" step="0.01" required value={codServiceFee} onChange={event=>setCodServiceFee(event.target.value)}/></label>}<p>Ürün Toplamı: <strong>{money(total,form.currency)}</strong></p><p>Hizmet Bedeli: <strong>{money(form.paymentMethod.startsWith('COD_')?Number(codServiceFee):0,form.currency)}</strong></p>{form.paymentMethod.startsWith('COD_')&&<div role="note" style={{gridColumn:'1 / -1',padding:16,border:'1px solid #cbd5e1',borderRadius:8,background:'#f8fafc',color:'#0f172a'}}><strong>Aras Kapıda Ödeme</strong><p>Tahsilat: {form.paymentMethod==='COD_CARD'?'Kredi Kartı':'Nakit'} · Kargo Ücreti: Gönderici Ödemeli</p><p>Ürünler Ve Hizmet Bedeli Müşteriden Birlikte Tahsil Edilir.</p></div>}{form.paymentMethod==='TREXTEA_SITE'&&<div role="note" style={{gridColumn:'1 / -1',padding:16,border:'1px solid #cbd5e1',borderRadius:8,background:'#eff6ff',color:'#0f172a'}}><strong>Trextea.tr Site Siparişi</strong><p>Kapıda ödeme alınmaz; Aras gönderi ücreti gönderici tarafından ödenir. Ödeme havale gibi bekleyen kayıtta izlenir.</p></div>}<p>Tahmini toplam: <strong>{money(total+(form.paymentMethod.startsWith('COD_')?Number(codServiceFee):0),form.currency)}</strong> · Kesin fiyat ve stok kayıt sırasında doğrulanır.</p><button type="submit">{busy?'Kaydediliyor…':'Siparişi oluştur'}</button></fieldset>
    </form>}
  </section></main>;
}
