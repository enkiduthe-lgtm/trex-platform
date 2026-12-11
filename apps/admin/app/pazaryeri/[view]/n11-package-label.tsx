'use client';

import { type FormEvent, useState } from 'react';
import { api } from '../../lib/api';

export function N11PackageLabel() {
  const [number, setNumber] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);
  const [inputVersion, setInputVersion] = useState(0);
  const valid = /^[0-9]{15}$/.test(number);

  async function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setMessage('');
    setError(false);
    const path = '/admin/marketplace-connections/N11/package-label/' + number;
    try {
      if (file) {
        const body = new FormData();
        body.append('label', file);
        await api(path, {method:'POST',body});
        setFile(null);
        setInputVersion(value=>value+1);
        setMessage('Kargo şablonu kaydedildi. PDF İndir düğmesiyle alabilirsiniz.');
      } else {
        const {pdf} = await api<{pdf:string|null}>(path);
        if (!pdf) throw new Error('Bu paket için henüz PDF yüklenmedi.');
        const bytes = Uint8Array.from(atob(pdf), value => value.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], {type:'application/pdf'}));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'n11-Kargo-Sablonu-' + number + '.pdf';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (reason) {
      setError(true);
      setMessage(reason instanceof Error ? reason.message : 'Kargo şablonu işlemi tamamlanamadı.');
    } finally {
      setBusy(false);
    }
  }

  return <form className="form-card" onSubmit={handle}>
    <h2>n11 Kargo Şablonu</h2>
    <p>n11 mağaza panelinden aldığınız PDF’yi ilgili kampanya koduna kaydedin. Kayıtlı şablonu daha sonra buradan indirebilirsiniz.</p>
    <label>Kampanya kodu<input required inputMode="numeric" pattern="[0-9]{15}" maxLength={15} value={number} disabled={busy} onChange={event=>{setNumber(event.target.value);setMessage('');}} /></label>
    <label>Mağazadan alınan PDF<input key={inputVersion} type="file" accept="application/pdf,.pdf" disabled={busy} onChange={event=>setFile(event.target.files?.[0]??null)} /></label>
    <button disabled={!valid||busy}>{busy ? 'İşleniyor…' : file ? 'PDF’yi Kaydet' : 'PDF İndir'}</button>
    {file && <button type="button" disabled={busy} onClick={()=>{setFile(null);setInputVersion(value=>value+1);}}>Dosya Seçimini Kaldır</button>}
    {message && <p role={error?'alert':'status'}>{message}</p>}
  </form>;
}
