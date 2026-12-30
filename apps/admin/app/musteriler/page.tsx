"use client";
import { PanelSymbol } from "../components/panel-symbol";
import { FormEvent, Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {useSearchParams} from 'next/navigation';
import { AdminNav } from "../components/admin-nav";
import { api, apiInView } from "../lib/api";
import { useOrderPermissions } from '../lib/use-order-permissions';
import { downloadXlsx } from "../lib/xlsx";
import { customerOrderReportRows, type CustomerOrderReportLine } from '../lib/customer-order-report';
import { financeDateTime, inFinancePeriod } from '../lib/finance-report';
import { currencyTotals } from '../lib/report-totals';
import { createActionLock, createRequestGate } from '../lib/async-controls';
import styles from "./customers.module.css";
type Customer = {
  id: string;
  email: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  is_active: boolean;
  created_at: string;
  order_count: number;
  total_spend: string;
  totals_by_currency: { currency: string; amount: string; order_count: number }[];
  note_count: number;
  loyalty_points: number;
  loyalty_tier: 'BRONZE' | 'SILVER' | 'GOLD';
  tags: CustomerTag[];
};
type CustomerTag = { id: string; name: string; color: string };
type Note = { id: string; body: string; created_at: string };
type Loyalty = { pointsBalance: number; tier: 'BRONZE' | 'SILVER' | 'GOLD'; movements: { id: string; points_delta: number; reason: string; created_at: string }[] };
type CustomerRequest = { id: string; subject: string; body: string; priority: 'LOW'|'NORMAL'|'HIGH'|'URGENT'; status: 'OPEN'|'IN_PROGRESS'|'RESOLVED'|'CLOSED'; resolution_note: string|null; created_at: string; updated_at: string; };
type CustomerOrder = {
  id: string; order_number: string; status: string; total_amount: string; currency: string; created_at: string; item_count: number;
  refunded_amount?: string; net_amount?: string;
};
type CustomerSupportTicket = { id: string; ticket_number: string; subject: string; status: string; priority: string; due_at: string; created_at: string; order_number: string | null };
const money = (v: string, currency = 'TRY') =>
  Number(v).toLocaleString("tr-TR", { style: "currency", currency });
const validMoney=(value:unknown)=>typeof value==='string'&&/^-?\d+(?:\.\d{1,2})?$/.test(value)&&Number.isFinite(Number(value));
const validCurrency=(value:unknown)=>typeof value==='string'&&/^[A-Z]{3}$/.test(value);
function CustomerAmounts({ customer }: { customer: Customer }) {
  return <>{customer.totals_by_currency.map(total => <span style={{display:'block'}} key={total.currency}>{money(total.amount, total.currency)} <small>{total.currency}</small></span>)}{!customer.totals_by_currency.length && money('0')}</>;
}
function CustomerOrderAmounts({ order }: { order: CustomerOrder }) {
  return <>{money(order.total_amount, order.currency)}{order.refunded_amount && Number(order.refunded_amount) > 0 && order.net_amount !== undefined &&
    <small className={styles.orderRefund}>İade {money(order.refunded_amount, order.currency)} · Kalan {money(order.net_amount, order.currency)}</small>}</>;
}
function CustomersContent() {
  const params=useSearchParams(),linkedId=params.get('customer')??'';
  const {permissions,checking:permissionsChecking,error:permissionsError,refresh:refreshPermissions,accessRef}=useOrderPermissions();
  const {createCustomerRecord:canCreate,editCustomerRecord:canEdit,removeCustomerTag:canRemoveTag}=permissions;
  const [rows, setRows] = useState<Customer[]>([]),
    [query, setQuery] = useState(""),
    [tagFilter, setTagFilter] = useState(""),
    [tierFilter, setTierFilter] = useState(""),
    [tags, setTags] = useState<CustomerTag[]>([]),
    [tagName, setTagName] = useState(""),
    [tagColor, setTagColor] = useState("#74b48c"),
    [selected, setSelected] = useState<Customer | null>(null),
    [notes, setNotes] = useState<Note[]>([]),
    [requests, setRequests] = useState<CustomerRequest[]>([]),
    [customerOrders, setCustomerOrders] = useState<CustomerOrder[]>([]),
    [supportTickets, setSupportTickets] = useState<CustomerSupportTicket[]>([]),
    [loyalty, setLoyalty] = useState<Loyalty | null>(null),
    [note, setNote] = useState(""),
    [points, setPoints] = useState(""),
    [pointsReason, setPointsReason] = useState(""),
    [requestForm, setRequestForm] = useState({subject:'',body:'',priority:'NORMAL'}),
    [message, setMessage] = useState("");
  const [orderReportFrom, setOrderReportFrom] = useState("");
  const [orderReportTo, setOrderReportTo] = useState("");
  const [notesLoading, setNotesLoading] = useState(false);
  const [detailError,setDetailError]=useState('');
  const [saving, setSaving] = useState(false);
  const [reportLoading, setReportLoading] = useState(false);
  const [listLoading,setListLoading]=useState(true),[listReady,setListReady]=useState(false),[listError,setListError]=useState('');
  const alive=useRef(false),lifetime=useRef(0),listReadyRef=useRef(false),cardReady=useRef(false);
  const loadGate=useRef(createRequestGate()),fullLoad=useRef<Promise<boolean>|null>(null);
  const reportGate = useRef(createRequestGate());
  const reportLock = useRef<{ticket:number}|null>(null);
  const notesGate = useRef(createRequestGate());
  const linkedCustomerOpened=useRef<string|null>(null);
  const saveLock = useRef(createActionLock());
  const view={selected,note,points,pointsReason,requestForm,requests,tags,rows,linkedId,query,tagFilter,tierFilter,tagName,tagColor,orderReportFrom,orderReportTo};
  const current=useRef(view);current.current=view;
  const mayView=()=>accessRef.current.ready&&accessRef.current.permissions.viewCustomer;
  const mayWrite=(action:'create'|'edit'|'delete')=>mayView()&&accessRef.current.permissions[action==='create'?'createCustomerRecord':action==='edit'?'editCustomerRecord':'removeCustomerTag'];
  const currentCard=(id:string)=>alive.current&&listReadyRef.current&&cardReady.current&&mayView()&&current.current.selected?.id===id&&(!current.current.linkedId||linkedCustomerOpened.current===current.current.linkedId);
  async function load():Promise<boolean>{
    if(!alive.current)return false;
    if(fullLoad.current)return fullLoad.current;
    const epoch=lifetime.current,ticket=loadGate.current.begin();
    const active=()=>alive.current&&epoch===lifetime.current&&loadGate.current.isCurrent(ticket);
    listReadyRef.current=false;setListReady(false);setListLoading(true);setListError('');
    const work=(async()=>{try{
      const [data,availableTags]=await Promise.all([api<Customer[]>('/admin/customers'),api<CustomerTag[]>('/admin/customers/tags')]);
      if(!active())return false;
      const validTag=(tag:CustomerTag)=>!!tag&&typeof tag.id==='string'&&typeof tag.name==='string'&&typeof tag.color==='string'&&/^#[0-9a-f]{6}$/i.test(tag.color);
      if(!Array.isArray(data)||data.some(customer=>!customer||typeof customer.id!=='string'||!Array.isArray(customer.tags)||!customer.tags.every(validTag)||!Array.isArray(customer.totals_by_currency)||customer.totals_by_currency.some(total=>!total||!validMoney(total.amount)||!validCurrency(total.currency)))||!Array.isArray(availableTags)||!availableTags.every(validTag))throw new Error('Müşteri listesi doğrulanamadı.');
      setRows(data);setTags(availableTags);listReadyRef.current=true;setListReady(true);
      const selectedId=current.current.selected?.id;
      if(selectedId&&!data.some(customer=>customer.id===selectedId)){
        cardReady.current=false;notesGate.current.invalidate();reportGate.current.invalidate();setSelected(null);
      }else setSelected(previous=>previous?data.find(customer=>customer.id===previous.id)??null:null);
      return true;
    }catch(error){if(active())setListError(error instanceof Error?error.message:'Müşteriler yüklenemedi.');return false;}
    finally{if(active())setListLoading(false);}})();
    fullLoad.current=work;try{return await work;}finally{if(fullLoad.current===work)fullLoad.current=null;}
  }
  useEffect(() => {
    alive.current=true;
    void load();
    return () => {alive.current=false;lifetime.current++;listReadyRef.current=false;cardReady.current=false;fullLoad.current=null;reportLock.current=null;loadGate.current.invalidate();notesGate.current.invalidate();reportGate.current.invalidate();};
  }, []);
  useEffect(()=>{
    if(!linkedId){linkedCustomerOpened.current=null;return;}
    if(!listReady||!mayView()||saveLock.current.isLocked()||linkedCustomerOpened.current===linkedId)return;
    linkedCustomerOpened.current=linkedId;
    const customer=rows.find(row=>row.id.toLowerCase()===linkedId.toLowerCase());
    if(customer)void open(customer);else{close();setMessage('İstenen Müşteri Kartı Bulunamadı Veya Bu Hesapla Görüntülenemiyor.');}
  },[linkedId,listReady,rows,permissionsChecking,permissions.viewCustomer,saving]);
  const shown = useMemo(
    () =>
      rows.filter((x) =>
        `${x.first_name} ${x.last_name} ${x.email} ${x.phone ?? ""}`
          .toLocaleLowerCase("tr-TR")
          .includes(query.toLocaleLowerCase("tr-TR")) &&
        (!tagFilter || x.tags.some(tag => tag.id === tagFilter)) &&
        (!tierFilter || x.loyalty_tier === tierFilter),
      ),
    [rows, query, tagFilter, tierFilter],
  );
  const totals = useMemo(() => currencyTotals(rows.flatMap(customer => customer.totals_by_currency)), [rows]);
  function exportCustomers() {
    if(!alive.current||!listReadyRef.current||!mayView()||current.current!==view||saveLock.current.isLocked())return;
    if (!shown.length) { setMessage('Dışa aktarılacak müşteri bulunamadı.'); return; }
    const lines = [
      ['Ad soyad', 'E-posta', 'Telefon', 'Durum', 'Sipariş sayısı', 'Trex puan', 'Seviye', 'Net sipariş tutarları', 'Etiketler', 'Kayıt tarihi'],
      ...shown.map(customer => [
        `${customer.first_name} ${customer.last_name}`,
        customer.email,
        customer.phone ?? '',
        customer.is_active ? 'Aktif' : 'Pasif',
        String(customer.order_count ?? 0),
        String(customer.loyalty_points ?? 0),
        customer.loyalty_tier ?? 'BRONZE',
        customer.totals_by_currency.map(total => `${total.amount} ${total.currency}`).join(' | '),
        customer.tags.map(tag => tag.name).join(' | '),
        new Date(customer.created_at).toLocaleString('tr-TR'),
      ]),
    ];
    downloadXlsx('trex-musteriler.xlsx', 'Müşteriler', lines);
  }
  async function exportCustomerOrders() {
    if (!selected||!currentCard(selected.id)||saveLock.current.isLocked()||current.current.orderReportFrom!==orderReportFrom||current.current.orderReportTo!==orderReportTo||reportLock.current) return;
    const ticket = reportGate.current.begin();
    const token={ticket};reportLock.current=token;
    const customerId = selected.id;
    const epoch=lifetime.current,navigation=current.current.linkedId;
    const active=()=>alive.current&&epoch===lifetime.current&&current.current.linkedId===navigation&&reportGate.current.isCurrent(ticket)&&current.current.selected?.id===customerId&&current.current.orderReportFrom===orderReportFrom&&current.current.orderReportTo===orderReportTo&&mayView();
    setReportLoading(true);
    try {
      if (orderReportFrom && orderReportTo && orderReportFrom > orderReportTo) { setMessage('Geçerli Bir Tarih Aralığı Seçin.'); return; }
      const params = new URLSearchParams();
      if (orderReportFrom) params.set('dateFrom', orderReportFrom);
      if (orderReportTo) params.set('dateTo', orderReportTo);
      const lines = await api<CustomerOrderReportLine[]>('/admin/customers/' + customerId + '/order-report' + (params.size ? '?' + params : ''));
      if (!active()) return;
      if(!Array.isArray(lines))throw new Error('Müşteri sipariş raporu doğrulanamadı.');
      if (!lines.length) { setMessage('Bu Tarih Aralığında Dışa Aktarılacak Sipariş Satırı Bulunamadı.'); return; }
      downloadXlsx('trex-' + customerId + '-siparisler.xlsx', 'Müşteri Siparişleri', customerOrderReportRows(lines, orderReportFrom, orderReportTo));
    } catch (error) {
      if (active()) setMessage(error instanceof Error ? error.message : 'Sipariş Raporu Oluşturulamadı.');
    } finally {if(reportLock.current===token){reportLock.current=null;if(alive.current&&epoch===lifetime.current)setReportLoading(false);}}
  }
  function changeReportDate(field:'from'|'to',value:string){reportGate.current.invalidate();reportLock.current=null;setReportLoading(false);if(field==='from')setOrderReportFrom(value);else setOrderReportTo(value);}
  async function open(customer: Customer) {
    if (!alive.current||!listReadyRef.current||!mayView()||saveLock.current.isLocked()||!current.current.rows.some(row=>row.id===customer.id)) return;
    await readNotes(customer);
  }
  async function readNotes(customer: Customer,resetDrafts=current.current.selected?.id!==customer.id) {
    if(!alive.current||!mayView())return false;
    reportGate.current.invalidate();
    reportLock.current=null;setReportLoading(false);
    const ticket = notesGate.current.begin();
    const epoch=lifetime.current;
    const active=()=>alive.current&&epoch===lifetime.current&&notesGate.current.isCurrent(ticket);
    cardReady.current=false;
    setSelected(customer);
    if(resetDrafts){setNote('');setPoints('');setPointsReason('');setRequestForm({subject:'',body:'',priority:'NORMAL'});}
    setLoyalty(null); setRequests([]); setCustomerOrders([]); setSupportTickets([]);
    setNotes([]);
    setDetailError('');
    setNotesLoading(true);
    setMessage('');
    try {
      const [result, customerLoyalty, customerRequests, orders, tickets] = await Promise.all([api<Note[]>(`/admin/customers/${customer.id}/notes`),api<Loyalty>(`/admin/customers/${customer.id}/loyalty`),api<CustomerRequest[]>(`/admin/customers/${customer.id}/requests`),api<CustomerOrder[]>(`/admin/customers/${customer.id}/orders`),api<CustomerSupportTicket[]>(`/admin/customers/${customer.id}/support-tickets`)]);
      if(!active())return false;
      const validRows=(rows:unknown)=>Array.isArray(rows)&&rows.every(row=>!!row&&typeof row==='object'&&typeof row.id==='string');
      if(!validRows(result)||!customerLoyalty||!Number.isInteger(customerLoyalty.pointsBalance)||!validRows(customerLoyalty.movements)||!validRows(customerRequests)||!validRows(orders)||!validRows(tickets)||orders.some(order=>!validMoney(order.total_amount)||!validCurrency(order.currency)||!Number.isFinite(Date.parse(order.created_at))||[order.refunded_amount,order.net_amount].some(amount=>amount!==undefined&&!validMoney(amount))))throw new Error('Müşteri kartı yanıtı doğrulanamadı.');
      setNotes(result);setLoyalty(customerLoyalty);setRequests(customerRequests);setCustomerOrders(orders);setSupportTickets(tickets);cardReady.current=true;return true;
    } catch (e) {
      if (active()) setDetailError(
        e instanceof Error ? e.message : "Müşteri Bilgileri Yüklenemedi.",
      );return false;
    } finally {
      if (active()) setNotesLoading(false);
    }
  }
  function close() {
    if (!alive.current||saveLock.current.isLocked()) return;
    cardReady.current=false;
    reportGate.current.invalidate();
    reportLock.current=null;setReportLoading(false);
    notesGate.current.invalidate(); setSelected(null); setNotes([]); setRequests([]); setCustomerOrders([]); setSupportTickets([]); setLoyalty(null); setNote(''); setPoints(''); setPointsReason(''); setRequestForm({subject:'',body:'',priority:'NORMAL'}); setNotesLoading(false);
  }
  async function cardAction(customer:Customer,action:'create'|'edit'|'delete',path:string,method:string,body:unknown,confirmation:string,afterSave?:()=>void){
    if(!currentCard(customer.id)||!mayWrite(action)||!saveLock.current.acquire())return;
    const epoch=lifetime.current,navigation=current.current.linkedId;
    const active=()=>alive.current&&epoch===lifetime.current&&current.current.linkedId===navigation&&current.current.selected?.id===customer.id;
    setSaving(true);setMessage('');
    let saved=false;
    try{
      await apiInView(active,path,{method,...(body===undefined?{}:{body:JSON.stringify(body)})});
      if(!active())return;
      saved=true;afterSave?.();
      const refreshed=await readNotes(customer,false);
      if(!active())return;
      const listed=await load();
      if(active())setMessage(confirmation+(refreshed&&listed?'':' Güncel bilgiler alınamadı. İşlemi yeniden göndermeden kartı ve listeyi yenileyin.'));
    }catch(error){
      if(!active())return;
      if(!saved)await readNotes(customer,false);
      if(active())setMessage((saved?confirmation+' ':'İşlem sonucu doğrulanamadı; tekrar göndermeden kart kayıtlarını kontrol edin. ')+(error instanceof Error?error.message:'İşlem tamamlanamadı.'));
    }finally{saveLock.current.release();if(alive.current&&epoch===lifetime.current)setSaving(false);}
  }
  async function save(event:FormEvent){
    event.preventDefault();
    const customer=selected,body=current.current.note.trim();
    if(!customer||!body||body.length>5000)return;
    await cardAction(customer,'create','/admin/customers/'+customer.id+'/notes','POST',{body},'Not kaydedildi.',()=>setNote(''));
  }
  async function adjustPoints(event:FormEvent){
    event.preventDefault();
    const customer=selected,amount=Number(current.current.points),reason=current.current.pointsReason.trim();
    if(!customer||!Number.isInteger(amount)||!amount||Math.abs(amount)>100000||!reason||reason.length>500)return;
    await cardAction(customer,'create','/admin/customers/'+customer.id+'/loyalty/adjust','POST',{points:amount,reason},'Puan hareketi kaydedildi.',()=>{setPoints('');setPointsReason('');});
  }
  async function createRequest(event:FormEvent){
    event.preventDefault();
    const customer=selected,draft=current.current.requestForm;
    if(!customer||!draft.subject.trim()||draft.subject.trim().length>180||!draft.body.trim()||draft.body.trim().length>5000||!['LOW','NORMAL','HIGH','URGENT'].includes(draft.priority))return;
    await cardAction(customer,'create','/admin/customers/'+customer.id+'/requests','POST',{subject:draft.subject.trim(),body:draft.body.trim(),priority:draft.priority},'Müşteri talebi açıldı.',()=>setRequestForm({subject:'',body:'',priority:'NORMAL'}));
  }
  async function updateRequest(item:CustomerRequest,status:CustomerRequest['status']){
    const customer=selected,target=current.current.requests.find(row=>row.id===item.id);
    if(!customer||!target||!(status==='IN_PROGRESS'&&target.status==='OPEN'||status==='RESOLVED'&&['OPEN','IN_PROGRESS'].includes(target.status)))return;
    await cardAction(customer,'edit','/admin/customers/'+customer.id+'/requests/'+target.id,'PATCH',{status},'Talep durumu güncellendi.');
  }
  async function createTag(event:FormEvent){
    event.preventDefault();
    const name=current.current.tagName.trim(),color=current.current.tagColor;
    if(!alive.current||!listReadyRef.current||!mayWrite('create')||!name||name.length>80||!/^#[0-9a-f]{6}$/i.test(color)||!saveLock.current.acquire())return;
    const epoch=lifetime.current,active=()=>alive.current&&epoch===lifetime.current;
    setSaving(true);setMessage('');
    try{await apiInView(active,'/admin/customers/tags',{method:'POST',body:JSON.stringify({name,color})});if(!active())return;if(current.current.tagName.trim()===name)setTagName('');const listed=await load();if(active())setMessage('Müşteri etiketi oluşturuldu.'+(listed?'':' Güncel listeyi yeniden yükleyin; etiketi tekrar göndermeyin.'));}
    catch(error){if(!active())return;await load();if(active())setMessage('Etiket kaydının sonucu doğrulanamadı. Tekrar göndermeden güncel etiket listesini kontrol edin. '+(error instanceof Error?error.message:'İşlem tamamlanamadı.'));}
    finally{saveLock.current.release();if(active())setSaving(false);}
  }
  async function toggleTag(tag:CustomerTag){
    if(!selected||!currentCard(selected.id)||!current.current.tags.some(row=>row.id===tag.id))return;
    const exists=current.current.selected!.tags.some(row=>row.id===tag.id);
    if(exists!==selected.tags.some(row=>row.id===tag.id))return;
    await cardAction(selected,exists?'delete':'create','/admin/customers/'+selected.id+'/tags/'+tag.id,exists?'DELETE':'POST',undefined,exists?'Etiket müşteriden kaldırıldı.':'Etiket müşteriye eklendi.');
  }
  if(!permissionsChecking&&!permissions.viewCustomer)return <main><AdminNav/><section className={styles.page}><h1><PanelSymbol name="users"/>Müşteriler</h1><div className={styles.errorNotice} role="alert"><p>{permissionsError||'Bu müşteri ekranını görüntüleme yetkiniz bulunmuyor.'}</p><button type="button" onClick={()=>void refreshPermissions()}>Yetkileri Yeniden Kontrol Et</button></div></section></main>;
  return (
    <main>
      <AdminNav />
      <section className={styles.page}>
        <nav data-panel-box="tabs" className={styles.subnav}>
          <span className={styles.current}><PanelSymbol name="users"/>Üyeler</span>
          <Link href="/bayiler"><PanelSymbol name="users"/>Bayiler</Link>
          <Link href="/musteriler#etiketler"><PanelSymbol name="users"/>Müşteri grupları</Link>
          <Link href="/cari"><PanelSymbol name="wallet"/>Bakiye yüklemeleri</Link>
          <Link href="/finans/havaleler"><PanelSymbol name="wallet"/>Hızlı ödemeler</Link>
          <Link href="/destek?tab=iletisim"><PanelSymbol name="chat"/>İletişim talepleri</Link>
          <Link href="/destek"><PanelSymbol name="chat"/>Müşteri talepleri</Link>
        </nav>
        <div data-panel-box="heading" className={styles.heading}>
          <div>
            <p>MÜŞTERİ YÖNETİMİ</p>
            <h1><PanelSymbol name="users"/>Müşteriler</h1>
            <span>
              Tamamlanan kısmi iadeler sipariş tutarından düşülür. Toplamlar, ödeme bekleyen siparişleri içerir ve para birimine göre gösterilir.
            </span>
          </div>
          <Link className={styles.action} href="/bayiler">
            Bayi yönetimi →
          </Link>
        </div>
        {message && (
          <p className={styles.notice} role="status">
            {message}
          </p>
        )}
        {permissionsChecking&&<p role="status" className={styles.notice}>Müşteri işlem yetkileri kontrol ediliyor…</p>}
        {listLoading&&<p role="status" className={styles.notice}>Müşteri listesi yükleniyor…</p>}
        {listError&&<div className={styles.errorNotice} role="alert"><p>{listError} Son yüklenen liste gösteriliyorsa işlem yapmadan önce yenileyin.</p><button type="button" disabled={listLoading||saving} onClick={()=>void load()}>Müşteri Listesini Yenile</button></div>}
        <div className={styles.metrics}>
          <article>
            <small>Toplam müşteri</small>
            <b>{listReady?rows.length:"—"}</b>
          </article>
          <article>
            <small>Aktif müşteri</small>
            <b>{listReady?rows.filter((x) => x.is_active).length:"—"}</b>
          </article>
          <article>
            <small>Sipariş sayısı (iptaller hariç)</small>
            <b>{listReady?rows.reduce((n, x) => n + Number(x.order_count || 0), 0):"—"}</b>
          </article>
          <article>
            <small>Net sipariş tutarları</small>
            {listReady&&totals.map(total => <b style={{display:'block'}} key={total.currency}>{money(total.amount,total.currency)} {total.currency}</b>)}
            {!listReady?<b>—</b>:!totals.length&&<b>{money('0')}</b>}
          </article>
        </div>
        <div data-panel-box="controls" className={styles.toolbar}>
          <span>⌕</span>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ad, e-posta veya telefon ara"
          />
          <select value={tagFilter} onChange={(e) => setTagFilter(e.target.value)} aria-label="Müşteri etiketi filtresi">
            <option value="">Tüm etiketler</option>
            {tags.map(tag => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
          </select>
          <select value={tierFilter} onChange={(e) => setTierFilter(e.target.value)} aria-label="Sadakat seviyesi filtresi">
            <option value="">Tüm sadakat seviyeleri</option>
            <option value="BRONZE">Bronz</option>
            <option value="SILVER">Gümüş</option>
            <option value="GOLD">Altın</option>
          </select>
          <button type="button" className={styles.rowButton} onClick={exportCustomers} disabled={!shown.length||!listReady||permissionsChecking||saving}>Excel&apos;e Aktar</button>
        </div>
        {canCreate&&<form id="etiketler" onSubmit={createTag} className={styles.toolbar} style={{marginTop:12}}>
          <span>🏷</span>
          <input value={tagName} maxLength={80} onChange={(e) => setTagName(e.target.value)} placeholder="Yeni müşteri etiketi" />
          <input aria-label="Etiket rengi" value={tagColor} onChange={(e) => setTagColor(e.target.value)} type="color" style={{maxWidth:52,padding:2}} />
          <button className={styles.rowButton} disabled={saving||!listReady||permissionsChecking||!tagName.trim()}>Etiket ekle</button>
        </form>}
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>Müşteri</th>
                <th>İletişim</th>
                <th>Sipariş</th>
                <th>Trex puan</th>
                <th>Net sipariş tutarları</th>
                <th>Notlar</th>
                <th>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((x) => (
                <tr key={x.id}>
                  <td>
                    <b>
                      {x.first_name} {x.last_name}
                    </b>
                    <small>{x.is_active ? "● Aktif" : "● Pasif"}</small>
                    {!!x.tags.length && <small>{x.tags.map(tag => <span key={tag.id} style={{display:'inline-block',margin:'4px 4px 0 0',padding:'2px 7px',borderRadius:99,color:'#fff',background:tag.color}}>{tag.name}</span>)}</small>}
                  </td>
                  <td>
                    {x.email}
                    <small>{x.phone ?? "Telefon bilgisi yok"}</small>
                  </td>
                  <td>{x.order_count}</td>
                  <td><b>{x.loyalty_points ?? 0}</b><small>{x.loyalty_tier ?? 'BRONZE'}</small></td>
                  <td><CustomerAmounts customer={x}/></td>
                  <td>{x.note_count}</td>
                  <td>
                    <button
                      className={styles.rowButton}
                      disabled={saving||!listReady||permissionsChecking}
                      onClick={() => void open(x)}
                    >
                      360° aç
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!shown.length && (
            <p data-panel-box="empty" className={styles.empty}>{listLoading?"Müşteri listesi yükleniyor…":listReady?"Gösterilecek müşteri bulunamadı.":"Müşteri listesi alınamadı. Yeniden yükleyin."}</p>
          )}
        </div>
        {selected && (!linkedId||linkedCustomerOpened.current===linkedId) && (
          <aside className={styles.drawer}>
            <header>
              <div>
                <small>MÜŞTERİ 360°</small>
                <h2>
                  {selected.first_name} {selected.last_name}
                </h2>
                <span>{selected.email}</span>
              </div>
              <button
                className={styles.close}
                disabled={saving}
                onClick={close}
              >
                ×
              </button>
            </header>
            {permissionsChecking&&<p className={styles.notice} role="status">Müşteri işlem yetkileri kontrol ediliyor…</p>}
            {!permissionsChecking&&!canCreate&&!canEdit&&!canRemoveTag&&<p className={styles.notice} role="status">Bu kart için yalnız görüntüleme yetkiniz var.</p>}
            {!listReady&&<div className={listLoading?styles.notice:styles.errorNotice} role={listLoading?'status':'alert'}><p>{listLoading?'Müşteri listesi güncelleniyor…':'Kart işlemleri için müşteri listesini yeniden yükleyin.'}</p>{!listLoading&&<button type="button" disabled={saving} onClick={()=>void load()}>Müşteri Listesini Yenile</button>}</div>}
            <div className={styles.stats}>
              <span>
                <b>{selected.order_count}</b>Sipariş
              </span>
              <span>
                <b><CustomerAmounts customer={selected}/></b>Net sipariş tutarları
              </span>
              <span>
                <b>{selected.note_count}</b>Not
              </span>
              <span>
                <b>{selected.loyalty_points ?? 0}</b>Trex puan
              </span>
            </div>
            {notesLoading?<p role="status">Müşteri Bilgileri Yükleniyor…</p>:detailError?<div className={styles.errorNotice}><p role="alert">{detailError}</p><button type="button" disabled={saving} onClick={()=>void readNotes(selected)}>Tekrar Dene</button></div>:<>
            <h3>Sipariş Geçmişi</h3>
            <div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'end',marginBottom:12,padding:'10px',border:'1px solid #e5e7eb',borderRadius:8}}>
              <label style={{display:'grid',gap:4,fontSize:11}}>Başlangıç Tarihi<input type="date" value={orderReportFrom} onChange={(event) => changeReportDate("from",event.target.value)} /></label>
              <label style={{display:'grid',gap:4,fontSize:11}}>Bitiş Tarihi<input type="date" value={orderReportTo} onChange={(event) => changeReportDate("to",event.target.value)} /></label>
              <button type="button" disabled={notesLoading||reportLoading||saving||!listReady||permissionsChecking||!!detailError} onClick={() => void exportCustomerOrders()}>{reportLoading ? 'Rapor Hazırlanıyor…' : 'Siparişleri Excel’e Aktar'}</button>
            </div>
            <p>Seçilen Tarihler İstanbul Saatine Göre Tabloya Ve Excel Raporuna Uygulanır.</p>
            <div className="table-wrap"><table><thead><tr><th>Sipariş</th><th>Tarih</th><th>Ürün Adedi</th><th>Tutar</th><th>Durum</th><th>İşlem</th></tr></thead><tbody>{customerOrders.filter(order=>inFinancePeriod(order.created_at,orderReportFrom,orderReportTo)).map(order=><tr key={order.id}><td>{order.order_number}</td><td>{financeDateTime(order.created_at)}</td><td>{order.item_count}</td><td><CustomerOrderAmounts order={order}/></td><td>{{PENDING_PAYMENT:'Ödeme Bekliyor',PAID:'Onaylandı',PROCESSING:'Hazırlanıyor',SHIPPED:'Kargoda',DELIVERED:'Teslim Edildi',CANCELLED:'İptal Edildi',REFUNDED:'İade Edildi'}[order.status] ?? order.status}</td><td><Link href={`/siparisler/${order.id}`}>Siparişi Aç</Link></td></tr>)}</tbody></table>{!customerOrders.some(order=>inFinancePeriod(order.created_at,orderReportFrom,orderReportTo))&&<p>Seçilen Tarihlerde Sipariş Yok.</p>}</div>
            <h3>Destek talepleri</h3>
            <p><Link href={`/destek?customer=${selected.id}`}>Bu müşteri için yeni destek talebi aç</Link></p>
            {supportTickets.length ? <div style={{display:'grid',gap:8,marginBottom:16}}>{supportTickets.slice(0,5).map(ticket => <Link key={ticket.id} href={`/destek?ticket=${ticket.id}`} style={{display:'block',padding:'10px 12px',border:'1px solid #e5e7eb',borderRadius:8,textDecoration:'none',color:'inherit'}}><b>{ticket.ticket_number} · {ticket.subject}</b><small style={{display:'block'}}>{ticket.status} · {ticket.priority}{ticket.order_number ? ` · ${ticket.order_number}` : ''} · Yanıt hedefi: {new Date(ticket.due_at).toLocaleString('tr-TR')}</small></Link>)}</div> : <p>Bu müşteriye bağlı destek talebi bulunmuyor.</p>}
            <h3>Müşteri etiketleri</h3>
            <p>{selected.tags.length ? selected.tags.map(tag => <span key={tag.id} style={{display:'inline-block',margin:'0 6px 6px 0',padding:'3px 8px',borderRadius:99,color:'#fff',background:tag.color}}>{tag.name}</span>) : 'Henüz etiket yok.'}</p>
            {tags.length ? <div style={{display:'flex',gap:6,flexWrap:'wrap',marginBottom:16}}>{tags.map(tag => {
              const selectedTag = selected.tags.some(item => item.id === tag.id);
              return <button type="button" key={tag.id} disabled={saving||notesLoading||!listReady||permissionsChecking||!!detailError||(selectedTag?!canRemoveTag:!canCreate)} onClick={() => void toggleTag(tag)} style={{border:`1px solid ${tag.color}`,background:selectedTag ? tag.color : '#fff',color:selectedTag ? '#fff' : tag.color,borderRadius:99,padding:'5px 9px',cursor:'pointer'}}>{selectedTag ? '✓ ' : '+ '}{tag.name}</button>;
            })}</div> : <p>Önce yukarıdan bir etiket oluşturun.</p>}
            <h3>Trex sadakat puanı</h3>
            <p><strong>{loyalty?.pointsBalance ?? selected.loyalty_points ?? 0} puan</strong> · {loyalty?.tier ?? selected.loyalty_tier ?? 'BRONZE'}</p>
            {canCreate&&<form onSubmit={adjustPoints}>
              <input required disabled={saving||notesLoading||!listReady||permissionsChecking||!!detailError} value={points} onChange={(e) => setPoints(e.target.value)} inputMode="numeric" type="number" step="1" placeholder="+100 veya -100" />
              <textarea required maxLength={500} disabled={saving||notesLoading||!listReady||permissionsChecking||!!detailError} value={pointsReason} onChange={(e) => setPointsReason(e.target.value)} placeholder="Puan işlem nedeni" />
              <button disabled={saving || notesLoading || !listReady || permissionsChecking || !!detailError || !points || !pointsReason.trim()}>{saving ? 'Kaydediliyor…' : 'Puan hareketini kaydet'}</button>
            </form>}
            {loyalty?.movements.length ? <>{loyalty.movements.slice(0,5).map((movement) => <article key={movement.id}><p><b>{movement.points_delta > 0 ? '+' : ''}{movement.points_delta} puan</b> · {movement.reason}</p><small>{new Date(movement.created_at).toLocaleString('tr-TR')}</small></article>)}</> : <p>Henüz puan hareketi yok.</p>}
            <h3>Müşteri talepleri</h3>
            {canCreate&&<form onSubmit={createRequest}>
              <input required maxLength={180} disabled={saving||notesLoading||!listReady||permissionsChecking||!!detailError} value={requestForm.subject} onChange={(e) => setRequestForm(current => ({...current,subject:e.target.value}))} placeholder="Talep başlığı" />
              <select value={requestForm.priority} disabled={saving||notesLoading||!listReady||permissionsChecking||!!detailError} onChange={(e) => setRequestForm(current => ({...current,priority:e.target.value}))}><option value="LOW">Düşük öncelik</option><option value="NORMAL">Normal öncelik</option><option value="HIGH">Yüksek öncelik</option><option value="URGENT">Acil</option></select>
              <textarea required maxLength={5000} disabled={saving||notesLoading||!listReady||permissionsChecking||!!detailError} value={requestForm.body} onChange={(e) => setRequestForm(current => ({...current,body:e.target.value}))} placeholder="Talep açıklaması" />
              <button disabled={saving || notesLoading || !listReady || permissionsChecking || !!detailError || !requestForm.subject.trim() || !requestForm.body.trim()}>{saving ? 'Kaydediliyor…' : 'Talep aç'}</button>
            </form>}
            {requests.length ? requests.map((item) => <article key={item.id}><p><b>{item.subject}</b> · {item.priority} · {item.status}</p><p>{item.body}</p>{canEdit&&item.status==='OPEN'&&<button disabled={saving||!listReady||permissionsChecking||!!detailError} onClick={() => void updateRequest(item,'IN_PROGRESS')}>İşleme al</button>}{canEdit&&['OPEN','IN_PROGRESS'].includes(item.status)&&<button disabled={saving} onClick={() => void updateRequest(item,'RESOLVED')}>Çözüldü</button>}<small>{new Date(item.created_at).toLocaleString('tr-TR')}</small></article>) : <p>Henüz müşteri talebi yok.</p>}
            <h3>Personel notları</h3>
            {canCreate&&<form onSubmit={save}>
              <textarea
                required
                maxLength={5000}
                disabled={saving||notesLoading||!listReady||permissionsChecking||!!detailError}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Bu müşteriyle ilgili iç not ekle"
              />
              <button disabled={saving || notesLoading || !listReady || permissionsChecking || !!detailError || !note.trim()}>{saving ? 'Kaydediliyor…' : 'Notu kaydet'}</button>
            </form>}
            {notesLoading && <p role="status">Müşteri notları yükleniyor…</p>}
            {notes.map((x) => (
              <article key={x.id}>
                <p>{x.body}</p>
                <small>{new Date(x.created_at).toLocaleString("tr-TR")}</small>
              </article>
            ))}
            </>}
          </aside>
        )}
      </section>
    </main>
  );
}

export default function Customers(){return <Suspense fallback={<main><AdminNav/></main>}><CustomersContent/></Suspense>;}
