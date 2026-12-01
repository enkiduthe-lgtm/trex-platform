'use client';

import { useState } from 'react';

export function ExpiredWriteNotice({
  expired,
  acknowledged,
  canAcknowledge,
  onAcknowledge,
  itemName,
  hint,
}: {
  expired: boolean;
  acknowledged: boolean;
  canAcknowledge: boolean;
  onAcknowledge: () => boolean;
  itemName: string;
  hint?: string;
}) {
  const [acknowledgementError,setAcknowledgementError]=useState('');
  if (!expired) return null;
  return <section className="notice" role="alert" aria-live="polite">
    <h2>Yeni {itemName.toLocaleLowerCase('tr-TR')} kaydından önce geçmişi kontrol edin</h2>
    <p>Önceki gönderimin güvenli tekrar süresi dolmuş. Mevcut kayıtlarda aynı {itemName.toLocaleLowerCase('tr-TR')} işleminin oluşup oluşmadığını kontrol edin. Bu kontrol onaylanana kadar yeni kayıt gönderilemez.</p>
    {hint&&<p>{hint}</p>}
    {acknowledged ? <p>Geçmiş kontrolü onaylandı; yeni kayıt açabilirsiniz.</p> : <><button type="button" className="secondary" disabled={!canAcknowledge} onClick={()=>{setAcknowledgementError('');if(!onAcknowledge())setAcknowledgementError('Güvenli kontrol işareti temizlenemedi. Sayfayı yenileyip geçmişi tekrar kontrol edin.');}}>Mevcut geçmişi kontrol ettim, devam et</button>{acknowledgementError&&<p role="alert">{acknowledgementError}</p>}</>}
  </section>;
}
