'use client';

import { PanelSymbol } from "../../components/panel-symbol";
import { FormEvent, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { AdminNav } from '../../components/admin-nav';
import { ExpiredWriteNotice } from '../../components/expired-write-notice';
import { orderPermissions } from '../../lib/order-permissions';
import { TransferProofQueue } from '../../components/transfer-proof-queue';
import { api, apiInView, ApiError } from '../../lib/api';
import { downloadXlsx } from '../../lib/xlsx';
import { financeDateTime, financeTotals, inFinancePeriod } from '../../lib/finance-report';
import {useFinanceSubmission,validFinanceAmount} from '../../lib/use-finance-submission';
import {approvalTarget,matchingOrders} from '../../lib/transfer-match';
import {createRequestGate} from '../../lib/async-controls';

type Collection = { candidates?:string[]; collection_version?:string; id: string; account_id: string; account_name: string; currency: string; amount: string; payment_status: string | null; counterparty_name: string | null; reference_number: string | null; description: string; occurred_at: string };
type Transfer = Collection & { kind: string; order_number: string | null; order_id: string | null; approved_at: string | null };
type Approval = { outstandingAmount: number };
type CollectionDraft = { id:string; accountId:string; amount:string; counterpartyName:string; referenceNumber:string; description:string; expectedVersion?:string };
const statusLabels: Record<string,string> = { PENDING: 'Bekliyor', COLLECTION_PENDING: 'Tahsilat Bekliyor', PARTIALLY_PAID: 'Kısmen Ödendi', PAID: 'Ödendi', REFUNDED: 'İade Edildi', OVERDUE: 'Gecikmiş' };
type Account = { id: string; name: string; currency: string; is_active: boolean };
type User = { user: { role: string } };
const money = (amount: string, currency: string) => Number(amount).toLocaleString('tr-TR', { style: 'currency', currency });

function CollectionsContent() {
  const searchParams = useSearchParams();
  const selectedOrder = searchParams.get('order')?.trim() ?? '';
  const [items, setItems] = useState<Collection[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [permissions, setPermissions] = useState(() => orderPermissions(''));
  const [loading, setLoading] = useState(true);
  const [pendingReady, setPendingReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const actionLock = useRef(false);
  const loadGate=useRef(createRequestGate()),pageAlive=useRef(true);
  const [tab, setTab] = useState<'PENDING' | 'ENTRY' | 'HISTORY'>('PENDING');
  const [history, setHistory] = useState<Transfer[]>([]);
  const [showProofs,setShowProofs]=useState(false);
  const [historyReady, setHistoryReady] = useState(false);
  const [editing, setEditing] = useState<CollectionDraft|null>(null);
  const [message, setMessage] = useState('');
  const editForm = useRef<HTMLFormElement>(null);
  const editingId = editing?.id;
  const [orders, setOrders] = useState<Record<string, string>>({});
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [entry, setEntry] = useState({ accountId: '', amount: '', counterpartyName: '', referenceNumber: '', description: '' });
  const { transfers: canView, createTransfer: canEnter, approveTransfer: canApprove, transferHistory: canHistory, editCollection: canEdit } = permissions;
  const submission=useFinanceSubmission('/admin/finance/transactions/idempotent','id','Gelen havale',{storageScope:'finance-collection',restoreWhen:canEnter});
  const expiredHold=submission.recoveryExpired&&!submission.expiredAcknowledged;

  const load = async (confirmation = '') => {
    const ticket=loadGate.current.begin();
    setItems([]);setHistory([]);setOrders({});
    setLoading(true);setPendingReady(false);setHistoryReady(false);setShowProofs(false);
    try {
      const me = await api<User>('/auth/me');
      const profile = me.user.role === 'ADMIN'
        ? await api<{ configured: boolean; grants: string[] | null }>('/admin/access/me') : undefined;
      if(!pageAlive.current||!loadGate.current.isCurrent(ticket))return;
      if(me.user.role==='ADMIN'&&(!profile||typeof profile.configured!=='boolean'||!(profile.grants===null||Array.isArray(profile.grants)&&profile.grants.every(grant=>typeof grant==='string'))))throw new Error('Havale işlem yetkileri doğrulanamadı.');
      const access = orderPermissions(me.user.role, profile);
      setPermissions(access);
      setShowProofs(me.user.role==='SUPER_ADMIN'||(me.user.role==='ADMIN'&&access.transfers&&(!profile?.configured||!!profile.grants?.includes('ORDERS.VIEW'))));
      if (!access.transfers) { setMessage('Havale İşlemlerini Görüntüleme Yetkiniz Yok.'); return; }
      const [pending, accountList, movements] = await Promise.allSettled([
        api<Collection[]>('/admin/finance/pending-collections'),
        access.createTransfer||access.editCollection ? api<Account[]>('/admin/finance/accounts') : Promise.resolve([] as Account[]),
        access.transferHistory ? api<Transfer[]>('/admin/finance/transactions') : Promise.resolve([] as Transfer[]),
      ]);
      if(!pageAlive.current||!loadGate.current.isCurrent(ticket))return;
      setItems(pending.status === 'fulfilled' ? pending.value : []);
      setPendingReady(pending.status === 'fulfilled');
      const active = accountList.status === 'fulfilled' ? accountList.value.filter(item => item.is_active) : [];
      setAccounts(active);
      setEntry(current => ({ ...current, accountId: active.some(item => item.id === current.accountId) ? current.accountId : '' }));
      setHistory(movements.status === 'fulfilled' ? movements.value.filter(item => item.kind === 'COLLECTION') : []);
      setHistoryReady(access.transferHistory && movements.status === 'fulfilled');
      const failures = [pending, accountList, movements].flatMap((result, index) =>
        result.status === 'rejected' ? [['Bekleyen Havaleler', 'Banka Hesapları', 'Havale Geçmişi'][index]] : []);
      setMessage([confirmation, failures.length ? failures.join(', ') + ' Yüklenemedi. Sayfayı Yenileyin.' : ''].filter(Boolean).join(' '));
    } catch (error) {
      if(!pageAlive.current||!loadGate.current.isCurrent(ticket))return;
      setPermissions(orderPermissions(''));
      setMessage([confirmation, error instanceof Error ? error.message : 'Havale Kayıtları Yüklenemedi.'].filter(Boolean).join(' '));
    } finally { if(pageAlive.current&&loadGate.current.isCurrent(ticket))setLoading(false); }
  };
  useEffect(() => {pageAlive.current=true;void load();return()=>{pageAlive.current=false;loadGate.current.invalidate();};}, []);
  useEffect(() => { const sync = () => { if (window.location.hash === '#giris') setTab('ENTRY'); }; sync(); window.addEventListener('hashchange', sync); return () => window.removeEventListener('hashchange', sync); }, []);
  useEffect(() => { if (!loading && ((tab === 'ENTRY' && !canEnter) || (tab === 'HISTORY' && !canHistory))) setTab('PENDING'); }, [loading, canEnter, canHistory, tab]);
  useEffect(() => {
    if (editingId && tab === 'PENDING' && canEdit) editForm.current?.focus();
  }, [editingId, tab, canEdit]);
  function approvalOrder(item:Collection) {
    return approvalTarget(item,selectedOrder,orders[item.id]);
  }
  const shownItems = useMemo(() => items.filter(item => inFinancePeriod(item.occurred_at, dateFrom, dateTo)
    && (!selectedOrder||matchingOrders(item,selectedOrder).length>0)), [items, dateFrom, dateTo,selectedOrder]);
  const shownHistory = useMemo(() => history.filter(item => inFinancePeriod(item.occurred_at, dateFrom, dateTo)), [history, dateFrom, dateTo]);
  const reportItems = tab === 'HISTORY' ? shownHistory : shownItems;

  function exportCollections() {
    if (!reportItems.length) { setMessage('Dışa Aktarılacak Havale Bulunamadı.'); return; }
    downloadXlsx('trex-gelen-havaleler.xlsx', 'Gelen Havaleler', [
      ['Banka Hesabı', 'Gönderen', 'Tarih', 'Tutar', 'Para Birimi', 'Durum', 'İlgili Sipariş', 'Dekont / Referans', 'Açıklama'],
      ...reportItems.map(item => { const recorded = tab === 'HISTORY' ? item as Transfer : null; return [item.account_name, item.counterparty_name ?? '', financeDateTime(item.occurred_at), Number(item.amount), item.currency, statusLabels[item.payment_status ?? ''] ?? item.payment_status ?? 'Belirtilmemiş', recorded?.order_number ?? '', item.reference_number ?? '', item.description]; }),
      ...financeTotals(reportItems).map(total => ['Toplam', '', '', total.amount, total.currency, '', '', '', '']),
    ]);
  }

  async function approve(event: FormEvent, id: string) {
    event.preventDefault();
    if (actionLock.current || !canApprove || loading || editing?.id===id) return;
    const item=shownItems.find(row=>row.id===id);
    const orderId=item?approvalOrder(item):'';
    if (!orderId) { setMessage('Onaylamak için tutarı eşleşen bir sipariş seçin.'); return; }
    actionLock.current = true;
    setBusy(true);
    try {
      const result = await apiInView<Approval>(()=>pageAlive.current,`/admin/finance/collections/${id}/approve`, { method: 'POST', body: JSON.stringify({ orderId, exactMatch:true, expectedVersion:item?.collection_version }) });
      if(!pageAlive.current)return;
      const currency = items.find(item => item.id === id)?.currency;
      await load(result.outstandingAmount > 0 && currency
        ? `Havale eşleştirildi. Siparişin kalan tutarı ${money(String(result.outstandingAmount), currency)}.`
        : 'Havale onaylandı ve siparişle eşleştirildi.');
    } catch (error) {
      if (!pageAlive.current) return;
      const reason=error instanceof ApiError && [400,404,409,422].includes(error.status)
        ? error.message
        : 'Onay sonucu doğrulanamadı. Tekrar işlem yapmadan önce havale geçmişini kontrol edin.';
      await load(reason);
    }
    finally { actionLock.current = false;if(pageAlive.current)setBusy(false); }
  }

  async function writeCollection(body?:string) {
    if (actionLock.current || !canEnter || loading || expiredHold&&!submission.pending) return;
    actionLock.current = true;
    setBusy(true);
    try {
      const result=body?await submission.send(body):await submission.retry();
      if(!pageAlive.current)return;
      setEntry(current=>({...current,amount:'',counterpartyName:'',referenceNumber:'',description:''}));
      await load(result.replayed?'Önceki havale kaydı doğrulandı. Yeni para hareketi oluşturulmadı.':'Gelen Havale Kaydedildi. Eşleştirme Ve Onay İçin Hazır.');
    } catch (error) { if(pageAlive.current)setMessage(error instanceof Error ? error.message : 'Havale kaydedilemedi.'); }
    finally { actionLock.current = false;if(pageAlive.current)setBusy(false); }
  }
  async function addCollection(event:FormEvent){
    event.preventDefault();if(actionLock.current||!canEnter||loading||submission.pending||expiredHold)return;
    if(!accounts.some(account=>account.id===entry.accountId)||!validFinanceAmount(entry.amount)||!entry.description.trim()){setMessage('Aktif hesabı seçin; geçerli tutarı ve açıklamayı girin. Tutar en fazla iki ondalık basamaklı olmalıdır.');return;}
    await writeCollection(JSON.stringify({accountId:entry.accountId,kind:'COLLECTION',amount:Number(entry.amount),paymentStatus:'PENDING',counterpartyName:entry.counterpartyName.trim()||undefined,referenceNumber:entry.referenceNumber.trim()||undefined,description:entry.description.trim()}));
  }
  function editCollection(item:Collection){
    if(!canEdit||loading||actionLock.current||item.payment_status==='PAID')return;
    if(editingId===item.id){editForm.current?.focus();return;}
    setMessage('');
    setEditing({id:item.id,accountId:item.account_id,amount:item.amount,counterpartyName:item.counterparty_name??'',referenceNumber:item.reference_number??'',description:item.description,expectedVersion:item.collection_version});
  }
  async function updateCollection(event:FormEvent){
    event.preventDefault();
    if(!editing||!canEdit||actionLock.current||busy||loading)return;
    if(!accounts.some(account=>account.id===editing.accountId)||!validFinanceAmount(editing.amount)||!editing.description.trim()){
      setMessage('Aktif hesabı seçin; geçerli tutarı ve açıklamayı girin.');return;
    }
    actionLock.current=true;setBusy(true);
    try{
      await apiInView(()=>pageAlive.current,`/admin/finance/collections/${editing.id}`,{method:'PATCH',body:JSON.stringify({accountId:editing.accountId,amount:Number(editing.amount),counterpartyName:editing.counterpartyName.trim()||undefined,referenceNumber:editing.referenceNumber.trim()||undefined,description:editing.description.trim(),expectedVersion:editing.expectedVersion})});
      if(!pageAlive.current)return;
      const updatedId = editing.id;
      setOrders(current => {
        const next = {...current};
        delete next[updatedId];
        return next;
      });
      setEditing(null);
      await load('Gelen havale bilgileri güncellendi.');
    }catch(error){
      if(!pageAlive.current)return;
      if(error instanceof ApiError && error.status===409){
        setEditing(null);
        await load(error.message);
      }else setMessage(error instanceof Error?error.message:'Gelen havale güncellenemedi.');
    }
    finally{actionLock.current=false;if(pageAlive.current)setBusy(false);}
  }

  return <main><AdminNav /><section>
    <p>SİPARİŞLER / HAVALE EŞLEŞTİRME</p><h1><PanelSymbol name="bank"/>Havale İşlemleri</h1>
    <p>Gelen Havaleleri Verilen Yetkilere Göre Kaydedin, Görüntüleyin Ve Siparişlerle Eşleştirin.</p>
    {selectedOrder && tab==='PENDING' && <p className="selected-order">Yalnızca <strong>{selectedOrder}</strong> numaralı siparişe uygun havaleler gösteriliyor. Gönderen ve dekont bilgilerini kontrol edin. <Link href="/siparisler/havaleler">Tüm havalelere dön</Link></p>}
    {submission.pending&&<section className="form-card" role="status"><h2>Son havalenin sonucunu kontrol edin</h2><p>Yanıt alınamadı; havale kaydedilmiş olabilir. Aynı kaydı doğrulamak için aşağıdaki düğmeyi kullanın. Sonuç doğrulanana kadar giriş bilgileriniz korunur.</p><button type="button" disabled={busy||loading||!canEnter} onClick={()=>void writeCollection()}>Havale Kaydını Doğrula / Yeniden Dene</button></section>}
    <ExpiredWriteNotice expired={submission.recoveryExpired} acknowledged={submission.expiredAcknowledged} canAcknowledge={pendingReady&&!loading} onAcknowledge={submission.acknowledgeExpiredRecovery} itemName="Gelen havale" hint="Bekleyen havale listesinde aynı tutar, gönderen ve banka referansını kontrol edin."/>
    <div className="button-row"><Link href="/siparisler">← Siparişlere Dön</Link><button type="button" className="secondary" disabled={loading||busy} onClick={()=>void load()}>{loading?'Yükleniyor…':'Havale Bilgilerini Yenile'}</button></div>{message && <p role="status">{message}</p>}
    <div data-panel-box="tabs" className="period-toolbar" role="tablist" aria-label="Havale İşlemleri"><button type="button" role="tab" aria-selected={tab === 'PENDING'} onClick={() => setTab('PENDING')}><PanelSymbol name="bank"/>Bekleyen Havale Eşleştirme</button>{canEnter && <button type="button" role="tab" aria-selected={tab === 'ENTRY'} onClick={() => setTab('ENTRY')}><PanelSymbol name="bank"/>Gelen Havale Girişi</button>}{canHistory && <button type="button" role="tab" aria-selected={tab === 'HISTORY'} onClick={() => setTab('HISTORY')}><PanelSymbol name="bank"/>Gelen Havale Geçmişi</button>}</div>{canEnter && tab === 'ENTRY' && <form id="giris" className="transfer-entry" onSubmit={addCollection}><div className="transfer-entry-head"><h2>Hesaba gelen havale girişi</h2><p>Havale kaydedilince aşağıdaki bekleyen kayıtlar arasına eklenir.</p></div><fieldset className="transfer-entry-grid finance-entry-fields" disabled={busy||loading||!!submission.pending||expiredHold}>
      <label>Banka / kasa hesabı<select required value={entry.accountId} onChange={(event) => setEntry((current) => ({ ...current, accountId: event.target.value }))}><option value="">Hesap seçin</option>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name} · {account.currency}</option>)}</select></label>
      <label>Tutar<input required min="0.01" step="0.01" type="number" value={entry.amount} onChange={(event) => setEntry((current) => ({ ...current, amount: event.target.value }))} /></label>
      <label>Gönderen adı<input value={entry.counterpartyName} onChange={(event) => setEntry((current) => ({ ...current, counterpartyName: event.target.value }))} /></label>
      <label>Dekont / banka referansı<input value={entry.referenceNumber} onChange={(event) => setEntry((current) => ({ ...current, referenceNumber: event.target.value }))} /></label>
      <label>Açıklama<input required value={entry.description} placeholder="Örn. müşteri havalesi" onChange={(event) => setEntry((current) => ({ ...current, description: event.target.value }))} /></label>
      <button disabled={busy || loading || !accounts.length||expiredHold}>{busy ? 'Kaydediliyor…' : 'Bekleyen Havaleyi Kaydet'}</button>
    </fieldset></form>}
    {canView && showProofs && tab==='PENDING' && <TransferProofQueue/>}
    {canView && tab !== 'ENTRY' && <><div className="period-toolbar"><h2>{tab === 'HISTORY' ? 'Gelen Havale Geçmişi' : 'Bekleyen Havale Kayıtları'}</h2><label>Başlangıç<input type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} /></label><label>Bitiş<input type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} /></label>{(dateFrom || dateTo) && <button type="button" className="secondary" onClick={() => { setDateFrom(''); setDateTo(''); }}>Tarihi Temizle</button>}<button type="button" disabled={loading || !reportItems.length || (tab === 'HISTORY' && !historyReady)} onClick={exportCollections}>Excel&apos;e Aktar</button></div>
    {editing&&canEdit&&tab==='PENDING'&&<form ref={editForm} id="havale-duzelt" tabIndex={-1} className="transfer-entry" onSubmit={updateCollection} aria-label="Gelen havale düzeltme formu"><div className="transfer-entry-head"><h2>Gelen havale kaydını düzelt</h2><p>Yalnızca henüz siparişle eşleştirilmemiş havaleler düzenlenebilir. Onaylanmış geçmiş kayıtlar korunur.</p></div><fieldset className="transfer-entry-grid finance-entry-fields" disabled={busy||loading}><label>Banka / kasa hesabı<select required value={editing.accountId} onChange={event=>setEditing(current=>current?{...current,accountId:event.target.value}:current)}><option value="">Hesap seçin</option>{accounts.map(account=><option key={account.id} value={account.id}>{account.name} · {account.currency}</option>)}</select></label><label>Tutar<input required min="0.01" step="0.01" type="number" value={editing.amount} onChange={event=>setEditing(current=>current?{...current,amount:event.target.value}:current)} /></label><label>Gönderen adı<input value={editing.counterpartyName} onChange={event=>setEditing(current=>current?{...current,counterpartyName:event.target.value}:current)} /></label><label>Dekont / banka referansı<input value={editing.referenceNumber} onChange={event=>setEditing(current=>current?{...current,referenceNumber:event.target.value}:current)} /></label><label>Açıklama<input required value={editing.description} onChange={event=>setEditing(current=>current?{...current,description:event.target.value}:current)} /></label><div className="button-row"><button disabled={busy||loading}>{busy?'Kaydediliyor…':'Düzeltmeyi Kaydet'}</button><button type="button" className="secondary" disabled={busy||loading} onClick={()=>{setEditing(null);document.getElementById('havale-duzenle-'+editing.id)?.focus();}}>Vazgeç</button></div></fieldset></form>}
    {dateFrom && dateTo && dateFrom > dateTo && <p role="alert">Başlangıç Tarihi Bitiş Tarihinden Sonra Olamaz.</p>}<div className="cards">{financeTotals(reportItems).map(total => <article key={total.currency}><p>Toplam Havale · {total.currency}</p><strong>{money(String(total.amount), total.currency)}</strong></article>)}</div>{tab === 'HISTORY' ? <div className="table-card"><div className="table-wrap"><table><thead><tr><th>Tarih</th><th>Banka Hesabı</th><th>Gönderen</th><th>Tutar</th><th>Durum</th><th>İlgili Sipariş</th><th>Dekont / Referans</th><th>Açıklama</th></tr></thead><tbody>{shownHistory.map(item => <tr key={item.id}><td>{financeDateTime(item.occurred_at)}</td><td>{item.account_name}</td><td>{item.counterparty_name ?? '—'}</td><td>{money(item.amount, item.currency)}</td><td>{statusLabels[item.payment_status ?? ''] ?? item.payment_status ?? 'Belirtilmemiş'}</td><td>{item.order_number ? <Link href={`/siparisler/${item.order_id}`}>{item.order_number}</Link> : '—'}</td><td>{item.reference_number ?? '—'}</td><td>{item.description}</td></tr>)}</tbody></table>{!shownHistory.length && <p className="empty-state">{loading?'Havale Geçmişi Yükleniyor…':historyReady ? 'Bu Tarih Aralığında Havale Yok.' : 'Havale Geçmişi Yüklenemedi.'}</p>}</div></div> : <div className="table-card"><div className="table-wrap"><table><thead><tr><th>Tarih</th><th>Hesap</th><th>Gönderen</th><th>Tutar</th><th>Dekont / Referans</th><th>Açıklama</th><th>Siparişle Eşleştir</th>{canEdit&&<th>İşlem</th>}</tr></thead><tbody>{shownItems.map(item => <tr key={item.id}><td>{financeDateTime(item.occurred_at)}</td><td>{item.account_name}</td><td>{item.counterparty_name ?? '—'}</td><td>{money(item.amount, item.currency)}</td><td>{item.reference_number ?? '—'}</td><td>{item.description}</td><td>{canApprove ? <form onSubmit={event => approve(event, item.id)}>
        {!item.collection_version?<p role="alert">Havale güncelliği doğrulanamadı. Listeyi yenileyin.</p>:matchingOrders(item,selectedOrder).length===1
          ? <p>{selectedOrder?'Seçilen sipariş':'Tek eşleşme'} <strong>{matchingOrders(item,selectedOrder)[0]}</strong></p>
          : item.candidates?.length
            ? <label>Sipariş Numarası<select required disabled={busy||loading} value={approvalOrder(item)} onChange={event => setOrders(value => ({...value, [item.id]: event.target.value}))}><option value="">Sipariş seçin</option>{matchingOrders(item,selectedOrder).map(n=><option key={n}>{n}</option>)}</select></label>
            : <p>Eşleşen sipariş yok.</p>}
        {!!item.candidates?.length&&<button disabled={busy || loading || editing?.id===item.id || !approvalOrder(item)}>{busy ? 'İşleniyor…' : 'Eşleştir ve Onayla'}</button>}
      </form> : 'Onay Yetkisi Yok'}</td>{canEdit&&<td><button type="button" id={'havale-duzenle-'+item.id} className="secondary" disabled={busy||loading} onClick={()=>editCollection(item)}>Düzenle</button></td>}</tr>)}</tbody></table>{!shownItems.length && <p className="empty-state">{loading ? 'Yükleniyor…' : !pendingReady ? 'Bekleyen Havaleler Yüklenemedi.' : selectedOrder ? 'Bu tarih aralığında seçilen siparişin kalan tutarıyla eşleşen havale yok.' : 'Bu Tarih Aralığında Bekleyen Havale Yok.'}</p>}</div></div>}</>}
  </section></main>;
}

export default function Collections() {
  return <Suspense fallback={<main><AdminNav /><section><p>Havale ekranı hazırlanıyor…</p></section></main>}><CollectionsContent /></Suspense>;
}
