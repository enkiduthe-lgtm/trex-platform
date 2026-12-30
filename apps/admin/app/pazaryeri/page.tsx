"use client";

import { PanelSymbol } from "../components/panel-symbol";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { AdminNav } from "../components/admin-nav";
import { api } from "../lib/api";
import { useOrderPermissions } from "../lib/use-order-permissions";

type Order = {
  id: string;
  order_number: string;
  status: string;
  total_amount: string;
  marketplace_name: string | null;
  commission_amount: string;
  shipping_cost_amount: string;
};
type Account = { id: string; name: string; account_type: string };
type MarketplaceProvider = "HEPSIBURADA" | "N11";
type MarketplaceConnection = {
  provider: MarketplaceProvider;
  status: "NOT_CONFIGURED" | "CREDENTIALS_SAVED_UNVERIFIED" | "NOT_TESTED" | "CONNECTED" | "INVALID_CREDENTIALS" | "RATE_LIMITED" | "PROVIDER_ERROR" | "REQUEST_REJECTED" | "TIMEOUT";
  environment: "sandbox" | "production" | null;
  configuredFields: string[];
  updatedAt: string | null;
  checkedAt: string | null;
  httpStatus: number | null;
  connected: boolean;
};
type Settlement = {
  id: string;
  marketplace_name: string;
  gross_sales_amount: string;
  commission_amount: string;
  shipping_cost_amount: string;
  net_collection_amount: string;
  account_name: string;
  occurred_at: string;
};
const money = (value: number) =>
  value.toLocaleString("tr-TR", { style: "currency", currency: "TRY" });
const csv = (value: string) => `"${value.replaceAll('"', '""')}"`;
const marketplaceFields: Record<MarketplaceProvider, { key: string; label: string; required: boolean }[]> = {
  HEPSIBURADA: [
    { key: "merchantId", label: "Mağaza / Merchant ID", required: true },
    { key: "username", label: "API kullanıcı adı", required: true },
    { key: "password", label: "API şifresi", required: true },
    { key: "userAgent", label: "Developer Username (User-Agent)", required: false },
    { key: "integratorServiceKey", label: "Entegratör servis anahtarı", required: false },
    { key: "clientId", label: "OAuth Client ID (varsa)", required: false },
    { key: "clientSecret", label: "OAuth Client Secret (varsa)", required: false },
  ],
  N11: [
    { key: "apiKey", label: "API Key", required: true },
    { key: "apiSecret", label: "API Secret", required: true },
  ],
};
const connectionLabels: Record<MarketplaceConnection["status"], string> = {
  NOT_CONFIGURED: "Bağlantı kurulmadı",
  CREDENTIALS_SAVED_UNVERIFIED: "Kimlik bilgileri kayıtlı · Bağlantı doğrulanmadı",
  NOT_TESTED: "Bağlantı henüz denenmedi",
  CONNECTED: "API bağlantısı doğrulandı",
  INVALID_CREDENTIALS: "Kimlik bilgileri kabul edilmedi",
  RATE_LIMITED: "İstek sınırına ulaşıldı · Daha sonra tekrar deneyin",
  PROVIDER_ERROR: "Pazaryeri servisi yanıt vermedi",
  REQUEST_REJECTED: "İstek kabul edilmedi · API yetkilerini kontrol edin",
  TIMEOUT: "Bağlantı zaman aşımına uğradı",
};

