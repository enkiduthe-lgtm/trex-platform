'use client';

import { useEffect, useState } from 'react';
import { DealerLevelBadge } from '../components/dealer-level-badge';
import { api } from '../lib/api';
import styles from './dealer-detail.module.css';

type PurchasePrices = {
  levelName: string | null;
  products: {
    id: string;
    name: string;
    sku: string;
    amount: string | null;
    packs: { size: number; amount: string }[];
  }[];
};

const sizes = [2, 3, 5];
const currency = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' });

function price(amount?: string | null) {
  return amount == null ? <span className={styles.missingPrice}>Tanımlı değil</span> : currency.format(Number(amount));
}

export function DealerPurchasePrices({ dealerId }: { dealerId: string }) {
  const [data, setData] = useState<PurchasePrices | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setError('');
    api<PurchasePrices>('/admin/dealers/' + dealerId + '/purchase-prices')
      .then(result => {
        if (!Array.isArray(result?.products)) throw new Error('Alış fiyatları yanıtı alınamadı.');
        if (current) setData(result);
      })
      .catch(reason => {
        if (current) setError(reason instanceof Error ? reason.message : 'Alış fiyatları yüklenemedi.');
      });
    return () => { current = false; };
  }, [dealerId, attempt]);

  return <section id="alim-fiyatlari" className={`table-card ${styles.purchaseCard}`} aria-labelledby="alim-fiyatlari-basligi">
    <header className={styles.purchaseHeader}>
      <div>
        <h2 id="alim-fiyatlari-basligi">Bayi Alış Fiyatları</h2>
        <p>Bayinin güncel seviye fiyatları, paket toplamı olarak TL cinsinden gösterilir.</p>
      </div>
      {data?.levelName && <DealerLevelBadge name={data.levelName} />}
    </header>
    {error ? <div role="alert"><p>{error}</p><button type="button" onClick={() => setAttempt(value => value + 1)}>Tekrar Dene</button></div>
      : !data ? <p role="status">Alış fiyatları yükleniyor…</p>
      : !data.levelName ? <p>Bu bayiye henüz seviye atanmamış.</p>
      : !data.products.length ? <p>Satışa açık ürün bulunamadı.</p>
      : <div className="table-wrap"><table className={styles.priceTable}>
        <thead><tr><th scope="col">Ürün</th><th scope="col">1 adet</th>{sizes.map(size => <th scope="col" key={size}>{size} adet</th>)}</tr></thead>
        <tbody>{data.products.map(product => <tr key={product.id}>
          <th scope="row">{product.name}<small>{product.sku}</small></th>
          <td>{price(product.amount)}</td>
          {sizes.map(size => <td key={size}>{price(product.packs.find(pack => pack.size === size)?.amount)}</td>)}
        </tr>)}</tbody>
      </table></div>}
  </section>;
}
