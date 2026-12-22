import {orderMailHtml} from './order-mail-html';
describe('TREX Tea order email',()=>{
 it.each(['RECEIVED','PREPARED','SHIPPED','DELIVERED'])('renders only the matching image for %s',stage=>{
  const html=orderMailHtml('TREX_MAIL_'+stage,'Sipariş numarası: 123<test>\nTakip numarası: 4321')!;
  expect(html).toContain('/brand/mail/'+stage.toLowerCase()+'.jpg');
  expect(html.match(/<img /g)).toHaveLength(2);expect(html).toContain('/brand/mail/logo.jpg');
  expect(html).toContain('123&lt;test&gt;');
  expect(html.includes('4321')).toBe(stage==='SHIPPED');
  expect(html).not.toMatch(/revitalis|<test>/i);
 });
 it('keeps plain text for unrecognized or incomplete messages',()=>{
  expect(orderMailHtml('TREX_MAIL_SHIPPED','Sipariş numarası: 123')).toBeUndefined();
  expect(orderMailHtml(null,'test')).toBeUndefined();
 });
});

test('tracking button requires Aras and a numeric tracking code',()=>{
 const body='Sipariş numarası: 20261221-000001\nTakip numarası: 0000000000000';
 expect(orderMailHtml('TREX_MAIL_SHIPPED',body,'aras')).toContain('mainpage.aspx?code=0000000000000');
 for(const provider of ['other',undefined])expect(orderMailHtml('TREX_MAIL_SHIPPED',body,provider)).not.toContain('mainpage.aspx');
 expect(orderMailHtml('TREX_MAIL_DELIVERED',body,'aras')).not.toContain('mainpage.aspx');
 expect(orderMailHtml('TREX_MAIL_SHIPPED',body.replace('0000000000000','TRX-PKG-123'),'aras')).not.toContain('mainpage.aspx');
});
