"use client";

import { PanelSymbol } from "../../components/panel-symbol";
import Link from "next/link";
import { useParams } from "next/navigation";
import { FormEvent, useEffect, useRef, useState } from "react";
import { DealerLevelBadge } from "../../components/dealer-level-badge";
import { AdminNav } from "../../components/admin-nav";
import {TransferProof} from '../../components/transfer-proof';
import {OnlinePayment} from '../../components/online-payment';
import { api } from "../../lib/api";
import { financeDateTime } from "../../lib/finance-report";
import { createActionLock } from "../../lib/async-controls";
import { useOrderPermissions } from '../../lib/use-order-permissions';
import { needsTransferMatching, nextPreparationAction, orderQueueStatus } from "../../lib/order-queue";
import { OrderNote } from "./order-note";
import styles from "../orders.module.css";

const preparationAction = (order:Detail) => nextPreparationAction({
  status:order.status, sales_status:order.sales_status, fulfillment_hold:order.fulfillment_hold,
  shipment_status:order.fulfillment?.shipment_status ?? order.shipments[0]?.status,
  tracking_direction_code:order.fulfillment?.tracking_direction_code,
  preparation_status:order.fulfillment?.picking_status, packed_at:order.fulfillment?.packed_at,
  package_barcode:order.fulfillment?.package_barcode,
  payment_method:order.payments[0]?.provider ?? null, payment_status:order.payments[0]?.status ?? null,
});

type Detail = {
  id: string;
  customer_id?: string | null;
  dealer_id?: string | null; dealer_name?: string | null; dealer_level_name?: string | null;
  order_number: string;
  admin_note?:string|null;
  sales_channel: string;
  status: string;
  sales_status?: string;
  fulfillment_hold?: boolean;
  can_cancel?: boolean;
  price_editable?: boolean;
  delivery_editable?: boolean;
  archived_at?: string | null;
  discount_amount?: string;
  archive_reason?: string | null;
  total_amount: string; cod_service_fee?:string;
  currency: string;
  customer_email: string | null;
  contact_name: string | null;
  address: {
    recipient_name: string;
    phone: string;
    city: string;
    district: string;
    address_line: string;
    postal_code: string | null;
  } | null;
  items: {
    id: string;
    product_name: string;
    sku: string;
    quantity: number;
    net_quantity?: number;
    packed_quantity?: number | null;
    unit_amount: string;
    currency: string;
  }[];
  payments: {
    id: string;
    provider: string;
    status: string;
    amount: string;
    currency: string;
    created_at: string;
    verified_at: string | null;
  }[];
  supportTickets: {
    id: string;
    ticket_number: string;
    subject: string;
    status: string;
    priority: string;
    created_at: string;
  }[];
  shipments: {
    id: string;
    status: string;
    tracking_number: string | null;
    provider: string;
    created_at: string;
    provider_reference?: string | null;
    failure_reason?: string | null;
    package_barcode: string | null;
    last_event_description: string | null;
    last_event_at: string | null;
  }[];
  fulfillment: {
    picking_id: string;
    picking_status: string;
    picking_started_at: string;
    picking_completed_at: string | null;
    packed_at: string | null;
    package_barcode: string | null;
    shipment_status: string | null;
    tracking_direction_code: string | null;
    tracking_number: string | null;
  } | null;
  returns: {
    id: string;
    status: string;
    reason: string;
    requested_at: string;
    completed_at: string | null;
  }[];
  activity: {
    action: string;
    created_at: string;
    actor_email: string | null;
  }[];
};
const paymentStatus: Record<string, string> = {
  SUCCEEDED: "Ödendi",
  PENDING: "Ödeme bekliyor",
  FAILED: "Başarısız",
  REFUNDED: "İade edildi",
};
const paymentMethod: Record<string, string> = {
  bank_transfer: "Havale / EFT",
  cash_on_delivery_card: "Kapıda ödeme — kart",
  cash_on_delivery_cash: "Kapıda ödeme — nakit",
  cash_on_delivery: "Kapıda ödeme",
  cash: "Elden nakit",
  trextea_site: "Trextea.tr Site Sipariş",
  dealer_commission: "Bayi prim bakiyesi",
  paytr: "PayTR",
};
const orderStatus: Record<string, string> = {
  PAID: "Onaylandı",
  PENDING_PAYMENT: "Ödeme bekliyor",
  PROCESSING: "Hazırlanıyor",
  REGISTERED: "Kargo kaydı hazır",
  SHIPPED: "Kargoda",
  DELIVERED: "Teslim edildi",
  CARRIER_RETURN: "Aras iade bildirdi",
  CANCELLED: "İptal edildi",
  REFUNDED: "İade edildi",
};
const returnStatus: Record<string,string> = {
  REQUESTED:'Talep alındı', APPROVED:'Onaylandı', RECEIVED:'Depoya ulaştı',
  INSPECTED:'İncelendi', REFUNDED:'Ücret iade edildi', REJECTED:'Reddedildi', CANCELLED:'İptal edildi',
};
const supportStatus: Record<string,string> = {
  OPEN:'Açık', IN_PROGRESS:'İşlemde', WAITING_CUSTOMER:'Müşteri bekleniyor', RESOLVED:'Çözüldü', CLOSED:'Kapandı',
};
const supportPriority: Record<string,string> = {LOW:'Düşük', NORMAL:'Normal', HIGH:'Yüksek', URGENT:'Acil'};
const activityLabel: Record<string,string> = {
  'order.admin.created':'Sipariş oluşturuldu', 'order.dealer.created':'Bayi siparişi oluşturuldu',
  'order.admin.updated':'Sipariş bilgileri düzenlendi', 'order.admin.prices.updated':'Sipariş fiyatları değiştirildi',
  'order.admin_note.updated':'Sipariş notu güncellendi', 'order.cancelled':'Sipariş iptal edildi',
  'warehouse.order.prepared':'Ürünler hazırlandı', 'warehouse.pick.started':'Hazırlama başlatıldı',
  'warehouse.pick.completed':'Hazırlama tamamlandı', 'warehouse.package.completed':'Paketleme tamamlandı',
  'warehouse.pick_item.updated':'Hazırlanan ürün güncellendi', 'warehouse.pick_item.scanned':'Ürün barkodu okutuldu',
  'invoice.parasut.draft_created':'Fatura taslağı oluşturuldu', 'invoice.parasut.issued':'Fatura düzenlendi',
  'order.list.deleted':'Sipariş silinenlere taşındı', 'order.list.restored':'Sipariş geri alındı',
  'return.requested':'İade talebi alındı', 'return.approved':'İade onaylandı', 'return.rejected':'İade reddedildi',
  'return.received':'İade depoya ulaştı', 'return.inspected':'İade incelendi', 'return.refunded':'İade ücreti ödendi',
};
const money = (v: string, c: string) =>
  Number(v).toLocaleString("tr-TR", { style: "currency", currency: c });
