'use client';

import { PanelSymbol } from "../../components/panel-symbol";
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import styles from './marketplace-view.module.css';
import { SavedMatches } from './saved-matches';

type Provider = 'HEPSIBURADA' | 'N11';
type StoreProduct = { sku: string; name: string; externalId: string | null; barcode: string | null;storeListing?:{stock:number|null;price:number|null} };
type LocalProduct = { id: string; name: string; sku: string; barcode: string | null;available_quantity?:number|null };
type Catalog = {
  environment: 'sandbox' | 'production'; products: StoreProduct[]; localProducts: LocalProduct[];
  matches: Record<string, string>; hasNext: boolean; revision: string;
};

export function ProductMatches() {
  const [provider, setProvider] = useState<Provider>('HEPSIBURADA');
  const [page, setPage] = useState(0);
  const [view, setView] = useState<'catalog' | 'saved'>('catalog');
  const [attempt, setAttempt] = useState(0);
  const [draftSku, setDraftSku] = useState('');
  const [searchSku, setSearchSku] = useState('');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [listing,setListing]=useState(false);
  const showListing=provider==='HEPSIBURADA'&&(listing||catalog?.environment==='production');
  const [initialized,setInitialized] = useState(false);

  useEffect(()=>{
    const query=new URLSearchParams(window.location.search);
    const store=query.get('provider');
    const sku=query.get('sku')?.trim().slice(0,200)??'';
    if(store==='HEPSIBURADA'||store==='N11')setProvider(store);
    setDraftSku(sku);
    setSearchSku(sku);
    setInitialized(true);
  },[]);

  useEffect(() => {
    if (!initialized||view !== 'catalog') return;
    let active = true;
    setLoading(true);
    setCatalog(null);
    setError('');
    setMessage('');
    const query = new URLSearchParams({page: String(page)});
    if(listing&&provider==='HEPSIBURADA') query.set('source','listing');
    if (searchSku) query.set('sku', searchSku);
    void api<Catalog>(`/admin/marketplace-connections/${provider}/products?${query}`)
      .then(result => {
        if (!active) return;
        setCatalog(result);
        setChoices(Object.fromEntries(result.products.map(product => {
          const saved = Object.hasOwn(result.matches, product.sku) ? result.matches[product.sku] : undefined;
          const normalizedSku = product.sku.toLowerCase();
          const suggestions = result.localProducts.filter(local => local.sku.toLowerCase() === normalizedSku || (product.barcode && local.barcode === product.barcode));
          return [product.sku, saved ?? (suggestions.length === 1 ? suggestions[0].id : '')];
        })));
      })
      .catch(reason => {
        if (!active) return;
        setError(reason instanceof ApiError && reason.status === 403 ? 'Ürün eşleştirmesi için Müdür hesabıyla giriş yapın.' :
          reason instanceof Error ? reason.message : 'Mağaza listesi alınamadı.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [initialized,provider,page,attempt,searchSku,view,listing]);

  async function changeMatch(sku: string, method: 'PUT' | 'DELETE') {
    const productId = method === 'DELETE' ? catalog?.matches[sku] : choices[sku];
    if (!catalog || !productId || saving) return;
    setSaving(sku);
    setError('');
    setMessage('');
    try {
      await api(`/admin/marketplace-connections/${provider}/matches${listing&&provider==='HEPSIBURADA'&&method==='PUT'?'?source=listing':''}`, {method,body:JSON.stringify({sku,productId,revision:catalog.revision,
        previousProductId:method==='PUT'&&Object.hasOwn(catalog.matches,sku)?catalog.matches[sku]:undefined})});
      setCatalog(current => {
        if (!current) return current;
        const matches = {...current.matches};
        if (method === 'DELETE') delete matches[sku];
        else matches[sku] = productId;
        return {...current, matches};
      });
      if (method === 'DELETE') setChoices(current => ({...current,[sku]:''}));
      setMessage(`${sku} eşleştirmesi ${method === 'DELETE' ? 'kaldırıldı' : 'kaydedildi'}.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Eşleştirme güncellenemedi.');
    } finally {
      setSaving(null);
    }
  }

  return <>
    <div data-panel-box="heading" className={styles.heading}>
      <div><h1><PanelSymbol name="parcel"/>Ürün eşleştirmeleri</h1><p>Mağazadaki satıcı stok kodunu bir TREX ürünüyle eşleştirin.</p></div>
      <Link href="/pazaryeri">Mağaza bağlantı ayarları</Link>
    </div>
    <div className={styles.matchToolbar}>
      <label>Mağaza <select value={provider} disabled={!!saving} onChange={event=>{setCatalog(null);setListing(false);setProvider(event.target.value as Provider);setPage(0);setDraftSku('');setSearchSku('');}}>
        <option value="HEPSIBURADA">Hepsiburada</option><option value="N11">n11</option>
      </select></label>
      {view === 'catalog' && catalog && <span className={styles.storeStatus}>{catalog.environment === 'sandbox' ? 'Test ortamı' : 'Canlı ortam'} · Bağlı</span>}
      <div className={styles.matchActions} role="group" aria-label="Ürün kaynağı">
        <button type="button" aria-pressed={view==='catalog'&&!listing} disabled={!!saving} onClick={()=>{setListing(false);setCatalog(null);setPage(0);setView('catalog');setAttempt(x=>x+1)}}>Mağaza ürünleri</button>
        {provider==='HEPSIBURADA'&&<button type="button" aria-pressed={view==='catalog'&&listing} disabled={!!saving} onClick={()=>{setListing(true);setCatalog(null);setPage(0);setView('catalog');setAttempt(x=>x+1)}}>Hepsiburada listeleme · Stok ve fiyat</button>}
        <button type="button" aria-pressed={view==='saved'} disabled={!!saving} onClick={()=>setView('saved')}>Kayıtlı eşleştirmeler</button>
      </div>
      {view==='catalog' && <button type="button" disabled={loading || !!saving} onClick={()=>setAttempt(value=>value+1)}>Listeyi yenile</button>}
    </div>
    {view === 'saved' ? <SavedMatches key={provider} provider={provider}/> : <>
    <form className={styles.matchToolbar} onSubmit={event=>{
      event.preventDefault();
      setSearchSku(draftSku.trim());
      setPage(0);
      setAttempt(value=>value+1);
    }}>
      <label>Satıcı stok kodu <input value={draftSku} onChange={event=>setDraftSku(event.target.value)} maxLength={200} type="search"/></label>
      <button type="submit" disabled={loading || !!saving || !draftSku.trim()}>Mağazada ara</button>
      {searchSku && <button type="button" disabled={loading || !!saving} onClick={()=>{setDraftSku('');setSearchSku('');setPage(0);}}>Aramayı temizle</button>}
    </form>
    {loading && <p role="status">Mağaza ürünleri yükleniyor…</p>}
    {error && <p className={styles.notice} role="alert">{error}</p>}
    {message && <p className={styles.notice} role="status">{message}</p>}
    {catalog && !catalog.products.length && <p data-panel-box="empty" className={styles.empty}>{searchSku ? 'Bu stok koduyla mağaza ürünü bulunamadı.' : 'Bağlantı başarılı. Bu sayfada eşleştirilecek mağaza ürünü yok.'}</p>}
    {catalog && catalog.products.length > 0 && <div className={styles.tableWrap}>
      <table className={styles.matchTable}>
        <thead><tr><th scope="col">Mağaza ürünü</th><th scope="col">TREX ürünü</th>{showListing&&<th scope="col">Hepsiburada stok ve fiyatı</th>}<th scope="col">Eşleştirme</th></tr></thead>
        <tbody>{catalog.products.map(product => {
          const selected = Object.hasOwn(choices, product.sku) ? choices[product.sku] : '';
          const saved = Object.hasOwn(catalog.matches, product.sku) ? catalog.matches[product.sku] : '';
          const quantity=catalog.localProducts.find(local=>local.id===saved)?.available_quantity;
          const stock=product.storeListing?.stock,price=product.storeListing?.price;
          return <tr key={product.sku}>
            <td><b>{product.name}</b><small>{product.sku}{product.externalId && ` · ${product.externalId}`}</small></td>
            <td><select aria-label={`${product.sku} için TREX ürünü`} value={selected} disabled={!!saving} onChange={event=>setChoices(current=>({...current,[product.sku]:event.target.value}))}>
              <option value="">Ürün seçin</option>
              {saved && !catalog.localProducts.some(local=>local.id===saved) && <option value={saved} disabled>Kayıtlı ürün artık aktif değil</option>}
              {catalog.localProducts.map(local=><option key={local.id} value={local.id}>{local.name} · {local.sku}</option>)}
            </select></td>
            {showListing&&<td>
              <strong>{price==null?'Fiyat bilgisi yok':price.toLocaleString('tr-TR',{style:'currency',currency:'TRY'})}</strong>
              <small>Mağaza stoku {stock??'—'} · TREX sevk stoku {quantity??'—'}</small>
              {stock!=null&&quantity!=null&&stock!==quantity&&<small className={styles.waiting}>Stok farkı var</small>}
            </td>}
            <td><div className={styles.matchActions}>
              {saved && selected===saved ? <span className={styles.storeStatus}>Eşleştirildi</span> :
                <button type="button" disabled={!selected || !!saving} onClick={()=>void changeMatch(product.sku,'PUT')}>Eşleştirmeyi kaydet</button>}
              {saved && <button type="button" className={styles.unmatch} disabled={!!saving} onClick={()=>void changeMatch(product.sku,'DELETE')}>Eşleştirmeyi kaldır</button>}
              {saving===product.sku && <span role="status">İşleniyor…</span>}
            </div></td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    {(catalog?.hasNext || page > 0) && <div className={styles.matchToolbar}>
      <button type="button" disabled={!page || loading || !!saving} onClick={()=>setPage(value=>value-1)}>Önceki</button>
      <span>Sayfa {page+1}</span>
      <button type="button" disabled={!catalog?.hasNext || loading || !!saving} onClick={()=>setPage(value=>value+1)}>Sonraki</button>
    </div>}
    </>}
  </>;
}
