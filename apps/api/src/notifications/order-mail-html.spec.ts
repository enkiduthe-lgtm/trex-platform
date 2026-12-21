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
