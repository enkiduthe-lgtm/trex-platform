'use client';

import { type FormEvent, useState } from 'react';
import { api } from '../../lib/api';

type Cargo = {
  packageNumber: string;
  environment: 'sandbox' | 'production';
  barcode: string | null;
  carrier: string | null;
  trackingNumber: string | null;
};

export function HepsiburadaPackageCargo() {
  const [number, setNumber] = useState('');
  const [cargo, setCargo] = useState<Cargo | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setCargo(null);
    setLabels([]);
    setError('');
    try {
      const query = new URLSearchParams({ packageNumber: number.trim() });
      setCargo(await api<Cargo>('/admin/marketplace-connections/HEPSIBURADA/package-cargo?' + query));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Paket bilgileri alınamadı.');
    } finally {
      setBusy(false);
    }
  }

  const [labels, setLabels] = useState<string[]>([]);
  async function loadLabels() {
    if (!cargo || busy) return;
    setBusy(true);
    setError('');
    setLabels([]);
    try {
      const query = new URLSearchParams({ packageNumber: cargo.packageNumber, format: 'pdf' });
      const result = await api<{packageNumber: string; environment: Cargo['environment']; labels: string[]}>(
        '/admin/marketplace-connections/HEPSIBURADA/package-cargo?' + query,
      );
      if (result.packageNumber !== cargo.packageNumber || result.environment !== cargo.environment || !result.labels?.length) {
        throw new Error('Etiket bu paketle eşleşmedi.');
      }
      setLabels(result.labels);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Resmî etiket alınamadı.');
    } finally {
      setBusy(false);
    }
  }

  return <form className="form-card" onSubmit={lookup}>
    <h2>Hepsiburada Paket Kargosunu Sorgula</h2>
    <p>Mağaza panelindeki paket numarasını kullanın.</p>
    <div className="button-row">
      <label>Paket numarası<input required inputMode="numeric" maxLength={30} pattern="[0-9]+" disabled={busy} value={number} onChange={event => { setNumber(event.target.value); setCargo(null); setLabels([]); setError(''); }} /></label>
      <button disabled={busy}>{busy ? 'Sorgulanıyor…' : 'Kargo Bilgisini Getir'}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {cargo && <div role="status">
      <strong>Paket {cargo.packageNumber} · {cargo.environment === 'sandbox' ? 'Test' : 'Canlı'}</strong>
      <p>Kargo firması {cargo.carrier ?? '—'} · Barkod {cargo.barcode ?? 'Henüz bildirilmedi'} · Takip no {cargo.trackingNumber ?? '—'}</p>
      <button type="button" disabled={busy} onClick={() => void loadLabels()}>Resmî PDF Etiketini Getir</button>
      {labels.map((pdf, index) => <p key={index}><a
        href={'data:application/pdf;base64,' + pdf}
        download={'Hepsiburada-' + cargo.packageNumber + '-' + (index + 1) + '.pdf'}
      >Etiketi İndir {labels.length > 1 ? index + 1 : ''}</a></p>)}
    </div>}
  </form>;
}
