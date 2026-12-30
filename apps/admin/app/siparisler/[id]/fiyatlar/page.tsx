'use client';
import { PanelSymbol } from "../../../components/panel-symbol";
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { AdminNav } from '../../../components/admin-nav';
import { useOrderPermissions } from '../../../lib/use-order-permissions';
import { api, apiInView, ApiError } from '../../../lib/api';
import { verifyEditableOrder, reviewEditedLines, checkEditedOrderTotal, validOrderAmount } from '../../../lib/admin-order-review';
import styles from '../../orders.module.css';
type Detail={id:string;order_number:string;currency:string;edit_version:string;cod_service_fee?:string;discount_amount?:string;archived_at?:string|null;price_editable:boolean;fulfillment_hold?:boolean;items:{id:string;product_name:string;quantity:number;unit_amount:string}[]};
export default function EditOrderPrices() {
  const { permissions, role, loading: accessLoading, checking:accessChecking, error: accessError, accessRef,refresh:refreshAccess } = useOrderPermissions();
  const {id}=useParams<{id:string}>(); const router=useRouter();
  const [record,setRecord]=useState<{routeId:string;value:Detail}|null>(null);const [amounts,setAmounts]=useState<Record<string,string>>({});const [reason,setReason]=useState('');const [message,setMessage]=useState('');const [busy,setBusy]=useState(false);const [stale,setStale]=useState(false);const lock=useRef(false);
  const authorized = !accessLoading && !accessError && permissions.edit && ['SUPER_ADMIN','ADMIN'].includes(role);
  const context=useRef({id,authorized});context.current={id,authorized};
  const loadSequence=useRef(0),writeSequence=useRef(0);
  const data=authorized&&record?.routeId===id?record.value:null;
  const [revision,setRevision]=useState(0);
  const [saved,setSaved]=useState(false),savedRef=useRef(false);
  const draft=useRef({amounts,reason});draft.current={amounts,reason};
  const mayEdit=()=>accessRef.current.ready&&accessRef.current.permissions.edit&&['SUPER_ADMIN','ADMIN'].includes(accessRef.current.role);
  const editable=!!data?.price_editable&&!data.fulfillment_hold&&!data.archived_at&&Number(data.discount_amount??0)===0;
  useEffect(() => {
    let active = true;
    const ticket=++loadSequence.current,requestedId=id;
    writeSequence.current++;lock.current=false;
    setRecord(null);setAmounts({});setReason('');setMessage('');setBusy(false);setStale(false);setSaved(false);savedRef.current=false;
    const current=()=>active&&ticket===loadSequence.current&&context.current.id===requestedId&&context.current.authorized;
    if (!authorized) return () => { active=false;loadSequence.current++;writeSequence.current++; };
    api<Detail>(`/admin/orders/${id}`).then(value => {
      if (!current()) return;
      verifyEditableOrder(value,requestedId,'prices');
      setRecord({routeId:requestedId,value});
      setAmounts(Object.fromEntries(value.items.map(item => [item.id, item.unit_amount])));
    }).catch(error => { if (current()) setMessage(error instanceof Error ? error.message : 'Sipariş yüklenemedi'); });
    return () => { active = false;loadSequence.current++;writeSequence.current++; };
  }, [id, authorized, revision]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (lock.current || savedRef.current || !data || !editable || !authorized || !mayEdit() || context.current.id!==id || !context.current.authorized) return;
    let body;
    try{const latest=draft.current,nextReason=latest.reason.trim();if(!nextReason||nextReason.length>500)throw new Error('En fazla 500 karakterlik bir değişiklik nedeni girin.');const lines=reviewEditedLines(data.items,data.items.map(item=>({itemId:item.id,quantity:String(item.quantity),unitAmount:latest.amounts[item.id]??''})),false,true);checkEditedOrderTotal(lines,data.cod_service_fee??'0');body={version:data.edit_version,reason:nextReason,items:lines.map(({itemId,unitAmount})=>({itemId,unitAmount}))};}catch(error){setMessage(error instanceof Error?error.message:'Fiyatları kontrol edin.');return;}
    const ticket=++writeSequence.current,loadTicket=loadSequence.current,requestedId=id;
    const current=()=>ticket===writeSequence.current&&loadTicket===loadSequence.current&&context.current.id===requestedId&&context.current.authorized;
    lock.current = true;
    setBusy(true);
    setMessage('');
    try {
      await apiInView(current,`/admin/orders/${id}/prices`, { method: 'PATCH', body: JSON.stringify(body) });
      if(current()){savedRef.current=true;setSaved(true);lock.current=false;setBusy(false);if(mayEdit())router.push(`/siparisler/${requestedId}`);}
    } catch (error) {
      if(current()){
        if(savedRef.current){setMessage('');return;}
        setMessage(error instanceof Error ? error.message : 'Fiyatlar güncellenemedi');
        if(error instanceof ApiError&&error.status===409)setStale(true);
        lock.current = false;
        setBusy(false);
      }
    }
  }

  const serviceFee = Number(data?.cod_service_fee ?? 0);
  const total = data&&data.items.every(item=>validOrderAmount(amounts[item.id]??''))?data.items.reduce((sum,item)=>sum+Number(amounts[item.id])*item.quantity,serviceFee):null;
  const money = (amount: number) => amount.toLocaleString('tr-TR', { style: 'currency', currency: data?.currency ?? 'TRY' });
  return <main><AdminNav/><section className={styles.page}>
    <Link href={`/siparisler/${id}`}>← Sipariş detayı</Link>
    <h1><PanelSymbol name="tag"/>Sipariş fiyatlarını değiştir {data?.order_number}</h1>
    <p className={styles.notice}>Yönetici ve Müdür, ödeme veya sevkiyat işlemi başlamamış uygun siparişlerde fiyatı değiştirebilir. Tahsil edilmiş, paketlenmiş, faturası başlatılmış veya iade sürecindeki siparişler korunur.</p>
    {accessLoading && <p role="status">İşlem yetkileri kontrol ediliyor…</p>}
    {accessChecking&&!accessLoading&&<p role="status">Güncel işlem yetkileri kontrol ediliyor…</p>}
    {accessError&&<button type="button" onClick={()=>void refreshAccess()}>Yetkileri Yeniden Kontrol Et</button>}
    {saved&&authorized&&<section className={styles.notice} role="status">Sipariş fiyatları kaydedildi. <Link href={`/siparisler/${id}`}>Kaydedilen Siparişi Aç</Link></section>}
    {!accessLoading && !authorized && <p role="alert">{accessError || 'Sipariş fiyatını düzenleme yetkiniz yok.'}</p>}
    {message && <p className={styles.errorNotice} role="alert">{message}</p>}
    {authorized&&stale&&<section className={styles.warningNotice} role="alert"><p>Sipariş siz bu ekranı açtıktan sonra değişti. Bu ekrandaki fiyatlar kaydedilmedi; güncel sipariş bilgilerini yükleyip yeniden kontrol edin.</p><button type="button" disabled={busy||accessChecking} onClick={()=>setRevision(value=>value+1)}>Güncel Siparişi Yükle</button></section>}
    {authorized&&!data&&message&&<button type="button" disabled={busy||accessChecking} onClick={()=>setRevision(value=>value+1)}>Siparişi Yeniden Yükle</button>}
    {authorized && !data && !message && <p role="status">Sipariş yükleniyor…</p>}
    {authorized && data && !editable && <p className={styles.notice}>Bu siparişin birim fiyatları değişikliğe kapalı.</p>}
    {data?.fulfillment_hold && <p className={styles.notice}>Onaylı iade tamamlanmadan sipariş fiyatları değiştirilemez.</p>}
    {authorized && data && !saved && editable && <form className={styles.newOrder} onSubmit={submit}>
      <fieldset disabled={busy||accessChecking||stale}>
        <legend>Birim fiyatlar ({data.currency})</legend>
        {data.items.map(item => <label key={item.id}>{item.product_name} · {item.quantity} adet
          <input required type="number" min={0} max={9999999999.99} step="0.01" value={amounts[item.id] ?? ''} onChange={event => setAmounts({ ...amounts, [item.id]: event.target.value })}/>
        </label>)}
        {serviceFee > 0 && <p>Kapıda ödeme hizmet bedeli {money(serviceFee)}</p>}
        <p>Yeni toplam {total===null?'—':money(total)}</p>
        <label>Değişiklik nedeni<input required maxLength={500} value={reason} onChange={event => setReason(event.target.value)}/></label>
        <button type="submit">{busy ? 'Kaydediliyor…' : 'Fiyatları kaydet'}</button>
      </fieldset>
    </form>}
  </section></main>;
}
