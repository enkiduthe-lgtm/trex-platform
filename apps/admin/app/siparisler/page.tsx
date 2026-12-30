"use client";

import { PanelSymbol, orderSymbol } from "../components/panel-symbol";
import Link from "next/link";
import actionStyles from './order-toolbar.module.css';
import {
  useEffect,
  useRef,
    useState,
  Suspense,
} from "react";
import { useSearchParams } from "next/navigation";
import { AdminNav } from "../components/admin-nav";
import { OrderSync } from "../pazaryeri/[view]/order-sync";
import { api, apiInView } from "../lib/api";
import { useOrderPermissions } from '../lib/use-order-permissions';
import { orderQueueStatus, nextPreparationAction, needsTransferMatching } from "../lib/order-queue";
import { paymentLabel } from "../lib/payment-label";
import { currencyTotals } from "../lib/report-totals";
import { mergeOrderNotes } from "../lib/order-notes";
import { downloadXlsx } from "../lib/xlsx";
import styles from "./orders.module.css";

type Order = {
  id: string;
  order_number: string;
  admin_note?: string | null;
  status: string;
  sales_status?: string;
  fulfillment_hold?: boolean;
  can_cancel?: boolean;
  total_amount: string;
  currency: string;
  created_at: string;
  customer_id?: string | null;
  customer_email: string | null;
  customer_name: string | null;
  item_count: string;
  products?: { product_name: string; sku: string; quantity: number; net_quantity?: number }[];
  payment_method?: string | null;
  payment_status?: string | null;
  sales_channel?: string;
  dealer_id?: string | null;
  dealer_name?: string | null;
  marketplace_name?: string | null;
  shipping_provider?: string | null;
  tracking_number?: string | null;
  tracking_checked_at?: string | null;
  tracking_error?: string | null;
  shipment_status?: string | null;
  tracking_direction_code?: string | null;
  preparation_status?: string | null; packed_at?: string | null; package_barcode?: string | null;
};
type ExportLine = { id: string; order_number: string; product_name: string; sku: string; quantity: number; unit_amount: string; line_total: string; total_amount: string; cod_service_fee: string; currency: string; payment_method: string; sales_channel: string; marketplace_name: string | null; customer_name: string; status: string; shipment_status: string | null; tracking_direction_code?: string | null; shipping_provider: string | null; created_at: string };
type OrderNote = { id: string; admin_note: string | null };
// Carrier registration does not imply physical dispatch.
const queueStatus = orderQueueStatus;
const displayStatus = (order: Parameters<typeof orderQueueStatus>[0]) => statusText[queueStatus(order)] ?? order.status;
const statusText: Record<string, string> = {
  PENDING_PAYMENT: "Ödeme bekliyor",
  PAID: "Onaylandı",
  PROCESSING: "Hazırlanıyor",
  REGISTERED: "Kargo Kaydı Hazır",
  SHIPPED: "Kargoda",
  DELIVERED: "Teslim edildi",
  CARRIER_RETURN: "Aras iade bildirdi",
  CANCELLED: "İptal edildi",
  REFUNDED: "İade Edildi",
};
const channelText: Record<string, string> = {
  RETAIL: "Perakende", WHOLESALE: "Toptan", PUBLIC_WEB: "Site", INSTAGRAM: "Instagram", DEALER_PORTAL: "Sistem Bayi", MARKETPLACE: "Pazaryeri", ADMIN_ORDER: "Yönetici Siparişi",
};
const editableAdminChannels = ["ADMIN_ORDER", "RETAIL", "WHOLESALE", "PUBLIC_WEB", "INSTAGRAM", "MARKETPLACE"];
const money = (value: string, currency: string) =>
  Number(value).toLocaleString("tr-TR", { style: "currency", currency });
const date = (value: string) =>
  new Date(value).toLocaleString("tr-TR", {
    dateStyle: "short",
    timeStyle: "short",
  });
const tabs = [
  { value: "PENDING_PAYMENT", label: "Onay bekleyenler" },
  { value: "PAID", label: "Onaylananlar" },
  { value: "PROCESSING", label: "Hazırlananlar" },
  { value: "REGISTERED", label: "Kargo Kaydı Hazır" },
  { value: "SHIPPED", label: "Kargolananlar" },
  { value: "DELIVERED", label: "Teslim edilenler" },
  { value: "CARRIER_RETURN", label: "Kargo İadeleri" },
  { value: "REFUNDED", label: "İade Edilenler" },
  { value: "CANCELLED", label: "İptal edilenler" },
  { value: "ALL", label: "Tüm siparişler" },
];
const stageActionStyle = {
  background: "#f5c64c",
  color: "#3d3211",
  border: "1px solid #dcae37",
  fontWeight: 800,
};
function OrderIcon({ name }: { name: "eye" | "edit" | "print" | "barcode" | "trash" | "check" | "plus" | "sync" | "bank" | "clock" }) {
  const icon = {
    plus:<path d="M12 5v14M5 12h14"/>,
    sync:<><path d="M20 8a8 8 0 0 0-14-2L3 9m0-5v5h5M4 16a8 8 0 0 0 14 2l3-3m0 5v-5h-5"/></>,
    bank:<><path d="m3 9 9-6 9 6H3Zm1 12h16M6 12v6m6-6v6m6-6v6"/></>,
    clock:<><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
    eye: <><path d="M2.5 12s3.3-5 9.5-5 9.5 5 9.5 5-3.3 5-9.5 5-9.5-5-9.5-5Z"/><circle cx="12" cy="12" r="2.2"/></>,
    edit: <><path d="m4 20 4.2-1 10-10-3.2-3.2-10 10L4 20Z"/><path d="m13.5 6.5 3.2 3.2"/></>,
    print: <><path d="M6 8V3h12v5M6 17H4V9h16v8h-2"/><path d="M7 14h10v7H7z"/></>,
    barcode: <><path d="M4 5v14M7 5v14M10 5v14M14 5v14M17 5v14M20 5v14"/></>,
    trash: <><path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/></>,
    check: <><path d="m5 12 4 4L19 6"/></>,
  }[name];
  return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">{icon}</svg>;
}

