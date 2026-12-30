'use client';

import { PanelSymbol } from "../components/panel-symbol";
import { useState } from 'react';
import { financeDateTime } from '../lib/finance-report';

export type DealerAgreement = {id:string;title:string;version:string;body:string;published_at:string};

export function DealerAgreementPanel({agreement,acceptedAt,busy,onAccept}:{
  agreement:DealerAgreement;acceptedAt:string|null;busy:boolean;onAccept:()=>void;
}){
  const [confirmed,setConfirmed]=useState(false);
  function download(){
    const text=[agreement.title,'Sürüm '+agreement.version,'Yayın '+financeDateTime(agreement.published_at),'',agreement.body.trim()].join('\n');
    const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
    const link=document.createElement('a');
    link.href=url;link.download='TREX-Bayilik-Sozlesmesi-'+agreement.version.replace(/[^a-zA-Z0-9._-]/g,'-')+'.txt';
    link.click();
    window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <section className="form-card" aria-label="Bayilik sözleşmesi">
    <h3><PanelSymbol name="file"/>Bayilik Sözleşmesi</h3><strong>{agreement.title}</strong>
    <p>Sürüm {agreement.version} · Yayın {financeDateTime(agreement.published_at)}</p>
    <details style={{border:"1px solid #9dcbb5",borderRadius:12,padding:16,background:"#f4fbf7"}} open={acceptedAt?undefined:true}>
      <summary style={{cursor:"pointer",fontWeight:700}}>Sözleşme metnini görüntüle / gizle</summary>
      <div style={{maxHeight:"45vh",overflowY:"auto",lineHeight:1.65}} tabIndex={0}>{agreement.body.trim().split(/\n\s*\n/).map((paragraph,index)=><p key={index} style={{whiteSpace:'pre-line'}}>{paragraph}</p>)}</div>
    </details>
    <button type="button" className="secondary" onClick={download}>Sözleşme Kopyasını İndir</button>
    {acceptedAt?<p>Onaylandı · {financeDateTime(acceptedAt)}</p>:<>
      <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={event=>setConfirmed(event.target.checked)}/> Sözleşme metnini okudum ve kendi adıma veya yetkili temsilci olarak kabul ediyorum.</label>
      <button type="button" disabled={!confirmed||busy} onClick={onAccept}>Sözleşmeyi Kabul Ediyorum</button>
    </>}
  </section>;
}
