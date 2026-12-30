import {panelMail} from './panel-mail';
it.each([["TREX Tea bayi başvurunuz alındı","application"],["TREX Tea bayi başvurunuz onaylandı","approved"],["Başvurunuz onaylanmadı","application"],["Şifre sıfırlama","security"],["Prim ödemesi onaylandı","commission"],["Bilgilendirme","notice"],["Sipariş bilgisi","received"]])('%s', (subject,image) => {
  const html = panelMail(subject,'<test> &\nörnek');
  expect(html).toContain('/brand/mail/'+image+'.jpg');
  expect(html).toContain('&lt;test&gt; &amp;<br>örnek');
  expect(html.match(/<img /g)).toHaveLength(2);
});