export default function Marketplace() {
  const {permissions:{editCollection}}=useOrderPermissions();
  const [orders, setOrders] = useState<Order[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [settlements, setSettlements] = useState<Settlement[]>([]);
  const [message, setMessage] = useState("");
  const [connections, setConnections] = useState<MarketplaceConnection[]>([]);
  const [canManageConnections, setCanManageConnections] = useState(false);
  const [connectionLoading, setConnectionLoading] = useState(true);
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [checkingProvider, setCheckingProvider] = useState<MarketplaceProvider | null>(null);
  const [connectionMessage, setConnectionMessage] = useState("");
  const [connectionProvider, setConnectionProvider] = useState<MarketplaceProvider>("HEPSIBURADA");
  const [connectionEnvironment, setConnectionEnvironment] = useState<"sandbox" | "production">("sandbox");
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const [settlementFilter, setSettlementFilter] = useState("ALL");
  const [form, setForm] = useState({
    accountId: "",
    marketplaceName: "Trendyol",
    grossSalesAmount: "",
    commissionAmount: "",
    shippingCostAmount: "",
    campaignContributionAmount: "",
    refundAmount: "",
    referenceNumber: "",
    note: "",
  });
  const load = () =>
    Promise.all([
      api<Order[]>("/admin/orders?channel=MARKETPLACE"),
      api<Account[]>("/admin/finance/accounts"),
      api<Settlement[]>("/admin/finance/marketplace-settlements"),
    ])
      .then(([loadedOrders, loadedAccounts, loadedSettlements]) => {
        setOrders(loadedOrders);
        const marketplaceAccounts = loadedAccounts.filter(
          (account) => account.account_type === "MARKETPLACE",
        );
        setAccounts(marketplaceAccounts);
        setSettlements(loadedSettlements);
        if (!form.accountId && marketplaceAccounts[0])
          setForm((current) => ({
            ...current,
            accountId: marketplaceAccounts[0].id,
          }));
      })
      .catch((error) =>
        setMessage(
          error instanceof Error
            ? error.message
            : "Pazar yeri verileri yüklenemedi.",
        ),
      );
  useEffect(() => {
    void load();
  }, []);
  useEffect(() => {
    let active = true;
    void api<MarketplaceConnection[]>("/admin/marketplace-connections")
      .then((result) => {
        if (!active) return;
        setConnections(result);
        setCanManageConnections(true);
      })
      .catch(() => {
        if (active) setCanManageConnections(false);
      })
      .finally(() => {
        if (active) setConnectionLoading(false);
      });
    return () => { active = false; };
  }, []);
  async function refreshConnections() {
    const result = await api<MarketplaceConnection[]>("/admin/marketplace-connections");
    setConnections(result);
  }
  async function checkMarketplaceConnection(provider: MarketplaceProvider) {
    if (connectionBusy || !canManageConnections) return;
    setConnectionBusy(true);
    setCheckingProvider(provider);
    setConnectionMessage("");
    try {
      const result = await api<MarketplaceConnection>(`/admin/marketplace-connections/${provider}/check`, { method: "POST" });
      setConnections((current) => [...current.filter((item) => item.provider !== provider), result]);
      setConnectionMessage(`${provider === "HEPSIBURADA" ? "Hepsiburada" : "n11"}: ${connectionLabels[result.status]}. Bu kontrol salt okunurdur; sipariş, ürün veya stok eşitlemesi başlatmaz.`);
    } catch (error) {
      setConnectionMessage(error instanceof Error ? error.message : "Bağlantı kontrolü tamamlanamadı.");
    } finally {
      setConnectionBusy(false);
      setCheckingProvider(null);
    }
  }
  async function saveMarketplaceCredentials(event: FormEvent) {
    event.preventDefault();
    if (connectionBusy || !canManageConnections) return;
    setConnectionBusy(true);
    setConnectionMessage("");
    try {
      const configured = await api<MarketplaceConnection>(`/admin/marketplace-connections/${connectionProvider}`, {
        method: "PUT",
        body: JSON.stringify({ environment: connectionEnvironment, credentials }),
      });
      setCredentials({});
      setConnectionMessage("Kimlik bilgileri şifreli olarak kaydedildi. Mağaza bağlantısı henüz test edilmedi ve senkronizasyon açılmadı.");
      setConnections((current) => [...current.filter((item) => item.provider !== configured.provider), configured]);
    } catch (error) {
      setConnectionMessage(error instanceof Error ? error.message : "Mağaza ayarları kaydedilemedi.");
    } finally {
      setConnectionBusy(false);
    }
  }
  async function removeMarketplaceCredentials(provider: MarketplaceProvider) {
    if (connectionBusy || !canManageConnections || !window.confirm("Bu mağazanın kaydedilmiş API kimlik bilgileri silinsin mi?")) return;
    setConnectionBusy(true);
    setConnectionMessage("");
    try {
      await api(`/admin/marketplace-connections/${provider}`, { method: "DELETE" });
      await refreshConnections();
      setConnectionMessage("Kaydedilmiş mağaza kimlik bilgileri silindi.");
    } catch (error) {
      setConnectionMessage(error instanceof Error ? error.message : "Mağaza kimlik bilgileri silinemedi.");
    } finally {
      setConnectionBusy(false);
    }
  }
  const totals = useMemo(
    () =>
      orders.reduce(
        (result, order) => {
          const gross = Number(order.total_amount || 0);
          const commission = Number(order.commission_amount || 0);
          const shipping = Number(order.shipping_cost_amount || 0);
          return {
            gross: result.gross + gross,
            commission: result.commission + commission,
            shipping: result.shipping + shipping,
            net: result.net + gross - commission - shipping,
          };
        },
        { gross: 0, commission: 0, shipping: 0, net: 0 },
      ),
    [orders],
  );
  const estimatedNet = Math.max(
    0,
    Number(form.grossSalesAmount || 0) -
      Number(form.commissionAmount || 0) -
      Number(form.shippingCostAmount || 0) -
      Number(form.campaignContributionAmount || 0) -
      Number(form.refundAmount || 0),
  );
  const shownSettlements = settlements.filter(
    (item) =>
      settlementFilter === "ALL" || item.marketplace_name === settlementFilter,
  );
  async function saveSettlement(event: FormEvent) {
    event.preventDefault();
    if (!editCollection) return;
    try {
      const payload = {
        ...form,
        grossSalesAmount: Number(form.grossSalesAmount),
        commissionAmount: Number(form.commissionAmount || 0),
        shippingCostAmount: Number(form.shippingCostAmount || 0),
        campaignContributionAmount: Number(
          form.campaignContributionAmount || 0,
        ),
        refundAmount: Number(form.refundAmount || 0),
        referenceNumber: form.referenceNumber || undefined,
        note: form.note || undefined,
      };
      const result = await api<{ netCollectionAmount: number }>(
        "/admin/finance/marketplace-settlements",
        { method: "POST", body: JSON.stringify(payload) },
      );
      setMessage(
        `Net ${money(result.netCollectionAmount)} tahsilat finans hesabına işlendi.`,
      );
      setForm((current) => ({
        ...current,
        grossSalesAmount: "",
        commissionAmount: "",
        shippingCostAmount: "",
        campaignContributionAmount: "",
        refundAmount: "",
        referenceNumber: "",
        note: "",
      }));
      void load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Kaydedilemedi");
    }
  }
  function exportSettlements() {
    if (!shownSettlements.length) {
      setMessage("Bu filtrede dışa aktarılacak mutabakat bulunamadı.");
      return;
    }
    const rows = [
      [
        "Tarih",
        "Pazar yeri",
        "Finans hesabı",
        "Brüt satış",
        "Komisyon",
        "Kargo kesintisi",
        "Net tahsilat",
      ],
      ...shownSettlements.map((item) => [
        new Date(item.occurred_at).toLocaleDateString("tr-TR"),
        item.marketplace_name,
        item.account_name,
        item.gross_sales_amount,
        item.commission_amount,
        item.shipping_cost_amount,
        item.net_collection_amount,
      ]),
    ];
    const url = URL.createObjectURL(
      new Blob(
        [`\uFEFF${rows.map((row) => row.map(csv).join(";")).join("\n")}`],
        { type: "text/csv;charset=utf-8;" },
      ),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "trex-pazaryeri-mutabakatlari.csv";
    link.click();
    URL.revokeObjectURL(url);
  }
  return (
    <main>
      <AdminNav />
      <section>
        <p>PAZAR YERİ YÖNETİMİ</p>
        <h1><PanelSymbol name="wallet"/>Pazar yeri tahsilatları</h1>
        <p>
          Komisyon, kargo, kampanya katkısı ve iadeyi ayrı yazın; sistem net
          tahsilatı seçtiğiniz pazar yeri finans hesabına işler.
        </p>
        {message && <p role="status">{message}</p>}
        <section className="form-card" aria-labelledby="marketplace-setup-title">
          <h2 id="marketplace-setup-title">Mağaza bağlantısını başlatın</h2>
          <ol>
            <li>Bağlantı formunda Hepsiburada veya N11 mağazasını seçin.</li>
            <li>Seçtiğiniz mağazanın satıcı panelinden API erişim bilgilerini alın. N11 için yol: <strong>Hesabım → API Hesapları</strong>.</li>
            <li>Bilgileri bu ekrana yazıp şifreli kaydedin; ardından mağaza kartındaki <strong>Bağlantıyı dene</strong> düğmesine basın.</li>
          </ol>
          <p>API şifresi veya anahtarını destek mesajına göndermeyin. Bağlantı testi salt okunurdur; siparişleri içeri aktarmaz ve stok/fiyat değiştirmez. Bağlantı kurulduğunda <a href="/pazaryeri/siparis-aktarimi">Sipariş Aktarımı</a> bölümünden mağaza siparişlerini çekebilirsiniz.</p>
          <p>Bilgileri kaydederken güvenli şifreleme anahtarı uyarısı çıkarsa, önce TREX API servisinin Render gizli ayarlarına <code>MARKETPLACE_CREDENTIALS_ENCRYPTION_KEY</code> anahtarı eklenmelidir.</p>
        </section>
        <section className="form-card" aria-labelledby="marketplace-connection-status">
          <h2 id="marketplace-connection-status">Mağaza bağlantıları</h2>
          <div className="cards">
            {(["HEPSIBURADA", "N11"] as const).map((provider) => {
              const connection = connections.find((item) => item.provider === provider);
              return <article key={provider}>
                <p>{provider === "HEPSIBURADA" ? "Hepsiburada" : "N11"}</p>
                <strong>{connection ? connectionLabels[connection.status] : connectionLabels.NOT_CONFIGURED}</strong>
                <p>{connection?.environment ? `Ortam: ${connection.environment === "sandbox" ? "Test" : "Canlı"}` : "API sipariş ve ürün senkronizasyonu henüz etkin değil."}</p>
                {connection?.checkedAt && <p>Son kontrol: {new Date(connection.checkedAt).toLocaleString("tr-TR")}</p>}
                {canManageConnections && (connection?.configuredFields?.length ?? 0) > 0 && <div className="button-row">
                  <button type="button" className="secondary" disabled={connectionBusy} onClick={() => void checkMarketplaceConnection(provider)}>{checkingProvider === provider ? "Kontrol ediliyor…" : "Bağlantıyı dene"}</button>
                  <button type="button" className="secondary" disabled={connectionBusy} onClick={() => void removeMarketplaceCredentials(provider)}>Kimlik bilgilerini sil</button>
                </div>}
                {provider === "HEPSIBURADA"
                  ? <a href="https://developers.hepsiburada.com/tr/" target="_blank" rel="noreferrer">Resmî geliştirici dokümanı</a>
                  : <a href="https://magazadestek.n11.com/sss?contentId=4924&amp;openTicket=true" target="_blank" rel="noreferrer">API anahtarı ve mağaza desteği</a>}
              </article>;
            })}
          </div>
          <p>
            Bu ekrandaki pazaryeri tahsilatları elle kaydedilir. Ürün, stok ve
            sipariş gönderimi mağaza API bağlantıları tamamlanana kadar yapılmaz.
          </p>
          {connectionLoading && <p role="status">Mağaza ayarları yükleniyor…</p>}
          {!connectionLoading && !canManageConnections && <p role="note">Bağlantı ayarları yüklenemedi. Müdür hesabıyla giriş yaptığınızı ve API erişiminin kullanılabildiğini kontrol edin.</p>}
          {connectionMessage && <p role="status">{connectionMessage}</p>}
          {canManageConnections && <form className="form-card" onSubmit={saveMarketplaceCredentials}>
            <h3>Mağaza API bilgilerini güvenli kaydet</h3>
            <p>Bilgiler API tarafında şifrelenerek saklanır; kayıttan sonra tekrar gösterilmez. Kaydetmek mağazaya bağlanmaz. Sonrasında salt okunur bağlantı denemesi yapabilirsiniz; otomatik gönderim açılmaz.</p>
            <div className="form-grid">
              <label>Mağaza<select value={connectionProvider} disabled={connectionBusy} onChange={(event) => { const provider = event.target.value as MarketplaceProvider; setConnectionProvider(provider); setConnectionEnvironment(provider === "N11" ? "production" : "sandbox"); setCredentials({}); }}><option value="HEPSIBURADA">Hepsiburada</option><option value="N11">N11</option></select></label>
              <label>Ortam<select value={connectionEnvironment} disabled={connectionBusy || connectionProvider === "N11"} onChange={(event) => setConnectionEnvironment(event.target.value as "sandbox" | "production")}><option value="sandbox">Test</option><option value="production">Canlı</option></select>{connectionProvider === "N11" && <small>n11 API için yalnızca canlı ortam destekleniyor.</small>}</label>
              {marketplaceFields[connectionProvider].map((field) => <label key={field.key}>{field.label}{field.required ? " *" : ""}<input type="password" autoComplete="new-password" required={field.required} maxLength={1000} value={credentials[field.key] ?? ""} disabled={connectionBusy} onChange={(event) => setCredentials((current) => ({ ...current, [field.key]: event.target.value }))} /></label>)}
            </div>
            <button type="submit" disabled={connectionBusy}>{connectionBusy ? "Kaydediliyor…" : "Kimlik bilgilerini şifreli kaydet"}</button>
          </form>}
        </section>
        <div className="cards">
          <article>
            <p>Sipariş brüt satış</p>
            <h2>{money(totals.gross)}</h2>
          </article>
          <article>
            <p>Sipariş komisyonu</p>
            <h2>{money(totals.commission)}</h2>
          </article>
          <article>
            <p>Sipariş kargo kesintisi</p>
            <h2>{money(totals.shipping)}</h2>
          </article>
          <article>
            <p>Sipariş neti</p>
            <h2>{money(totals.net)}</h2>
          </article>
        </div>
        {editCollection && <form className="form-card" onSubmit={saveSettlement}>
          <h2>Pazar yeri tahsilatı işle</h2>
          <div className="form-grid">
            <label>
              Pazar yeri hesabı
              <select
                required
                value={form.accountId}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    accountId: event.target.value,
                  }))
                }
              >
                <option value="">Seçin</option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Pazar yeri
              <select
                value={form.marketplaceName}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    marketplaceName: event.target.value,
                  }))
                }
              >
                <option>Trendyol</option>
                <option>Hepsiburada</option>
                <option>N11</option>
                <option>Diğer</option>
              </select>
            </label>
            <label>
              Brüt satış (TL)
              <input
                required
                min="0"
                step="0.01"
                type="number"
                value={form.grossSalesAmount}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    grossSalesAmount: event.target.value,
                  }))
                }
              />
            </label>
            <label>
              Komisyon (TL)
              <input
                min="0"
                step="0.01"
                type="number"
                value={form.commissionAmount}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    commissionAmount: event.target.value,
                  }))
                }
              />
            </label>
            <label>
              Kargo kesintisi (TL)
              <input
                min="0"
                step="0.01"
                type="number"
                value={form.shippingCostAmount}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    shippingCostAmount: event.target.value,
                  }))
                }
              />
            </label>
            <label>
              Kampanya katkısı (TL)
              <input
                min="0"
                step="0.01"
                type="number"
                value={form.campaignContributionAmount}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    campaignContributionAmount: event.target.value,
                  }))
                }
              />
            </label>
            <label>
              İade kesintisi (TL)
              <input
                min="0"
                step="0.01"
                type="number"
                value={form.refundAmount}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    refundAmount: event.target.value,
                  }))
                }
              />
            </label>
            <label>
              Mutabakat / referans no
              <input
                value={form.referenceNumber}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    referenceNumber: event.target.value,
                  }))
                }
              />
            </label>
            <label className="wide">
              Not
              <textarea
                value={form.note}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    note: event.target.value,
                  }))
                }
              />
            </label>
          </div>
          <p>
            <strong>
              Finansa işlenecek net tahsilat: {money(estimatedNet)}
            </strong>
          </p>
          <button>Pazar yeri tahsilatını işle</button>
        </form>}
        <div className="period-toolbar">
          <h2>Son mutabakatlar</h2>
          <select
            value={settlementFilter}
            onChange={(event) => setSettlementFilter(event.target.value)}
            aria-label="Pazar yeri mutabakat filtresi"
          >
            <option value="ALL">Tüm pazar yerleri</option>
            <option value="Trendyol">Trendyol</option>
            <option value="Hepsiburada">Hepsiburada</option>
            <option value="N11">N11</option>
            <option value="Diğer">Diğer</option>
          </select>
          <button
            type="button"
            disabled={!shownSettlements.length}
            onClick={exportSettlements}
          >
            CSV indir
          </button>
        </div>
        <div className="cards">
          {shownSettlements.length === 0 ? (
            <p>Bu filtrede mutabakat kaydı yok.</p>
          ) : (
            shownSettlements.map((settlement) => (
              <article key={settlement.id}>
                <p>
                  {settlement.marketplace_name} ·{" "}
                  {new Date(settlement.occurred_at).toLocaleDateString("tr-TR")}
                </p>
                <h2>{money(Number(settlement.net_collection_amount))}</h2>
                <p>Brüt {money(Number(settlement.gross_sales_amount))}</p>
                <p>
                  Komisyon {money(Number(settlement.commission_amount))} · Kargo{" "}
                  {money(Number(settlement.shipping_cost_amount))}
                </p>
                <p>{settlement.account_name}</p>
              </article>
            ))
          )}
        </div>
      </section>
    </main>
  );
}
