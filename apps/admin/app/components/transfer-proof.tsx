'use client';
import { PanelSymbol } from "./panel-symbol";
import {useCallback,useEffect,useRef,useState} from 'react';
import {apiFile,apiInView} from '../lib/api';
import {financeDateTime} from '../lib/finance-report';
import styles from './transfer-proof.module.css';

type Proof={
  id:string;revision:number;status:'PENDING'|'CHECKED'|'REPLACE';mime:string;
  created_at:string;reviewed_at:string|null;reason:string|null;amount:string;currency:string;
  current_amount:boolean;
};
type Info={pending:boolean;canUpload:boolean;canReview:boolean;proof:Proof|null};
type Props={orderId:string;dealer?:boolean;canEdit?:boolean;refreshKey?:string};
const labels={PENDING:'İnceleme bekliyor',CHECKED:'Belge incelendi',REPLACE:'Yeni dekont istendi'};
const limit=3*1024*1024;

export function TransferProof(props:Props){
  return <Receipt key={props.orderId+(props.dealer?'dealer':'staff')} {...props}/>;
}

function Receipt({orderId,dealer=false,canEdit=false,refreshKey}:Props){
  const base=`/${dealer?'dealer-portal':'admin'}/orders/${encodeURIComponent(orderId)}/transfer-proof`;
  const [info,setInfo]=useState<Info|null>(null);
  const [file,setFile]=useState<File|null>(null);
  const [reason,setReason]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [preview,setPreview]=useState<{id:string;url:string;pdf:boolean}|null>(null);
  const [opened,setOpened]=useState('');
  const active=useRef(false),operation=useRef(false),serial=useRef(0);
  const input=useRef<HTMLInputElement>(null);
  const proof=info?.proof;
  const load=useCallback(async()=>{
    const current=++serial.current;
    const here=()=>active.current&&serial.current===current;
    try{
      const data=await apiInView<Info>(here,base);
      if(here()){setInfo(data);setError('');}
    }catch(err){
      if(here()){setInfo(null);setError(err instanceof Error?err.message:'Dekont bilgileri alınamadı.');}
    }
  },[base]);
  useEffect(()=>{active.current=true;return ()=>{active.current=false;serial.current++;};},[]);
  useEffect(()=>{if(!operation.current)void load();},[load,refreshKey]);
  useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview.url);},[preview]);
  useEffect(()=>{setPreview(null);setReason('');setOpened('');setFile(null);if(input.current)input.current.value='';},[proof?.id]);
  async function run(work:()=>Promise<void>){
    if(operation.current)return;
    operation.current=true;serial.current++;setBusy(true);setError('');setNotice('');
    try{await work();}catch(err){
      if(active.current)setError(err instanceof Error?err.message:'Dekont işlemi tamamlanamadı. Durumu yenileyin.');
    }finally{operation.current=false;if(active.current)setBusy(false);}
  }
  function upload(){
    if(!file||!info?.canUpload)return;
    void run(async()=>{
      const body=new FormData();body.append('proof',file);
      await apiInView(()=>active.current,base,{method:'POST',body});
      if(!active.current)return;
      setFile(null);setNotice('Dekont kaydedildi. Ödeme, banka kontrolünden sonra onaylanır.');
      await load();
    });
  }
  function open(){
    if(!proof)return;
    void run(async()=>{
      const blob=await apiFile(base+'/'+proof.id);
      if(!active.current)return;
      if(!['image/png','image/jpeg','application/pdf'].includes(blob.type)||blob.type!==proof.mime)
        throw new Error('Beklenen belge alınamadı.');
      const pdf=blob.type==='application/pdf';
      setPreview({id:proof.id,url:URL.createObjectURL(blob),pdf});
      if(!pdf)setOpened(proof.id);
    });
  }
  function decide(status:'CHECKED'|'REPLACE'){
    if(!proof||!info?.canReview||!canEdit||opened!==proof.id)return;
    void run(async()=>{
      await apiInView(()=>active.current,base+'/'+proof.id,{method:'PATCH',body:JSON.stringify({status,reason:status==='REPLACE'?reason.trim():undefined})});
      if(!active.current)return;
      setPreview(null);setReason('');
      setNotice(status==='REPLACE'?'Yeni dekont talebi siparişe eklendi.':'İnceleme kaydedildi. Tahsilat durumu değişmedi.');
      await load();
    });
  }
  const card=useRef<HTMLElement>(null);
  useEffect(()=>{
    if(!dealer&&window.location.hash==='#havale-dekontu')card.current?.scrollIntoView({block:'start'});
  },[dealer,orderId]);
  if(info&&!info.pending&&!proof)return null;
  return <section id={dealer?undefined:'havale-dekontu'} ref={card} className={styles.card} aria-label="Havale dekontu" aria-busy={busy}>
    <div className={styles.head}><h3><PanelSymbol name="bank"/>Havale dekontu</h3>
      <button type="button" disabled={busy} onClick={()=>void run(load)}>Yenile</button>
    </div>
    {error&&<p className={styles.error} role="alert">{error}</p>}
    {notice&&<p className={styles.notice} role="status">{notice}</p>}
    {!info&&!error&&<p role="status">Dekont bilgileri getiriliyor…</p>}
    {info&&<><p className={styles.badge}>{proof?labels[proof.status]:'Henüz dekont yüklenmedi'}</p>
      {info.pending&&<p>Bankadan ödeme teyidi bekleniyor. Dekont tek başına tahsilat onayı sağlamaz.</p>}
      {proof&&<>
        <p>Belge {proof.revision} · {financeDateTime(proof.created_at)} · {Number(proof.amount).toLocaleString('tr-TR',{style:'currency',currency:proof.currency})}</p>
        {proof.reviewed_at&&<p>Son inceleme · {financeDateTime(proof.reviewed_at)}</p>}
        {!proof.current_amount&&<p className={styles.error}>Sipariş tutarı veya para birimi değişmiş. Bu belge önceki tutara ait.</p>}
        {proof.reason&&<p className={styles.error}>Düzeltme nedeni · {proof.reason}</p>}
        {preview?.id===proof.id?<div className={styles.preview}>
          {preview.pdf?<a href={preview.url} download={`dekont-${proof.revision}.pdf`} onClick={()=>setOpened(proof.id)}>PDF dekontunu indir</a>:
            <img src={preview.url} alt="Havale dekontu" onError={()=>{setOpened('');setError('Görüntü okunamadı.');}}/>}
          <button type="button" onClick={()=>setPreview(null)}>Belgeyi kapat</button>
        </div>:<button type="button" disabled={busy} onClick={open}>Dekontu görüntüle</button>}
        {!dealer&&info.canReview&&canEdit&&<div className={styles.actions}>
          {opened!==proof.id?<small>Kontrol için önce dekontu açın. PDF ise indirip inceleyin.</small>:<>
          <button type="button" className={styles.primary} disabled={busy} onClick={()=>decide('CHECKED')}>İncelendi olarak işaretle</button>
          <label>Düzeltme gerekiyorsa nedeni
            <textarea maxLength={300} rows={2} value={reason} onChange={e=>setReason(e.target.value)} placeholder="Örnek: Tutar okunmuyor. Lütfen yeni bir dekont yükleyin."/>
          </label>
          <button type="button" disabled={busy||!reason.trim()} onClick={()=>decide('REPLACE')}>Yeni dekont iste</button>
          </>}
        </div>}
        {dealer&&info.pending&&proof.revision>=5&&!info.canUpload&&(!proof.current_amount||proof.status==='REPLACE')&&<p>Yükleme sınırına ulaşıldı. Destek bölümünden yardım isteyin.</p>}
      </>}
      {dealer&&info.canUpload&&<div className={styles.actions}>
        <label>Dekont dosyası
          <input ref={input} type="file" accept="image/jpeg,image/png,application/pdf" disabled={busy} onChange={e=>{
            const chosen=e.target.files?.[0];setNotice('');setError('');setFile(null);
            if(!chosen)return;
            if(!chosen.size||chosen.size>limit||!['image/jpeg','image/png','application/pdf'].includes(chosen.type)){
              setError('En fazla 3 MB boyutunda PDF, JPG veya PNG seçin.');e.target.value='';return;
            }
            setFile(chosen);
          }}/>
        </label>
        <small>PDF, JPG veya PNG · En fazla 3 MB. Yalnızca bu siparişin dekontunu paylaşın.</small>
        <button type="button" className={styles.primary} disabled={busy||!file} onClick={upload}>{busy?'İşlem sürüyor…':proof?'Yeni dekontu yükle':'Dekontu yükle'}</button>
      </div>}
    </>}
  </section>;
}
