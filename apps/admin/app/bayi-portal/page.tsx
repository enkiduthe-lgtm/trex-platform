'use client';

import { PanelSymbol } from "../components/panel-symbol";
import Link from 'next/link';
import {AccountProfile} from '../components/account-profile';
import {TransferProof} from '../components/transfer-proof';
import {OnlinePayment} from '../components/online-payment';
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { MetricChart } from '../components/metric-chart';
import { monthlySeries } from '../lib/chart-data';
import { api, apiInView, ApiError, getTokenSubject, logout } from '../lib/api';
import { currencyTotals, multiplyMoney } from '../lib/report-totals';
import { dealerPackSummary } from '../lib/dealer-pack-summary';
import { downloadXlsx } from '../lib/xlsx';
import {DealerGuide,badgeFor,targets} from '../components/dealer-guide';
import styles from './portal.module.css';
import { verifiedCommissionBalances } from '../lib/commission-balances';
import { WalletPanel, createWalletView } from './wallet-panel';
import { TrackingPanel } from './tracking-panel';
import { BulkPurchase } from './bulk-purchase';
import { ProductCatalog, DealerPhoto, type PortalProduct } from './product-catalog';
import { TeamStore } from '../components/team-store';
import {useDealerInbox} from '../components/dealer-chat';
import { DealerTeam } from '../components/dealer-team';
import { DealerAgreementPanel, type DealerAgreement } from './dealer-agreement';
import type { DealerOrderDetail } from './order-details';
import { OrderDetailPanel } from './order-detail-panel';
import { matchesDealerOrder, dealerOrderProductsLabel, dealerOrderProductLines, type DealerOrderHistory } from '../lib/dealer-order-history';
import { createRequestGate } from '../lib/async-controls';
import { DeliveryField } from './delivery-field';
import { AccountSummary } from './account-summary';
import {NetworkOffsets} from '../components/network-offsets';
import { dealerCartIssue } from '../lib/dealer-cart-review';
import { DeliveryReuseDialog } from './delivery-reuse-dialog';
import { dealerDeliveryFromAddress, type DealerDeliveryCandidate } from '../lib/dealer-delivery-reuse';
import { deliveryFieldNames, deliveryFieldRules, dealerDeliveryErrors, normalizeDealerDelivery, validDealerMoney, dealerCheckoutTotal, type DealerDeliveryErrors } from '../lib/dealer-order-validation';
import { clearPendingOrderIntent, isDefinitiveOrderRejection, restorePendingOrderIntent, storePendingOrderIntent, type PendingOrderIntent } from '../lib/pending-order-intent';

type Summary = { company_name: string; code: string; level_name?:string|null; has_primary_iban?:boolean; dealer_balance: string; order_count: string; delivered_count:string; delivered_try:string; agreement_accepted_at: string | null; agreement?:DealerAgreement|null };
type Product = PortalProduct;
type Options = { exchangeRate?:number; products: Product[]; warehouses: { id: string; name: string }[] };
type Order = DealerOrderHistory & { dealer_invoice?:boolean; id: string; can_cancel?: boolean; pending_refund_quantity?:number; fulfillment_hold?: boolean; order_number: string; status: string; total_amount: string; refunded_amount?: string; net_amount?: string; cod_service_fee?:string; currency: string; created_at: string };
type CreatedOrder = Pick<Order,'id'|'order_number'|'status'|'total_amount'|'currency'> & {replayed?:boolean; openPayment?:boolean; bankTransfer?:boolean};
type OrderDetail = DealerOrderDetail;
type Ledger = { id: string; direction: string; amount: string; currency: string; description: string; reference_type: string; created_at: string };
type Shipment = { id: string; order_id?:string; order_number: string; provider: string; tracking_number: string | null; status: string; created_at:string; tracking_checked_at:string|null;tracking_error?:string|null };
type Item = { bulkPriceId?:string; packSize?:number; packAmount?:string; baseAmount:string; productId: string; quantity: number; unitAmount: string; currency: string };
const tabs = ['Yeni Sipariş', 'Ürünler', 'Siparişlerim', 'Kargo Takibi', 'Primlerim', 'Cari Hesabım', 'Ekibim', 'Mağazam'] as const;
type Tab = typeof tabs[number];
const statuses: Record<string, string> = { PENDING_PAYMENT: 'Ödeme Bekliyor', PAID: 'Onaylandı', PROCESSING: 'Hazırlanıyor', REGISTERED: 'Kargo Kaydı Açıldı', SHIPPED: 'Kargoda', DELIVERED: 'Teslim Edildi', CARRIER_RETURN: 'Kargo İadesi', CANCELLED: 'İptal Edildi', REFUNDED: 'İade Edildi', PENDING: 'Bekliyor', CONFIRMED: 'Kesinleşti', AVAILABLE: 'Kullanılabilir', CREATED: 'Kargo Kaydı Oluşturuldu', IN_TRANSIT: 'Kargoda', FAILED: 'İşlem Başarısız' };
const shipmentOrderStatuses:Record<string,string>={IN_TRANSIT:'SHIPPED',CREATED:'REGISTERED'};
const money = (value: string, currency = 'TRY') => Number(value).toLocaleString('tr-TR', { style: 'currency', currency });
function refundSummary(order: Order) {
  if (!order.refunded_amount || Number(order.refunded_amount) <= 0) return null;
  return <small>İade {money(order.refunded_amount, order.currency)} · İade sonrası {money(order.net_amount ?? order.total_amount, order.currency)}</small>;
}
const date = (value: string) => new Date(value).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' });
const initial = { recipientName: '', contactEmail: '', phone: '', city: '', district: '', addressLine: '', postalCode: '', paymentMethod: 'TRANSFER', currency:'TRY', productId: '', quantity: 1 };

