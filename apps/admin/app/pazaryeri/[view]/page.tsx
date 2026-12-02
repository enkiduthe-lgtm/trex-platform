'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { AdminNav } from '../../components/admin-nav';
import { api } from '../../lib/api';
import styles from './marketplace-view.module.css';

type Product = { id: string; name: string; sku: string; barcode: string | null; status: string };
type Order = { id: string; order_number: string; marketplace_name: string | null; status: string; total_amount: string };

const views = {
  eslestirmeler: { title: 'Ürün eşleştirmeleri', eyebrow: 'PAZARYERİ SENKRONİZASYONU', description: 'Trex ürünlerini mağaza kataloglarıyla eşleştirmek için önce mağaza API bağlantısı kurulmalıdır.' },
  gonderimler: { title: 'Ürün gönderimleri', eyebrow: 'PAZARYERİ SENKRONİZASYONU', description: 'Ürün, fiyat ve stok gönderimi mağaza API bağlantısı kurulana kadar kapalıdır.' },
  'fiyat-rekabeti': { title: 'Fiyat rekabeti analizi', eyebrow: 'PAZARYERİ ANALİZİ', description: 'Fiyat karşılaştırması için mağazadan veri alınması gerekir; bağlantı henüz kurulmadı.' },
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
    void Promise.all([api<Product[]>('/admin/products'), api<Order[]>('/admin/orders?channel=MARKETPLACE')])
      .then(([loadedProducts, loadedOrders]) => { setProducts(loadedProducts); setOrders(loadedOrders); })
      .catch((error) => setMessage(error instanceof Error ? error.message : 'Pazaryeri verileri yüklenemedi.'));
  }, []);

  const shown = useMemo(() => products.filter((product) => [product.name, product.sku, product.barcode].filter(Boolean).join(' ').toLocaleLowerCase('tr-TR').includes(query.toLocaleLowerCase('tr-TR'))), [products, query]);
  const marketplaceOrders = orders.filter((order) => order.marketplace_name);

  if (!view) return <main><AdminNav /><section><h1>Sayfa bulunamadı</h1></section></main>;
  return <main><AdminNav /><section className={styles.page}>
    <nav className={styles.subnav} aria-label="Pazaryeri alt menüsü"><Link href="/pazaryeri">Mağazalar</Link><Link className={params.view === 'fiyat-rekabeti' ? styles.current : ''} href="/pazaryeri/fiyat-rekabeti">Fiyat rekabeti analizi</Link><Link className={params.view === 'eslestirmeler' ? styles.current : ''} href="/pazaryeri/eslestirmeler">İçerik ve ürün eşleştirmeleri</Link><Link className={params.view === 'gonderimler' ? styles.current : ''} href="/pazaryeri/gonderimler">Ürün gönderimleri</Link></nav>
    <div className={styles.heading}><div><p>{view.eyebrow}</p><h1>{view.title}</h1><span>{view.description}</span></div><button type="button" disabled title="Önce mağaza API bağlantısı kurulmalı">Bağlantı kurulmadı</button></div>
    {message && <p className={styles.notice} role="status">{message}</p>}
    <div className={styles.metrics}><article><small>Aktif ürün</small><b>{products.filter((product) => product.status === 'ACTIVE').length}</b></article><article><small>Barkodlu ürün</small><b>{products.filter((product) => product.barcode).length}</b></article><article><small>Pazaryeri siparişi</small><b>{marketplaceOrders.length}</b></article></div>
    <div className={styles.toolbar}><label><span>⌕</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Ürün adı, SKU veya barkod ara" /></label></div>
    <div className={styles.tableWrap}><table><thead><tr><th>Ürün bilgileri</th><th>Barkod durumu</th><th>Mağaza durumu</th></tr></thead><tbody>{shown.map((product) => <tr key={product.id}><td><b>{product.name}</b><small>SKU: {product.sku} · Barkod: {product.barcode ?? '—'}</small></td><td><span className={product.barcode ? styles.ok : styles.waiting}>{channel(product)}</span></td><td><span className={styles.waiting}>API bağlantısı yok</span></td></tr>)}</tbody></table>{shown.length === 0 && <p className={styles.empty}>Gösterilecek ürün bulunamadı.</p>}</div>
    <p className={styles.caption}>Bu ekran şu anda yalnızca Trex ürünlerini ön izler. Hepsiburada, N11 ve diğer mağazalar için gerçek API bağlantısı kurulmadığından gönderim, eşleştirme ve fiyat/stok güncellemesi yapılmaz.</p>
  </section></main>;
}