function OrdersContent() {
  const searchParams = useSearchParams();
  const {permissions,role,checking:permissionsChecking,accessRef,error:permissionsError,refresh:refreshPermissions}=useOrderPermissions();
  const isDirector=role==='SUPER_ADMIN';
  const {
    create: canCreate, edit: canEdit, prepare: canPrepare, ship: canShip, viewDealer: canViewDealer,
    verify: canVerify, transfers: canViewTransfers, createTransfer: canCreateTransfer, viewCustomer: canViewCustomer,
  } = permissions;
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [syncingTracking,setSyncingTracking]=useState(false);
  const actionLock = useRef(false);
  const alive=useRef(false),lifetime=useRef(0);
  const [orders, setOrders] = useState<Order[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listFailed, setListFailed] = useState(false);
  const [listError,setListError]=useState('');
  const [hasOlder,setHasOlder]=useState(false);
  const [loadingOlder,setLoadingOlder]=useState(false);
  const olderLock=useRef<{generation:number;url:string}|null>(null);
  const listGeneration=useRef(0);
  const listRequestRunning=useRef(false);
  const [orderNotes, setOrderNotes] = useState<Record<string, string>>({});
  const [savingNotes, setSavingNotes] = useState<Set<string>>(new Set());
  const noteLocks = useRef(new Set<string>());
  const dirtyNotes = useRef(new Set<string>());
  const noteRevisions = useRef(new Map<string, number>());
  const [message, setMessage] = useState("");
  const [query, setQuery] = useState("");
  const requestedStage = searchParams.get("durum");
  const initialStage = requestedStage && tabs.some(tab => tab.value === requestedStage) ? requestedStage : "ALL";
  const [statusFilter, setStatusFilter] = useState(initialStage);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [stageCounts, setStageCounts] = useState<Record<string,number> | null>(null);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  useEffect(() => {
    setStatusFilter(initialStage);
    setSelected([]);
  }, [initialStage]);
  const ordersUrl = (stage: string, before?: string) => {
    const params = new URLSearchParams();
    if (stage !== 'ALL') params.set('stage',stage);
    if (query.trim()) params.set('q',query.trim());
    if (dateFrom) params.set('from',dateFrom);
    if (dateTo) params.set('to',dateTo);
    if (before) params.set('before',before);
    return '/admin/orders' + (params.size ? '?' + params : '');
  };
  const listUrl = ordersUrl(statusFilter);
  const currentUrl = useRef(listUrl);
  const countGeneration = useRef(0);
  currentUrl.current = listUrl;
  const validDates = !dateFrom || !dateTo || dateFrom <= dateTo;
  const view={listUrl,loadedUrl,listLoading,listFailed,validDates,orders,selected,orderNotes};
  const currentView=useRef(view);currentView.current=view;
  const actionsDisabled=pendingAction!==null||syncingTracking||listLoading||listFailed||loadedUrl!==listUrl||permissionsChecking||!!permissionsError||!validDates;
  function currentOrder(id:string){
    const current=currentView.current;
    if(!alive.current||!accessRef.current.ready||listRequestRunning.current||olderLock.current||current.listLoading||current.listFailed||!current.validDates||current.loadedUrl!==current.listUrl)return null;
    return current.orders.find(order=>order.id===id)??null;
  }
  function invalidateReads(){listGeneration.current++;countGeneration.current++;listRequestRunning.current=false;}
  function canReadOrders(){const access=accessRef.current;return access.ready&&(access.permissions.viewOrders||['SUPER_ADMIN','FINANCE','WAREHOUSE'].includes(access.role));}
  function currentOperation(id:string,stage:'prepare'|'pack'|'ship'|'verify'){
    const order=currentOrder(id),access=accessRef.current.permissions;
    if(!order)return null;
    if(stage==='verify')return access.verify&&order.shipping_provider==='aras'&&order.shipment_status?order:null;
    return nextPreparationAction(order)===stage&&(stage==='ship'?access.ship:access.prepare)?order:null;
  }
  const load = (url = currentUrl.current, refreshCounts = true, background = false) => {
    if(!alive.current||url!==currentUrl.current)return Promise.resolve(false);
    if(background&&listRequestRunning.current)return Promise.resolve(false);
    const epoch=lifetime.current;
    const generation = ++listGeneration.current;
    listRequestRunning.current=true;
    olderLock.current=null;setLoadingOlder(false);setListLoading(true);
    if (refreshCounts) {
      countGeneration.current = generation;
      void api<{stage:string;count:number}[]>('/admin/orders/queue-counts')
        .then(rows => {
          if (alive.current&&epoch===lifetime.current&&generation === countGeneration.current) {
            if(!Array.isArray(rows)||rows.some(row=>!row||typeof row.stage!=='string'||!Number.isInteger(row.count)||row.count<0))throw new Error('Sipariş adetleri doğrulanamadı.');
            setStageCounts(Object.fromEntries(rows.map(row => [row.stage,row.count])));
          }
        })
        .catch(() => { if (alive.current&&epoch===lifetime.current&&generation === countGeneration.current) setStageCounts(null); });
    }
    return api<Order[]>(url)
      .then((loadedOrders) => {
        if (!alive.current||epoch!==lifetime.current||generation !== listGeneration.current || url !== currentUrl.current) return false;
        if(!Array.isArray(loadedOrders)||loadedOrders.some(order=>!order||typeof order.id!=='string'||!order.id))throw new Error('Sipariş listesi doğrulanamadı. Yeniden yükleyin.');
        setListFailed(false);
        setListError('');
        setLoadedUrl(url);
        setOrders(loadedOrders);
        setSelected(current=>current.filter(id=>loadedOrders.some(order=>order.id===id)));
        setHasOlder(loadedOrders.length === 100);
        setOrderNotes(current=>mergeOrderNotes(current,loadedOrders,dirtyNotes.current));
        return true;
      })
      .catch((e) => {
        if (alive.current&&epoch===lifetime.current&&generation === listGeneration.current && url === currentUrl.current) {
          setOrders([]); setSelected([]); setHasOlder(false); setLoadedUrl(null); setListFailed(true);
          setListError(e instanceof Error ? e.message : "Siparişler yüklenemedi");
        }
        return false;
      }).finally(() => {
        if (alive.current&&epoch===lifetime.current&&generation === listGeneration.current) {
          listRequestRunning.current=false;
          setListLoading(false);
        }
      });
  };
  useEffect(()=>{
    alive.current=true;
    return()=>{alive.current=false;lifetime.current++;invalidateReads();olderLock.current=null;};
  },[]);
  useEffect(() => {
    if (!validDates) return;
    const timer = window.setTimeout(() => void load(listUrl,countGeneration.current === 0), 250);
    return () => window.clearTimeout(timer);
  }, [listUrl,validDates]);
  useEffect(()=>{
    const refresh=()=>{
      if(!alive.current||document.visibilityState!=='visible'||listLoading||loadingOlder||olderLock.current||orders.length>100||
        actionLock.current||exportLock.current||noteLocks.current.size||!validDates||loadedUrl!==currentUrl.current&&!listFailed)return;
      void load(currentUrl.current,true,true);
    };
    const timer=window.setInterval(refresh,30_000);
    window.addEventListener('focus',refresh);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{
      window.clearInterval(timer);
      window.removeEventListener('focus',refresh);
      document.removeEventListener('visibilitychange',refresh);
    };
  },[listLoading,loadingOlder,orders.length,loadedUrl,validDates,listFailed]);
  async function syncTracking() {
    if(!alive.current||!accessRef.current.ready||accessRef.current.role!=='SUPER_ADMIN'||actionLock.current)return;
    const epoch=lifetime.current;
    const active=()=>alive.current&&epoch===lifetime.current;
    invalidateReads();
    actionLock.current=true;setSyncingTracking(true);
    try {
      const result=await apiInView<{configured?:boolean;busy?:boolean;checked:number;updated:number;failed:number}>(active,'/admin/orders/shipping/sync',{method:'POST'});
      if(!active())return;
      if(result.busy)setMessage('Aras takip kontrolü sürüyor. Tamamlanan sonuçlar listede otomatik yenilenir.');
      else if(result.configured===false)setMessage('Aras takip sorgulama ayarları eksik. Müdür kargo ayarlarını kontrol etmeli.');
      else setMessage(`${result.checked} gönderi sorgulandı. ${result.updated} gönderinin takip bilgisi güncellendi. ${result.failed} sorgu tamamlanamadı.`);
      await load(currentUrl.current);
    } catch(error) {
      if(active())setMessage(error instanceof Error?error.message:'Aras takip kontrolü tamamlanamadı.');
    } finally {actionLock.current=false;if(active())setSyncingTracking(false);}
  }
  async function loadOlder() {
    const current=currentView.current;
    if(!alive.current||!accessRef.current.ready||olderLock.current||listRequestRunning.current||current.orders!==orders||current.listLoading||current.listFailed||!current.validDates||loadedUrl!==listUrl||listUrl!==currentUrl.current||!orders.length)return;
    const generation=listGeneration.current;
    const epoch=lifetime.current,token={generation,url:listUrl};
    olderLock.current=token;setLoadingOlder(true);
    const active=()=>alive.current&&epoch===lifetime.current&&generation===listGeneration.current&&listUrl===currentUrl.current;
    try {
      const rows=await api<Order[]>(ordersUrl(statusFilter,orders[orders.length-1].id));
      if(!active())return;
      if(!Array.isArray(rows)||rows.some(order=>!order||typeof order.id!=='string'||!order.id))throw new Error('Geçmiş siparişler doğrulanamadı.');
      setOrders(current=>{const ids=new Set(current.map(order=>order.id));return [...current,...rows.filter(order=>!ids.has(order.id))];});
      setOrderNotes(current=>mergeOrderNotes(current,rows,dirtyNotes.current));
      setHasOlder(rows.length===100);
    }catch(e){if(active())setMessage(e instanceof Error?e.message:'Eski Siparişler Yüklenemedi');}
    finally{if(olderLock.current===token){olderLock.current=null;if(alive.current&&epoch===lifetime.current)setLoadingOlder(false);}}
  }
  const visible = loadedUrl === listUrl && validDates ? orders : [];
  useEffect(() => { setSelected([]); }, [query, statusFilter, dateFrom, dateTo]);
  const toggle = (id: string) =>
    setSelected((items) =>
      items.includes(id) ? items.filter((item) => item !== id) : [...items, id],
    );
  async function cancelOrder(order: Order) {
    const target=currentOrder(order.id);
    if(actionLock.current||!accessRef.current.permissions.edit||!target?.can_cancel)return;
    if(!window.confirm(`${target.order_number} numaralı siparişi iptal edip ayrılan stoğu serbest bırakmak istiyor musun? Tahsil edilmiş veya paketlenmiş siparişler iptal edilmez.`))return;
    if(!accessRef.current.permissions.edit||!currentOrder(target.id)?.can_cancel)return;
    const epoch=lifetime.current,url=currentUrl.current;
    const active=()=>alive.current&&epoch===lifetime.current&&url===currentUrl.current;
    invalidateReads();
    actionLock.current = true;
    setPendingAction(order.id);
    setMessage("");
    try {
      await apiInView(active,`/admin/orders/${target.id}/cancel`, { method: "POST" });
      if(!active())return;
      setSelected((current) => current.filter((id) => id !== order.id));
      const loaded=await load(url);
      if(active())setMessage(`${target.order_number} iptal edildi; ayrılan stok serbest bırakıldı.${loaded?'':' Güncel liste alınamadı. Listeyi tekrar yükleyin; iptali yeniden göndermeyin.'}`);
    } catch (error) {
      if(active()){await load(url);if(active())setMessage(error instanceof Error ? error.message : 'Sipariş iptal edilemedi. Güncel listeyi kontrol edin.');}
    } finally {
      actionLock.current = false;
      if(alive.current&&epoch===lifetime.current)setPendingAction(null);
    }
  }
  async function prepareOrder(order: Order, stage: 'prepare' | 'pack' | 'ship' | 'verify' = 'prepare') {
    const target=currentOperation(order.id,stage);
    if(actionLock.current||!target)return;
    const epoch=lifetime.current,url=currentUrl.current;
    const active=()=>alive.current&&epoch===lifetime.current&&url===currentUrl.current;
    invalidateReads();
    actionLock.current = true;
    setPendingAction(order.id);
    setMessage('');
    try {
      if(stage==='verify') {
        const result=await apiInView<{found:boolean;integrationCode:string;packageBarcode:string;checkedAt:string}>(active,`/admin/orders/${order.id}/shipment/verify`,{method:'POST'});
        if(!active())return;
        if(!result||typeof result.found!=='boolean'||typeof result.integrationCode!=='string'||typeof result.packageBarcode!=='string'||!Number.isFinite(Date.parse(result.checkedAt)))throw new Error('Aras sorgu yanıtı doğrulanamadı.');
        setMessage(`${order.order_number}: ${result.found?'Aras Servisinde Kayıt Ve Paket Barkodu Eşleşti. Portal Görünürlüğü Ve Şube Kabulü Ayrıca Doğrulanmalı.':'Aras Servisinde Kayıt Bulunamadı.'} Entegrasyon Kodu: ${result.integrationCode} · Paket Barkodu: ${result.packageBarcode} · Kontrol: ${new Date(result.checkedAt).toLocaleString('tr-TR',{timeZone:'Europe/Istanbul'})}. Yeni Gönderim Yapılmadı.`);
        return;
      }
      if (stage === 'pack') {
        const detail = await api<Order & { fulfillment: { picking_id: string; picking_status: string; packed_at?:string|null;package_barcode?:string|null;shipment_status?:string|null } | null }>(`/admin/orders/${order.id}`);
        if(!active())return;
        if(!currentOperation(order.id,'pack'))throw new Error('Sipariş veya paketleme yetkisi değişti. Güncel durumu kontrol edin.');
        if(!detail||typeof detail.id!=='string'||detail.id.toLowerCase()!==order.id.toLowerCase())throw new Error('Paketlenecek sipariş bilgisi eşleşmiyor.');
        const fulfillment=detail.fulfillment;
        if(!fulfillment||typeof fulfillment.picking_id!=='string'||!fulfillment.picking_id.trim()||fulfillment.picking_status!=='COMPLETED'||nextPreparationAction({...target,...detail,preparation_status:fulfillment.picking_status,packed_at:fulfillment.packed_at,package_barcode:fulfillment.package_barcode,shipment_status:fulfillment.shipment_status??detail.shipment_status})!=='pack')throw new Error('Sipariş paketlemeye uygun değil. Güncel hazırlık ve iade durumunu kontrol edin.');
        await apiInView(active,`/admin/warehouse/picks/${encodeURIComponent(fulfillment.picking_id)}/pack`, { method: 'POST' });
      } else if (stage === 'ship') {
        await apiInView(active,`/admin/orders/${order.id}/shipment`, { method: 'POST' });
      } else {
        await apiInView(active,`/admin/warehouse/orders/${order.id}/prepare`, { method: 'POST' });
      }
      if(!active())return;
      const loaded=await load(url);
      if(active())setMessage(loaded?`${order.order_number}: ${stage === 'pack' ? 'Paket Hazırlandı Ve Barkod Oluşturuldu.' : stage === 'ship' ? 'Kargo Kaydı Oluşturuldu. Fiziksel Şube Kabulü Henüz Doğrulanmadı.' : 'Ürünler Hazırlandı. Paketleme İşlemine Geçebilirsiniz.'}`:`${order.order_number}: İşlem kaydedildi ancak güncel liste yüklenemedi. Listeyi tekrar yükleyin; işlemi yeniden göndermeyin.`);
    } catch (error) {
      if(active()){await load(url);if(active())setMessage(order.order_number + ' · ' + (error instanceof Error ? error.message : 'Sipariş hazırlanamadı. Güncel listeyi kontrol edin.'));}
    } finally { actionLock.current = false;if(alive.current&&epoch===lifetime.current)setPendingAction(null); }
  }
  async function saveOrderNote(order: Order) {
    if (!currentOrder(order.id)||!accessRef.current.permissions.edit||noteLocks.current.has(order.id)||!dirtyNotes.current.has(order.id)) return;
    const epoch=lifetime.current,url=currentUrl.current;
    const active=()=>alive.current&&epoch===lifetime.current;
    const inView=()=>active()&&url===currentUrl.current;
    noteLocks.current.add(order.id);
    const submittedRevision = noteRevisions.current.get(order.id) ?? 0;
    const submittedNote = currentView.current.orderNotes[order.id] ?? '';
    setSavingNotes(current => new Set(current).add(order.id));
    try {
      const result = await apiInView<OrderNote>(inView,`/admin/orders/${order.id}/note`, {
        method: "PATCH",
        body: JSON.stringify({ note: submittedNote, expectedNote: order.admin_note??null }),
      });
      if(!active())return;
      if(!result||typeof result.id!=='string'||result.id.toLowerCase()!==order.id.toLowerCase()||!(result.admin_note===null||typeof result.admin_note==='string'))throw new Error('Kaydedilen açıklama yanıtı doğrulanamadı. Taslağınız korunuyor.');
      setOrders(current=>current.map(item=>item.id===order.id?{...item,admin_note:result.admin_note}:item));
      if ((noteRevisions.current.get(order.id) ?? 0) === submittedRevision) {
        dirtyNotes.current.delete(order.id);
        setOrderNotes((current) => ({ ...current, [order.id]: result.admin_note ?? "" }));
        if(inView())setMessage(`${order.order_number}: Açıklama kaydedildi.`);
      }
    } catch (error) {
      if(inView())setMessage(error instanceof Error ? error.message : "Sipariş açıklaması kaydedilemedi");
    } finally {
      noteLocks.current.delete(order.id);
      if(active())setSavingNotes(current => { const next = new Set(current); next.delete(order.id); return next; });
    }
  }
  const [exporting, setExporting] = useState(false);
  const exportLock = useRef(false);
  async function exportOrders() {
    if (!alive.current||!canReadOrders()||exportLock.current||listRequestRunning.current||actionLock.current||olderLock.current||currentView.current.orders!==orders||currentView.current.listUrl!==listUrl||listLoading||listFailed||loadedUrl!==listUrl) return;
    if (dateFrom && dateTo && dateFrom > dateTo) { setMessage("Başlangıç Tarihi Bitiş Tarihinden Sonra Olamaz."); return; }
    if (selected.some(id => !visible.some(order => order.id === id))) { setMessage('Filtre dışında kalan seçimler var. Seçimi kaldırıp rapora girecek siparişleri yeniden seçin.'); return; }
    exportLock.current = true;
    setExporting(true);
    const epoch=lifetime.current,generation=listGeneration.current;
    const selection=JSON.stringify(selected);
    const active=()=>alive.current&&epoch===lifetime.current&&generation===listGeneration.current&&listUrl===currentUrl.current&&canReadOrders()&&JSON.stringify(currentView.current.selected)===selection;
    try {
      const source = selected.length ? visible.filter(order => selected.includes(order.id)) : [...visible];
      if (!selected.length && hasOlder) {
        const seen = new Set(orders.map(order => order.id));
        let cursor = orders[orders.length - 1]?.id;
        while (cursor) {
          const page = await api<Order[]>(ordersUrl(statusFilter,cursor));
          if(!active())return;
          if(!Array.isArray(page)||page.some(order=>!order||typeof order.id!=='string'||!order.id))throw new Error('Sipariş geçmişi doğrulanamadı.');
          const fresh = page.filter(order => !seen.has(order.id));
          if (page.length && !fresh.length) throw new Error('Sipariş Geçmişi Okunamadı. Listeyi Yenileyip Tekrar Deneyin.');
          for (const order of fresh) {
            seen.add(order.id);
            source.push(order);
          }
          if (page.length < 100) break;
          cursor = page[page.length - 1].id;
        }
      }
      if (!source.length) { setMessage('Seçilen Filtrelerde Sipariş Bulunamadı.'); return; }
      const lines: ExportLine[] = [];
      for (let offset = 0; offset < source.length; offset += 100) {
        const ids = source.slice(offset, offset + 100).map(order => order.id);
        const batch=await api<ExportLine[]>('/admin/orders/export-lines?orders=' + encodeURIComponent(ids.join(',')));
        if(!active())return;
        if(!Array.isArray(batch)||batch.some(line=>!line||!ids.includes(line.id)))throw new Error('Rapor satırları seçilen siparişlerle eşleşmiyor.');
        lines.push(...batch);
      }
      const covered = new Set(lines.map(line => line.id));
      if (source.some(order => !covered.has(order.id))) throw new Error('Bazı Siparişlerin Ürün Satırları Alınamadı. Listeyi Yenileyip Tekrar Deneyin.');
      const exportedOrders = [...new Map(lines.map(line => [line.id, line])).values()];
      const firstRows = new Set<string>();
      const rows = [
        ['Satış Kanalı', 'Sipariş No', 'Müşteri', 'Ürün', 'SKU', 'Adet', 'Gerçek Birim Fiyat', 'Ürün Satır Tutarı', 'Hizmet Bedeli', 'Sipariş Toplamı', 'Para Birimi', 'Ödeme Yöntemi', 'Durum', 'Kargo', 'Tarih'],
        ...lines.map(line => {
          const first = !firstRows.has(line.id);
          firstRows.add(line.id);
          return [line.marketplace_name || channelText[line.sales_channel] || line.sales_channel,
            line.order_number, line.customer_name, line.product_name, line.sku, line.quantity,
            Number(line.unit_amount), Number(line.line_total), first ? Number(line.cod_service_fee ?? '0') : '',
            first ? Number(line.total_amount) : '', line.currency, paymentLabel(line.payment_method),
            displayStatus(line), line.shipping_provider ?? '', new Date(line.created_at).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })];
        }),
        ...(['ACTIVE', 'CANCELLED', 'REFUNDED'] as const).flatMap(status => {
          const orders = exportedOrders.filter(order => status === 'ACTIVE' ? !['CANCELLED', 'REFUNDED'].includes(order.status) : order.status === status);
          const label = status === 'ACTIVE' ? 'İptal Ve İadeler Hariç Sipariş Toplamı' : status === 'CANCELLED' ? 'İptal Edilen Sipariş Toplamı' : 'İade Edilen Sipariş Toplamı';
          return currencyTotals(orders.map(order => ({currency:order.currency,amount:order.total_amount}))).map(total =>
            [label, '', '', '', '', '', '', '', '', Number(total.amount), total.currency, '', '', '', '']);
        }),
      ];
    if(active())downloadXlsx("trex-siparisler.xlsx", "Siparişler", rows);
    } catch (error) {
      if(active())setMessage(error instanceof Error ? error.message : "Sipariş Raporu Hazırlanamadı.");
    } finally { exportLock.current = false;if(alive.current&&epoch===lifetime.current)setExporting(false); }
  }
  if (searchParams.get("view") === "pazaryeri" && isDirector) {
    return <main><AdminNav /><section className={styles.page}><OrderSync inOrders /></section></main>;
  }
  return (
    <main>
      <AdminNav />
      <section className={styles.page}>

        <nav data-panel-box="stages" className={styles.orderTabs} aria-label="Sipariş durumları">
          {tabs.map((tab) => (
            <button
              type="button"
              key={tab.value}
              aria-pressed={statusFilter === tab.value}
              className={statusFilter === tab.value ? styles.currentTab : ""}
              onClick={() => setStatusFilter(tab.value)}
            ><PanelSymbol name={orderSymbol(tab.value)}/>
              {tab.label}
              {tab.value !== "ALL" && stageCounts && <small>{stageCounts[tab.value] ?? 0}</small>}
            </button>
          ))}
        </nav>
        <div className={styles.titleRow}>
          <div>
            <p>SİPARİŞ OPERASYONU</p>
            <h1><PanelSymbol name="bag"/>Siparişler</h1>
          </div>
          <div className={actionStyles.bar} role="group" aria-label="Sipariş işlemleri">
            {isDirector && <Link href="/siparisler?view=pazaryeri">Pazaryeri siparişleri</Link>}
            {canCreate && <Link className={actionStyles.primary} href="/siparisler/yeni"><OrderIcon name="plus"/>Yeni sipariş</Link>}
            {isDirector && <button type="button" disabled={syncingTracking||pendingAction!==null||permissionsChecking||!!permissionsError} onClick={()=>void syncTracking()}><OrderIcon name="sync"/>{syncingTracking?'Aras sorgulanıyor…':'Aras takibini güncelle'}</button>}
            {canViewTransfers && <Link href="/siparisler/havaleler"><OrderIcon name="clock"/>Bekleyen havaleler</Link>}
            {canCreateTransfer && <Link href="/siparisler/havaleler#giris"><OrderIcon name="bank"/>Gelen havale girişi</Link>}
            {isDirector && <Link className={actionStyles.removal} href="/siparisler/sil"><OrderIcon name="trash"/>Sipariş sil / Silinenler</Link>}
          </div>
        </div>
        {message && (
          <p className={styles.notice} role="status">
            {message}
          </p>
        )}
        {permissionsChecking&&<p role="status" className={styles.notice}>İşlem yetkileri kontrol ediliyor…</p>}
        {permissionsError&&<div className={styles.notice} role="alert"><p>{permissionsError}</p><button type="button" onClick={()=>void refreshPermissions()}>İşlem Yetkilerini Yenile</button></div>}
        {listFailed && <div className={styles.cardActions} role="alert"><span>{listError || 'Sipariş listesi güncel değil.'} Ekran açıkken bağlantı yeniden kontrol edilir.</span><button type="button" disabled={listLoading || !validDates} onClick={() => { void load(); }}>{listLoading ? 'Liste Yükleniyor…' : 'Sipariş Listesini Tekrar Yükle'}</button></div>}
        <div data-panel-box="controls" className={styles.toolbar}>
          <button
            type="button"
            className={styles.filterButton}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            ☷ Filtreler <span>{filtersOpen ? "⌃" : "⌄"}</span>
          </button>
          <label className={styles.search}>
            <span>⌕</span>
            <input
              value={query}
              maxLength={200}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Sipariş, müşteri, ürün, SKU veya kanal ara"
            />
          </label>
          <div className={styles.bulk}>
            <button type="button" disabled={listLoading || listFailed || loadedUrl !== listUrl || exporting || permissionsChecking || !!permissionsError || pendingAction!==null || loadingOlder || (!visible.length && !hasOlder)} onClick={exportOrders}>
              {exporting ? "Rapor Hazırlanıyor…" : "Excel’e Aktar"}{selected.length ? ` (${selected.length})` : ""}
            </button>
            {selected.length > 0 && (
              <>
                <strong>{selected.length} seçildi</strong>
                <button type="button" onClick={() => setSelected([])}>
                  Seçimi kaldır
                </button>
              </>
            )}
          </div>
        </div>
        {filtersOpen && (
          <div className={styles.filters}>
            <label>
              Durum
              <select
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
              >
                <option value="ALL">Tüm durumlar</option>
                {Object.entries(statusText).map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Başlangıç Tarihi
              <input type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} />
            </label>
            <label>
              Bitiş Tarihi
              <input type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} />
            </label>
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setStatusFilter("ALL");
                setDateFrom("");
                setDateTo("");
              }}
            >
              Filtreleri sıfırla
            </button>
          </div>
        )}
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    aria-label="Tüm siparişleri seç"
                    type="checkbox"
                    checked={
                      visible.length > 0 &&
                      visible.every((order) => selected.includes(order.id))
                    }
                    onChange={(event) =>
                      setSelected(
                        event.target.checked
                          ? visible.map((order) => order.id)
                          : [],
                      )
                    }
                  />
                </th>
                <th>Satış Kanalı</th>
                <th>Sipariş bilgileri</th>
                <th>Müşteri bilgileri</th>
                <th>Tutar</th>
                <th>Durum</th>
                <th>Kargo</th>
                <th>Tarih</th>
                <th>Yazdır</th>
                <th>İşlemler</th>
                <th>Açıklama</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((order) => (
                <tr key={order.id}>
                  <td>
                    <input
                      aria-label={`${order.order_number} seç`}
                      type="checkbox"
                      checked={selected.includes(order.id)}
                      onChange={() => toggle(order.id)}
                    />
                  </td>
                  <td>
                    <b>{order.marketplace_name ?? (order.sales_channel ? channelText[order.sales_channel] ?? order.sales_channel : "—")}</b>
                    {order.dealer_name && <small>{canViewDealer && order.dealer_id
                      ? <Link href={`/bayiler/${order.dealer_id}`}>{order.dealer_name}</Link>
                      : order.dealer_name}</small>}
                  </td>
                  <td>
                    <Link href={`/siparisler/${order.id}`}>
                      <b>{order.order_number}</b>
                    </Link>
                    <small>Toplam {Number(order.item_count)} Adet</small>
                    {!!order.products?.length && <ul className={styles.productSummary} aria-label="Sipariş Ürünleri">
                      {order.products.map((product,index) => <li key={product.sku + ':' + index}>
                        <span>{product.product_name}</span><strong>{product.quantity} Adet{product.net_quantity !== undefined && product.net_quantity < product.quantity && <small>İade sonrası {product.net_quantity} adet</small>}</strong>
                      </li>)}
                    </ul>}
                  </td>
                  <td>
                    <Link href={canViewCustomer&&order.customer_id?`/musteriler?customer=${encodeURIComponent(order.customer_id)}`:`/siparisler/${order.id}#musteri`}><b>{order.customer_name ?? "Misafir Müşteri"}</b></Link>
                    <small>{canViewCustomer&&order.customer_id?'Müşteri Kartı Ve Geçmiş Siparişleri':'Siparişin Müşteri Ve Teslimat Bilgileri'}</small>
                  </td>
                  <td>
                    <b>{money(order.total_amount, order.currency)}</b>
                    <small>{order.currency}</small>
                    <small>{paymentLabel(order.payment_method)}</small>
                  </td>
                  <td>
                    <span
                      className={`${styles.status} ${styles[`status_${queueStatus(order)}`] ?? ""}`}
                    >
                      {displayStatus(order)}
                    </span>
                    {order.fulfillment_hold && <small>Onaylı iade nedeniyle bekletiliyor</small>}
                  </td>
                  <td>
                    <b>{order.shipping_provider ?? "Kargo bekliyor"}</b>
                    {order.tracking_checked_at&&<small>Aras kontrolü {date(order.tracking_checked_at)}</small>}
                    {order.tracking_error&&<small role="status">{order.tracking_error}</small>}
                    <small>{order.tracking_direction_code === '3' ? 'Aras İade Bildirdi' :
                      order.shipment_status === 'FAILED' ? 'Kargo kaydını kontrol edin' :
                      order.tracking_number ?? (order.shipment_status === "CREATED" ? "Şube Kabulü / Takip Bekleniyor" :
                        order.status === "PROCESSING" ? (order.packed_at && order.package_barcode === null ? 'Paket barkodu eksik' : 'Paketleme sonrası oluşur') :
                        order.marketplace_name ?? (order.sales_channel ? channelText[order.sales_channel] ?? order.sales_channel : "—"))}</small>
                  </td>
                  <td>
                    <time>{date(order.created_at)}</time>
                  </td>
                  <td>
                    <div className={styles.printActions}>
                      <Link className={`${styles.printLink} ${styles.iconLink}`} href={`/siparisler/${order.id}/fatura`} target="_blank" rel="noopener noreferrer" title="Fatura Yazdır">
                        <OrderIcon name="print" /><span>Fatura</span>
                      </Link>
                      <Link className={`${styles.printLink} ${styles.iconLink}`} href={`/siparisler/${order.id}?print=barcode${order.shipping_provider==='aras'?'&label=aras':''}`} target="_blank" rel="noopener noreferrer" title="Sipariş Barkodu Yazdır">
                        <OrderIcon name="barcode" /><span>{order.shipping_provider==='aras'?'Aras Parça Barkodu':'Paket Etiketi'}</span>
                      </Link>
                    </div>
                  </td>
                  <td>
                    <div className={styles.actions}>
                      <Link
                        href={`/siparisler/${order.id}`}
                        title="Sipariş detayı ve ödeme hareketleri"
                      >
                        <OrderIcon name="eye" /><span>Detay</span>
                      </Link>
                      {canEdit &&
                        editableAdminChannels.includes(order.sales_channel ?? "") &&
                        !["CANCELLED", "REFUNDED", "CARRIER_RETURN"].includes(queueStatus(order)) && (
                          <Link
                            className={styles.financeLink}
                            href={`/siparisler/${order.id}/duzenle`}
                          >
                            <OrderIcon name="edit" /><span>Düzenle</span>
                          </Link>
                        )}
                      {canEdit && order.can_cancel && (
                          <button
                            type="button"
                            className={styles.cancelAction}
                            disabled={actionsDisabled}
                            onClick={() => void cancelOrder(order)}
                          >
                            {pendingAction === order.id
                              ? "İptal ediliyor…"
                              : <><OrderIcon name="trash" /><span>İptal</span></>}
                          </button>
                        )}
                      {isDirector&&(order.status==='CANCELLED'?<Link className={styles.deleteLink} href={`/siparisler/sil?siparis=${encodeURIComponent(order.id)}`}><OrderIcon name="trash"/><span>Sipariş Sil</span></Link>:<button type="button" className={styles.deleteLink} disabled title="Silmek İçin Önce Siparişi İptal Edin"><OrderIcon name="trash"/><span>Sipariş Sil</span></button>)}
                      {canViewTransfers && needsTransferMatching(order) && (
                        <Link
                          className={styles.approveLink}
                          href={`/siparisler/havaleler?order=${encodeURIComponent(order.order_number)}`}
                        >
                          <OrderIcon name="check" /><span>Havale eşleştir</span>
                        </Link>
                      )}
                      {canPrepare && ["prepare","pack"].includes(nextPreparationAction(order) ?? "") && <button type="button" style={stageActionStyle} className={styles.approveLink} disabled={actionsDisabled} onClick={() => void prepareOrder(order, order.preparation_status === 'COMPLETED' ? 'pack' : 'prepare')}><OrderIcon name="check" /><span>{pendingAction === order.id ? 'İşleniyor…' : order.preparation_status === 'COMPLETED' ? 'Paketle / Barkod Oluştur' : 'Hazırla'}</span></button>}
                      {canShip && nextPreparationAction(order) === 'ship' && (
                        <button type="button" style={stageActionStyle} className={styles.approveLink} disabled={actionsDisabled} onClick={() => void prepareOrder(order, 'ship')}>
                          <OrderIcon name="check" /><span>Kargo Kaydını Hazırla</span>
                        </button>
                      )}
                      {queueStatus(order) === "SHIPPED" && (
                        <Link style={stageActionStyle} className={styles.approveLink} href={`/siparisler/${order.id}`}>
                          <OrderIcon name="check" /><span>Kargo Takip</span>
                        </Link>
                      )}
                      {canVerify && order.shipping_provider === 'aras' && order.shipment_status && <button type="button" className={styles.approveLink} disabled={actionsDisabled} onClick={() => void prepareOrder(order, 'verify')}>{pendingAction === order.id ? 'Aras Sorgulanıyor…' : 'Yalnız Aras Kaydını Sorgula'}</button>}
                      {queueStatus(order) === "DELIVERED" && <Link style={stageActionStyle} className={styles.approveLink} href={`/siparisler/${order.id}`}><OrderIcon name="check" /><span>Teslim Edildi</span></Link>}
                      {queueStatus(order) === "REFUNDED" && <Link style={stageActionStyle} className={styles.approveLink} href={`/siparisler/${order.id}`}><OrderIcon name="eye" /><span>İade Detayı</span></Link>}
                      {order.status === "CANCELLED" && <Link style={stageActionStyle} className={styles.approveLink} href={`/siparisler/${order.id}`}><OrderIcon name="eye" /><span>İptal Detayı</span></Link>}
                    </div>
                  </td>
                  <td>
                    {canEdit ? <textarea
                      aria-label={`${order.order_number} açıklaması`}
                      value={orderNotes[order.id] ?? ""}
                      maxLength={1000}
                      placeholder="Açıklama ekle"
                      onChange={(event) => { const value = event.target.value; noteRevisions.current.set(order.id, (noteRevisions.current.get(order.id) ?? 0) + 1); dirtyNotes.current.add(order.id); setOrderNotes((current) => ({ ...current, [order.id]: value })); }}
                      onBlur={() => void saveOrderNote(order)}
                      disabled={savingNotes.has(order.id)}
                      style={{ minWidth: 160, minHeight: 42, resize: "vertical" }}
                    /> : <small>{orderNotes[order.id] || "—"}</small>}
                    {savingNotes.has(order.id) && <small>Kaydediliyor…</small>}
                    {canEdit&&dirtyNotes.current.has(order.id)&&<small>Kayıtlı açıklama: {order.admin_note??'—'}</small>}
                    {canEdit && dirtyNotes.current.has(order.id) && !savingNotes.has(order.id) && <button type="button" className={styles.approveLink} disabled={actionsDisabled} onClick={() => void saveOrderNote(order)}>Açıklamayı Kaydet</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {visible.length === 0 && (
            <div className={styles.empty}>
              {!validDates ? 'Başlangıç tarihi bitiş tarihinden sonra olamaz.' : listFailed ? 'Sipariş listesi yüklenemedi.' : listLoading || loadedUrl !== listUrl ? 'Siparişler yükleniyor…' : 'Bu filtrelerde sipariş bulunamadı.'}
            </div>
          )}
        </div>
        <p className={styles.count}>
          {visible.length} Sipariş Gösteriliyor. Finans onayı gereken
          siparişler doğrudan ödeme onayı akışına yönlendirilir.
        </p>
        {hasOlder && loadedUrl === listUrl && <button type="button" className={styles.approveLink} disabled={listLoading || loadingOlder || pendingAction !== null} onClick={()=>void loadOlder()}>{loadingOlder ? "Yükleniyor…" : "Daha Eski Siparişleri Yükle"}</button>}
      </section>
    </main>
  );
}


export default function Orders() {
  return (
    <Suspense fallback={<main><AdminNav /></main>}>
      <OrdersContent />
    </Suspense>
  );
}