export default function DealerPortal() {
  const [tab, setTabState] = useState<Tab>('Yeni Sipariş');
  const [walletView,setWalletView]=useState(createWalletView);
  const orderViewGate=useRef(createRequestGate());
  const accountSummaryGate=useRef(createRequestGate());
  const historyGate=useRef(createRequestGate());
  const accountRefreshQueued=useRef(false);
  const portalAlive=useRef(true);
  const portalEpoch=useRef(0);
  const portalReady=useRef(false);
  const fullLoad=useRef<Promise<boolean>|null>(null);
  const setTab=(value:Tab)=>{orderViewGate.current.invalidate();setTabState(value);};
  useEffect(()=>{
    portalAlive.current=true;
    return()=>{portalAlive.current=false;portalEpoch.current++;portalReady.current=false;fullLoad.current=null;accountRefreshQueued.current=false;accountSummaryGate.current.invalidate();historyGate.current.invalidate();orderViewGate.current.invalidate();};
  },[]);
  const [chartCurrency,setChartCurrency]=useState('TRY');
  const [email, setEmail] = useState('');
  const [summary, setSummary] = useState<Summary | null>(null);
  const badge=summary?badgeFor(Number(summary.delivered_count),Number(summary.delivered_try)):undefined;
  const silver=badge&&badge!==targets[0];
  const {orders:goalOrders,sales:goalSales}=targets[silver?2:1];
  const remainingOrders=Math.max(0,goalOrders-Number(summary?.delivered_count));
  const remainingSales=Math.max(0,goalSales-Number(summary?.delivered_try));
  const [options, setOptions] = useState<Options>({ products: [], warehouses: [] });
  const [creationError,setCreationError]=useState('');
  const [accountLoading,setAccountLoading]=useState(true);
  const [accountWarning,setAccountWarning]=useState('');
  const [orders, setOrders] = useState<Order[]>([]);
  const [orderDetail, setOrderDetail] = useState<OrderDetail | null>(null);
  const [orderDetailLoadedAt,setOrderDetailLoadedAt]=useState<string|null>(null);
  const [createdOrder,setCreatedOrder]=useState<CreatedOrder|null>(null);
  const [unconfirmedOrder,setUnconfirmedOrder]=useState(false);
  const [expiredOrderRecovery,setExpiredOrderRecovery]=useState(false),[expiredOrderHistoryChecked,setExpiredOrderHistoryChecked]=useState(false);
  const [cancelCandidate,setCancelCandidate]=useState<Order|null>(null);
  const [deliveryCandidate,setDeliveryCandidate]=useState<DealerDeliveryCandidate|null>(null);
  const [ledger, setLedger] = useState<Ledger[]>([]);
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [form, setForm] = useState(initial);
  const [whatsappOrderUpdates,setWhatsappOrderUpdates] = useState(false);
  const [orderDescription,setOrderDescription]=useState('');
  const [deliveryErrors,setDeliveryErrors]=useState<DealerDeliveryErrors>({});
  const [feeError,setFeeError]=useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const chat=useDealerInbox(ready,tab==='Ekibim');
  const [editingItemId,setEditingItemId]=useState<string|null>(null);
  const [historyQuery,setHistoryQuery]=useState('');
  const [historyStatus,setHistoryStatus]=useState('ALL');
  const [historyError,setHistoryError]=useState('');
  const [trackingOrder,setTrackingOrder]=useState<string|null>(null);
  const [packSize,setPackSize] = useState(1);
  const [codServiceFee,setCodServiceFee] = useState('75');
  const [priceOverride, setPriceOverride] = useState('');
  const [currencyChange, setCurrencyChange] = useState<{method:string;currency:string}|null>(null);
  const actionLock = useRef(false);
  const pendingOrder = useRef<PendingOrderIntent|null>(null);
  const pendingRecoveryHandled=useRef(false);
  const expiredOrderSubject=useRef('');
  const expiredOrderHold=expiredOrderRecovery&&(!expiredOrderHistoryChecked||getTokenSubject()!==expiredOrderSubject.current);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const validRange = !dateFrom || !dateTo || dateFrom <= dateTo;
  const inRange = (value: string) => {
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul' }).format(new Date(value));
    return validRange && (!dateFrom || day >= dateFrom) && (!dateTo || day <= dateTo);
  };
  const matchesHistory=(value:string)=>value.toLocaleLowerCase('tr-TR').includes(historyQuery.trim().toLocaleLowerCase('tr-TR'));
  const shownOrders = orders.filter(row => inRange(row.created_at)&&matchesDealerOrder(row,historyQuery)&&(historyStatus==='ALL'||row.status===historyStatus));
  const shownShipments = shipments.filter(row => inRange(row.created_at)&&matchesHistory(row.order_number+' '+(row.tracking_number??''))&&
    (historyStatus==='ALL'||(shipmentOrderStatuses[row.status]??row.status)===historyStatus));
  const shownLedger = ledger.filter(row => inRange(row.created_at));
  const product = options.products.find(row => row.id === form.productId);
  const cartIssues=useMemo(()=>Object.fromEntries(items.flatMap(item=>{
    const issue=dealerCartIssue(item,options.products.find(product=>product.id===item.productId));
    return issue?[[item.productId,issue]]:[];
  })),[items,options.products]);
  const cartNeedsReview=Object.keys(cartIssues).length>0;
  const selectedPack = product?.packs?.find(pack=>pack.size===packSize);
  const selectedBase = packSize===1 ? product?.amount : selectedPack?.amount;
  const lineTotal = (row:Item) => row.packSize ? multiplyMoney(row.packAmount!,row.quantity/row.packSize) : multiplyMoney(row.unitAmount,row.quantity);
  const pendingOrderSummary=useMemo(()=>{
    if(!unconfirmedOrder||!pendingOrder.current)return '';
    try{const dto=JSON.parse(pendingOrder.current.payload);const lines=dto.items.map((item:{productId:string;quantity:number;packSize?:number})=>`${options.products.find(row=>row.id===item.productId)?.name??'Ürün'} × ${item.quantity}${item.packSize?` (${item.packSize}'li paket)`:''}`).join(' · ');return [dto.recipientName,dto.city,lines].filter(Boolean).join(' · ');}catch{return '';}
  },[unconfirmedOrder,options.products]);
  const balances = useMemo(() => currencyTotals(ledger.map(row => ({ currency: row.currency, amount: row.direction === 'DEBIT' ? row.amount : `-${row.amount}` }))), [ledger]);
  const [available, setAvailable] = useState<{ currency: string; amount: string }[]>([]);
  const totals = useMemo(() => currencyTotals(items.map(row => ({ currency: row.currency, amount: lineTotal(row) }))), [items]);
  const [checkingBalance,setCheckingBalance]=useState(false);
  const balanceUnavailable=form.paymentMethod==='COMMISSION'&&(checkingBalance||accountLoading||!!accountWarning||!available.some(row=>row.currency==='TRY'));
  const commissionBalance=available.find(row=>row.currency==='TRY')?.amount??'0';
  const commissionRemainder=currencyTotals([
    {currency:'TRY',amount:commissionBalance},
    ...totals.filter(row=>row.currency==='TRY').map(row=>({currency:'TRY',amount:'-'+row.amount})),
  ])[0].amount;
  const insufficientCommission=form.paymentMethod==='COMMISSION'&&commissionRemainder.startsWith('-');
  const estimatedMargin = useMemo(() => currencyTotals(items.flatMap(row => {
    const base = row.baseAmount;
    return base === null || base === undefined ? [] : [{currency:row.currency,amount:lineTotal(row)},{currency:row.currency,amount:'-'+multiplyMoney(base,row.packSize?row.quantity/row.packSize:row.quantity)}];
  })), [items, options.products]);
  const change = (key: keyof typeof initial, value: string | number) => {
    if (key==='phone')setWhatsappOrderUpdates(false);
    setForm(current => ({ ...current, [key]: value }));
    if(key in deliveryFieldRules)setDeliveryErrors(current=>({...current,[key]:undefined}));
  };
  async function changePayment(method:string,currency:string,clearCart=false) {
    if (!portalAlive.current || !portalReady.current || !ready || actionLock.current) return;
    if(unconfirmedOrder)return setMessage('Önce yanıtı alınamayan siparişi Doğrula / Yeniden Dene düğmesiyle kontrol edin.');
    if (currency === form.currency) {
      setForm(current => ({ ...current, paymentMethod: method }));
      setCurrencyChange(null);
      setMessage('');
      return;
    }
    if (items.length && !clearCart) {
      setCurrencyChange({method,currency});
      requestAnimationFrame(()=>document.getElementById('bayi-para-birimi-onayi')?.focus());
      return;
    }
    await action(async()=>{
      const epoch=portalEpoch.current;
      const next=await api<Options>('/dealer-portal/creation-options?currency='+currency);
      if(!portalAlive.current||epoch!==portalEpoch.current)return;
      setOptions(next);setCreationError('');setPriceOverride('');setPackSize(1);
      setEditingItemId(null);
      if (clearCart) setItems([]);
      setCurrencyChange(null);
      setForm(current=>({...current,paymentMethod:method,currency,productId:'',quantity:1}));
      setMessage('Ürün fiyatları yeni para biriminde gösteriliyor.');
    });
  }
  async function refreshCreationOptions() {
    if(!portalAlive.current||!portalReady.current)return;
    const epoch=portalEpoch.current;
    const next=await api<Options>('/dealer-portal/creation-options?currency='+form.currency);
    if(!portalAlive.current||epoch!==portalEpoch.current)return;
    setOptions(next);setCreationError('');setMessage('Bayi fiyatları ve stok bilgileri güncellendi.');
  }
  async function load() {
    if(!portalAlive.current)return false;
    if(fullLoad.current)return fullLoad.current;
    const epoch=portalEpoch.current;
    const active=()=>portalAlive.current&&epoch===portalEpoch.current;
    const currentLoad=(async()=>{
      accountSummaryGate.current.invalidate();historyGate.current.invalidate();
      portalReady.current=false;
      setReady(false);setAccountLoading(true);
      setOrderDetail(null);
      try {
        const me = await api<{ user: { email: string; role: string } }>('/auth/me');
        if(!active())return false;
        if (me.user.role !== 'DEALER') throw new Error('Bu Alan Yalnızca Bayi Hesapları İçindir.');
        const pricing=api<Options>('/dealer-portal/creation-options?currency='+form.currency).then(
          value=>({value,error:''}),error=>({value:null,error:error instanceof Error?error.message:'Ürün fiyatları ve stok bilgileri alınamadı.'}),
        );
        const [account, products, listed, movements, deliveries, commissionBalances] = await Promise.all([
          api<Summary>('/dealer-portal/summary'), pricing, api<Order[]>('/dealer-portal/orders'),
          api<Ledger[]>('/dealer-portal/ledger'), api<Shipment[]>('/dealer-portal/shipments'), api<unknown>('/dealer-portal/commission-balances').then(verifiedCommissionBalances).catch(error=>{
            if(error instanceof ApiError && [401,403].includes(error.status))throw error;
            return null;
          }),
        ]);
        if(!active())return false;
        setEmail(me.user.email);setSummary(account);setOptions(products.value??{products:[],warehouses:[]});setCreationError(products.error);
        setOrders(listed);setLedger(movements);setShipments(deliveries);setAvailable(commissionBalances??[]);setHistoryError('');setAccountWarning(commissionBalances?'':'Prim bakiyesi alınamadı. Primle ödeme için bakiyenizi yenileyin.');
        setForm(current => ({ ...current, contactEmail: current.contactEmail || me.user.email }));portalReady.current=true;setReady(true);
        return true;
      }catch(error){if(active()){setAccountWarning('Güncel bakiye doğrulanamadı. Bilgileri yenileyin.');throw error;}return false;}finally{if(active()){setAccountLoading(false);setCheckingBalance(false);}}
    })();
    fullLoad.current=currentLoad;
    try{return await currentLoad;}finally{
      if(fullLoad.current===currentLoad){
        fullLoad.current=null;
        if(active()&&!actionLock.current&&accountRefreshQueued.current){accountRefreshQueued.current=false;void refreshAccountSummary();}
      }
    }
  }
  async function refreshAfterAction(confirmation: string) {
    if(!portalAlive.current)return;
    const epoch=portalEpoch.current;
    try {
      const updated=await load();
      if(updated&&portalAlive.current&&epoch===portalEpoch.current)setMessage(confirmation);
    } catch {
      if(portalAlive.current&&epoch===portalEpoch.current)setMessage(confirmation + ' Güncel Bilgiler Yüklenemedi. Bilgileri Yenile Düğmesini Kullanın.');
    }
  }
  useEffect(()=>{
    if(!ready||tab!=='Yeni Sipariş'||form.paymentMethod!=='COMMISSION')return;
    const renew=()=>{if(document.visibilityState==='visible')void refreshAccountSummary();};
    renew();
    document.addEventListener('visibilitychange',renew);
    return ()=>document.removeEventListener('visibilitychange',renew);
  },[ready,tab,form.paymentMethod]);
  async function refreshAccountSummary() {
    if(!portalAlive.current)return;
    if(actionLock.current||fullLoad.current){accountRefreshQueued.current=true;return;}
    const ticket=accountSummaryGate.current.begin();setCheckingBalance(true);
    try {
      const [account,movements,commissionBalances]=await Promise.all([
        api<Summary>('/dealer-portal/summary'),api<Ledger[]>('/dealer-portal/ledger'),
        api<{currency:string;amount:string}[]>('/dealer-portal/commission-balances'),
      ]);
      if(portalAlive.current&&accountSummaryGate.current.isCurrent(ticket)){setSummary(account);setLedger(movements);setAvailable(verifiedCommissionBalances(commissionBalances));setAccountWarning('');}
    } catch {if(portalAlive.current&&accountSummaryGate.current.isCurrent(ticket))setAccountWarning('Hesap özeti yenilenemedi. Bilgileri Yenile düğmesini kullanın.');}
    finally{if(portalAlive.current&&accountSummaryGate.current.isCurrent(ticket))setCheckingBalance(false);}
  }
  async function openOrder(id:string) {
    await action(async()=>{
      const ticket=orderViewGate.current.begin();
      let detail:OrderDetail;
      try { detail=await api<OrderDetail>(`/dealer-portal/orders/${id}`); }
      catch(error){if(orderViewGate.current.isCurrent(ticket))throw error;return;}
      if(!orderViewGate.current.isCurrent(ticket))return;
      if(!detail||typeof detail.id!=='string'||detail.id.toLowerCase()!==id.toLowerCase())throw new Error('Beklenen sipariş bilgisi alınamadı. Yeniden kontrol edin.');
      setOrderDetail(detail);
      setOrderDetailLoadedAt(new Date().toISOString());
      setTrackingOrder(null);setTab('Siparişlerim');
      requestAnimationFrame(()=>document.getElementById('bayi-siparis-detayi')?.focus());
    });
  }
  async function confirmCancellation() {
    if(!portalReady.current||!ready||historyError||!cancelCandidate||!orders.some(row=>row.id===cancelCandidate.id&&row.can_cancel))return;
    await action(async()=>{
      const epoch=portalEpoch.current;
      const active=()=>portalAlive.current&&epoch===portalEpoch.current;
      await apiInView(active,`/dealer-portal/orders/${cancelCandidate.id}/cancel`,{method:'POST'});
      if(!active())return;
      const number=cancelCandidate.order_number;
      setCancelCandidate(null);
      await refreshAfterAction(number+' numaralı sipariş iptal edildi.');
    });
  }
  function useOrderDelivery(order:OrderDetail) {
    if(!ready||actionLock.current)return;
    if(unconfirmedOrder)return setMessage('Alıcıyı değiştirmeden önce yanıtı alınamayan siparişi kontrol edin.');
    const delivery=dealerDeliveryFromAddress(order.address,email);
    if(!delivery)return setMessage('Bu siparişin alıcı bilgileri bulunamadı.');
    setCurrencyChange(null);setCancelCandidate(null);
    setDeliveryCandidate({sourceOrderNumber:order.order_number,delivery});
    requestAnimationFrame(()=>document.getElementById('bayi-alici-kullan')?.focus());
  }
  function confirmOrderDelivery() {
    if(!deliveryCandidate||!ready||actionLock.current||unconfirmedOrder)return;
    setForm(current=>({...current,...deliveryCandidate.delivery}));
    setDeliveryErrors({});setDeliveryCandidate(null);setCreatedOrder(null);setWhatsappOrderUpdates(false);
    setTab('Yeni Sipariş');setMessage('Alıcı bilgileri yeni siparişe alındı. Adres ve e-postayı kontrol ederek siparişinizi tamamlayın.');
    requestAnimationFrame(()=>document.getElementById('bayi-recipientName')?.focus());
  }
  function openTracking(id:string) {
    setTrackingOrder(id);
    requestAnimationFrame(()=>document.getElementById('bayi-kargo-hareketleri')?.focus());
  }
  useEffect(() => { const epoch=portalEpoch.current;void load().catch(error => {if(portalAlive.current&&epoch===portalEpoch.current)setMessage(error instanceof Error ? error.message : 'Bayi Bilgileri Yüklenemedi.');}); }, []);
  useEffect(()=>{
    if(!ready||pendingRecoveryHandled.current)return;
    const subject=getTokenSubject();
    if(subject){
      const restored=restorePendingOrderIntent(subject,'/dealer-portal/orders');
      if(restored.attempt?.channel==='DEALER_PORTAL'){
        pendingOrder.current=restored.attempt;setUnconfirmedOrder(true);
        setMessage('Önceki sipariş gönderiminin yanıtı alınamamış. Sipariş bilgileri bu sekmede geçici olarak korundu; aynı işlem güvenle kontrol edilebilir.');
      }else if(restored.expired){expiredOrderSubject.current=subject;setExpiredOrderRecovery(true);setMessage('Önceki sipariş kontrol kaydının süresi dolmuş. Yeni siparişten önce Siparişlerim bölümündeki kayıtları kontrol edin.');}
    }
    pendingRecoveryHandled.current=true;
  },[ready]);
  useEffect(()=>{
    if(!ready||!['Siparişlerim','Kargo Takibi'].includes(tab))return;
    let active=true,inFlight=false;
    const refresh=async()=>{
      if(!active||inFlight||document.visibilityState!=='visible'||actionLock.current)return;
      inFlight=true;const ticket=historyGate.current.begin();
      try {
        const [listed,deliveries]=await Promise.all([
          api<Order[]>('/dealer-portal/orders'),api<Shipment[]>('/dealer-portal/shipments'),
        ]);
        if(active&&!actionLock.current&&historyGate.current.isCurrent(ticket)){setOrders(listed);setShipments(deliveries);setHistoryError('');}
      } catch(error) {
        if(active&&historyGate.current.isCurrent(ticket))setHistoryError(error instanceof Error?error.message:'Sipariş ve kargo bilgileri yenilenemedi.');
      } finally {inFlight=false;}
    };
    const timer=window.setInterval(()=>void refresh(),30_000);
    const visible=()=>{void refresh();};
    window.addEventListener('focus',visible);
    document.addEventListener('visibilitychange',visible);
    void refresh();
    return ()=>{
      active=false;historyGate.current.invalidate();window.clearInterval(timer);
      window.removeEventListener('focus',visible);
      document.removeEventListener('visibilitychange',visible);
    };
  },[ready,tab]);
  function showAgreement(){
    setTab('Yeni Sipariş');
    requestAnimationFrame(()=>document.getElementById('bayi-sozlesme')?.scrollIntoView({block:'start'}));
  }
  function addItem(quickProduct?: Product) {
    if (actionLock.current) return;
    if(unconfirmedOrder)return setMessage('Sepeti değiştirmeden önce yanıtı alınamayan siparişi kontrol edin.');
    if (!ready) return setMessage('Ürün Ve Hesap Bilgilerini Önce Yenileyin.');
    if(creationError)return setMessage('Ürün fiyatları ve stok bilgilerini yeniledikten sonra ürün ekleyin.');
    if(!agreementAccepted)return showAgreement();
    if(quickProduct&&productDraftPending())return setMessage('Önce ürün girişini sepete ekleyin, düzenlemeyi kaydedin veya Ürün Girişini Temizle ile vazgeçin.');
    if(items.some(i=>i.bulkPriceId))return setMessage('Toplu stok alımı ve müşteri siparişi için ayrı sepet kullanın.');
    const selected=quickProduct??product;
    const count=quickProduct?1:form.quantity;
    if (!selected || selected.amount === null || !selected.currency) return setMessage('Fiyatı Tanımlı Bir Ürün Seçin.');
    const size=quickProduct?1:packSize;
    if(count*size>100000)return setMessage('Toplam Ürün Adedi 100000 Sınırını Aşamaz.');
    const floor=size===1?selected.amount:selected.packs?.find(pack=>pack.size===size)?.amount;
    if(floor===undefined||floor===null)return setMessage('Bu Paket İçin Fiyat Tanımlanmamış.');
    if(!quickProduct&&priceOverride&&!validDealerMoney(priceOverride))return setMessage('Satış fiyatını en fazla iki ondalık basamakla ve izin verilen tutar aralığında girin.');
    const amount = !quickProduct && priceOverride ? Number(priceOverride) : Number(floor);
    if (!Number.isFinite(amount) || amount < Number(floor)) return setMessage('Satış Fiyatı Bayi Fiyatının Altında Olamaz.');
    if (!Number.isInteger(count) || count < 1 || count > 100000) return setMessage('Geçerli Bir Adet Girin.');
    if (selected.available_quantity !== undefined && count*size > selected.available_quantity) return setMessage('Bu alım için yeterli stok yok.');
    const replacingId=quickProduct?null:editingItemId;
    if (items.some(row => row.productId === selected.id && row.productId !== replacingId)) return setMessage('Bu Ürün Zaten Siparişte Bulunuyor.');
    if (items.some(row => row.currency !== selected.currency)) return setMessage('Farklı Para Birimleri İçin Ayrı Sipariş Oluşturun.');
    const nextItem={ productId: selected.id, quantity: count*size, packSize:size===1?undefined:size, packAmount:size===1?undefined:amount.toFixed(2), baseAmount:floor, unitAmount:amount.toFixed(2), currency: selected.currency! };
    setItems(current => replacingId?current.map(row=>row.productId===replacingId?nextItem:row):[...current,nextItem]);
    setEditingItemId(null);
    setPriceOverride(''); setPackSize(1);
    setForm(current => ({ ...current, productId: '', quantity: 1 })); setMessage(''); setTab('Yeni Sipariş');
    if(quickProduct)requestAnimationFrame(()=>document.getElementById('bayi-sepet')?.focus());
  }
  function productDraftPending() {
    return !!(editingItemId||form.productId||priceOverride||form.quantity!==1||packSize!==1);
  }
  function selectCatalogPack(row:Product,size:number) {
    if(actionLock.current||!ready||unconfirmedOrder)return;
    if(!agreementAccepted)return showAgreement();
    if(productDraftPending())return setMessage('Önce ürün girişini sepete ekleyin, düzenlemeyi kaydedin veya Ürün Girişini Temizle ile vazgeçin.');
    if(creationError)return setMessage('Paket seçmeden önce ürün fiyatlarını yenileyin.');
    setEditingItemId(null);setForm(current=>({...current,productId:row.id,quantity:1}));setPackSize(size);setPriceOverride('');setTab('Yeni Sipariş');
    requestAnimationFrame(()=>document.getElementById('bayi-urun-secimi')?.focus());
  }
  async function action(work: () => Promise<unknown>) {
    if (!portalAlive.current || actionLock.current) return;
    const epoch=portalEpoch.current;
    const active=()=>portalAlive.current&&epoch===portalEpoch.current;
    actionLock.current = true;
    historyGate.current.invalidate();accountSummaryGate.current.invalidate();
    if(checkingBalance)accountRefreshQueued.current=true;
    setCheckingBalance(false);
    setBusy(true); setMessage('');
    try { await work(); } catch (error) { if(active())setMessage(error instanceof Error ? error.message : 'İşlem Tamamlanamadı.'); } finally {
      actionLock.current = false;if(active())setBusy(false);
      if(active()&&accountRefreshQueued.current){accountRefreshQueued.current=false;void refreshAccountSummary();}
    }
  }
  function updateQuantity(productId: string, quantity: number) {
    if (actionLock.current||unconfirmedOrder) return;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000 || items.some(row=>row.productId===productId&&row.packSize&&quantity%row.packSize!==0)) return setMessage('Adet 1 İle 100000 Arasında Olmalı Ve Seçilen Paket Adedinin Katı Olmalı.');
    setItems(current => current.map(row => row.productId === productId ? { ...row, quantity } : row));
    setMessage('');
  }
  function editItem(row:Item) {
    if(actionLock.current||!ready||unconfirmedOrder)return;
    setEditingItemId(row.productId);setPackSize(row.packSize??1);
    setPriceOverride(row.packAmount??row.unitAmount);
    setForm(current=>({...current,productId:row.productId,quantity:row.quantity/(row.packSize??1)}));
    setMessage('');setTab('Yeni Sipariş');
    document.getElementById('bayi-urun-secimi')?.scrollIntoView({block:'center',behavior:'smooth'});
  }
  function cancelItemEdit() {
    if(actionLock.current||unconfirmedOrder)return;
    setEditingItemId(null);setPackSize(1);setPriceOverride('');
    setForm(current=>({...current,productId:'',quantity:1}));
  }
  function exportHistory() {
    if (!portalAlive.current || !portalReady.current || actionLock.current || !ready || !validRange || busy || ['Siparişlerim','Kargo Takibi'].includes(tab)&&historyError) return;
    const period = [['Başlangıç Tarihi', dateFrom || 'Tüm Tarihler'], ['Bitiş Tarihi', dateTo || 'Tüm Tarihler'], ['Bayi Kodu', summary?.code ?? ''], []];
    if (tab === 'Siparişlerim') {
      const totals = currencyTotals(shownOrders.filter(row => !['CANCELLED', 'REFUNDED'].includes(row.status)).map(row => ({ currency: row.currency, amount: row.net_amount ?? row.total_amount })));
      downloadXlsx('bayi-siparislerim.xlsx', 'Siparişlerim', [...period,
        ['Sipariş No', 'Tarih', 'Sipariş Tutarı', 'İade', 'İade Sonrası Tutar', 'Para Birimi', 'Durum', 'Alıcı', 'Ürünler ve Adetleri', 'Takip Numarası', 'Finans İadesi Bekleyen Adet'],
        ...shownOrders.map(row => [row.order_number, date(row.created_at), Number(row.total_amount), Number(row.refunded_amount ?? 0), Number(row.net_amount ?? row.total_amount), row.currency, statuses[row.status] ?? row.status, row.recipient_name??'', dealerOrderProductsLabel(row), row.tracking_number??'',row.pending_refund_quantity??'']),
        [], ['Net Sipariş Toplamı'], ...totals.map(row => ['Toplam', '', '', '', Number(row.amount), row.currency]),
      ]);
    } else if (tab === 'Kargo Takibi') {
      downloadXlsx('bayi-kargo-takibi.xlsx','Kargo Takibi',[...period,
        ['Sipariş','Kayıt Tarihi','Kargo Firması','Takip Numarası','Durum','Son Kontrol'],
        ...shownShipments.map(row=>[row.order_number,date(row.created_at),row.provider==='aras'?'Aras Kargo':row.provider,row.tracking_number??'',statuses[row.status]??row.status,row.tracking_checked_at?date(row.tracking_checked_at):'Henüz Kontrol Edilmedi']),
      ]);
    } else if (tab === 'Cari Hesabım') {
      const debit = currencyTotals(shownLedger.filter(row => row.direction === 'DEBIT').map(row => ({ currency: row.currency, amount: row.amount })));
      const credit = currencyTotals(shownLedger.filter(row => row.direction === 'CREDIT').map(row => ({ currency: row.currency, amount: row.amount })));
      downloadXlsx('bayi-cari-hareketler.xlsx', 'Cari Hareketler', [...period,
        ['Tarih', 'İşlem', 'Tutar', 'Para Birimi', 'Açıklama'],
        ...shownLedger.map(row => [date(row.created_at), row.direction === 'DEBIT' ? 'Borç' : 'Alacak', Number(row.amount), row.currency, row.description]),
        [], ['Seçilen Dönemin Hareket Toplamları; Tüm Dönem Bakiyesi Değildir'],
        ...debit.map(row => ['Borç Toplamı', row.currency, Number(row.amount)]), ...credit.map(row => ['Alacak Toplamı', row.currency, Number(row.amount)]),
      ]);
    }
  }
  async function sendOrderRequest(intent:PendingOrderIntent) {
    if(!portalAlive.current)return null;
    if(intent.subject!==getTokenSubject()){setMessage('Hesap değişti. Bu sipariş güvenlik için gönderilmedi; doğru hesapla yeniden giriş yapın.');return null;}
    if(!storePendingOrderIntent(intent)){setMessage('Güvenli tekrar kaydı doğrulanamadı. Yeni sipariş açmadan önce Siparişlerim bölümünde önceki kaydı kontrol edin.');return null;}
    const epoch=portalEpoch.current;
    const active=()=>portalAlive.current&&epoch===portalEpoch.current;
    setCreatedOrder(null);
    try {
      const result=await apiInView<CreatedOrder>(active,intent.endpoint,{method:'POST',headers:{'Idempotency-Key':intent.key},body:intent.payload});
      if(!active())return null;
      if(!result||typeof result.id!=='string'||!result.id||typeof result.order_number!=='string'||!result.order_number||typeof result.status!=='string'||!result.status||!['TRY','EUR','USD'].includes(result.currency)||typeof result.total_amount!=='string'||!validDealerMoney(result.total_amount)||Number(result.total_amount)<=0)throw new Error('Sipariş yanıtı doğrulanamadı. Aynı siparişi yeniden kontrol edin.');
      return result;
    }catch(error){
      if(!active())return null;
      if(error instanceof ApiError&&isDefinitiveOrderRejection(error.status)){clearPendingOrderIntent(intent.key,intent.subject,intent.endpoint);pendingOrder.current=null;setUnconfirmedOrder(false);}
      else setUnconfirmedOrder(true);
      throw error;
    }
  }
  async function finishCreatedOrder(result:CreatedOrder,viewTicket:number,currency:string,paymentMethod:string) {
    if(!portalAlive.current)return;
    if(pendingOrder.current)clearPendingOrderIntent(pendingOrder.current.key,pendingOrder.current.subject,pendingOrder.current.endpoint);pendingOrder.current=null;setUnconfirmedOrder(false);
    const viewIsCurrent=orderViewGate.current.isCurrent(viewTicket);
    const needsPayment=paymentMethod==='PAYTR'&&result.status==='PENDING_PAYMENT';
    setOrderDetail(null);
    setCreatedOrder({...result,bankTransfer:paymentMethod==='TRANSFER',openPayment:needsPayment?viewIsCurrent:undefined});
    setDeliveryErrors({});setFeeError('');setEditingItemId(null);setItems([]);
    setForm({...initial,currency,paymentMethod:paymentMethod==='HAND_CASH'?'TRANSFER':paymentMethod,contactEmail:email});setCodServiceFee('75');setWhatsappOrderUpdates(false);setOrderDescription('');
    if(viewIsCurrent){
      setTab('Siparişlerim');
      if(!needsPayment)requestAnimationFrame(()=>document.getElementById('bayi-siparis-sonucu')?.focus());
    }
    await refreshAfterAction(`${result.order_number} Numaralı Sipariş ${result.replayed?'Kaydı Doğrulandı':'Oluşturuldu'}.`);
  }
  async function refreshCreatedPayment(orderId:string) {
    try {
      const current=await api<OrderDetail>(`/dealer-portal/orders/${orderId}`);
      if(!portalAlive.current||current.id!==orderId)return;
      setCreatedOrder(previous=>previous?.id===orderId ? {...previous,status:current.status,openPayment:false} : previous);
      if(current.payment_status==='SUCCEEDED')await refreshAfterAction(`${current.order_number} numaralı siparişin ödemesi doğrulandı.`);
    }catch(error){
      if(portalAlive.current)setMessage(error instanceof Error?error.message:'Ödeme durumu alınamadı. Sipariş detayından yeniden kontrol edin.');
    }
  }
  async function retryUnconfirmedOrder() {
    const pending=pendingOrder.current;
    if(!pending||!unconfirmedOrder||actionLock.current)return;
    const original=JSON.parse(pending.payload) as {currency:string;paymentMethod:string};
    await action(async()=>{
      const ticket=orderViewGate.current.begin();
      const result=await sendOrderRequest(pending);
      if(!result)return;
      await finishCreatedOrder(result,ticket,original.currency,original.paymentMethod);
    });
  }
  function acknowledgeExpiredOrderHistory(){
    const subject=getTokenSubject();
    if(!subject||subject!==expiredOrderSubject.current){setMessage('Giriş hesabı değişti. Eski oturumun sipariş geçmişi kontrol edilmeden yeni kayıt açılmadı.');return;}
    if(!clearPendingOrderIntent(undefined,subject,'/dealer-portal/orders')){setMessage('Geçmiş kontrol işareti güvenle temizlenemedi. Sayfayı yenileyip tekrar deneyin.');return;}
    setExpiredOrderHistoryChecked(true);setMessage('Siparişlerim geçmişi kontrolü onaylandı. Yeni sipariş oluşturabilirsiniz.');
  }
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!portalAlive.current)return;
    if(expiredOrderHold)return setMessage('Yeni siparişten önce Siparişlerim bölümünü açıp önceki kaydın oluşup oluşmadığını kontrol edin.');
    if(unconfirmedOrder)return setMessage('Önce yanıtı alınamayan siparişi Doğrula / Yeniden Dene düğmesiyle kontrol edin.');
    if (!portalReady.current || !ready) return setMessage('Sipariş Vermeden Önce Bilgileri Yenileyin.');
    if(!agreementAccepted)return showAgreement();
    if(creationError)return setMessage('Sipariş vermeden önce ürün fiyatları ve stok bilgilerini yenileyin.');
    if (currencyChange) return setMessage('Para birimi değişikliğini tamamlayın veya vazgeçin.');
    if (editingItemId) return setMessage('Siparişi oluşturmadan önce ürün değişikliğini kaydedin veya düzenlemeden vazgeçin.');
    if(form.productId||priceOverride||form.quantity!==1||packSize!==1){
      setMessage('Ürün girişini Siparişe Ekle ile sepete ekleyin veya Ürün Girişini Temizle ile vazgeçin.');
      requestAnimationFrame(()=>document.getElementById('bayi-urun-secimi')?.focus());return;
    }
    if(cartNeedsReview)return setMessage('Sepette işaretli ürünlerin fiyat veya stok bilgilerini düzeltin. Satış fiyatınız otomatik değiştirilmez.');
    if (!items.length) return setMessage('Siparişe En Az Bir Ürün Ekleyin.');
    const errors=dealerDeliveryErrors(form);
    setDeliveryErrors(errors);
    const invalidField=deliveryFieldNames.find(field=>errors[field]);
    if(invalidField){
      setMessage('İşaretli teslimat bilgilerini kontrol edin.');
      requestAnimationFrame(()=>document.getElementById(`bayi-${invalidField}`)?.focus());return;
    }
    if(form.paymentMethod.startsWith('COD_')&&!validDealerMoney(codServiceFee)){
      setFeeError('Hizmet bedelini sıfır veya pozitif, en fazla iki ondalık basamaklı bir tutar olarak girin.');
      requestAnimationFrame(()=>document.getElementById('bayi-cod-service-fee')?.focus());return;
    }
    setFeeError('');
    if(!event.currentTarget.reportValidity())return;
    const checkout=dealerCheckoutTotal(totals[0]?.amount??'0',form.paymentMethod,codServiceFee);
    if(!checkout||!checkout.positiveProducts)return setMessage('Ürün toplamı sıfırdan büyük olmalı. Satış fiyatlarını kontrol edin.');
    if(!checkout.withinLimit)return setMessage('Sipariş toplamı kayıt sınırını aşıyor. Ürün adetlerini veya satış fiyatlarını azaltın.');
    if (balanceUnavailable) return setMessage('Prim bakiyenizi doğruladıktan sonra tekrar deneyin.');
    if (insufficientCommission) return setMessage('Primle ödeme için kullanılabilir priminiz siparişin tamamına yetmeli.');
    if (!items.every(item => item.currency === form.currency)) return setMessage('Sipariş ve ürün fiyatları aynı para biriminde olmalı.');
    const insufficient = items.find(item=>{
      const stock = options.products.find(product=>product.id===item.productId)?.available_quantity;
      return stock !== undefined && item.quantity > stock;
    });
    if (insufficient) return setMessage('Sepette stok miktarını aşan ürün var. Adedi güncelleyip tekrar deneyin.');
    if (!options.warehouses[0]) return setMessage('Genel Stok Tanımı Bulunamadı. Yöneticiyle İletişime Geçin.');
    await action(async () => {
      const {productId:_selection,quantity:_count,...rawDelivery}=form;
      const delivery=normalizeDealerDelivery(rawDelivery);
      const viewTicket=orderViewGate.current.begin();
      const body = JSON.stringify({ ...delivery,note:orderDescription.trim()||undefined,whatsappOrderUpdates:whatsappOrderUpdates||undefined,codServiceFee:form.paymentMethod.startsWith('COD_')?Number(codServiceFee):undefined, warehouseId: options.warehouses[0].id, currency: items[0].currency, items: items.map(({ productId, quantity, unitAmount,packSize,packAmount,bulkPriceId }) => ({ productId, quantity,bulkPriceId,packSize,packAmount:packSize?Number(packAmount):undefined, unitAmount:packSize?undefined:Number(unitAmount) })), priceChangeReason: 'Bayi Portalı Fiyatı' });
      if (pendingOrder.current?.payload !== body) {
        const subject=getTokenSubject();
        if(!subject)return setMessage('Hesap doğrulanamadı. Yeniden giriş yapıp siparişi tekrar deneyin.');
        pendingOrder.current={payload:body,key:crypto.randomUUID(),channel:'DEALER_PORTAL',endpoint:'/dealer-portal/orders',subject,createdAt:Date.now(),uncertain:false};
      }
      const intent=pendingOrder.current;
      if(!intent)return setMessage('Sipariş gönderimi hazırlanamadı. Bilgileri yenileyip tekrar deneyin.');
      let result;
      try{result=await sendOrderRequest(intent);}
      catch(error){if(delivery.paymentMethod==='COMMISSION')accountRefreshQueued.current=true;throw error;}
      if(!result)return;
      await finishCreatedOrder(result,viewTicket,delivery.currency,delivery.paymentMethod);
    });
  }
  async function signOut(){
    if(!portalAlive.current)return;
    const epoch=portalEpoch.current;
    await logout();
    if(portalAlive.current&&epoch===portalEpoch.current)window.location.assign('/giris?rol=bayi');
  }
  const agreementAccepted=Boolean(summary?.agreement && summary.agreement_accepted_at);
  const agreementPanel=<>
    {summary?.agreement&&<DealerAgreementPanel key={summary.agreement.id} agreement={summary.agreement} acceptedAt={summary.agreement_accepted_at} busy={busy} onAccept={()=>{
      const documentId=summary.agreement?.id;
      if(documentId)void action(async()=>{
        await api('/dealer-portal/agreement/accept',{method:'POST',body:JSON.stringify({documentId,accepted:true})});
        await refreshAfterAction('Bayilik sözleşmesi onaylandı.');
        requestAnimationFrame(()=>document.getElementById('bayi-form')?.scrollIntoView({block:'start'}));
      });
    }}/>}
    {summary && !summary.agreement && <section className={styles.box} aria-label="Bayilik sözleşmesi bekleniyor">
      <h2><PanelSymbol name="file"/>Bayilik sözleşmesi bekleniyor</h2>
      <p role="status">TREX ekibi sözleşmeyi yayımladığında bu bölümde inceleyip onaylayabilir ve ardından sipariş verebilirsiniz.</p><button type="button" disabled={busy||accountLoading} onClick={()=>void action(load)}>Sözleşmeyi Yenile</button> <a href="/bayi-portal/destek">Destek Talebi Aç</a>
    </section>}
  </>;
  return <main className={styles.page}>
    {ready && summary && !agreementAccepted && tab==='Yeni Sipariş' &&
      <section className={styles.box} id="bayi-sozlesme" aria-labelledby="sozlesme-baslik" style={{scrollMarginTop:110,border:'2px solid #408465',background:'#f3fbf6'}}>
        <h2 id="sozlesme-baslik"><PanelSymbol name="file"/>Bayilik sözleşmesi onayı</h2>
        <p role="status"><strong>Sözleşmeyi onayladıktan sonra sipariş verebilirsiniz.</strong></p>
        {summary.agreement && <p>Metni okuyun, ardından aşağıdaki kutuyu işaretleyip “Sözleşmeyi Kabul Ediyorum” düğmesine basın.</p>}
        {agreementPanel}
      </section>}
    <header className={styles.dealerProfile}>
      <div className={styles.profileTop}>
        <div className={styles.profileIdentity}>
          <AccountProfile role="Bayi"/>
          <div><p>Bayi Paneli</p><h1>{summary?.company_name || 'Bayi profili'}</h1></div>
        </div>
        <div className={styles.profileActions}>
          <a className="secondary" href="/bayi-portal/destek">Destek Taleplerim</a>
          <button type="button" className="secondary" disabled={busy||accountLoading} onClick={() => void action(load)}><PanelSymbol name="refresh"/>Bilgileri Yenile</button>
          <button type="button" className="secondary" onClick={() => void action(signOut)}>Güvenli Çıkış</button>
        </div>
      </div>
      <dl className={styles.profileFacts}>
        <div><dt>Bayilik seviyesi · alış fiyatı</dt><dd>{summary?.level_name ? <span className={styles.levelBadge}>{summary.level_name}</span> : '—'}</dd></div>
        <div><dt>Satış rozeti · performans</dt><dd>{badge?.name??'—'}</dd></div>
        <div><dt>Teslim edilen sipariş</dt><dd>{summary?.delivered_count ?? '—'}</dd></div>
        {summary&&Number.isFinite(remainingSales+remainingOrders)&&<div><dt>Rozet hedefi</dt><dd>{remainingOrders||remainingSales?<>{silver?'Altın':'Gümüş'} için kalan {remainingOrders} teslimat ve {money(remainingSales.toFixed(2))} net ciro
          <progress style={{display:'block',width:'100%',accentColor:'#247554'}} aria-label="Rozet ilerlemesi" value={Math.max(0,1-Math.max(remainingOrders/goalOrders,remainingSales/goalSales))} max={1}/></>:'En yüksek satış rozetine ulaştınız.'}</dd></div>}
        <div><dt>Net ciro</dt><dd>{summary ? money(summary.delivered_try) : '—'}</dd></div>
        <div><dt>Bayi kodu</dt><dd>{summary?.code ?? '—'}</dd></div>
        <div><dt>E-posta</dt><dd>{email || '—'}</dd></div>
      </dl>
      {ready&&<button type="button" className={styles.profilePrices} onClick={()=>{setTab('Ürünler');requestAnimationFrame(()=>document.getElementById('bayi-bolumleri')?.scrollIntoView({block:'start'}));}}>Alış fiyatlarım</button>}
    </header>
    {summary&&<DealerGuide name={summary.level_name} current={badge?.name}/>}
    {message && <p role="status" className="notice">{message}</p>}
    {accountWarning && <p role="alert" className={styles.accountWarning}>{accountWarning}</p>}
    {expiredOrderRecovery&&<section className={styles.orderResult} role="alert" aria-label="Sipariş geçmişi kontrolü gerekiyor"><h2>Yeni siparişten önce geçmişi kontrol edin</h2><p>Önceki güvenli tekrar süresi dolmuş. Siparişlerim bölümünde aynı alıcı ve tutara ait bir kayıt oluşup oluşmadığını kontrol edin.</p><div className={styles.actions}><button type="button" className="secondary" disabled={!ready||busy} onClick={()=>setTab('Siparişlerim')}>Siparişlerimi Aç</button>{expiredOrderHistoryChecked?<strong>Geçmiş kontrolü onaylandı.</strong>:<button type="button" disabled={!ready||busy} onClick={acknowledgeExpiredOrderHistory}>Sipariş geçmişini kontrol ettim, devam et</button>}</div></section>}
    {unconfirmedOrder&&<section className={styles.orderResult} aria-label="Sipariş sonucu doğrulanamadı">
      <h2>Son siparişin sonucunu kontrol edin</h2><p>Yanıt alınamadı. Siparişiniz kaydedilmiş olabilir. Aynı siparişi tekrar kontrol ederek tamamlayabilirsiniz; sonuç doğrulanana kadar ürün ve teslimat bilgileri korunur.</p>{pendingOrderSummary&&<p><strong>Bekleyen gönderim:</strong> {pendingOrderSummary}</p>}
      <div className={styles.actions}><button type="button" disabled={busy} onClick={()=>void retryUnconfirmedOrder()}>{busy?'Kontrol Ediliyor…':'Siparişi Doğrula / Yeniden Dene'}</button><button type="button" className="secondary" disabled={busy} onClick={()=>setTab('Siparişlerim')}>Siparişlerimi Göster</button></div>
    </section>}
    {deliveryCandidate&&<DeliveryReuseDialog candidate={deliveryCandidate} busy={busy} onConfirm={confirmOrderDelivery} onCancel={()=>setDeliveryCandidate(null)}/>}
    {currencyChange&&<section id="bayi-para-birimi-onayi" className={styles.box} role="alertdialog" aria-labelledby="bayi-para-birimi-baslik" aria-describedby="bayi-para-birimi-aciklama" tabIndex={-1}>
      <h2 id="bayi-para-birimi-baslik">Sipariş para birimini değiştir</h2>
      <p id="bayi-para-birimi-aciklama">Para birimi {currencyChange.currency} olarak değiştiğinde sepetteki ürünler temizlenecek. Teslimat bilgileriniz korunur.</p>
      <div className={styles.actions}><button type="button" disabled={busy||!ready} onClick={()=>void changePayment(currencyChange.method,currencyChange.currency,true)}>Değiştir ve sepeti temizle</button><button type="button" className="secondary" disabled={busy} onClick={()=>setCurrencyChange(null)}>Vazgeç</button></div>
    </section>}
    {createdOrder&&<section id="bayi-siparis-sonucu" className={styles.orderResult} tabIndex={-1} aria-label="Son oluşturulan sipariş">
  <div><h2>Siparişiniz kaydedildi</h2><p><strong>{createdOrder.order_number}</strong> · {money(createdOrder.total_amount,createdOrder.currency)} · {statuses[createdOrder.status]??createdOrder.status}</p></div>
  {createdOrder.bankTransfer&&createdOrder.status==='PENDING_PAYMENT'&&!orderDetail&&tab==='Siparişlerim'&&<TransferProof orderId={createdOrder.id} dealer/>}
  <div className={styles.actions}>
    {createdOrder.openPayment!==undefined && createdOrder.status==='PENDING_PAYMENT' && orderDetail?.id!==createdOrder.id &&
      <OnlinePayment key={createdOrder.id} orderId={createdOrder.id} dealer autoOpen={createdOrder.openPayment} onAutoOpen={()=>setCreatedOrder(previous=>previous?.id===createdOrder.id?{...previous,openPayment:false}:previous)} onRefresh={()=>void refreshCreatedPayment(createdOrder.id)}/>}
    <button type="button" disabled={busy||!ready} onClick={()=>void openOrder(createdOrder.id)}>Sipariş Detayını Aç</button>
    <button type="button" className="secondary" disabled={busy} onClick={()=>{setCreatedOrder(null);setTab('Yeni Sipariş');requestAnimationFrame(()=>document.getElementById('bayi-urun-secimi')?.focus());}}>Yeni Siparişe Geç</button>
    <button type="button" className="secondary" onClick={()=>setCreatedOrder(null)}>Bildirimi Kapat</button>
  </div>
</section>}
{cancelCandidate&&<section id="bayi-iptal-onayi" className={styles.cancelConfirmation} role="alertdialog" aria-labelledby="bayi-iptal-basligi" aria-describedby="bayi-iptal-aciklamasi" tabIndex={-1}>
  <h2 id="bayi-iptal-basligi">{cancelCandidate.order_number} · Sipariş iptali</h2>
  <p id="bayi-iptal-aciklamasi">Bu siparişi iptal etmek istediğinizi onaylayın. Stok ve varsa kullanılan prim bakiyesi işlem sırasında güncellenir.</p>
  {(!ready||historyError||!orders.some(row=>row.id===cancelCandidate.id&&row.can_cancel))&&<p role="status">Siparişin güncel durumu doğrulanmadan iptal işlemi yapılamıyor. Önce bilgileri yenileyin.</p>}
  <div className={styles.actions}>
    <button type="button" disabled={busy||!ready||!!historyError||!orders.some(row=>row.id===cancelCandidate.id&&row.can_cancel)} onClick={()=>void confirmCancellation()}>{busy?'İşleniyor…':'İptali Onayla'}</button>
    <button type="button" className="secondary" disabled={busy} onClick={()=>setCancelCandidate(null)}>Vazgeç</button>
  </div>
</section>}
    <nav id="bayi-bolumleri" className={styles.tabs} aria-label="Bayi Paneli Bölümleri">{tabs.map(value => <button key={value} type="button" aria-pressed={tab === value} onClick={() => {setDeliveryCandidate(null);setCurrencyChange(null);setCancelCandidate(null);setTab(value);setHistoryStatus('ALL');requestAnimationFrame(()=>document.getElementById(value==='Yeni Sipariş'&&ready?(agreementAccepted?'bayi-siparis-adimi':'bayi-sozlesme'):'bayi-bolumleri')?.scrollIntoView({block:'start'}));}}>{value}{value==='Ekibim'&&chat.count>0?' ('+chat.count+')':''}</button>)}</nav>

    {['Siparişlerim', 'Cari Hesabım', 'Kargo Takibi'].includes(tab) && <section className={styles.box} aria-label="Tarih Filtresi"><div className={styles.grid}><label>Başlangıç Tarihi<input type="date" value={dateFrom} onChange={event => setDateFrom(event.target.value)} /></label><label>Bitiş Tarihi<input type="date" value={dateTo} onChange={event => setDateTo(event.target.value)} /></label><button type="button" className="secondary" onClick={() => { setDateFrom(''); setDateTo(''); }}>Tarihleri Temizle</button><button type="button" onClick={exportHistory} disabled={!ready || busy || !validRange || (!!historyError && ['Siparişlerim','Kargo Takibi'].includes(tab)) || (tab === 'Siparişlerim' ? !shownOrders.length : tab==='Kargo Takibi' ? !shownShipments.length : !shownLedger.length)}>Excel&apos;e Aktar</button></div><p>Filtreler tablolara, sipariş grafiklerine ve Excel raporuna uygulanır. Üstteki hesap bakiyeleri tüm dönemleri kapsar.</p>{!validRange && <p role="alert">Başlangıç Tarihi Bitiş Tarihinden Sonra Olamaz.</p>}</section>}
    {['Siparişlerim','Kargo Takibi'].includes(tab)&&<section className={styles.box} aria-label="Sipariş arama ve durum filtresi">
  <div className={styles.grid}>
    <label>{tab==='Kargo Takibi'?'Sipariş veya takip numarası':'Sipariş, alıcı veya ürün ara'}<input type="search" value={historyQuery} onChange={event=>setHistoryQuery(event.target.value)} placeholder={tab==='Kargo Takibi'?'Sipariş veya takip numarası':'Sipariş, alıcı, ürün, SKU veya takip numarası'}/></label>
    <label>Durum<select value={historyStatus} onChange={event=>setHistoryStatus(event.target.value)}>
      <option value="ALL">Tüm durumlar</option>
      {(tab==='Siparişlerim'?['PENDING_PAYMENT','PAID','PROCESSING','REGISTERED','SHIPPED','DELIVERED','CARRIER_RETURN','REFUNDED','CANCELLED']:['REGISTERED','SHIPPED','DELIVERED','CARRIER_RETURN','FAILED','CANCELLED']).map(value=><option key={value} value={value}>{statuses[value]??value}</option>)}
    </select></label>
    <button type="button" className="secondary" onClick={()=>{setHistoryQuery('');setHistoryStatus('ALL');}}>Aramayı Temizle</button>
  </div>
  <p>{tab==='Siparişlerim'?shownOrders.length:shownShipments.length} kayıt gösteriliyor. Açık ekran 30 saniyede bir yenilenir.</p>
  {historyError&&<div className="notice" role="alert"><p>{historyError} Son yüklenen kayıtlar gösteriliyor. Sipariş iptali ve Excel raporu için güncel bilgileri yeniden alın.</p><button type="button" disabled={busy||accountLoading} onClick={()=>void action(load)}>Siparişleri Yenile</button></div>}
</section>}
{ready&&trackingOrder&&['Siparişlerim','Kargo Takibi'].includes(tab)&&<TrackingPanel key={trackingOrder} orderId={trackingOrder} onClose={()=>setTrackingOrder(null)}/>}
{!ready ? <section className={styles.box}><p role="status">{accountLoading?'Bayi bilgileri yükleniyor…':'Bayi bilgileri alınamadı. Tekrar yüklemeyi deneyin.'}</p><button type="button" disabled={busy||accountLoading} onClick={()=>void action(load)}><PanelSymbol name="refresh"/>Bilgileri Yenile</button></section> : <>
    {tab==='Yeni Sipariş'&&agreementAccepted&&<section id="bayi-siparis-adimi" style={{scrollMarginTop:120}} className={styles.box}>
      <h2>Yeni Sipariş</h2>
      {summary?.agreement && summary.agreement_accepted_at ?
        <><p>Bayilik sözleşmeniz onaylandı.</p>
        {!creationError && <button type="button" onClick={()=>document.getElementById('bayi-form')?.scrollIntoView({block:'start'})}>Sipariş Formuna Geç</button>}</>
        : <p role="status">Sipariş formu, güncel bayilik sözleşmesini onayladığınızda açılır.</p>}
    </section>}
    {tab === 'Siparişlerim' && orderDetail && <OrderDetailPanel order={orderDetail} loadedAt={orderDetailLoadedAt} onClose={()=>setOrderDetail(null)} onUseDelivery={useOrderDelivery}
      onTrack={()=>openTracking(orderDetail.id)} onOpenCommissions={()=>{setTab('Primlerim');requestAnimationFrame(()=>document.getElementById('bayi-prim-ekrani')?.focus());}}/>}
    {tab==='Yeni Sipariş'&&agreementAccepted&&agreementPanel}
    {creationError&&['Yeni Sipariş','Ürünler'].includes(tab)&&<section className={styles.box} aria-label="Ürün fiyatları alınamadı">
      <h2>Fiyat ve stok bilgileri alınamadı</h2><p className="notice" role="alert">{creationError}</p>
      <p>Siparişlerim, Kargo Takibi ve Primlerim bölümlerini kullanabilirsiniz. Yeni sipariş için bayi fiyatlarını ve stok bilgilerini yenileyin.</p>
      <div className={styles.actions}><button type="button" disabled={busy} onClick={()=>void action(refreshCreationOptions)}>Fiyatları ve Stoku Yenile</button>{form.currency!=='TRY'&&<button type="button" className="secondary" disabled={busy} onClick={()=>void changePayment('TRANSFER','TRY')}>TL Fiyatlarına Dön</button>}</div>
    </section>}
    {tab==='Yeni Sipariş'&&ready&&summary&&Number(summary.order_count)===0&&
      <section className={styles.cards} aria-label="Başlangıç adımları">
       <article><h2>1. Sözleşme</h2>{agreementAccepted?'Onaylandı':<button type="button" onClick={showAgreement}>İncele ve onayla</button>}</article>
       <article><h2>2. İlk sipariş</h2><button type="button" disabled={!agreementAccepted} onClick={()=>setTab('Ürünler')}>Ürün ve fiyat seç</button></article>
       <article><h2>3. Prim hesabı</h2>{summary.has_primary_iban?'IBAN kayıtlı':<button type="button" onClick={()=>setTab('Primlerim')}>IBAN bilgilerim</button>}<small>Sipariş için IBAN gerekmez.</small></article>
      </section>}
    {tab==='Yeni Sipariş'&&<AccountSummary ready={ready} loading={accountLoading} orderCount={summary?.order_count} available={accountWarning?[]:available} balances={balances}/>}
    {tab === 'Yeni Sipariş' && !creationError && agreementAccepted && <section id="bayi-form" style={{scrollMarginTop:120}} className={styles.box}><h2><PanelSymbol name="bag"/>Yeni Bayi Siparişi</h2>{!ready ? <p role="status">Sipariş Bilgileri Hazır Değil. Bilgileri Yenile Düğmesini Kullanın.</p> : !summary?.agreement_accepted_at ? <p role="status">Sipariş vermek için güncel bayilik sözleşmesini inceleyip onaylayın.</p> : !summary.level_name ? <p role="status">Sipariş vermek için hesabınıza bir bayi fiyat seviyesi atanması gerekiyor. <Link href="/bayi-portal/destek">Bayi desteğine ulaşın</Link>.</p> : !options.warehouses.length ? <p role="status">Siparişleri hazırlayacak depo şu anda kullanılamıyor. <Link href="/bayi-portal/destek">Bayi desteğine ulaşın</Link>.</p> : !options.products.some(item=>item.amount!==null) ? <p role="status">Seviyenize ait satışa açık ürün fiyatı henüz bulunmuyor. <Link href="/bayi-portal/destek">Bayi desteğine ulaşın</Link>.</p> : <form noValidate onSubmit={event => void create(event)}><fieldset disabled={busy||unconfirmedOrder||expiredOrderHold} className={styles.orderFields}>
      <div className={styles.grid}>{deliveryFieldNames.filter(key=>key!=='addressLine').map(key=><DeliveryField key={key} name={key} value={form[key]} error={deliveryErrors[key]} onChange={value=>change(key,value)}/>)}<label>Ödeme Yöntemi<select value={form.paymentMethod} disabled={busy} onChange={event => void changePayment(event.target.value,event.target.value==='TRANSFER'?form.currency:'TRY')}><option value="TRANSFER">Havale / EFT</option><option value="PAYTR">Online Öde (PayTR)</option><option value="COMMISSION">Kesinleşmiş Primimle Öde</option><option value="COD_CASH">Kapıda Nakit</option><option value="COD_CARD">Kapıda Kart</option></select></label><label>Para Birimi<select disabled={busy||form.paymentMethod!=='TRANSFER'} value={form.currency} onChange={event=>void changePayment(form.paymentMethod,event.target.value)}><option value="TRY">TL</option><option value="EUR">Euro</option><option value="USD">Dolar</option></select></label>{form.currency!=='TRY'&&<p>Ortak Kur: 1 {form.currency} = {options.exchangeRate} TL · Sipariş Kaydında Güncel Kur Doğrulanır.</p>}{form.paymentMethod.startsWith('COD_')&&<label>Kapıda Ödeme Hizmet Bedeli (TL)<input id="bayi-cod-service-fee" type="number" min="0" max="9999999999.99" step="0.01" required aria-invalid={feeError?true:undefined} aria-describedby={feeError?'bayi-cod-fee-error':undefined} value={codServiceFee} onChange={e=>{setCodServiceFee(e.target.value);setFeeError('');}}/>{feeError&&<small id="bayi-cod-fee-error" className={styles.fieldError}>{feeError}</small>}</label>}{form.paymentMethod.startsWith('COD_')&&<div role="note" style={{gridColumn:'1 / -1',padding:16,border:'1px solid #cbd5e1',borderRadius:8,background:'#f8fafc',color:'#0f172a'}}><strong>Aras Kapıda Ödeme</strong><p>Tahsilat: {form.paymentMethod==='COD_CARD'?'Kredi Kartı':'Nakit'} · Kargo Ücreti: Gönderici Ödemeli</p><p>Ürünler Ve Hizmet Bedeli Müşteriden Birlikte Tahsil Edilir.</p></div>}<div className={styles.full}><DeliveryField name="addressLine" value={form.addressLine} error={deliveryErrors.addressLine} onChange={value=>change('addressLine',value)}/></div></div>
      <label className={styles.whatsappConsent}><input type="checkbox" checked={whatsappOrderUpdates} onChange={event=>setWhatsappOrderUpdates(event.target.checked)}/> Alıcı bu numaraya WhatsApp sipariş bildirimleri gönderilmesini onayladı.</label>
      <label>Sipariş açıklaması (isteğe bağlı)<textarea maxLength={1000} value={orderDescription} onChange={event=>setOrderDescription(event.target.value)}/><small>Bu açıklama sipariş ekibine iletilir.</small></label>
      {form.currency==='TRY'&&<BulkPurchase products={options.products} reply={(id,decision)=>void action(async()=>{
        await api('/dealer-portal/bulk-quotes/'+id+'/'+decision,{method:'POST'});
        await refreshCreationOptions();
        setMessage(decision==='ACCEPTED'?'Teklif kabul edildi. Adedi kontrol edip sepete ekleyin.':'Teklif reddedildi.');
      })} disabled={busy||unconfirmedOrder} add={(p,qty,id,amount)=>{
        if(productDraftPending()||items.some(i=>!i.bulkPriceId))return setMessage('Toplu alım için normal ürün girişini ve sepeti temizleyin.');
        if(items.some(i=>i.productId===p.id))return setMessage('Adedi değiştirmek için önce toplu alım satırını çıkarın.');
        if(p.available_quantity!==undefined&&qty>p.available_quantity)return setMessage('Stok yetersiz.');
        setItems(rows=>[...rows,{productId:p.id,quantity:qty,unitAmount:amount,baseAmount:amount,currency:'TRY',bulkPriceId:id}]);
        setMessage('Toplu stok alımı sepete eklendi.');
      }}/>}
      {product&&<section className={styles.box}><h3>{product.name} · Seviyene Özel Alım Fiyatları</h3>{product.available_quantity!==undefined&&<p>Satılabilir stok {product.available_quantity} adet</p>}<p>Adet fiyatı · {product.amount!==null?money(product.amount,product.currency || form.currency):'Tanımlanmamış'}</p></section>}
      <h3 id="bayi-urun-secimi" tabIndex={-1}>{editingItemId?'Sepetteki Ürünü Düzenle':'Ürün Ekle'}</h3>{product&&<div style={{maxWidth:160}}><DealerPhoto product={product}/></div>}<div className={styles.grid}><label>Ürün<select value={form.productId} onChange={event => { change('productId', event.target.value); setPriceOverride('');setPackSize(1); }}><option value="">Ürün Seçin</option>{options.products.filter(row => row.amount !== null).map(row => <option key={row.id} value={row.id}>{row.name} · {money(row.amount!, row.currency || 'TRY')}</option>)}</select></label><label>{packSize===1?'Adet':'Paket Adedi'}<input type="number" min="1" max="100000" value={form.quantity} onChange={event => change('quantity', Number(event.target.value))} /></label><label>{packSize===1?'Satış Birim Fiyatı':'Satış Paket Toplam Fiyatı'}<input type="number" min={selectedBase ?? 0} step="0.01" value={priceOverride} placeholder={selectedBase ?? 'Önce Ürün Seçin'} onChange={event => setPriceOverride(event.target.value)} /></label><div className={styles.actions}>{packSize>1&&Number.isInteger(form.quantity)&&form.quantity>0&&<small>{form.quantity} Paket × {packSize} Adet = {form.quantity*packSize} Adet · Tek Sipariş</small>}<button type="button" disabled={busy} onClick={() => addItem()}>{editingItemId?'Değişikliği Kaydet':'Siparişe Ekle'}</button>{(editingItemId||form.productId||priceOverride||form.quantity!==1||packSize!==1)&&<button type="button" className="secondary" onClick={cancelItemEdit}>{editingItemId?'Düzenlemeden Vazgeç':'Ürün Girişini Temizle'}</button>}{form.productId&&!editingItemId&&<small>Seçili ürün henüz sepete eklenmedi. Siparişe Ekle düğmesini kullanın.</small>}</div></div>
      <h3 id="bayi-sepet" tabIndex={-1} style={{scrollMarginTop:120}}><PanelSymbol name="bag"/>Sepetim · {items.length} ürün çeşidi</h3>
      <div className={styles.table}><table><thead><tr><th>Ürün</th><th>Ürün Adedi</th><th>Satış Fiyatı</th><th>Satır Toplamı</th><th>İşlem</th></tr></thead><tbody>{items.map(row => <tr key={row.productId}><td>{options.products.find(p => p.id === row.productId)?.name}{row.bulkPriceId&&<small> · Toplu stok alımı</small>}{cartIssues[row.productId]&&<p className={styles.fieldError} role="status">{cartIssues[row.productId].message}</p>}</td><td><input aria-label={`${options.products.find(p => p.id === row.productId)?.name ?? 'Ürün'} Adedi`} type="number" min={row.packSize??1} step={row.packSize??1} max="100000" value={row.quantity} disabled={busy||Boolean(row.bulkPriceId)||editingItemId===row.productId} onChange={event => updateQuantity(row.productId, Number(event.target.value))} />{row.packSize&&<small>{row.quantity/row.packSize} Paket × {row.packSize} Adet = {row.quantity} Adet</small>}</td><td>{row.packSize?`${row.packSize}’li Paket: `:''}{money(row.packAmount??row.unitAmount, row.currency)}</td><td>{money(lineTotal(row), row.currency)}</td><td><div className={styles.actions}>{!row.bulkPriceId&&<button type="button" className="secondary" disabled={busy} onClick={()=>editItem(row)}>Düzenle</button>}<button type="button" className="secondary" disabled={busy} onClick={() => {setItems(current => current.filter(item => item.productId !== row.productId));if(editingItemId===row.productId)cancelItemEdit();}}>Çıkar</button></div></td></tr>)}{!items.length && <tr><td colSpan={5}>Henüz Ürün Eklenmedi.</td></tr>}</tbody></table></div><div className={styles.actions}>{totals.map(row=>{const checkout=dealerCheckoutTotal(row.amount,form.paymentMethod,codServiceFee);return <strong key={row.currency}>Ürünler: {money(row.amount,row.currency)} · Hizmet: {checkout?money(checkout.fee,row.currency):'Geçerli bedel girin'} · Toplam: {checkout?(checkout.withinLimit?money(checkout.total,row.currency):'Tutar sınırı aşıldı'):'Bedeli kontrol edin'}</strong>;})}{!cartNeedsReview&&estimatedMargin.map(row => <strong key={row.currency}>Tahmini Bayi Primi: {money(row.amount,row.currency)}</strong>)}<small>{cartNeedsReview?'Prim tahmini için işaretli sepet satırlarını gözden geçirin.':'Seviye fiyatının üstündeki farktır. Prim teslimatta kesinleşir.'}</small>
{form.paymentMethod==='COMMISSION'&&<div className={styles.paymentSummary} role="status">
  <button type="button" className="secondary" disabled={busy||checkingBalance||accountLoading} onClick={()=>void refreshAccountSummary()}>Prim Bakiyesini Yenile</button>
  {balanceUnavailable?<p>{checkingBalance||accountLoading?'Prim bakiyesi kontrol ediliyor…':'Bakiye doğrulanamadı. Bakiyeyi yenileyin veya başka bir ödeme yöntemi seçin.'}</p>:<>
  <strong>Kullanılabilir prim {money(commissionBalance)}</strong>
  {insufficientCommission?<p>Bu sipariş için {money(commissionRemainder.slice(1))} prim eksik. Başka bir ödeme yöntemi seçebilirsiniz.</p>:<p>Sipariş sonrası kullanılabilir prim {money(commissionRemainder)}</p>}
  <small>Kaydetme sırasında güncel bakiye yeniden kontrol edilir.</small></>}
</div>}
<button type="submit" disabled={busy || cartNeedsReview || !items.length || currencyChange !== null || balanceUnavailable || insufficientCommission || editingItemId !== null}>{busy ? 'İşleniyor…' : form.paymentMethod==='PAYTR' ? 'Siparişi Oluştur ve Öde' : 'Siparişi Oluştur'}</button></div></fieldset>
    </form>}</section>}
    {tab==='Ürünler'&&!agreementAccepted&&<section className={styles.box}>
      <p>Sözleşmeyi onayladıktan sonra sipariş verebilirsiniz.</p>
      <button type="button" onClick={showAgreement}>Bayilik Sözleşmesine Git</button>
    </section>}
    {tab === 'Ürünler' && !creationError && <ProductCatalog canOrder={agreementAccepted} products={options.products} currency={form.currency} busy={busy||unconfirmedOrder} onSingle={row=>addItem(row)}
      onPack={selectCatalogPack}/>}
    {tab === 'Siparişlerim' && <section className={styles.box}><h2><PanelSymbol name="bag"/>Siparişlerim</h2>
      <div className={styles.table}><table className={styles.orderHistory}><thead><tr><th>Sipariş</th><th>Alıcı ve ürünler</th><th>Tutar</th><th>Durum</th><th>İşlemler</th></tr></thead><tbody>
        {shownOrders.map(row=><tr key={row.id}>
          <td><button type="button" className="secondary" disabled={busy} onClick={()=>void openOrder(row.id)}>{row.order_number} · Detay</button>{row.dealer_invoice&&<button type="button" disabled={busy} onClick={()=>void action(async()=>{const pdf=await api<{ready:boolean;url?:string}>('/dealer-portal/orders/'+row.id+'/invoice/pdf',{cache:'no-store'});if(!pdf.ready||!pdf.url)return setMessage('Fatura PDF hazırlanıyor. Biraz sonra tekrar deneyin.');window.location.assign(pdf.url);})}>Faturamı aç / indir</button>}<small>{date(row.created_at)}</small></td>
          <td><strong>{row.recipient_name||'Alıcı bilgisi bulunamadı'}</strong>
            {row.items?.length?<ul className={styles.orderProducts}>{dealerOrderProductLines(row).map(item=><li key={item.key}><span>{item.product_name}</span><b>{item.quantity} adet</b></li>)}</ul>:<small>Ürün bilgileri için detayı açın.</small>}
          </td>
          <td>{money(row.total_amount,row.currency)}{refundSummary(row)}{!!row.pending_refund_quantity&&<small>{row.pending_refund_quantity} adet için finans iadesi bekleniyor.</small>}</td>
          <td><span className={styles.statusBadge}>{statuses[row.status]??row.status}</span>{row.fulfillment_hold&&<small>Onaylı iade nedeniyle bekletiliyor</small>}{row.tracking_number&&<small>Takip: {row.tracking_number}</small>}</td>
          <td><div className={styles.orderActions}>
            {['REGISTERED','SHIPPED','DELIVERED','CARRIER_RETURN'].includes(row.status)&&<button type="button" className="secondary" onClick={()=>openTracking(row.id)}>Kargo Hareketleri</button>}
            {row.can_cancel&&<button type="button" disabled={busy||!ready||!!historyError} onClick={()=>{setDeliveryCandidate(null);setCurrencyChange(null);setCancelCandidate(row);requestAnimationFrame(()=>document.getElementById('bayi-iptal-onayi')?.focus());}}>Siparişi İptal Et</button>}
          </div></td>
        </tr>)}
        {!shownOrders.length&&<tr><td colSpan={5}>Seçilen filtrelere uygun sipariş bulunmuyor.</td></tr>}
      </tbody></table></div>
    </section>}
    {tab === 'Siparişlerim' && <div><div className="chart-controls"><label>Grafik Para Birimi<select value={chartCurrency} onChange={e=>setChartCurrency(e.target.value)}>{[...new Set(['TRY',...orders.map(row=>row.currency)])].map(c=><option key={c} value={c}>{c}</option>)}</select></label></div><div className="analytics-grid"><MetricChart loading={!ready&&!message} unavailable={!ready&&!!message} title="Aylık Sipariş Tutarlarım" description="Son 6 Ay · Tablo Filtresi Uygulanır · Kısmi İadeler Düşülür · İptal Ve Tam İadeler Hariç" currency={chartCurrency} data={monthlySeries(shownOrders.filter(row=>!['CANCELLED','REFUNDED'].includes(row.status)).map(row=>({created_at:row.created_at,amount:row.net_amount??row.total_amount,currency:row.currency})),chartCurrency,dateTo?new Date(dateTo+'T12:00:00+03:00'):new Date())}/><MetricChart loading={!ready&&!message} unavailable={!ready&&!!message} title="Sipariş Durumlarım" description="Tablodaki Tarih Filtresine Göre · Tüm Para Birimlerinde Sipariş Adedi" variant="ring" data={Object.entries(shownOrders.reduce<Record<string,number>>((map,row)=>{const label=statuses[row.status]??row.status;map[label]=(map[label]??0)+1;return map;},{})).map(([label,value])=>({label,value}))}/></div></div>}
    {tab === 'Kargo Takibi' && <section className={styles.box}><h2><PanelSymbol name="truck"/>Kargo Kayıtlarım</h2><p>Şube kabulü sonrasında alınan takip numarası ve son kargo durumu burada gösterilir. Ayrıntılar için hareketleri açın.</p><div className={styles.table}><table><thead><tr><th>Sipariş</th><th>Kayıt Tarihi</th><th>Kargo Firması</th><th>Takip Numarası</th><th>Kayıt Durumu</th><th>Son Kontrol</th></tr></thead><tbody>{shownShipments.map(row => <tr key={row.id}><td>{row.order_number}{row.order_id&&<button type="button" className="secondary" onClick={()=>{if(row.order_id)openTracking(row.order_id);}}>Hareketleri Gör</button>}</td><td>{date(row.created_at)}</td><td>{row.provider==='aras'?'Aras Kargo':row.provider}</td><td>{row.tracking_number || 'Henüz Oluşmadı'}</td><td>{statuses[row.status] ?? row.status}</td><td>{row.tracking_checked_at?date(row.tracking_checked_at):'Henüz Kontrol Edilmedi'}{row.tracking_error&&<small>{row.tracking_error}</small>}</td></tr>)}{!shownShipments.length && <tr><td colSpan={6}>Seçilen filtrelere uygun kargo kaydı bulunmuyor.</td></tr>}</tbody></table></div></section>}
    {tab === 'Ekibim' && <DealerTeam inbox={chat}/>}
    {tab === 'Mağazam' && ready && <TeamStore/>}
    {tab === 'Primlerim' && <><NetworkOffsets/><WalletPanel view={walletView} onViewChange={setWalletView} hasPrimaryIban={summary?.has_primary_iban} onChange={()=>void refreshAccountSummary()} onOpenOrder={id=>void openOrder(id)}/></>}
    {tab === 'Cari Hesabım' && <section className={styles.box}><h2><PanelSymbol name="wallet"/>Cari Hesap Hareketlerim</h2><div className={styles.table}><table><thead><tr><th>Tarih</th><th>İşlem</th><th>Tutar</th><th>Açıklama</th></tr></thead><tbody>{shownLedger.map(row => <tr key={row.id}><td>{date(row.created_at)}</td><td>{row.direction === 'DEBIT' ? 'Borç' : 'Alacak'}</td><td>{money(row.amount, row.currency)}</td><td>{row.description || '—'}</td></tr>)}{!shownLedger.length && <tr><td colSpan={4}>Seçilen Tarihlerde Cari Hareket Bulunmuyor.</td></tr>}</tbody></table></div></section>}
    </>}
  </main>;
}
