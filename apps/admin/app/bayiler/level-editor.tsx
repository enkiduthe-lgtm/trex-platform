'use client';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { api, apiInView } from '../lib/api';
import type { useOrderPermissions } from '../lib/use-order-permissions';
import { effectiveDealerPrice, DealerPrice } from '../lib/dealer-prices';
import { dealerPackSummary } from '../lib/dealer-pack-summary';
import styles from './level-prices.module.css';

type Level={id:string;name:string;sort_order:number};
type Product={id:string;name:string};
type Workspace={ready:boolean;busy:boolean;beginAction:()=>boolean;endAction:()=>void;isReady:()=>boolean;isVisible:()=>boolean;getLevels:()=>Level[]};
type Props={levels:Level[];onSaved:()=>Promise<boolean>;access:ReturnType<typeof useOrderPermissions>;workspace:Workspace};
const sizes=[1] as const;
const validAmount=(value:unknown):value is string=>typeof value==='string'&&/^\d+(\.\d{1,2})?$/.test(value)&&Number.isFinite(Number(value))&&Number(value)<=9999999999.99;
const money=(price:DealerPrice)=>Number(price.amount).toLocaleString('tr-TR',{style:'currency',currency:price.currency});

export function LevelEditor({levels,onSaved,access,workspace}:Props){
  const [name,setName]=useState(''),[names,setNames]=useState<Record<string,string>>({}),[amounts,setAmounts]=useState<Record<string,string>>({});
  const [products,setProducts]=useState<Product[]>([]),[prices,setPrices]=useState<DealerPrice[]>([]),[productId,setProductId]=useState('');
  const [busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[ready,setReady]=useState(false),[loadError,setLoadError]=useState(''),[message,setMessage]=useState('');
  const alive=useRef(false),readyRef=useRef(false),version=useRef(0),pending=useRef<Promise<boolean>|null>(null),writeLock=useRef(false);
  const catalog=useRef<Product[]>([]);
  const current=useRef({name,names,amounts,productId,workspace});current.current={name,names,amounts,productId,workspace};
  const canRead=()=>access.accessRef.current.ready&&access.accessRef.current.permissions.viewProducts&&access.accessRef.current.permissions.viewPrices;
  const canWrite=()=>alive.current&&access.accessRef.current.ready&&access.accessRef.current.role==='SUPER_ADMIN'&&current.current.workspace.isReady()&&current.current.workspace.isVisible();
  const canReadPrices=!access.checking&&access.permissions.viewProducts&&access.permissions.viewPrices;
  const canPrice=!access.checking&&access.role==='SUPER_ADMIN';
  async function refresh():Promise<boolean>{
    if(!alive.current||!canRead())return false;
    if(pending.current)return pending.current;
    const ticket=++version.current,active=()=>alive.current&&version.current===ticket&&canRead();
    readyRef.current=false;setReady(false);setLoading(true);setLoadError('');
    const work=(async()=>{try{
      const [nextProducts,nextPrices]=await Promise.all([api<Product[]>('/admin/products'),api<DealerPrice[]>('/admin/prices')]);
      if(!active())return false;
      if(!Array.isArray(nextProducts)||nextProducts.some(row=>!row||typeof row.id!=='string'||typeof row.name!=='string')||!Array.isArray(nextPrices)||nextPrices.some(row=>!row||typeof row.id!=='string'||typeof row.product_id!=='string'||typeof row.scope!=='string'||!validAmount(row.amount)||typeof row.currency!=='string'||!/^[A-Z]{3}$/.test(row.currency)||!Number.isFinite(Date.parse(row.starts_at))||!(row.ends_at===null||typeof row.ends_at==='string'&&Number.isFinite(Date.parse(row.ends_at)))||!(row.dealer_level_id===null||typeof row.dealer_level_id==='string')))throw new Error('Seviye fiyatları doğrulanamadı.');
      catalog.current=nextProducts;setProducts(nextProducts);setPrices(nextPrices);readyRef.current=true;setReady(true);return true;
    }catch(error){if(active())setLoadError(error instanceof Error?error.message:'Fiyatlar yüklenemedi.');return false;}
    finally{if(alive.current&&version.current===ticket)setLoading(false);}})();
    pending.current=work;try{return await work;}finally{if(pending.current===work)pending.current=null;}
  }
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;version.current++;readyRef.current=false;pending.current=null;};},[]);
  useEffect(()=>{if(canReadPrices)void refresh();else{version.current++;pending.current=null;readyRef.current=false;catalog.current=[];setReady(false);setLoading(false);setPrices([]);setProducts([]);setLoadError('');}},[canReadPrices]);
  async function perform(path:string,method:string,body:unknown,confirmation:string,afterSave:()=>void,kind:'levels'|'prices'){
    if(!canWrite()||writeLock.current||kind==='prices'&&(!readyRef.current||!canRead())||!workspace.beginAction())return;
    writeLock.current=true;setBusy(true);setMessage('');
    const filter=current.current.productId;
    const active=()=>alive.current&&current.current.workspace.isVisible()&&(kind!=='prices'||current.current.productId===filter);
    try{
      await apiInView(active,path,{method,body:JSON.stringify(body)});
      if(!alive.current)return;
      afterSave();const refreshed=kind==='prices'?await refresh():await onSaved();
      if(alive.current)setMessage(confirmation+(refreshed?'':' Güncel kayıtlar alınamadı. İşlemi tekrarlamadan ilgili listeyi yenileyin.'));
    }catch(error){
      if(!alive.current)return;
      if(kind==='prices')await refresh();else await onSaved();
      if(alive.current)setMessage('İşlem sonucu doğrulanamadı. Tekrar göndermeden güncel kayıtları kontrol edin. '+(error instanceof Error?error.message:'Kaydedilemedi.'));
    }finally{writeLock.current=false;workspace.endAction();if(alive.current)setBusy(false);}
  }
  async function create(event:FormEvent){
    event.preventDefault();if(!canWrite())return;
    const draft=current.current.name.trim(),latest=workspace.getLevels(),sortOrder=[1,2,3].find(value=>!latest.some(level=>level.sort_order===value));
    if(!draft||draft.length>120)return;
    if(latest.length>=3||!sortOrder){setMessage('En fazla üç seviye tanımlanabilir.');return;}
    await perform('/admin/dealers/levels','POST',{code:'LV_'+crypto.randomUUID().replaceAll('-','').toUpperCase(),name:draft,sortOrder},'Seviye kaydedildi.',()=>{if(current.current.name.trim()===draft)setName('');},'levels');
  }
  async function rename(level:Level){
    const next=(current.current.names[level.id]??level.name).trim(),latest=workspace.getLevels().find(item=>item.id===level.id);
    if(!canWrite()||!latest||latest.name!==level.name||!next||next.length>120||next===latest.name)return;
    await perform('/admin/dealers/levels/'+level.id,'PATCH',{name:next},'Seviye adı güncellendi.',()=>setNames(previous=>{if(previous[level.id]?.trim()!==next)return previous;const copy={...previous};delete copy[level.id];return copy;}),'levels');
  }
  async function savePrice(product:Product,level:Level,size:number,draft:string){
    const key=product.id+':'+level.id+':'+size;
    if(!canWrite()||!readyRef.current||!canRead()||!validAmount(draft)||current.current.amounts[key]!==draft||!catalog.current.some(row=>row.id===product.id)||current.current.productId&&current.current.productId!==product.id||!workspace.getLevels().some(row=>row.id===level.id))return;
    await perform('/admin/prices','POST',{productId:product.id,scope:'DEALER_LEVEL',dealerLevelId:level.id,packSize:size,amount:Number(draft),currency:'TRY'},'Seviye fiyatı kaydedildi. '+product.name+' · '+level.name+' · '+size+' adet.',()=>setAmounts(previous=>previous[key]===draft?{...previous,[key]:''}:previous),'prices');
  }
  const blocked=busy||workspace.busy||!workspace.ready||access.checking;
  const shownProducts=products.filter(product=>!productId||product.id===productId);
  return <section id="seviyeler" className={`table-card dealer-level-editor ${styles.root}`}>
    <header className={styles.toolbar}><div><h2>Bayi Seviyeleri Ve Ürün Fiyatları</h2><p className="dealer-tip"><strong>Seviye fiyatları</strong> Güncel fiyatları karşılaştırmak için ürün filtresinden bir ürün seçin. Seviye adını değiştirirseniz ilgili satırdan kaydedin.</p></div>{canReadPrices&&<button type="button" className="secondary" disabled={blocked||loading} onClick={()=>void refresh()}>Fiyatları Yenile</button>}</header>
    {message&&<p role="status" className="notice">{message}</p>}
    {loadError&&canReadPrices&&<p role="alert" className={styles.errorNotice}>{loadError} Doğrulanana kadar fiyat kaydı kapalıdır. Fiyatları Yenile düğmesini kullanın.</p>}
    {canPrice&&<form className="dealer-toolbar" onSubmit={create}><label>Yeni Seviye Adı<input required maxLength={120} disabled={blocked} value={name} onChange={event=>setName(event.target.value)}/></label><button disabled={blocked||levels.length>=3}>Seviye Ekle</button></form>}
    <div className="table-wrap"><table className={styles.names}><thead><tr><th>Seviye Adı</th><th>Düzenleme</th></tr></thead><tbody>{levels.map(level=><tr key={level.id}><td><input aria-label={`${level.name} Seviye Adı`} maxLength={120} disabled={blocked||!canPrice} value={names[level.id]??level.name} onChange={event=>setNames(previous=>({...previous,[level.id]:event.target.value}))} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();void rename(level);}}}/></td><td>{canPrice?<button type="button" disabled={blocked||!names[level.id]?.trim()||names[level.id].trim()===level.name} onClick={()=>void rename(level)}>Seviye Adını Kaydet</button>:'Yalnız Görüntüleme'}</td></tr>)}</tbody></table></div>
    {!canReadPrices?<p role="status">Seviye fiyatları için ürün ve fiyat görüntüleme yetkisi gereklidir.</p>:<>
      <label>Ürün Filtresi<select disabled={busy||workspace.busy} value={productId} onChange={event=>setProductId(event.target.value)}><option value="">Tüm Ürünler</option>{products.map(product=><option key={product.id} value={product.id}>{product.name}</option>)}</select></label>
      {loading?<p role="status">Kayıtlı fiyatlar yükleniyor…</p>:<div className="table-wrap"><table className={styles.priceTable}><thead><tr><th>Ürün</th><th>Bayi Seviyesi</th><th>Tekli Fiyat</th></tr></thead><tbody>{shownProducts.flatMap(product=>levels.map(level=><tr key={product.id+':'+level.id}><td><b>{product.name}</b></td><td>{level.name}</td>{sizes.map(size=>{
        const key=product.id+':'+level.id+':'+size,currentPrice=effectiveDealerPrice(prices,product.id,level.id,size);
        const summary=currentPrice&&size>1?dealerPackSummary(currentPrice,effectiveDealerPrice(prices,product.id,level.id,1),size):null,draft=amounts[key]??'';
        return <td key={size}><div className={styles.priceCell}><strong>{currentPrice?money(currentPrice):ready?'Tanımlanmamış':'Doğrulanamadı'}</strong>{summary&&<small className={styles.packSummary}>Adet Başına: {summary.unitPrice}{summary.saving&&<span>Tekli Alıma Göre {summary.saving} Tasarruf</span>}</small>}{canPrice&&<><input aria-label={`${product.name} ${level.name} ${size===1?'Tekli':`${size}’li Toplam`} Fiyatı`} type="number" min="0" max="9999999999.99" step="0.01" disabled={blocked||!ready} value={draft} placeholder={currentPrice?.amount??'Yeni Fiyat'} onChange={event=>setAmounts(previous=>({...previous,[key]:event.target.value}))}/><button type="button" disabled={blocked||!ready||!validAmount(draft)} onClick={()=>void savePrice(product,level,size,draft)}>Fiyatı Kaydet</button></>}</div></td>;
      })}</tr>))}</tbody></table>{!shownProducts.length&&<p className="empty-state">{ready?'Gösterilecek ürün bulunamadı.':'Fiyat listesi doğrulanamadı. Yeniden yükleyin.'}</p>}{!levels.length&&<p className="empty-state">Önce bayi seviyesi ekleyin.</p>}</div>}
    </>}
    {!canPrice&&!access.checking&&<p>Fiyat kaydetmek için Müdür yetkisi gereklidir.</p>}
  </section>;
}
