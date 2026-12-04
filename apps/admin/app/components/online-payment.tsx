'use client';

import {useEffect, useRef, useState} from 'react';
import {api} from '../lib/api';
import styles from './online-payment.module.css';

type PaymentStatus = 'PENDING' | 'FAILED' | 'SUCCEEDED';
type OrderPayment = {payment_status?: string|null; payments?: {provider:string; status:string}[]};

export function OnlinePayment({orderId,dealer=false,onRefresh}:{orderId:string;dealer?:boolean;onRefresh?:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const checking = useRef(false);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;
  const [frameUrl,setFrameUrl] = useState('');
  const [busy,setBusy] = useState(false);
  const [status,setStatus] = useState<PaymentStatus>('PENDING');
  const [error,setError] = useState('');
  const [statusError,setStatusError] = useState(false);
  const orderPath = `/${dealer?'dealer-portal':'admin'}/orders/${orderId}`;

  useEffect(()=>{
    if (!frameUrl || status !== 'PENDING') return;
    let active = true;
    async function check() {
      if (checking.current || document.visibilityState === 'hidden') return;
      checking.current = true;
      try {
        const order = await api<OrderPayment>(orderPath);
        if (!active) return;
        const paymentStatus = dealer ? order.payment_status : order.payments?.find(payment=>payment.provider==='paytr')?.status;
        setStatusError(false);
        if (paymentStatus==='SUCCEEDED' || paymentStatus==='FAILED') setStatus(paymentStatus);
      } catch {
        if (active) setStatusError(true);
      } finally {
        checking.current = false;
      }
    }
    void check();
    const timer = window.setInterval(()=>void check(),6000);
    const onReturn = (event: MessageEvent) => {
      const frame = dialog.current?.querySelector('iframe');
      if (event.origin === window.location.origin && event.source === frame?.contentWindow && event.data === 'trex-paytr-return') void check();
    };
    window.addEventListener('message',onReturn);
    return ()=>{active=false;window.clearInterval(timer);window.removeEventListener('message',onReturn);};
  },[frameUrl,status,orderPath,dealer]);

  async function open() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const {redirectUrl}=await api<{redirectUrl:string}>(`${orderPath}/online-payment`,{method:'POST'});
      const url=new URL(redirectUrl);
      if (url.origin!=='https://www.paytr.com' || !/^\/odeme\/guvenli\/[A-Za-z0-9_-]+$/.test(url.pathname) || url.search || url.hash) {
        throw new Error('PayTR ödeme adresi doğrulanamadı.');
      }
      setStatus('PENDING');
      setStatusError(false);
      setFrameUrl(url.href);
      dialog.current?.showModal();
    } catch(reason) {
      setError(reason instanceof Error ? reason.message : 'PayTR açılamadı.');
    } finally {
      setBusy(false);
    }
  }

  return <div>
    <button type="button" disabled={busy} onClick={()=>void open()}>{busy?'PayTR açılıyor…':'Online Öde (PayTR)'}</button>
    {error && <p role="alert">{error}</p>}
    <dialog ref={dialog} className={styles.dialog} aria-label="PayTR güvenli ödeme" onClose={()=>{setFrameUrl('');refresh.current?.();}}>
      <header className={styles.header}>
        <strong>PayTR güvenli ödeme</strong>
        <button type="button" onClick={()=>dialog.current?.close()} aria-label="Ödeme penceresini kapat">Kapat</button>
      </header>
      {frameUrl && status==='PENDING' && <iframe title="PayTR kart ödeme formu" src={frameUrl} referrerPolicy="strict-origin-when-cross-origin"/>}
      {status==='SUCCEEDED' && <p role="status">Ödeme doğrulandı. Sipariş detayına dönebilirsiniz.</p>}
      {status==='FAILED' && <p role="status">PayTR ödemeyi tamamlayamadı. Pencereyi kapatıp siparişten tekrar deneyebilirsiniz.</p>}
      {statusError && <p role="status">Ödeme durumu şu anda alınamıyor. Bağlantı yeniden kontrol ediliyor.</p>}
    </dialog>
  </div>;
}
