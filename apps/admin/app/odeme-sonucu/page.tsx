'use client';

import {useEffect,useState} from 'react';

export default function PaymentResult(){
  const [embedded,setEmbedded]=useState(true);
  useEffect(()=>{
    const framed = window.parent !== window;
    setEmbedded(framed);
    if (framed) window.parent.postMessage('trex-paytr-return',window.location.origin);
  },[]);
  return <main>
    <h1>Ödeme sonucu</h1>
    <p>{embedded ? 'Sipariş durumu PayTR bildirimiyle doğrulanıyor.' : 'Ödeme durumunu paneldeki sipariş detayından kontrol edebilirsiniz.'}</p>
    {!embedded && <a href="/giris">Panele dön</a>}
  </main>;
}
