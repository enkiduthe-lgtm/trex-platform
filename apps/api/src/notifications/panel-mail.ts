const escapeHtml = (v: string) => v.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

function artwork(subject: string) {
  const s = subject.toLocaleLowerCase('tr-TR');
  if (/şifre|parola|güvenlik/.test(s)) return ['security','Hesap güvenliği'];
  if (s.includes('başvuru')) {
    if (/başvurunuz onaylandı[.!]?$/.test(s.trim())) return ['approved','Bayilik onayı'];
    return ['application','Başvuru bildirimi'];
  }
  if (s.includes('prim')) return ['commission','Prim bildirimi'];
  if (s.includes('sipariş')) return ['received','Sipariş bildirimi'];
  return ['notice','Panel bildirimi'];
}

export function panelMail(subject: string, body: string) {
  const [image,label] = artwork(subject);
  return '<div lang="tr" style="background:#edf6f0;padding:16px 8px">' +
    '<table role="presentation" align="center" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-top:5px solid #18764c;font:16px/1.6 Arial,sans-serif;color:#183e30">' +
    '<tr><td align="center"><img src="https://trextea.com.tr/brand/mail/logo.jpg" alt="TREX Tea" width="108" height="108" style="display:block"></td></tr>' +
    '<tr><td align="center" bgcolor="#e7f6ef"><img width="180" height="180" style="display:block" src="https://trextea.com.tr/brand/mail/'+image+'.jpg?v=2" alt=""></td></tr>' +
    '<tr><td style="padding:24px;overflow-wrap:anywhere;word-break:break-word"><strong style="color:#12603c">'+label+'</strong>' +
    '<h1 style="font-size:22px;line-height:1.3">'+escapeHtml(subject)+'</h1><p>'+escapeHtml(body).replace(/\r?\n/g,'<br>')+'</p></td></tr></table></div>';
}
