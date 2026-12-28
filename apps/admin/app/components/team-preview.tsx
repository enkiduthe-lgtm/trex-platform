'use client';

import {useRef,useState} from 'react';
import {api} from '../lib/api';
import {tl,type Preview,type TeamData} from './team-model';
import s from './dealer-team.module.css';

export function TeamPreview({data}:{data:TeamData}) {
  const [form,setForm]=useState({dealerId:'',productId:'',units:'5',returned:'2',purpose:'CUSTOMER',available:'',cancelled:false});
  const [result,setResult]=useState<Preview>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  const change=(value:Partial<typeof form>)=>{setResult(undefined);setError('');setForm({...form,...value});};
  async function calculate() {
    if(lock.current) return;
    lock.current=true;setError('');setResult(undefined);setBusy(true);
    try {
      const response=await api<Preview>('/admin/dealer-network/preview',{
        method:'POST',body:JSON.stringify({...form,units:Number(form.units),returned:Number(form.returned)}),
      });
      setResult(response);
    }catch(e){setError(e instanceof Error?e.message:'Hesap yapılamadı.');}
    finally{lock.current=false;setBusy(false);}
  }
  return <section className={s.card}>
    <h3>Ürün başına paylaşım denemesi</h3>
    <p>Kabul edilen tutarlarla hesaplar. Stok, sipariş, ödeme ve hakediş kayıtlarını değiştirmez.</p>
    <form onSubmit={event=>{event.preventDefault();void calculate();}}>
      <fieldset disabled={busy} className={s.fields}>
        <label>Satışı yapan bayi<select required value={form.dealerId} onChange={event=>change({dealerId:event.target.value})}>
          <option value="">Bayi seçin</option>
          {data.members.filter(m=>m.status==='ACTIVE').map(m=><option key={m.id} value={m.id}>{m.company_name} · {m.code}</option>)}
        </select></label>
        <label>Ürün<select required value={form.productId} onChange={event=>change({productId:event.target.value})}>
          <option value="">Ürün seçin</option>
          {data.products.map(p=><option key={p.id} value={p.id}>{p.name} · {p.sku}</option>)}
        </select></label>
        <label>Satış türü<select value={form.purpose} onChange={event=>change({purpose:event.target.value})}>
          <option value="CUSTOMER">Müşteriye satış</option><option value="OWN_STOCK">Bayi stok alımı</option>
        </select></label>
        <label>Toplam ürün adedi<input required type="number" min="1" max="100000" step="1" value={form.units} onChange={e=>change({units:e.target.value})}/></label>
        <label>İade edilen adet<input required type="number" disabled={form.cancelled} min="0" max={form.units} step="1" value={form.returned} onChange={e=>change({returned:e.target.value})}/></label>
        <label>Kalan ürünlerin toplam prim bütçesi (TL)<input required inputMode="decimal" value={form.available} placeholder="Örn. 900,00" onChange={e=>change({available:e.target.value})}/></label>
        <label className={s.check}><input type="checkbox" checked={form.cancelled} onChange={e=>change({cancelled:e.target.checked,returned:'0'})}/>Sipariş iptal edildi</label>
        <button type="submit">{busy?'Hesaplanıyor…':'Payları hesapla'}</button>
      </fieldset>
    </form>
    {error&&<p role="alert" className={s.warning}>{error}</p>}
    {result&&<div aria-live="polite">
      <div className={s.stats}><div><small>Net adet</small><b>{result.remaining}</b></div>
        <div><small>Toplam pay</small><b>{tl(result.budget)}</b></div>
        <div><small>Eksik bütçe</small><b>{tl(result.shortage)}</b></div></div>
      {result.state==='BUDGET_REQUIRED'&&<p className={s.warning}>Bütçe yetersiz. Ek kaynak kararı gerekir. Paylar azaltılmadı.</p>}
      {result.state==='OWN_STOCK'&&<p>Bayi stok alımında ağ primi oluşmaz.</p>}
      {result.rows.map(row=><div className={s.row} key={row.dealerId}>
        <div><b>{row.name}</b><small>Adet başına {tl(row.netUnit)} · İlk tutar {tl(row.gross)} · İptal veya iade {tl(row.reversal)}</small></div>
        <strong>{tl(row.net)}</strong></div>)}
    </div>}
  </section>;
}