const escapeLabelHtml = (value: string) =>
  value.replace(/[&<>\"']/g, (character) => {
    const replacements: Record<string, string> = {
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
    };
    return replacements[character] ?? character;
  });
const code39: Record<string, string> = {
  "0": "nnnwwnwnn", "1": "wnnwnnnnw", "2": "nnwwnnnnw", "3": "wnwwnnnnn",
  "4": "nnnwwnnnw", "5": "wnnwwnnnn", "6": "nnwwwnnnn", "7": "nnnwnnwnw",
  "8": "wnnwnnwnn", "9": "nnwwnnwnn", A: "wnnnnwnnw", B: "nnwnnwnnw",
  C: "wnwnnwnnn", D: "nnnnwwnnw", E: "wnnnwwnnn", F: "nnwnwwnnn",
  G: "nnnnnwwnw", H: "wnnnnwwnn", I: "nnwnnwwnn", J: "nnnnwwwnn",
  K: "wnnnnnnww", L: "nnwnnnnww", M: "wnwnnnnwn", N: "nnnnwnnww",
  O: "wnnnwnnwn", P: "nnwnwnnwn", Q: "nnnnnnwww", R: "wnnnnnwwn",
  S: "nnwnnnwwn", T: "nnnnwnwwn", U: "wwnnnnnnw", V: "nwwnnnnnw",
  W: "wwwnnnnnn", X: "nwnnwnnnw", Y: "wwnnwnnnn", Z: "nwwnwnnnn",
  "-": "nwnnnnwnw", ".": "wwnnnnwnn", " ": "nwwnnnwnn", "*": "nwnnwnwnn",
  "$": "nwnwnwnnn", "/": "nwnwnnnwn", "+": "nwnnnwnwn", "%": "nnnwnwnwn",
};
type Invoice = {
  id: string;
  customer_type: "INDIVIDUAL" | "CORPORATE";
  provider_status: string;
  invoice_number: string | null;
  pdf_url: string | null;
};
export default function OrderDetail() {
  const {permissions,role,loading:permissionsLoading,error:permissionsError,refresh:refreshPermissions}=useOrderPermissions();
  const permissionsReady=!permissionsLoading;
  const { edit: canEdit, prepare: canPrepare, ship: canShip, verify: canVerify,
    updateShipment: canUpdateShipment, viewCustomer: canViewCustomer, viewDealer: canViewDealer, transfers: canViewTransfers } = permissions;
  const [automaticTracking, setAutomaticTracking] = useState<boolean | null>(null);
  useEffect(() => {
    if (!permissions.viewShipping) return;
    let active = true;
    void api<{ tracking?: { enabled: boolean; configured: boolean } }>('/admin/orders/shipping/status')
      .then(value => { if (active && value.tracking) setAutomaticTracking(Boolean(value.tracking.enabled && value.tracking.configured)); })
      .catch(() => { if (active) setAutomaticTracking(null); });
    return () => { active = false; };
  }, [permissions.viewShipping]);
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<Detail | null>(null);
  const displayStatus = data ? orderQueueStatus({status:data.status,sales_status:data.sales_status, shipment_status:data.fulfillment?.shipment_status ?? data.shipments[0]?.status,tracking_direction_code:data.fulfillment?.tracking_direction_code}) : '';
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const autoPrinted = useRef<string|null>(null);
  const [verifyingPrint,setVerifyingPrint] = useState(false);
  const [error, setError] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [invoiceType, setInvoiceType] = useState<"INDIVIDUAL" | "CORPORATE">("INDIVIDUAL");
  const [invoiceSaving, setInvoiceSaving] = useState(false);
  const [operationBusy, setOperationBusy] = useState(false);
  const actionLock = useRef(createActionLock());
  const readVersion = useRef(0);
  const readInFlight = useRef(false);
  const alive = useRef(true);
  const orderRef = useRef(id);
  const dataRef = useRef(data);
  orderRef.current = id;
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('print') !== 'barcode' || !data || data.id !== id || !permissionsReady || autoPrinted.current === id) return;
    autoPrinted.current = id;
    if (data.archived_at) {
      setError('Arşivlenen siparişin etiketi yazdırılamaz.');
      return;
    }
    const hasAras = data.shipments.some(shipment=>shipment.provider==='aras');
    if (params.get('label') === 'aras' && !hasAras) {
      setError('Bu siparişte Aras gönderi kaydı bulunamadı. Parça barkodu yazdırılmadı.');
      return;
    }
    if (!hasAras) {
      const barcode = data.fulfillment?.package_barcode;
      if (barcode) printPackageBarcode(barcode);
      else setError('Bu siparişin paket barkodu henüz oluşturulmamış.');
      return;
    }
    if (!canVerify) {
      setError('Aras barkodu doğrulamak için kargo yetkisi gerekli.');
      return;
    }
    const active = () => alive.current && orderRef.current===id && new URLSearchParams(window.location.search).get('print')==='barcode';
    setVerifyingPrint(true);
    void api<{found:boolean;packageBarcode:string;orderNumber:string}>(`/admin/orders/${id}/shipment/verify`,{method:'POST'})
      .then(result=>{
        if (!active()) return;
        if (result.orderNumber!==data.order_number || !result.found || !result.packageBarcode) {
          setError('Aras kaydı ve parça barkodu bu sipariş için doğrulanamadı. Etiket yazdırılmadı.');
          return;
        }
        printPackageBarcode(result.packageBarcode,true);
      }).catch(error=>{
        if (active()) setError(error instanceof Error ? error.message : 'Aras kaydı doğrulanamadı.');
      }).finally(()=>{ if (active()) setVerifyingPrint(false); });
  },[data,id,permissionsReady,canVerify]);

  dataRef.current = data;
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');
  const [lastReadAt, setLastReadAt] = useState<string | null>(null);
  const flowBusy = operationBusy || refreshing || Boolean(refreshError);
  const [operationMessage, setOperationMessage] = useState("");
  const [arasCheck,setArasCheck]=useState<{orderNumber:string;integrationCode:string;packageBarcode:string;found:boolean;checkedAt:string}|null>(null);
  async function verifyArasOnly() {
    if(!actionLock.current.acquire())return;
    setOperationBusy(true);setError('');setArasCheck(null);
    try {setArasCheck(await api(`/admin/orders/${id}/shipment/verify`,{method:'POST'}));}
    catch(e){setError(e instanceof Error?e.message:'Aras Kaydı Kontrol Edilemedi');}
    finally{actionLock.current.release();setOperationBusy(false);}
  }
  async function refreshOrder() {
    const version = ++readVersion.current;
    try {
      const value = await api<Detail>(`/admin/orders/${id}`);
      if (!alive.current || version !== readVersion.current || orderRef.current !== id) return;
      setData(value); setRefreshError(''); setLastReadAt(new Date().toISOString());
    } catch {
      if (!alive.current || version !== readVersion.current || orderRef.current !== id) return;
      // The mutation has already returned successfully. Hide stale actions;
      // retrying this screen must only read the updated order, never resend it.
      setData(null);
      throw new Error('İşlem kaydedildi ancak güncel sipariş bilgileri yüklenemedi. Tekrar Dene düğmesi yalnız bilgileri yeniler; işlemi yeniden göndermez.');
    } finally {
      if (version === readVersion.current) { readInFlight.current = false; setRefreshing(false); }
    }
  }
  async function refreshDetails() {
    if (readInFlight.current || actionLock.current.isLocked() || !dataRef.current || dataRef.current.archived_at) return;
    const version = ++readVersion.current;
    readInFlight.current = true; setRefreshing(true);
    try {
      const value = await api<Detail>(`/admin/orders/${id}`);
      if (!alive.current || version !== readVersion.current || orderRef.current !== id || actionLock.current.isLocked()) return;
      setData(value); setRefreshError(''); setLastReadAt(new Date().toISOString());
    } catch {
      if (alive.current && version === readVersion.current && orderRef.current === id && !actionLock.current.isLocked()) {
        setRefreshError('Güncel sipariş bilgileri alınamadı. Son görülen bilgiler korunuyor; işleme devam etmek için bilgileri yenileyin.');
      }
    } finally {
      if (alive.current && version === readVersion.current) { readInFlight.current = false; setRefreshing(false); }
    }
  }
  async function syncOrderTracking() {
    if (!['SUPER_ADMIN','ADMIN'].includes(role) || !canUpdateShipment || !data || data.archived_at || !['PROCESSING','SHIPPED'].includes(data.status) || !data.shipments.some(shipment=>shipment.provider==='aras') || !actionLock.current.acquire()) return;
    setOperationBusy(true); setError('');
    try {
      const result = await api<{configured?:boolean;busy?:boolean;checked:number;updated:number;failed:number}>(`/admin/orders/${id}/shipment/sync`, {method:'POST'});
      setOperationMessage(result.busy ? 'Aras takip kontrolü sürüyor. Tamamlanan sonuçlar ekranda otomatik yenilenir.' : result.configured === false ? 'Aras takip sorgulama ayarları eksik. Kargo ayarlarını kontrol edin.' : `${result.checked} gönderi sorgulandı; ${result.updated} takip kaydı güncellendi; ${result.failed} sorgu tamamlanamadı. Yeni gönderi oluşturulmadı.`);
      await refreshOrder();
    } catch (e) { setError(e instanceof Error ? e.message : 'Kargo takibi güncellenemedi.'); }
    finally { actionLock.current.release(); setOperationBusy(false); }
  }
  async function startPreparation() {
    if (!actionLock.current.acquire()) return;
    setOperationBusy(true);
    setError("");
    try {
      if (data?.fulfillment?.picking_status === 'COMPLETED') {
        await api(`/admin/warehouse/picks/${data.fulfillment.picking_id}/pack`, { method: 'POST' });
        setOperationMessage('Paket Hazırlandı Ve Barkod Oluşturuldu.');
      } else {
        await api(`/admin/warehouse/orders/${id}/prepare`, { method: 'POST' });
        setOperationMessage('Sipariş Ürünleri Hazırlandı.');
      }
      await refreshOrder();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Hazırlama başlatılamadı");
    } finally {
      actionLock.current.release();
      setOperationBusy(false);
    }
  }
  async function createShipment() {
    if (!actionLock.current.acquire()) return;
    setOperationBusy(true);
    setError("");
    try {
      setArasCheck(null);
      const shipment = await api<{ trackingNumber?: string; replayed?:boolean }>(
        `/admin/orders/${id}/shipment`,
        { method: "POST" },
      );
      setOperationMessage(
        shipment.trackingNumber
          ? `Kargo Kaydı Oluşturuldu. Takip Kodu: ${shipment.trackingNumber}`
          : shipment.replayed ? "Mevcut Aras Kaydı Doğrulandı. Yeni Gönderim Yapılmadı." : "Kargo Kaydı Oluşturuldu. Fiziksel Şube Kabulü Henüz Doğrulanmadı.",
      );
      await refreshOrder();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Kargo gönderisi oluşturulamadı");
    } finally {
      actionLock.current.release();
      setOperationBusy(false);
    }
  }
  async function moveShipment(
    shipmentStatus: "IN_TRANSIT" | "DELIVERED",
    orderStatus: "SHIPPED" | "DELIVERED",
  ) {
    if (!actionLock.current.acquire()) return;
    setOperationBusy(true);
    setError("");
    try {
      await api(`/admin/orders/${id}/shipment/status`, {
        method: "POST",
        body: JSON.stringify({ status: shipmentStatus }),
      });
      setOperationMessage(
        orderStatus === "SHIPPED"
          ? "Gönderi kargoya verildi olarak işaretlendi."
          : "Gönderi teslim edildi olarak işaretlendi.",
      );
      await refreshOrder();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sevkiyat durumu güncellenemedi");
    } finally {
      actionLock.current.release();
      setOperationBusy(false);
    }
  }
  function printPackageBarcode(packageBarcode: string, arasPiece = false) {
    const value = packageBarcode;
    const encoded = `*${value}*`;
    if (!value || value.includes("*") || [...encoded].some((character) => !code39[character])) {
      setError("Barkod Desteklenmeyen Karakter İçeriyor. Barkod Kaydını Kontrol Edin.");
      return;
    }
    let cursor = 20;
    const bars: string[] = [];
    for (const character of encoded) {
      [...code39[character]].forEach((width, index) => {
        const unit = width === "w" ? 5 : 2;
        if (index % 2 === 0) bars.push(`<rect x="${cursor}" y="12" width="${unit}" height="92" fill="#111" />`);
        cursor += unit;
      });
      cursor += 2;
    }
    const label = new URLSearchParams(window.location.search).get('print') === 'barcode' ? window : window.open("", "_blank", "popup=yes,width=720,height=440");
    if (!label) {
      setError("Yazdırma penceresi engellendi. Tarayıcıdan açılır pencereye izin verin.");
      return;
    }
    const orderNumber = escapeLabelHtml(data?.order_number ?? "");
    const recipient = escapeLabelHtml(data?.address?.recipient_name ?? data?.contact_name ?? "Alıcı bilgisi yok");
    const items = (data?.items ?? []).map(item => ({ ...item, quantity: item.packed_quantity ?? item.quantity })).filter(item => item.quantity > 0);
    const printedItems = arasPiece ? items.slice(0,4) : items;
    const hiddenItems = items.length - printedItems.length;
    const products = printedItems.length
      ? printedItems.map(item => `<li><span>${escapeLabelHtml(item.product_name)}</span> <b>× ${item.quantity}</b></li>`).join("")
      : "<li>Ürün bilgisi bulunamadı</li>";
    label.document.write(`<!doctype html><html lang="tr"><head>
      <meta charset="utf-8">
      <title>${arasPiece ? "Aras parça barkodu" : "Paket barkodu"} ${value}</title>
      <style>
        @page { size: ${arasPiece ? "100mm 100mm" : "100mm 80mm"}; margin: ${arasPiece ? "3mm" : "4mm"} }
        body { font-family: Arial,sans-serif; margin: 0; color: #111 }
        .label { border: 1px solid #111; padding: 4mm; width: 92mm; box-sizing: border-box }
        .piece .label { width: 94mm; padding: 2mm; break-inside: avoid }
        h1 { font-size: 15px; margin: 0 0 2mm }
        .meta { display: flex; justify-content: space-between; gap: 5mm; font-size: 11px; margin: 0 0 2mm }
        .products { border-block: 1px solid #222; margin: 2mm 0; padding: 2mm 0 }
        .products strong { font-size: 11px }
        .products ul { padding: 0 0 0 4mm; margin: 1mm 0; font-size: 10px; columns: 2 }
        .products li { margin: 0 0 1mm }
        .piece .meta > span, .piece .products li { overflow-wrap: anywhere }
        .piece .products li { break-inside: avoid; display: flex; gap: 1mm }
        .piece .products li span { min-width: 0; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden }
        .piece .products li b { flex: none }
        .more { margin: 1mm 0 0; font-size: 10px }
        .print-actions { display: flex; justify-content: center; padding: 16px }
        .print-actions button { padding: 12px 24px; font-size: 16px; cursor: pointer }
        @media print { .print-actions { display: none } }
        .code { font-size: 15px; letter-spacing: 1px; font-weight: bold; text-align: center; margin-top: 0 }
        .piece .code { font-size: 12px; letter-spacing: .35px; overflow-wrap: anywhere }
      </style></head>
      <body class="${arasPiece ? 'piece' : ''}"><section class="label">
        <h1>${arasPiece ? "ARAS PARÇA BARKODU" : "TREX TEA PAKET BARKODU"}</h1>
        <div class="meta"><span>Sipariş: <b>${orderNumber}</b></span><span>Alıcı: <b>${recipient}</b></span></div>
        <section class="products"><strong>Paket içeriği</strong><ul>${products}</ul>${hiddenItems ? `<p class="more">+ ${hiddenItems} ürün satırı</p>` : ""}</section>
        <svg preserveAspectRatio="none" viewBox="0 0 ${cursor + 20} 116" width="100%" height="31mm" role="img" aria-label="${value}">${bars.join("")}</svg>
        <div class="code">${value}</div>
      </section><div class="print-actions"><button type="button" onclick="window.print()">Barkodu Yazdır</button></div>
      <script>window.onload=()=>window.print()</script></body></html>`);
    label.document.close();
  }
  async function cancelOrder() {
    if (
      actionLock.current.isLocked() ||
      !window.confirm(
        `Sipariş ${data?.order_number} iptal edilip ayrılan stok serbest bırakılsın mı?`,
      )
    )
      return;
    if (!actionLock.current.acquire()) return;
    setCancelling(true);
    setOperationBusy(true);
    setError("");
    try {
      await api(`/admin/orders/${id}/cancel`, { method: "POST" });
      await refreshOrder();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sipariş iptal edilemedi");
    } finally {
      actionLock.current.release();
      setOperationBusy(false);
      setCancelling(false);
    }
  }
  async function saveInvoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invoiceSaving) return;
    const form = new FormData(event.currentTarget);
    setInvoiceSaving(true); setError("");
    try {
      const value = await api<Invoice>(`/admin/orders/${id}/invoice`, {
        method: "POST", body: JSON.stringify({
          customerType: invoiceType,
          recipientName: form.get("recipientName"),
          identityNumber: form.get("identityNumber") || undefined,
          companyName: form.get("companyName") || undefined,
          taxNumber: form.get("taxNumber") || undefined,
          taxOffice: form.get("taxOffice") || undefined,
          billingAddress: form.get("billingAddress"),
        }),
      });
      void value;
      setInvoice(await api<Invoice>(`/admin/orders/${id}/invoice`));
    } catch (e) { setError(e instanceof Error ? e.message : "Fatura taslağı kaydedilemedi"); }
    finally { setInvoiceSaving(false); }
  }
  async function issueInvoice() {
    if (invoiceSaving || !confirm("Faturayı Paraşüt’e göndermek istiyor musunuz?")) return;
    setInvoiceSaving(true); setError("");
    try { setInvoice(await api<Invoice>(`/admin/orders/${id}/invoice/issue`, { method: "POST" })); }
    catch (e) {
      setError(e instanceof Error ? e.message : "Fatura Paraşüt’e gönderilemedi");
      const latest = await api<Invoice | null>(`/admin/orders/${id}/invoice`).catch(() => null);
      if (latest) setInvoice(latest);
    }
    finally { setInvoiceSaving(false); }
  }
  useEffect(() => {
    let active = true;
    alive.current = true;
    const version = ++readVersion.current;
    readInFlight.current = false;
    setRefreshing(false); setRefreshError(''); setLastReadAt(null);
    setData(null);
    setLoading(true);
    setInvoice(null);
    setArasCheck(null);
    setOperationMessage('');
    setError("");
    api<Detail>(`/admin/orders/${id}`)
      .then((value) => {
        if (active && version === readVersion.current) { setData(value); setLastReadAt(new Date().toISOString()); }
      })
      .catch((e) => {
        if (active)
          setError(e instanceof Error ? e.message : "Sipariş yüklenemedi");
      }).finally(() => { if (active) setLoading(false); });
    return () => {
      active = false;
      alive.current = false;
      readVersion.current++;
    };
  }, [id, loadAttempt]);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') void refreshDetails(); };
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [id]);
  useEffect(()=>{
    let active=true;setInvoice(null);
    if(role==='SUPER_ADMIN')void api<Invoice|null>(`/admin/orders/${id}/invoice`).then(value=>{if(active)setInvoice(value);}).catch(()=>{if(active)setInvoice(null);});
    return()=>{active=false;};
  },[id,role,loadAttempt]);
  return (
    <main>
      <AdminNav />
      <section className={styles.page}>
        <Link href="/siparisler">← Siparişler</Link>
        <h1><PanelSymbol name="bag"/>Sipariş detayı {data?.order_number}</h1>
        {permissionsError&&<div className={styles.notice} role="alert"><p>{permissionsError}</p><button type="button" onClick={()=>void refreshPermissions()}>İşlem Yetkilerini Yenile</button></div>}
        {error && data && <p className={styles.notice} role="alert">{error}</p>}
        {!data && <section className={styles.detailCard} aria-busy={loading}>
          <h2>{loading ? "Sipariş Yükleniyor" : "Sipariş Açılamadı"}</h2>
          {loading ? <p role="status">Sipariş, müşteri ve paket bilgileri getiriliyor…</p> : <>
            <p className={styles.notice} role="alert">{error || "Sipariş bilgilerine ulaşılamadı."}</p>
            <p>Bilgileri yeniden yükleyebilir veya sipariş listesine dönebilirsiniz.</p>
            <div className={styles.cardActions}>
              <button type="button" onClick={() => { setLoading(true); setError(''); setLoadAttempt(value => value + 1); }}>Tekrar Dene</button>
              <Link className={styles.secondaryAction} href="/siparisler">Sipariş Listesine Dön</Link>
            </div>
          </>}
        </section>}
        {verifyingPrint && <p role="status">Aras parça barkodu doğrulanıyor…</p>}
        {data && (
          <>
            {data.archived_at && <section className={styles.detailCard}>
              <h2>Arşivlenen Sipariş</h2>
              <p>Arşiv tarihi {financeDateTime(data.archived_at)}</p>
              {data.archive_reason && <p>{data.archive_reason}</p>}
              {role === 'SUPER_ADMIN' && <Link className={styles.secondaryAction} href="/siparisler/sil">Silinen siparişlere git</Link>}
            </section>}
            <div className={styles.detailLayout}>
            {!data.archived_at && <section className={`${styles.detailCard} ${styles.detailWide}`}>
              <div className={styles.cardHeader}><h2>Sipariş Akışı</h2><span>Hazırla → Paketle → Aras Kaydı ve Parça Barkodu → Kargo Takibi</span></div>
              <div className={styles.cardActions}>
                <button type="button" className={styles.secondaryAction} disabled={operationBusy || refreshing} onClick={()=>void refreshDetails()}>{refreshing ? 'Bilgiler Yenileniyor…' : 'Sipariş Bilgilerini Yenile'}</button>
                <span>{lastReadAt ? `Son yenileme: ${financeDateTime(lastReadAt)} · Açık ekranda 30 saniyede bir yenilenir.` : 'Güncel bilgiler bekleniyor.'}</span>
              </div>
              {refreshError && <p className={styles.notice} role="alert">{refreshError}</p>}
              {data.fulfillment_hold && <p className={styles.notice} role="status">Bu siparişte onaylı bir iade süreci var. Hazırlama, paketleme ve yeni kargo kaydı işlemleri iade sonuçlanana kadar bekletiliyor. Mevcut kargonun takibi devam eder.</p>}
              {displayStatus === 'PENDING_PAYMENT' && <p className={styles.notice}>
                Hazırlamaya geçmek için ödeme onayı bekleniyor.{' '}
                {canViewTransfers && needsTransferMatching({status:displayStatus, payment_method:data.payments[0]?.provider, payment_status:data.payments[0]?.status}) &&
                  <Link href={`/siparisler/havaleler?order=${encodeURIComponent(data.order_number)}`}>{data.payments[0]?.provider==='trextea_site'?'Site siparişi ödeme eşleştirme ekranını aç':'Havale eşleştirme ekranını aç'}</Link>}
              </p>}
              {operationMessage && <p role="status">{operationMessage}</p>}
              <ol className={styles.flowGrid}>
                <li className={data.fulfillment?.picking_status === 'COMPLETED' ? styles.flowDone : styles.flowCard}>
                  <span className={styles.flowNumber}>1</span>
                  <strong>Hazırla</strong>
                  <p>{data.fulfillment?.picking_status === 'COMPLETED' ? 'Ürünler hazırlandı.' : data.fulfillment?.picking_status === 'CANCELLED' ? 'Önceki hazırlık kapatıldı.' : data.fulfillment ? 'Hazırlama devam ediyor.' : 'Siparişi depo hazırlamasına gönderin.'}</p>
                  {canPrepare && preparationAction(data) === 'prepare' && <button type="button" disabled={flowBusy} onClick={() => void startPreparation()}>{operationBusy ? 'Hazırlanıyor…' : data.fulfillment?.picking_status === 'CANCELLED' ? 'Kalan Ürünleri Hazırla' : 'Hazırla'}</button>}
                </li>
                <li id="barkod" className={data.fulfillment?.packed_at ? styles.flowDone : styles.flowCard}>
                  <span className={styles.flowNumber}>2</span>
                  <strong>Paketle Ve Barkod Oluştur</strong>
                  <p>{data.fulfillment?.package_barcode ? `Paket barkodu: ${data.fulfillment.package_barcode}` : data.fulfillment?.packed_at ? "Paket kaydında barkod eksik. Kargo kaydı açılmadan önce paket kaydını kontrol edin." : "Paket kapanınca barkod oluşur."}</p>
                  {canPrepare && preparationAction(data) === 'pack' && <button type="button" disabled={flowBusy} onClick={() => void startPreparation()}>{operationBusy ? "Paket Hazırlanıyor…" : "Paketle Ve Barkod Oluştur"}</button>}
                  {!data.fulfillment?.packed_at && data.fulfillment?.picking_status!=='COMPLETED' && <button type="button" disabled>Önce Ürünleri Hazırlayın</button>}
                  {data.fulfillment?.package_barcode && <details><summary>Paket İç Etiketi</summary><button type="button" className={styles.secondaryAction} onClick={() => printPackageBarcode(data.fulfillment!.package_barcode!)}>Paket İç Etiketini Yazdır</button></details>}
                </li>
                <li className={data.status === "SHIPPED" || data.status === "DELIVERED" ? styles.flowDone : styles.flowCard}>
                  <span className={styles.flowNumber}>3</span>
                  <strong>Aras Kaydı Ve Kargo Takibi</strong>
                  {['SUPER_ADMIN','ADMIN'].includes(role) && canUpdateShipment && ['PROCESSING','SHIPPED'].includes(data.status) && data.shipments.some(s=>s.provider==='aras') && <button type="button" className={styles.secondaryAction} disabled={flowBusy} onClick={()=>void syncOrderTracking()}>{operationBusy ? 'Kargo Takibi Sorgulanıyor…' : 'Kargo Takibini Güncelle'}</button>}
                  {automaticTracking&&data.shipments.some(s=>s.provider==='aras')&&<p>Gönderi Durumu Aras Kargo Üzerinden Otomatik Güncellenir.</p>}
                  <p>{data.fulfillment?.tracking_direction_code === '3' ? 'Aras Kargo gönderiyi iade olarak bildirdi.' : data.fulfillment?.shipment_status === 'FAILED' ? 'Kargo kaydında sorun var. Gönderi durumunu kontrol edin.' : data.fulfillment?.tracking_number ? `Takip Kodu: ${data.fulfillment.tracking_number}` : data.fulfillment?.shipment_status ? 'Kargo Kaydı Mevcut. Şube Kabulü Ve Takip Numarası Bekleniyor.' : "Paket Hazırlandıktan Sonra Kargo Kaydını Oluşturun."}</p>
                  {canVerify && data.shipments.some(s=>s.provider==='aras') && <><button type="button" className={styles.secondaryAction} disabled={flowBusy} onClick={()=>void verifyArasOnly()}>{operationBusy?'Aras Sorgulanıyor…':'Yalnız Aras Kaydını Sorgula'}</button><Link href={`/siparisler/${id}?print=barcode&label=aras`} className={styles.secondaryAction} target="_blank" rel="noopener noreferrer">Aras Parça Barkodunu Yazdır <small>10 × 10 cm</small></Link></>}
                  {canShip && preparationAction(data) === 'ship' && <button type="button" disabled={flowBusy} onClick={() => void createShipment()}>{operationBusy ? "Kargo Kaydı Açılıyor…" : "Kargo Kaydını Hazırla"}</button>}
                  {automaticTracking === false && canUpdateShipment && data.status === "PROCESSING" && data.fulfillment?.shipment_status === "CREATED" && <button type="button" disabled={flowBusy} onClick={() => void moveShipment("IN_TRANSIT", "SHIPPED")}>{operationBusy ? "Kaydediliyor…" : "Kargoya verildi olarak işaretle"}</button>}
                  {automaticTracking === false && canUpdateShipment && data.status === "SHIPPED" && data.fulfillment?.shipment_status === "IN_TRANSIT" && <button type="button" disabled={flowBusy} onClick={() => void moveShipment("DELIVERED", "DELIVERED")}>{operationBusy ? "Kaydediliyor…" : "Teslim edildi olarak işaretle"}</button>}
                </li>
              </ol>

              {arasCheck&&<div className={styles.tableWrap} role="status"><table><caption>Aras Servis Kontrolü — Yeni Gönderim Yapılmadı</caption><thead><tr><th>Sonuç</th><th>Entegrasyon Kodu</th><th>Paket Barkodu</th><th>Kontrol Zamanı</th></tr></thead><tbody><tr><td>{arasCheck.found?'Aras Servisinde Kayıt Ve Paket Barkodu Eşleşti. Portal Görünürlüğü Ve Şube Kabulü Ayrıca Doğrulanmalı.':'Aras Servisinde Kayıt Bulunamadı.'}</td><td>{arasCheck.integrationCode}</td><td>{arasCheck.packageBarcode}</td><td>{financeDateTime(arasCheck.checkedAt)}</td></tr></tbody></table></div>}
            </section>}
            <section className={`${styles.detailCard} ${styles.summaryCard}`}>
              <div className={styles.cardHeader}>
                <h2>Sipariş özeti</h2>
                <span className={`${styles.status} ${styles[`status_${displayStatus}`] ?? ""}`}>{orderStatus[displayStatus] ?? displayStatus}</span>
              </div>
              <div className={styles.summaryValues}>
                <div><small>Kapıda Ödeme Hizmet Bedeli</small><strong>{money(data.cod_service_fee??'0',data.currency)}</strong></div><div><small>Toplam tutar</small><strong>{money(data.total_amount, data.currency)}</strong></div>
                <div><small>Ödeme yöntemi</small><strong>{data.payments.map((payment) => paymentMethod[payment.provider] ?? payment.provider).join(", ") || "Belirtilmedi"}</strong></div>
              </div>
              <div className={styles.cardActions}>
                {canEdit && data.delivery_editable && <Link className={styles.financeLink} href={`/siparisler/${id}/duzenle`}>{data.sales_channel === "DEALER_PORTAL" ? "Teslimat bilgilerini düzelt" : "Siparişi düzenle"}</Link>}
                {canEdit && data.can_cancel && <button type="button" disabled={flowBusy || cancelling} onClick={() => void cancelOrder()}>{cancelling ? "İptal ediliyor…" : "Siparişi iptal et"}</button>}
                {canEdit && data.price_editable && ["PENDING_PAYMENT", "PROCESSING"].includes(displayStatus) && <Link className={styles.financeLink} href={`/siparisler/${id}/fiyatlar`}>Sipariş fiyatlarını değiştir</Link>}
              </div>
            </section>
            <OrderNote key={data.id} id={data.id} note={data.admin_note??null}
              editable={permissionsReady&&!permissionsError&&canEdit&&!data.archived_at}
              blocked={flowBusy||cancelling} onRefresh={()=>void refreshDetails()}
              onSaved={note=>setData(current=>current?.id===data.id?{...current,admin_note:note}:current)}/>
            <section className={styles.detailCard}>
              {data.dealer_id && <div className={styles.cardActions}><strong>Siparişin bayisi: {data.dealer_name || 'Bayi'}</strong><span>Sipariş seviyesi</span>{data.dealer_level_name ? <DealerLevelBadge name={data.dealer_level_name}/> : <small>Kaydedilmemiş</small>}{canViewDealer && <Link className={styles.secondaryAction} href={`/bayiler/${data.dealer_id}`}>Bayi Kartını Aç</Link>}</div>}
              <div id="musteri" className={styles.cardHeader}><h2>Müşteri Ve Teslimat</h2><span>Müşteri Kartı</span></div>
              {canViewCustomer && data.customer_id && <div className={styles.cardActions}><Link className={styles.secondaryAction} href={`/musteriler?customer=${encodeURIComponent(data.customer_id)}`}>Müşteri Kartı Ve Geçmiş Siparişleri Aç</Link></div>}
              <div className={styles.tableWrap}><table className="order-delivery-table"><thead><tr><th>Müşteri</th><th>E-Posta</th><th>Alıcı</th><th>Telefon</th><th>Teslimat Adresi</th></tr></thead><tbody><tr>
                <td data-label="Müşteri">{data.contact_name ?? data.address?.recipient_name ?? 'Belirtilmedi'}</td>
                <td data-label="E-posta">{data.customer_email ?? 'Belirtilmedi'}</td>
                <td data-label="Alıcı">{data.address?.recipient_name ?? 'Belirtilmedi'}</td>
                <td data-label="Telefon">{data.address?.phone ?? 'Belirtilmedi'}</td>
                <td data-label="Teslimat adresi">{data.address ? `${data.address.address_line}, ${data.address.district} / ${data.address.city} ${data.address.postal_code ?? ''}` : 'Teslimat Adresi Yok. Gönderim Yapmayın.'}</td>
              </tr></tbody></table></div>
            </section>
            <section className={`${styles.detailCard} ${styles.detailWide}`}>
            <div className={styles.cardHeader}><h2>Ürünler</h2><span>{data.items.length} ürün kalemi · Toplam {data.items.reduce((total,item) => total + item.quantity, 0)} adet</span></div>
            <div className={styles.tableWrap}>
              <table>
                <thead>
                  <tr>
                    <th>Ürün</th>
                    <th>SKU</th>
                    <th>Adet</th>
                    <th>Birim fiyat (sipariş anı)</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((item) => (
                    <tr key={item.id}>
                      <td>{item.product_name}</td>
                      <td>{item.sku}</td>
                      <td>{item.quantity}{item.net_quantity !== undefined && item.net_quantity < item.quantity && <small> · İade sonrası {item.net_quantity}</small>}</td>
                      <td className={styles.moneyCell}>{money(item.unit_amount, item.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </section>
            <section className={`${styles.detailCard} ${styles.detailWide}`}>
            {data.id===id&&canViewTransfers&&(role==='ADMIN'||role==='SUPER_ADMIN')&&data.payments[0]?.provider==='bank_transfer'&&
              <TransferProof orderId={id} canEdit={permissions.edit} refreshKey={data.status+data.total_amount}/>}
            <div className={styles.cardHeader}><h2>Ödeme hareketleri</h2><span>{data.payments.length} kayıt</span></div>
            <div className={styles.tableWrap}>
              <table>
                <thead>
                  <tr>
                    <th>Ödeme Yöntemi</th>
                    <th>Durum</th>
                    <th>Tutar</th>
                    <th>Oluşturuldu</th>
                    <th>Doğrulandı</th>
                  </tr>
                </thead>
                <tbody>
                  {data.payments.map((payment) => (
                    <tr key={payment.id}>
                      <td>{paymentMethod[payment.provider] ?? payment.provider}</td>
                      <td>{paymentStatus[payment.status] ?? payment.status}</td>
                      <td className={styles.moneyCell}>{money(payment.amount, payment.currency)}</td>
                      <td>
                        {financeDateTime(payment.created_at)}
                      </td>
                      <td>
                        {payment.verified_at
                          ? financeDateTime(payment.verified_at)
                          : "Henüz doğrulanmadı"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.status==='PENDING_PAYMENT'&&data.payments.some(p=>p.provider==='paytr')&&<OnlinePayment key={id} orderId={id} onRefresh={()=>void refreshOrder()}/>}
            {data.payments.length === 0 && <p className={styles.emptyNote}>Ödeme kaydı bulunamadı.</p>}
            </section>
            {role === "SUPER_ADMIN" && (
              <details id="fatura" className={`${styles.detailCard} ${styles.detailWide} ${styles.foldCard}`}>
                <summary>Fatura İşlemleri</summary>
                {Number(data.discount_amount ?? 0)>0 && invoice?.provider_status !== "ISSUED" && <p>Kupon indirimini içeren faturayı Paraşüt’te hazırlayın.</p>}
                {invoice ? (
                  <><p>
                    {invoice.customer_type === "CORPORATE" ? "Kurumsal" : "Bireysel"} fatura · {({
                      DRAFT: "Taslak hazır", PENDING_PROVIDER: "Paraşüt sonucu bekleniyor",
                      ISSUED: "Paraşüt’e gönderildi", FAILED: "Gönderim başarısız", CANCELLED: "İptal edildi",
                    } as Record<string,string>)[invoice.provider_status] ?? invoice.provider_status}
                    {invoice.invoice_number && ` · Fatura no: ${invoice.invoice_number}`}
                  </p>
                  {invoice.provider_status === "PENDING_PROVIDER" && <p>Tekrar göndermeden önce Paraşüt’te sipariş numarasıyla faturayı kontrol edin.</p>}
                  {!data.archived_at && !Number(data.discount_amount ?? 0) && data.currency === "TRY" && !["CANCELLED","REFUNDED"].includes(displayStatus) && ["DRAFT","FAILED"].includes(invoice.provider_status) &&
                    <button type="button" onClick={issueInvoice} disabled={invoiceSaving}>{invoiceSaving ? "Gönderiliyor…" : "Paraşüt’e gönder"}</button>}</>
                ) : !data.archived_at && !Number(data.discount_amount ?? 0) && !["CANCELLED","REFUNDED"].includes(displayStatus) ? (
                  <form onSubmit={saveInvoice}>
                    <label>Fatura türü
                      <select value={invoiceType} onChange={(event) => setInvoiceType(event.target.value as "INDIVIDUAL" | "CORPORATE")}>
                        <option value="INDIVIDUAL">Bireysel</option><option value="CORPORATE">Kurumsal</option>
                      </select>
                    </label>
                    {invoiceType === "INDIVIDUAL" ? <><label>Ad soyad<input name="recipientName" required defaultValue={data.contact_name ?? ""} /></label><label>TC kimlik no<input name="identityNumber" inputMode="numeric" pattern="[0-9]{11}" required /></label></> : <><label>Firma unvanı<input name="companyName" required /></label><label>Yetkili / alıcı<input name="recipientName" required defaultValue={data.contact_name ?? ""} /></label><label>Vergi no<input name="taxNumber" inputMode="numeric" pattern="[0-9]{10}" required /></label><label>Vergi dairesi<input name="taxOffice" /></label></>}
                    <label>Fatura adresi<input name="billingAddress" required defaultValue={data.address ? `${data.address.address_line}, ${data.address.district} / ${data.address.city}` : ""} /></label>
                    <button type="submit" disabled={invoiceSaving}>{invoiceSaving ? "Kaydediliyor…" : "Fatura taslağını kaydet"}</button>
                  </form>
                ) : <p>Bu siparişte kayıtlı fatura bulunmuyor.</p>}
                <div className={styles.cardActions}><Link className={styles.financeLink} href={`/siparisler/${id}/fatura`} target="_blank" rel="noopener noreferrer">Fatura PDF Belgesini Aç / Yazdır</Link></div>
              </details>
            )}

            <section className={`${styles.detailCard} ${styles.detailWide}`}>
            <div className={styles.cardHeader}><h2>Kargo ve paket</h2><span>{data.shipments.length} gönderi</span></div>
            {data.shipments.length ? (
              <div className={styles.tableWrap}>
                <table>
                  <thead>
                    <tr>
                      <th>Firma</th>
                      <th>Durum</th>
                      <th>Takip no</th>
                      <th>Entegrasyon kodu / MÖK</th>
                      <th>Paket barkodu</th>
                      <th>Son hareket</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.shipments.map((shipment) => (
                      <tr key={shipment.id}>
                        <td>{shipment.provider}</td>
                        <td>{{CREATED:'Kargo Kaydı Hazır',IN_TRANSIT:'Kargoda',DELIVERED:'Teslim Edildi',FAILED:'Kontrol Gerekiyor',CANCELLED:'İptal Edildi'}[shipment.status]??shipment.status}
                          {shipment.failure_reason && <p role="status">Son kayıt hatası: {shipment.failure_reason}</p>}
                        </td>
                        <td>{shipment.tracking_number ?? "Henüz yok"}</td>
                        <td>{shipment.provider==='aras' ? shipment.provider_reference?.trim() || 'Kaydedilmedi — Aras kaydı doğrulanmalı' : '—'}</td>
                        <td>
                          {shipment.package_barcode ?? "Henüz paketlenmedi"}
                        </td>
                        <td>
                          {shipment.last_event_description ?? "Hareket yok"}
                          {shipment.last_event_at
                            ? ` · ${financeDateTime(shipment.last_event_at)}`
                            : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className={styles.emptyNote}>Bu sipariş için henüz kargo kaydı yok.</p>
            )}
            </section>
            {data.returns.length > 0 && <section className={styles.detailCard}>
            <div className={styles.cardHeader}><h2>İade kayıtları</h2><span>{data.returns.length} kayıt</span></div>
            {data.returns.length ? (
              <div className={styles.tableWrap}>
                <table>
                  <thead>
                    <tr>
                      <th>Durum</th>
                      <th>Neden</th>
                      <th>Talep tarihi</th>
                      <th>Tamamlandı</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.returns.map((item) => (
                      <tr key={item.id}>
                        <td>{returnStatus[item.status] ?? item.status}</td>
                        <td>{item.reason}</td>
                        <td>
                          {financeDateTime(item.requested_at)}
                        </td>
                        <td>
                          {item.completed_at
                            ? financeDateTime(item.completed_at)
                            : "Devam ediyor"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className={styles.emptyNote}>Bu sipariş için iade kaydı yok.</p>
            )}
            </section>}
            <details className={styles.detailCard}>
            <summary>İşlem geçmişi</summary>
            {data.activity.length ? (
              <div className={styles.tableWrap}><table>
                <thead><tr><th>İşlem</th><th>İşlemi Yapan</th><th>Tarih</th></tr></thead>
                <tbody>{data.activity.map((item, index) => (
                  <tr key={`${item.action}-${item.created_at}-${index}`}>
                    <td>{activityLabel[item.action] ?? item.action}</td>
                    <td>{item.actor_email ?? "Sistem"}</td>
                    <td>{financeDateTime(item.created_at)}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            ) : (
              <p className={styles.emptyNote}>Ek işlem kaydı yok.</p>
            )}
            </details>
            <details className={`${styles.detailCard} ${styles.detailWide}`}>
            <summary>Bağlı destek talepleri ({data.supportTickets.length})</summary>
            {!data.archived_at && <div className={styles.cardActions}><Link className={styles.financeLink} href={`/destek?order=${id}`}>
              Bu sipariş için destek talebi aç
            </Link></div>}
            {data.supportTickets.length ? (
              <div className={styles.tableWrap}>
                <table>
                  <thead>
                    <tr>
                      <th>Talep</th>
                      <th>Konu</th>
                      <th>Durum</th>
                      <th>Öncelik</th>
                      <th>Oluşturuldu</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.supportTickets.map((ticket) => (
                      <tr key={ticket.id}>
                        <td>
                          <Link className={styles.secondaryAction} href={`/destek?ticket=${ticket.id}`} aria-label={`${ticket.ticket_number} numaralı destek talebini aç`}>
                            {ticket.ticket_number}
                          </Link>
                        </td>
                        <td>{ticket.subject}</td>
                        <td>{supportStatus[ticket.status] ?? ticket.status}</td>
                        <td>{supportPriority[ticket.priority] ?? ticket.priority}</td>
                        <td>{financeDateTime(ticket.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className={styles.emptyNote}>Bu siparişe bağlı destek talebi yok.</p>
            )}
            </details>
            </div>
          </>
        )}
      </section>
    </main>
  );
}
