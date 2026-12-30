'use client';

import { useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import styles from './marketplace-view.module.css';

type Match = { sku: string; productId: string; name: string; localSku: string; status: string };
type Registry = { environment: 'sandbox'|'production'; revision: string; matches: Match[]; hasNext: boolean };

export function SavedMatches({provider}:{provider:'HEPSIBURADA'|'N11'}) {
  const [page, setPage] = useState(0);
  const [reload, setReload] = useState(0);
  const [registry, setRegistry] = useState<Registry|null>(null);
  const [loading, setLoading] = useState(true);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const endpoint = `/admin/marketplace-connections/${provider}/matches`;

  useEffect(()=>{
    let active = true;
    setLoading(true);
    setError('');
    void api<Registry>(`${endpoint}?page=${page}`)
      .then(data=>{ if (active) setRegistry(data); })
      .catch(reason=>{
        if (!active) return;
        setRegistry(null);
        setError(reason instanceof ApiError && reason.status===403 ? 'Kayıtlı eşleştirmeleri görmek için Müdür hesabıyla giriş yapın.' :
          reason instanceof Error ? reason.message : 'Eşleştirmeler yüklenemedi.');
      })
      .finally(()=>{ if (active) setLoading(false); });
    return ()=>{ active=false; };
  },[endpoint,page,reload]);

  async function remove(match: Match) {
    if (!registry || loading || removing) return;
    setRemoving(true);
    setError('');
    setMessage('');
    try {
      await api(endpoint,{method:'DELETE',body:JSON.stringify({sku:match.sku,productId:match.productId,revision:registry.revision})});
      setMessage(`${match.sku} eşleştirmesi kaldırıldı.`);
      if (registry.matches.length === 1 && page > 0) setPage(page-1);
      else setReload(value=>value+1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Eşleştirme kaldırılamadı.');
    } finally {
      setRemoving(false);
    }
  }

  return <section aria-label="Kayıtlı eşleştirmeler">
    <div className={styles.matchToolbar}>
      {registry && <span className={styles.storeStatus}>{registry.environment==='sandbox'?'Test ortamı':'Canlı ortam'}</span>}
      <button type="button" disabled={loading || removing} onClick={()=>setReload(value=>value+1)}>Kayıtları yenile</button>
    </div>
    {error && <p className={styles.notice} role="alert">{error}</p>}
    {message && <p className={styles.notice} role="status">{message}</p>}
    {loading && <p role="status">Kayıtlı eşleştirmeler yükleniyor…</p>}
    {!loading && registry && !registry.matches.length && <p data-panel-box="empty" className={styles.empty}>Bu mağaza için kayıtlı eşleştirme bulunamadı.</p>}
    {registry && registry.matches.length > 0 && <div className={styles.tableWrap}><table className={styles.matchTable}>
      <thead><tr><th scope="col">Satıcı stok kodu</th><th scope="col">TREX ürünü</th><th scope="col">İşlem</th></tr></thead>
      <tbody>{registry.matches.map(match=><tr key={match.sku}>
        <td><b>{match.sku}</b></td>
        <td><b>{match.name}</b><small>{match.localSku}{match.status!=='ACTIVE'?' · Aktif değil':''}</small></td>
        <td><button type="button" disabled={loading || removing} onClick={()=>void remove(match)}>Eşleştirmeyi kaldır</button></td>
      </tr>)}</tbody>
    </table></div>}
    {(page > 0 || registry?.hasNext) && <div className={styles.matchToolbar}>
      <button type="button" disabled={!page || loading || removing} onClick={()=>setPage(value=>value-1)}>Önceki</button>
      <span>Sayfa {page+1}</span>
      <button type="button" disabled={!registry?.hasNext || loading || removing} onClick={()=>setPage(value=>value+1)}>Sonraki</button>
    </div>}
  </section>;
}
