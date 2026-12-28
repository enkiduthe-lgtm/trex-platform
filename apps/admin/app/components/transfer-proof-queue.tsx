'use client';

import Link from 'next/link';
import {useEffect,useState} from 'react';
import {apiInView} from '../lib/api';
import {financeDateTime} from '../lib/finance-report';
import styles from './transfer-proof.module.css';

type Row={order_id:string;order_number:string;amount:string;currency:string;created_at:string;revision:number;total:number};
export function TransferProofQueue(){
  const [rows,setRows]=useState<Row[]|null>(null);
  const [error,setError]=useState('');
  const [page,setPage]=useState(0);
  const [reload,setReload]=useState(0);
  useEffect(()=>{
    let active=true;
    setRows(null);setError('');
    void apiInView<Row[]>(()=>active,`/admin/finance/pending-order-proofs?page=${page}`)
      .then(result=>{if(active)setRows(result);})
      .catch(e=>{if(active)setError(e instanceof Error?e.message:'Dekontlar getirilemedi.');});
    return ()=>{active=false;};
  },[page,reload]);
  return <section className={styles.card} aria-label="İncelenecek bayi dekontları">
    <div className={styles.head}><h3>İncelenecek bayi dekontları{rows?.length?` (${rows[0].total})`:''}</h3>
      <button type="button" onClick={()=>setReload(n=>n+1)}>Dekontları yenile</button></div>
    {error?<p className={styles.error} role="alert">{error}</p>:!rows?<p role="status">Yükleniyor…</p>:!rows.length?
      <p>{page?'Bu sayfada kayıt kalmadı.':'İnceleme bekleyen dekont yok.'}</p>:<>
      <small>Tüm tarihler · Belge incelemesi tahsilatı onaylamaz.</small>
      {rows.map(row=><div className={styles.row} key={row.order_id}>
        <span><strong>{row.order_number}</strong> · {financeDateTime(row.created_at)} · Belge {row.revision}</span>
        <strong>{Number(row.amount).toLocaleString('tr-TR',{style:'currency',currency:row.currency})}</strong>
        <Link href={`/siparisler/${row.order_id}#havale-dekontu`}>Dekontu incele</Link>
      </div>)}</>}
    {(page>0||(rows?.[0]?.total??0)>10)&&<div className={styles.head}>
      <button type="button" disabled={page===0} onClick={()=>setPage(p=>p-1)}>Önceki</button>
      <span>Sayfa {page+1}</span>
      <button type="button" disabled={(rows?.[0]?.total??0)<=(page+1)*10} onClick={()=>setPage(p=>p+1)}>Sonraki</button>
    </div>}
  </section>;
}
