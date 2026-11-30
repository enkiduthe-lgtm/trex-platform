'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { AdminNav } from '../../../components/admin-nav';
import { useOrderPermissions } from '../../../lib/use-order-permissions';
import { api } from '../../../lib/api';
import styles from '../../orders.module.css';

type Detail = {
  id: string;
  archived_at?: string | null;
  fulfillment_hold?: boolean;
  discount_amount?: string;
  order_number: string;
  currency: string;
  cod_service_fee?: string;
  financial_editable: boolean;
  edit_version: string;
  contact_email: string | null;
  customer_email: string | null;
  address: { recipient_name: string; phone: string; city: string; district: string; address_line: string; postal_code: string | null } | null;
  items: { id: string; product_name: string; quantity: number; unit_amount: string }[];
  payments: { provider: string; status: string }[];
};

const methodFromProvider: Record<string, string> = {
  bank_transfer: 'TRANSFER', cash: 'HAND_CASH', cash_on_delivery_card: 'COD_CARD', cash_on_delivery_cash: 'COD_CASH',
};
const emptyForm = { recipientName: '', contactEmail: '', phone: '', city: '', district: '', addressLine: '', postalCode: '', paymentMethod: 'TRANSFER', reason: '' };

export default function EditOrder() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const lock = useRef(false);
  const [record, setRecord] = useState<{routeId:string;value:Detail} | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const { permissions, role, loading: accessLoading, error: accessError } = useOrderPermissions();
  const authorized = !accessLoading && !accessError && permissions.edit;
  const context = useRef({id,role,authorized}); context.current={id,role,authorized};
  const loadSequence = useRef(0), writeSequence = useRef(0);
  const data = authorized && record?.routeId === id ? record.value : null;
  const [form, setForm] = useState(emptyForm);
  const [items, setItems] = useState<{ itemId: string; quantity: string; unitAmount: string }[]>([]);

  useEffect(() => {
    let active = true;
    const ticket = ++loadSequence.current, requestedId=id, requestedRole=role;
    writeSequence.current++;lock.current=false;
    setRecord(null);setMessage('');setBusy(false);setForm(emptyForm);setItems([]);
    const current=()=>active&&ticket===loadSequence.current&&context.current.id===requestedId&&context.current.role===requestedRole&&context.current.authorized;
    if (!authorized) return () => { active=false;loadSequence.current++;writeSequence.current++; };
    api<Detail>(`/admin/orders/${id}`).then(value => {
      if (!current()) return;
      if (value.id?.toLowerCase() !== requestedId.toLowerCase()) throw new Error('Sipariş yanıtı seçilen kayıtla eşleşmiyor. Sayfayı yeniden açın.');
      if (!value.address) throw new Error('Sipariş adresi eksik');
      setRecord({routeId:requestedId,value});
      setForm({ recipientName: value.address.recipient_name, contactEmail: value.contact_email ?? value.customer_email ?? '', phone: value.address.phone, city: value.address.city, district: value.address.district, addressLine: value.address.address_line, postalCode: value.address.postal_code ?? '', paymentMethod: methodFromProvider[value.payments[0]?.provider] ?? 'TRANSFER', reason: '' });
      setItems(value.items.map(item => ({ itemId: item.id, quantity: String(item.quantity), unitAmount: item.unit_amount })));
    }).catch(error => { if (current()) setMessage(error instanceof Error ? error.message : 'Sipariş yüklenemedi'); });
    return () => { active = false;loadSequence.current++;writeSequence.current++; };
  }, [id, authorized, role]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!authorized || lock.current || !data || data.archived_at || context.current.id!==id || context.current.role!==role || !context.current.authorized) return;
    const ticket=++writeSequence.current, loadTicket=loadSequence.current, requestedId=id, requestedRole=role;
    const current=()=>ticket===writeSequence.current&&loadTicket===loadSequence.current&&context.current.id===requestedId&&context.current.role===requestedRole&&context.current.authorized;
    lock.current = true; setBusy(true); setMessage('');
    try {
      await api(`/admin/orders/${id}`, { method: 'PATCH', body: JSON.stringify({
        ...form,
        paymentMethod: canChangePayment ? form.paymentMethod : undefined,
        version: data.edit_version,
        items: items.map(item => ({ ...item, quantity: Number(item.quantity), unitAmount: Number(item.unitAmount) })),
      }) });
      if(current())router.push(`/siparisler/${requestedId}`);
    } catch (error) {
      if(current()){setMessage(error instanceof Error ? error.message : 'Sipariş kaydedilemedi'); lock.current = false; setBusy(false);}
    }
  }

  const canChangePrices = role === 'SUPER_ADMIN';
  const serviceFee = Number(data?.cod_service_fee ?? 0);
  const canChangePayment = Boolean(data?.financial_editable);
  const wasCod = data?.payments[0]?.provider.startsWith('cash_on_delivery');
  const nextFee = canChangePayment ? (form.paymentMethod.startsWith('COD_') ? (wasCod ? serviceFee : 75) : 0) : serviceFee;
  const total = items.reduce((sum, item) => sum + Number(item.quantity) * Number(item.unitAmount), nextFee - Number(data?.discount_amount ?? 0));
  return <main><AdminNav /><section className={styles.page}>{accessLoading ? <p role="status">İşlem Yetkileri Kontrol Ediliyor…</p> : (accessError || !permissions.edit) && <p role="alert">{accessError || 'Sipariş Düzenleme Yetkiniz Yok.'}</p>}
    <Link href={`/siparisler/${id}`}>← Sipariş detayı</Link><h1>Siparişi düzenle {data?.order_number}</h1>
    <p className={styles.notice}>Yönetici; müşteri, teslimat, adet ve ödeme yöntemini düzenleyebilir. Birim fiyatı yalnız ana yönetici değiştirir. Tahsilat, paketleme veya kargo başladıysa ödeme ve ürün bilgileri korunur.</p>
    {message && <p role="alert">{message}</p>}{authorized && !data && !message && <p>Yükleniyor…</p>}
    {data?.archived_at && <p className={styles.notice}>Arşivlenen siparişi düzenlemek için önce sipariş listesine geri alın.</p>}
    {data?.fulfillment_hold && <p className={styles.notice}>Onaylı iade sürecinde ürün, ödeme ve fiyat bilgileri korunur. Müşteri ve teslimat bilgilerini düzeltebilirsiniz.</p>}
    {data && !data.archived_at && <form className={styles.newOrder} onSubmit={submit}>
      <fieldset disabled={accessLoading || !permissions.edit || busy}><legend>Müşteri ve teslimat</legend><div className={styles.formGrid}>
        <label>Ad soyad<input required maxLength={160} value={form.recipientName} onChange={e => setForm({ ...form, recipientName: e.target.value })} /></label>
        <label>E-posta<input required type="email" maxLength={254} value={form.contactEmail} onChange={e => setForm({ ...form, contactEmail: e.target.value })} /></label>
        <label>Telefon<input required maxLength={40} value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} /></label>
        <label>İl<input required maxLength={100} value={form.city} onChange={e => setForm({ ...form, city: e.target.value })} /></label>
        <label>İlçe<input required maxLength={100} value={form.district} onChange={e => setForm({ ...form, district: e.target.value })} /></label>
        <label>Posta kodu<input maxLength={20} value={form.postalCode} onChange={e => setForm({ ...form, postalCode: e.target.value })} /></label>
        <label className={styles.fullWidth}>Adres<textarea required maxLength={500} value={form.addressLine} onChange={e => setForm({ ...form, addressLine: e.target.value })} /></label>
      </div></fieldset>
      {canChangePayment && <fieldset disabled={accessLoading || !permissions.edit || busy}><legend>Ödeme yöntemi</legend><label>Yöntem<select value={form.paymentMethod} onChange={e => setForm({ ...form, paymentMethod: e.target.value })}><option value="TRANSFER">Havale / EFT</option><option value="HAND_CASH">Elden nakit</option><option value="COD_CARD">Kapıda ödeme — kart</option><option value="COD_CASH">Kapıda ödeme — nakit</option></select></label></fieldset>}
      <fieldset disabled={accessLoading || !permissions.edit || busy || !data.financial_editable}><legend>Ürün adetleri ve fiyatları ({data.currency})</legend>{items.map((item, index) => <div className={styles.formGrid} key={item.itemId}><p className={styles.fullWidth}>{data.items.find(line => line.id === item.itemId)?.product_name}</p><label>Adet<input required type="number" min={1} max={100000} step={1} value={item.quantity} onChange={e => setItems(current => current.map((line, i) => i === index ? { ...line, quantity: e.target.value } : line))} /></label>{canChangePrices ? <label>Birim fiyat<input required type="number" min={0} max={9999999999.99} step="0.01" value={item.unitAmount} onChange={e => setItems(current => current.map((line, i) => i === index ? { ...line, unitAmount: e.target.value } : line))} /></label> : <p>Birim fiyat: {Number(item.unitAmount).toLocaleString('tr-TR', { style: 'currency', currency: data.currency })}</p>}</div>)}<p>Yeni toplam: {total.toLocaleString('tr-TR', { style: 'currency', currency: data.currency })}</p></fieldset>
      {nextFee > 0 && <p>Kapıda ödeme hizmet bedeli {nextFee.toLocaleString('tr-TR', { style: 'currency', currency: data.currency })}</p>}
      {Number(data.discount_amount ?? 0)>0 && <p>Kupon indirimi {Number(data.discount_amount).toLocaleString('tr-TR',{style:'currency',currency:data.currency})}. Bu kayıtta ürün fiyatları, adetleri ve ödeme yöntemi korunur.</p>}
      <fieldset disabled={accessLoading || !permissions.edit || busy}><legend>Kaydet</legend><label>Değişiklik nedeni<input required maxLength={500} value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} /></label><button type="submit">{busy ? 'Kaydediliyor…' : 'Değişiklikleri kaydet'}</button></fieldset>
    </form>}
  </section></main>;
}
