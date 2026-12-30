const steps = [
  ['RECEIVED', 'Siparişiniz alındı', 'Siparişinizi kaydettik. Hazırlık tamamlandığında size tekrar bilgi vereceğiz.'],
  ['PREPARED', 'Siparişiniz hazır', 'Paketiniz hazırlandı. Kargo firmasına teslim edildiğinde takip numaranızı paylaşacağız.'],
  ['SHIPPED', 'Siparişiniz yolda', 'Paketiniz kargo firmasına teslim edildi. Gönderinizi aşağıdaki takip numarasıyla sorgulayabilirsiniz.'],
  ['DELIVERED', 'Siparişiniz teslim edildi', 'Kargo firması teslimatı tamamladı. Paket size ulaşmadıysa lütfen bizimle iletişime geçin.'],
] as const;

function escapeText(value:string){
  return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
}

export function mailTracking(body:string){
  return body.match(/^Takip numarası: ([A-Za-z0-9-]{1,64})\r?$/m)?.[1];
}
export function arasMailLink(provider:string|undefined,tracking:string|undefined){
  return provider==='aras' && tracking && /^\d{13}$/.test(tracking)
    ? 'https://kargotakip.araskargo.com.tr/mainpage.aspx?code='+tracking : undefined;
}
export function orderMailHtml(code:string|null,body:string,provider?:string):string|undefined {
  const index=steps.findIndex(([key])=>code==='TREX_MAIL_'+key);
  if(index<0)return;
  const [key,title,copy]=steps[index];
  const order=body.match(/^Sipariş numarası: (.+)$/m)?.[1]?.trim();
  const tracking=mailTracking(body);
  const link=key==='SHIPPED'?arasMailLink(provider,tracking):undefined;
  if(!order || (key==='SHIPPED'&&!tracking))return;
  const field=(label:string,value:string)=>`<div style="padding:10px 0"><div style="font-size:13px;color:#49685c">${label}</div><strong style="font-size:18px;overflow-wrap:anywhere">${escapeText(value)}</strong></div>`;
  return `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
<body style="margin:0;background:#f4f8f6;font-family:Arial,sans-serif;color:#123f31">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:white;border-radius:18px;border:1px solid #deebe4">
<tr><td align="center" style="padding:6px;color:#16563e"><img src="https://trextea.com.tr/brand/mail/logo.jpg" width="108" height="108" alt="TREX TEA" style="display:block;border:0"></td></tr>
<tr><td bgcolor="#e7f6ef" align="center"><img width="180" height="180" style="display:block;border:0" src="https://trextea.com.tr/brand/mail/${key.toLowerCase()}.jpg?v=2" alt="${title}"></td></tr>
<tr><td align="center" style="padding:26px 24px 12px">
<div style="font-size:12px;color:#37765a;font-weight:bold;letter-spacing:2px">SİPARİŞ • 0${index+1} / 04</div>
<h1 style="font: bold 27px/1.25 Georgia,serif;margin:12px 0">${title}</h1>
<p style="color:#405c51;font-size:16px;line-height:1.55;margin:0 auto 20px;max-width:420px">${copy}</p>
<div style="background:#f4f8f6;border-radius:12px;padding:6px 14px">${field('Sipariş numarası',order)}${key==='SHIPPED'&&tracking?field('Kargo takip numarası',tracking):''}</div>
${link?`<a href="${link}" style="display:inline-block;margin-top:18px;padding:14px 24px;border-radius:8px;background:#185c42;color:white;font-weight:bold;text-decoration:none">Aras Kargo · Kargomu takip et</a>`:''}
</td></tr><tr><td align="center" style="padding:12px 16px 24px;font-size:14px;line-height:1.9">
<strong>TREX Tea Müşteri Hizmetleri</strong><br>
<a style="color:#16563e" href="mailto:iletisim@trextea.tr">iletisim@trextea.tr</a> &nbsp;·&nbsp; <a style="color:#16563e" href="https://wa.me/905380402084">WhatsApp Destek</a><br>
<a style="color:#49685c" href="https://trextea.tr/">trextea.tr</a></td></tr></table></td></tr></table></body></html>`;
}
