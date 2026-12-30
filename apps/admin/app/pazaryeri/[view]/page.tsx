'use client';

import { PanelSymbol } from "../../components/panel-symbol";
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { AdminNav } from '../../components/admin-nav';
import { ProductMatches } from './product-matches';
import { OrderSync } from './order-sync';
import { N11ListingSync } from './n11-listing-sync';
import { api } from '../../lib/api';
import styles from './marketplace-view.module.css';

type Product = { id: string; name: string; sku: string; barcode: string | null; status: string };
type Order = { id: string; order_number: string; marketplace_name: string | null; status: string; total_amount: string };

const views = {
  'siparis-aktarimi': { title: 'Sipariş aktarımı', eyebrow: '', description: '' },
  eslestirmeler: { title: 'Ürün eşleştirmeleri', eyebrow: 'PAZARYERİ SENKRONİZASYONU', description: 'Trex ürünlerini mağaza kataloglarıyla eşleştirmek için önce mağaza API bağlantısı kurulmalıdır.' },
  gonderimler: { title: 'Stok ve fiyat', eyebrow: '', description: '' },
  'fiyat-rekabeti': { title: 'Fiyat rekabeti analizi', eyebrow: 'PAZARYERİ ANALİZİ', description: 'Fiyat karşılaştırması bu ekranda henüz kullanıma açık değil.' },
} as const;

function channel(product: Product) { return product.barcode ? 'Barkod mevcut' : 'Barkod bekleniyor'; }

export default function MarketplaceView() {
  const params = useParams<{ view: string }>();
  const view = views[params.view as keyof typeof views];
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (['eslestirmeler','siparis-aktarimi','gonderimler'].includes(params.view)) return;
    void Promise.all([api<Product[]>('/admin/products'), api<Order[]>('/admin/orders?channel=MARKETPLACE')])
      .then(([loadedProducts, loadedOrders]) => { setProducts(loadedProducts); setOrders(loadedOrders); })
      .catch((error) => setMessage(error instanceof Error ? error.message : 'Pazaryeri verileri yüklenemedi.'));
  }, [params.view]);

  const shown = useMemo(() => products.filter((product) => [product.name, product.sku, product.barcode].filter(Boolean).join(' ').toLocaleLowerCase('tr-TR').includes(query.toLocaleLowerCase('tr-TR'))), [products, query]);
  const marketplaceOrders = orders.filter((order) => order.marketplace_name);

  if (!view) return <main><AdminNav /><section><h1>Sayfa bulunamadı</h1></section></main>;
  return <main><AdminNav /><section className={styles.page}>
    <nav data-panel-box="tabs" className={styles.subnav} aria-label="Pazaryeri alt menüsü"><Link href="/pazaryeri"><PanelSymbol name="store"/>Mağazalar</Link><Link aria-current={params.view==='siparis-aktarimi'?'page':undefined} className={params.view==='siparis-aktarimi'?styles.current:''} href="/pazaryeri/siparis-aktarimi"><PanelSymbol name="bag"/>Sipariş Aktarımı</Link><Link className={params.view === 'fiyat-rekabeti' ? styles.current : ''} href="/pazaryeri/fiyat-rekabeti"><PanelSymbol name="chart"/>Fiyat rekabeti analizi</Link><Link className={params.view === 'eslestirmeler' ? styles.current : ''} href="/pazaryeri/eslestirmeler"><PanelSymbol name="parcel"/>İçerik ve ürün eşleştirmeleri</Link><Link className={params.view === 'gonderimler' ? styles.current : ''} href="/pazaryeri/gonderimler"><PanelSymbol name="tag"/>n11 Stok ve Fiyat</Link></nav>
    {params.view === 'siparis-aktarimi' ? <OrderSync/> : params.view === 'gonderimler' ? <N11ListingSync/> : params.view === 'eslestirmeler' ? <ProductMatches/> : <>
    <div data-panel-box="heading" className={styles.heading}><div><p>{view.eyebrow}</p><h1><PanelSymbol name="store"/>{view.title}</h1><span>{view.description}</span></div><Link href="/pazaryeri">Mağaza bağlantıları</Link></div>
    {message && <p className={styles.notice} role="status">{message}</p>}
    <div className={styles.metrics}><article><small>Aktif ürün</small><b>{products.filter((product) => product.status === 'ACTIVE').length}</b></article><article><small>Barkodlu ürün</small><b>{products.filter((product) => product.barcode).length}</b></article><article><small>Pazaryeri siparişi</small><b>{marketplaceOrders.length}</b></article></div>
    <div data-panel-box="controls" className={styles.toolbar}><label><span>⌕</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Ürün adı, SKU veya barkod ara" /></label></div>
    <div className={styles.tableWrap}><table><thead><tr><th>Ürün bilgileri</th><th>Barkod durumu</th><th>Mağaza durumu</th></tr></thead><tbody>{shown.map((product) => <tr key={product.id}><td><b>{product.name}</b><small>SKU: {product.sku} · Barkod: {product.barcode ?? '—'}</small></td><td><span className={product.barcode ? styles.ok : styles.waiting}>{channel(product)}</span></td><td><span className={styles.waiting}>Bu ekranda gönderim yapılmaz</span></td></tr>)}</tbody></table>{shown.length === 0 && <p data-panel-box="empty" className={styles.empty}>Gösterilecek ürün bulunamadı.</p>}</div>
    <p className={styles.caption}>Bu ekran TREX ürünlerini ön izler. Ürün eşleştirmelerini ilgili sekmeden yönetebilirsiniz.</p>
    </>}
  </section></main>;
}
