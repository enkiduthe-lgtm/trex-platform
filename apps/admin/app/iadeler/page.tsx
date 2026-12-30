"use client";
import { PanelSymbol } from "../components/panel-symbol";
import { FormEvent, useEffect, useRef, useState } from "react";
import { AdminNav } from "../components/admin-nav";
import { api } from "../lib/api";
import { downloadXlsx } from '../lib/xlsx';
import { createActionLock, createRequestGate } from '../lib/async-controls';
import { financeDateTime } from '../lib/finance-report';
import { notifyPanelError } from '../lib/panel-feedback';
type Item = { id: string; product_name: string; sku: string; quantity: number };
type ReturnRow = {
  payment_provider: string;
  pre_shipment: boolean;
  pre_shipment_full_order: boolean;
  pre_shipment_partial_allowed: boolean;
  id: string;
  status: string;
  reason: string;
  requested_at: string;
  order_number: string;
  refundable_amount: string;
  available_refund_amount: string | null;
  currency: string;
  item_count: string;
  items: Item[];
  refund_amount: string | null;
  refund_currency: string | null;
  refund_account_name: string | null;
  last_action: string | null;
  last_action_at: string | null;
  last_action_actor_email: string | null;
};
type Warehouse = { id: string; name: string; code: string };
type Account = {
  id: string;
  name: string;
  currency: string;
};
const labels: Record<string, string> = {
  REQUESTED: "Talep alındı",
  APPROVED: "Onaylandı",
  RECEIVED: "Depoya ulaştı",
  INSPECTED: "İncelendi",
  REFUNDED: "İade ödendi",
  REJECTED: "Reddedildi",
  CANCELLED: "İptal",
};
const actionLabels: Record<string, string> = {
  'return.requested': 'Talep alındı',
  'return.approved': 'Onaylandı',
  'return.rejected': 'Reddedildi',
  'return.received': 'Depoya teslim alındı',
  'return.inspected': 'Stok incelemesi tamamlandı',
  'return.inspected_before_shipment': 'Gönderim öncesi iptal, stok rezervasyonu bırakıldı',
  'return.cancelled_before_shipment': 'Tahsilat yokken gönderim öncesi iptal edildi',
  'return.refunded': 'İade kaydedildi',
  'return.shipping_fee.deducted': 'Kargo ücreti primden kesildi',
};
const money = (v: string, c: string) =>
  Number(v).toLocaleString("tr-TR", { style: "currency", currency: c });
const noActions = { review: false, warehouse: false, refund: false };
type Access = typeof noActions;
type ReturnTotals = { count: number; open: number; overdue: number; refundedTry: string };
type ReturnPage = { rows: ReturnRow[]; next: string | null; totals: ReturnTotals | null };

function fetchReturns(query: string, status: string, before?: string) {
  const params = new URLSearchParams({ page: "1" });
  if (query.trim()) params.set("q", query.trim());
  if (status !== "ALL") params.set("status", status);
  if (before) params.set("before", before);
  return api<ReturnPage>(`/returns/admin?${params}`);
}

export default function Returns() {
  const [rows, setRows] = useState<ReturnRow[]>([]),
    [warehouses, setWarehouses] = useState<Warehouse[]>([]),
    [accounts, setAccounts] = useState<Account[]>([]),
    [message, setMessage] = useState(""),
    [notes, setNotes] = useState<Record<string, string>>({}),
    [dispositions, setDispositions] = useState<Record<string, string>>({}),
    [itemDispositions, setItemDispositions] = useState<Record<string, string>>({}),
    [warehouseIds, setWarehouseIds] = useState<Record<string, string>>({}),
    [refunds, setRefunds] = useState<Record<string, string>>({}),
    [accountIds, setAccountIds] = useState<Record<string, string>>({}),
    [busy, setBusy] = useState<string | null>(null),
    [query, setQuery] = useState(""),
    [status, setStatus] = useState("ALL");
  const [access, setAccess] = useState<Access>(noActions);
  const [optionsLoading,setOptionsLoading]=useState(true);
  const [optionsError,setOptionsError]=useState('');
  const [loading, setLoading] = useState(true);
  const [listReady, setListReady] = useState(false);
  const [next, setNext] = useState<string | null>(null);
  const [totals, setTotals] = useState<ReturnTotals | null>(null);
  const actionLock = useRef(createActionLock());
  const requestGate = useRef(createRequestGate());
  const optionsGate = useRef(createRequestGate());
  const alive=useRef(false),optionsInFlight=useRef(false);
  const current=useRef({access,loading,listReady,optionsLoading,rows,warehouses,accounts,query,status});
  current.current={access,loading,listReady,optionsLoading,rows,warehouses,accounts,query,status};
  async function load(confirmation = '', before?: string) {
    if(!alive.current)return;
    const ticket = requestGate.current.begin();
    setLoading(true);
    current.current.loading=true;
    if (!before) setListReady(false);
    if (!before) current.current.listReady=false;
    try {
      const result = await fetchReturns(query, status, before);
      if (!alive.current || !requestGate.current.isCurrent(ticket)) return;
      setRows(previous => before ? [...previous, ...result.rows.filter(row => !previous.some(item => item.id === row.id))] : result.rows);
      setNext(result.next);
      if (!before) setTotals(result.totals);
      setListReady(true);
      if (confirmation) setMessage(confirmation);
    } catch (error) {
      if (!alive.current || !requestGate.current.isCurrent(ticket)) return;
      setMessage([confirmation, error instanceof Error ? error.message : 'İade bilgileri yüklenemedi.'].filter(Boolean).join(' '));
    } finally {
      if (alive.current && requestGate.current.isCurrent(ticket)) setLoading(false);
    }
  }

  async function loadOptions() {
    if(!alive.current||optionsInFlight.current)return;
    optionsInFlight.current=true;
    const ticket = optionsGate.current.begin();
    setOptionsLoading(true);setOptionsError('');current.current.optionsLoading=true;
    try {
      const { user: { role } } = await api<{user: {role: string}}>('/auth/me');
      if(!alive.current||!optionsGate.current.isCurrent(ticket))return;
      const profile = role === 'ADMIN'
        ? await api<{configured: boolean; grants: string[] | null}>('/admin/access/me')
        : undefined;
      if(!alive.current||!optionsGate.current.isCurrent(ticket))return;
      if(role==='ADMIN'&&(!profile||typeof profile.configured!=='boolean'||!(profile.grants===null||Array.isArray(profile.grants)&&profile.grants.every(grant=>typeof grant==='string'))))throw new Error('İade işlem yetkileri doğrulanamadı.');
      const mayApprove = role === 'SUPER_ADMIN' || (role === 'ADMIN' &&
        (!profile?.configured || Boolean(profile.grants?.includes('RETURNS.VIEW') && profile.grants.includes('RETURNS.APPROVE'))));
      const canInspect = mayApprove || role === 'WAREHOUSE';
      const canRefund = mayApprove || role === 'FINANCE';
      const [locations, finance] = await Promise.allSettled([
        canInspect ? api<Warehouse[]>('/returns/admin/inspection-warehouses') : Promise.resolve([]),
        canRefund ? api<Account[]>('/returns/admin/refund-accounts') : Promise.resolve([]),
      ]);
      if (!alive.current || !optionsGate.current.isCurrent(ticket)) return;
      setAccess({review: mayApprove, warehouse: canInspect, refund: canRefund});
      setWarehouses(locations.status === 'fulfilled' ? locations.value : []);
      setAccounts(finance.status === 'fulfilled' ? finance.value : []);
      const warning = [locations.status === 'rejected' ? 'Depolar yüklenemedi.' : '', finance.status === 'rejected' ? 'Finans hesapları yüklenemedi.' : ''].filter(Boolean).join(' ');
      setOptionsError(warning);
    } catch (error) {
      if (!alive.current || !optionsGate.current.isCurrent(ticket)) return;
      setAccess(noActions);
      setWarehouses([]);
      setAccounts([]);
      setOptionsError(error instanceof Error ? error.message : 'İade işlem yetkileri yüklenemedi.');
    } finally {
      if(optionsGate.current.isCurrent(ticket))optionsInFlight.current=false;
      if(alive.current&&optionsGate.current.isCurrent(ticket))setOptionsLoading(false);
    }
  }
  useEffect(() => {
    alive.current=true;
    void loadOptions();
    const visible=()=>{if(document.visibilityState==='visible'&&!actionLock.current.isLocked())void loadOptions();};
    const timer=window.setInterval(visible,60_000);
    window.addEventListener('focus',visible);document.addEventListener('visibilitychange',visible);
    const gate = optionsGate.current;
    return () => {alive.current=false;optionsInFlight.current=false;gate.invalidate();window.clearInterval(timer);window.removeEventListener('focus',visible);document.removeEventListener('visibilitychange',visible);};
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => void load(), query ? 250 : 0);
    const gate = requestGate.current;
    return () => {
      clearTimeout(timer);
      gate.invalidate();
    };
  }, [query, status]);
  function changeFilter(update: () => void) {
    requestGate.current.invalidate();
    setLoading(true);
    setListReady(false);
    current.current.loading=true;current.current.listReady=false;
    setMessage("");
    update();
  }
  const shown = listReady ? rows : [];
  const controlsDisabled=busy!==null||loading||!listReady||optionsLoading;
  const summary = listReady ? totals : null;
  const note = (id: string) => notes[id] ?? "";
  const setNote = (id: string, value: string) =>
    setNotes((current) => ({ ...current, [id]: value }));
  async function exportReturns() {
    const context=current.current;
    if (!alive.current||!context.rows.length||context.loading||!context.listReady||!actionLock.current.acquire()) return;
    const ticket=requestGate.current.begin();
    setBusy('export');
    setMessage("");
    try {
      const exportRows = new Map<string, ReturnRow>();
      let before: string | undefined;
      do {
        const page = await fetchReturns(context.query, context.status, before);
        if(!alive.current||!requestGate.current.isCurrent(ticket))return;
        for (const row of page.rows) exportRows.set(row.id, row);
        before = page.next ?? undefined;
      } while (before);
      if (!exportRows.size) { setMessage('Dışa aktarılacak iade bulunamadı.'); return; }
      downloadXlsx('trex-iadeler.xlsx', 'İadeler', [
        ['Sipariş no', 'Durum', 'Neden', 'Ürünler', 'İade tutarı', 'Para birimi', 'Ödenen tutar', 'Ödeme hesabı', 'Talep tarihi'],
        ...Array.from(exportRows.values(), row => [
          row.order_number,
          labels[row.status] ?? row.status,
          row.reason,
          row.items.map(item => `${item.product_name} × ${item.quantity}`).join(' | '),
          Number(row.refundable_amount),
          row.currency,
          row.refund_amount === null ? '' : Number(row.refund_amount),
          row.refund_account_name ?? '',
          financeDateTime(row.requested_at),
        ]),
      ]);
    } catch (error) {
      if(alive.current&&requestGate.current.isCurrent(ticket))setMessage(error instanceof Error ? error.message : 'Excel dosyası hazırlanamadı.');
    } finally {
      if(alive.current)setBusy(null);
      actionLock.current.release();
    }
  }
  async function act(id: string, action: string, body: unknown = {}) {
    const context=current.current;
    const permitted = action === 'approve' || action === 'reject' ? context.access.review
      : action === 'refund' ? context.access.refund : ['receive','inspection','cancel-before-shipment'].includes(action)&&context.access.warehouse;
    if (!permitted) return;
    const row=context.rows.find(row=>row.id===id);
    const stages:Record<string,string[]>={approve:['REQUESTED'],reject:['REQUESTED','APPROVED'],receive:['APPROVED'],inspection:['RECEIVED'], 'cancel-before-shipment':['APPROVED'],refund:['INSPECTED']};
    if(!alive.current||context.loading||!context.listReady||context.optionsLoading||!row||!stages[action]?.includes(row.status))return;
    if(action==='cancel-before-shipment'&&!row.pre_shipment)return;
    const input=body as {warehouseId?:string;accountId?:string;amount?:number};
    if(action==='inspection'&&!context.warehouses.some(warehouse=>warehouse.id===input.warehouseId)){const message='Güncel ve kullanılabilir bir iade deposu seçin.';setMessage(message);notifyPanelError(message,409);return;}
    if(action==='refund'&&row.payment_provider!=='dealer_commission'&&!context.accounts.some(account=>account.id===input.accountId&&account.currency===row.currency)){const message='İade para birimine uygun güncel bir ödeme hesabı seçin.';setMessage(message);notifyPanelError(message,409);return;}
    if (!actionLock.current.acquire()) return;
    const ticket=requestGate.current.begin();
    setBusy(`${id}:${action}`);
    setMessage("");
    try {
      await api(`/returns/${id}/${action}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      if(alive.current&&requestGate.current.isCurrent(ticket))await load("İade işlemi kaydedildi.");
    } catch (error) {
      if(alive.current&&requestGate.current.isCurrent(ticket))await load(`${error instanceof Error ? error.message : 'İşlem sonucu doğrulanamadı.'} Tekrar göndermeden önce güncel iade durumunu kontrol edin.`);
    } finally {
      if(alive.current)setBusy(null);
      actionLock.current.release();
    }
  }
  const submit = (
    event: FormEvent,
    id: string,
    action: string,
    body: unknown,
  ) => {
    event.preventDefault();
    void act(id, action, body);
  };
  return (
    <main>
      <AdminNav />
      <section>
        <p>SİPARİŞ / İADE VE DEĞİŞİM</p>
        <h1><PanelSymbol name="return"/>İade operasyonları</h1>
        <p>
          Akış: talep → onay → depoya kabul → inceleme/stok ayrımı → finans
          iadesi. Her işlem kayıt altına alınır.
        </p>
        {message && <p role="status">{message}</p>}
        {optionsLoading&&<p role="status">İade yetkileri ve işlem seçenekleri kontrol ediliyor…</p>}
        {optionsError&&<div className="notice" role="alert"><p>{optionsError} İlgili işlem için seçenekleri yeniden yükleyin.</p><button type="button" disabled={optionsLoading||busy!==null} onClick={()=>void loadOptions()}>İade Yetkilerini Ve Seçeneklerini Yenile</button></div>}
        <button type="button" className="secondary" disabled={loading || busy !== null || optionsLoading} onClick={() => { setMessage(""); void load(); void loadOptions(); }}>İade listesini yenile</button>
        <div className="cards">
          <article>
            <p>AÇIK İADE</p>
            <h2>{summary?.open ?? "—"}</h2>
          </article>
          <article>
            <p>FİLTREYE UYAN İADELER</p>
            <h2>{summary?.count ?? "—"}</h2>
          </article>
          <article>
            <p>ÖDENEN TL İADE</p>
            <h2>{summary ? money(summary.refundedTry, "TRY") : "—"}</h2>
          </article>
          <article>
            <p>24 SAATİ AŞAN</p>
            <h2>{summary?.overdue ?? "—"}</h2>
            <p>Öncelikli işlem</p>
          </article>
        </div>
        <div className="period-toolbar">
          <input
            value={query}
            onChange={(event) => changeFilter(() => setQuery(event.target.value))}
            aria-label="Sipariş numarası, iade nedeni veya durum ara"
            maxLength={200}
            disabled={busy !== null}
            placeholder="Sipariş no veya neden ara"
          />
          <select
            value={status}
            onChange={(event) => changeFilter(() => setStatus(event.target.value))}
            aria-label="İade durumu"
            disabled={busy !== null}
          >
            <option value="ALL">Tüm durumlar</option>
            <option value="ATTENTION">24 saati aşan açık iadeler</option>
            {Object.entries(labels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <button type="button" disabled={!shown.length || loading || busy !== null} onClick={() => void exportReturns()}>
            {busy === "export" ? "Excel hazırlanıyor…" : "Excel’e Aktar"}
          </button>
        </div>
        <div className="cards">
          {shown.length ? (
            shown.map((row) => {
              const warehouseId =
                warehouseIds[row.id] ?? warehouses[0]?.id ?? "";
              const disposition = dispositions[row.id] ?? "SELLABLE";
              const itemDisposition = (item: Item) => itemDispositions[`${row.id}:${item.id}`] ?? disposition;
              const financeAccounts = accounts.filter(
                (account) => account.currency === row.currency,
              );
              const accountId =
                accountIds[row.id] ?? financeAccounts[0]?.id ?? "";
              const availableRefund = row.available_refund_amount ?? row.refundable_amount;
              const refund = refunds[row.id] ?? availableRefund;
              const walletRefund = row.payment_provider === "dealer_commission";
              return (
                <article key={row.id}>
                  <p>
                    {labels[row.status] ?? row.status} ·{" "}
                    {financeDateTime(row.requested_at)}
                  </p>
                  <h2>{row.order_number}</h2>
                  <p>
                    {row.items
                      .map((item) => `${item.product_name} × ${item.quantity}`)
                      .join(", ") || `${row.item_count} ürün`}
                  </p>
                  <p>Neden: {row.reason}</p>
                  {row.pre_shipment&&row.status!=='CANCELLED'&&<p>Gönderilmedi: Paket/kargo kaydı yok. İade gönderim öncesi tamamlandığında aktif stok rezervasyonu bırakılır; tahsil edilmişse finans iadesi ayrıca yapılır.</p>}
                  {row.last_action && <p>Son işlem: {actionLabels[row.last_action] ?? 'İade kaydı güncellendi'} · {row.last_action_actor_email ?? "Sistem"} · {row.last_action_at ? financeDateTime(row.last_action_at) : "—"}</p>}
                  {row.status === "REQUESTED" && access.review && (
                    <form
                      onSubmit={(event) =>
                        submit(event, row.id, "approve", {
                          notes: note(row.id) || undefined,
                        })
                      }
                    >
                      <label>
                        Onay notu
                        <input
                          value={note(row.id)}
                          onChange={(event) =>
                            setNote(row.id, event.target.value)
                          }
                        />
                      </label>
                      <div className="button-row">
                        <button disabled={controlsDisabled}>İadeyi onayla</button>
                        <button
                          type="button"
                          className="secondary"
                          disabled={controlsDisabled}
                          onClick={() =>
                            void act(row.id, "reject", {
                              notes: note(row.id) || undefined,
                            })
                          }
                        >
                          Reddet
                        </button>
                      </div>
                    </form>
                  )}
                  {row.status === "APPROVED" && access.warehouse && row.pre_shipment && (row.pre_shipment_full_order || row.pre_shipment_partial_allowed) && (
                    <button disabled={controlsDisabled} onClick={() => void act(row.id,"cancel-before-shipment")}>
                      {row.pre_shipment_full_order ? "Gönderilmeden iptali tamamla" : "Gönderim öncesi kısmi iadeyi tamamla"}
                    </button>
                  )}
                  {row.status === "APPROVED" && access.warehouse && row.pre_shipment && !row.pre_shipment_full_order && !row.pre_shipment_partial_allowed && (
                    <p role="alert">Tahsil edilmemiş siparişte gönderim öncesi kısmi iade yapılamaz. İade kalemlerini kontrol edip tüm sipariş için iade kaydı açın.</p>
                  )}
                  {row.status === "APPROVED" && access.warehouse && !row.pre_shipment && (
                    <button disabled={controlsDisabled} onClick={() => void act(row.id,"receive",{notes:note(row.id)||undefined})}>Depoya teslim al</button>
                  )}
                  {row.status === "RECEIVED" && access.warehouse && (
                    <form
                      onSubmit={(event) =>
                        submit(event, row.id, "inspection", {
                          warehouseId,
                          disposition,
                          items: row.items.map((item) => ({ returnItemId:item.id, disposition:itemDisposition(item) })),
                          notes: note(row.id) || undefined,
                        })
                      }
                    >
                      <label>
                        İade deposu
                        <select
                          required
                          value={warehouseId}
                          onChange={(event) =>
                            setWarehouseIds((current) => ({
                              ...current,
                              [row.id]: event.target.value,
                            }))
                          }
                        >
                          <option value="">Depo seçin</option>
                          {warehouses.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name} · {item.code}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Varsayılan stok durumu
                        <select
                          value={disposition}
                          onChange={(event) =>
                            setDispositions((current) => ({
                              ...current,
                              [row.id]: event.target.value,
                            }))
                          }
                        >
                          <option value="SELLABLE">Satılabilir stoğa al</option>
                          <option value="QUARANTINE">Karantinaya al</option>
                          <option value="DAMAGED">Hasarlı olarak ayır</option>
                        </select>
                      </label>
                      <div className="wide">
                        <p>Kalem bazında stok durumu</p>
                        {row.items.map((item) => <label key={item.id}>{item.product_name} × {item.quantity}<select value={itemDisposition(item)} onChange={(event) => setItemDispositions((current) => ({...current,[`${row.id}:${item.id}`]:event.target.value}))}><option value="SELLABLE">Satılabilir stoğa al</option><option value="QUARANTINE">Karantinaya al</option><option value="DAMAGED">Hasarlı olarak ayır</option></select></label>)}
                      </div>
                      <label>
                        İnceleme notu
                        <input
                          value={note(row.id)}
                          onChange={(event) =>
                            setNote(row.id, event.target.value)
                          }
                        />
                      </label>
                      <button disabled={controlsDisabled || !warehouses.some(warehouse=>warehouse.id===warehouseId)}>
                        İncelemeyi tamamla
                      </button>
                    </form>
                  )}
                  {row.status === "INSPECTED" && Number(availableRefund) <= 0 && (
                    <p role="status">İade edilebilir ödeme bakiyesi bulunamadı.</p>
                  )}
                  {row.status === "INSPECTED" && access.refund && Number(availableRefund) > 0 && (
                    <form
                      onSubmit={(event) =>
                        submit(event, row.id, "refund", {
                          accountId: walletRefund ? undefined : accountId,
                          amount: Number(refund),
                          referenceNumber: note(row.id) || undefined,
                        })
                      }
                    >
                      <p>
                        İade üst sınırı:{" "}
                        {money(availableRefund, row.currency)}
                      </p>
                      {walletRefund ? <p>İade bayinin prim bakiyesine eklenir.</p> : (
                        <label>
                          Çıkış hesabı
                          <select
                            required
                            value={accountId}
                            onChange={(event) =>
                              setAccountIds((current) => ({
                                ...current,
                                [row.id]: event.target.value,
                              }))
                            }
                          >
                            <option value="">Hesap seçin</option>
                            {financeAccounts.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <label>
                        İade tutarı
                        <input
                          required
                          min="0.01"
                          max={availableRefund}
                          step="0.01"
                          type="number"
                          value={refund}
                          onChange={(event) =>
                            setRefunds((current) => ({
                              ...current,
                              [row.id]: event.target.value,
                            }))
                          }
                        />
                      </label>
                      <label>
                        Referans / not
                        <input
                          value={note(row.id)}
                          onChange={(event) =>
                            setNote(row.id, event.target.value)
                          }
                        />
                      </label>
                      <button disabled={controlsDisabled || (!walletRefund && !financeAccounts.some(account=>account.id===accountId))}>
                        {walletRefund ? "Prim Bakiyesine Geri Ver" : "Finans İadesini Kaydet"}
                      </button>
                    </form>
                  )}
                  {row.status === "REFUNDED" && (
                    <p>
                      <strong>
                        {row.payment_provider === 'dealer_commission' ? 'Prim Bakiyesi' : row.refund_account_name ?? 'Finans Hesabı'} üzerinden{" "}
                        {money(
                          row.refund_amount ?? "0",
                          row.refund_currency ?? row.currency,
                        )}{" "}
                        iade edildi.
                      </strong>
                    </p>
                  )}
                </article>
              );
            })
          ) : (
            <article>
              <p>{loading ? 'İade listesi yükleniyor…' : listReady ? 'Bu filtrelerde iade bulunamadı.' : 'İade listesi yüklenemedi.'}</p>
            </article>
          )}
        </div>
        {summary && summary.count > 0 && <p>{shown.length} / {summary.count} iade gösteriliyor</p>}
        {listReady && next && <button type="button" className="secondary" disabled={loading || busy !== null} onClick={() => void load('', next)}>
          {loading ? 'İadeler yükleniyor…' : 'Daha fazla iade göster'}
        </button>}
      </section>
    </main>
  );
}
