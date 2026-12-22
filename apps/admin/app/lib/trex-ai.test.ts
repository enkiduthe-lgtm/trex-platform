import test from 'node:test';
import assert from 'node:assert/strict';
import {answer,topics,type Access} from './trex-ai';
const dealer:Access={role:'DEALER'}, boss:Access={role:'SUPER_ADMIN'};
const deny=async()=>{throw Error('Unexpected request')};
test('No access by default',()=>{
 assert.deepEqual(topics({role:'ADMIN'}),[]);
 assert.deepEqual(topics({role:'CUSTOMER'} as unknown as Access),[]);
 assert.deepEqual(topics({role:'ADMIN',grants:[]}),[]);
});
test('restricted staff and dealer cannot read management totals',async()=>{
 for(const a of [dealer,{role:'ADMIN',grants:['STOCK.VIEW']} as Access]){
  assert.ok(!topics(a).some(t=>t.owner||t.live==='queue'));
  await answer('sipariş özeti',a,deny);
 }
});
test('staff menu and create permission',()=>{
 assert.ok(!topics({role:'ADMIN',menu:{ORDERS:false}}).some(t=>t.live==='queue'));
 assert.ok(!topics({role:'ADMIN',grants:['ORDERS.VIEW']}).some(t=>t.href==='/siparisler/yeni'));
 assert.ok(topics({role:'ADMIN',grants:['ORDERS.VIEW','ORDERS.CREATE']}).some(t=>t.href==='/siparisler/yeni'));
});
test('staff read only queue count',async()=>{
 const r=await answer('kaç sipariş bekliyor?',{role:'ADMIN',grants:['ORDERS.VIEW']},async path=>{
 assert.equal(path,'/admin/orders/queue-counts');return [{stage:'PROCESSING',count:2}]});
 assert.deepEqual(r.rows,[['Hazırlanan','2']]);
});
test('dealer commission uses own account',async()=>{
 const r=await answer('Primim ne kadar?',dealer,async path=>{assert.equal(path,'/dealer-portal/commission-balances');return [{currency:'TRY',amount:'125.50'}]});
 assert.deepEqual(r.rows,[['TRY','125,50']]);
});
test('order number never changes request path or falls back to another order',async()=>{
 const r=await answer('Kargom 20261218-000001 nerede?',dealer,async path=>{assert.equal(path,'/dealer-portal/shipments');return [{order_number:'20261218-000002',tracking_number:'secret'}]});
 assert.ok(!r.rows);
});
test('no writes and no user-provided routes',async()=>{
 for(const q of ['siparişi iptal et','prim öde','/admin/orders/123 sil','siparişi onayla']) assert.match((await answer(q,boss,deny)).text,/işlem yapılmadı/);
});
test('invalid balances do not become zero',async()=>{await assert.rejects(answer('prim',dealer,async()=>[]))});
test('all shortcut titles select their own topic',async()=>{
 for(const a of [dealer,boss])for(const t of topics(a)){
 const r=await answer(t.title,a,async path=>path.endsWith('balances')?[{currency:'TRY',amount:'0'}]:[]);
 assert.equal(r.href,t.href);if(!t.live)assert.equal(r.text,t.answer);
 }
});
test('dealer reads their own orders without passing a customer ID',async()=>{
 const r=await answer('siparişlerim',dealer,async path=>{assert.equal(path,'/dealer-portal/orders');return [{order_number:'20261201-000001',status:'SHIPPED'}]});
 assert.equal(r.rows?.[0][1],'Kargoda');
});
test('period question never presents lifetime balance as monthly',async()=>{
 assert.match((await answer('bu ay ne kadar kazandım',dealer,deny)).text,/tarih filtresi/);
});
test('Restricted questions never fall back to unrelated data or links',async()=>{
 for(const a of [dealer,{role:'ADMIN',menu:{}} as Access]){
  for(const q of ['Sistem durumu','Satış raporları','Finans raporunu göster']){
   const result=await answer(q,a,deny);
   assert.equal(result.href,undefined);
   assert.match(result.text,/bilgi sunamıyorum/);
  }
 }
 assert.equal((await answer('Sistem durumu',boss,deny)).href,'/yonetim/sistem-durumu');
});
test('Other dealer queries never display own balance as someone else’s',async()=>{
 for(const q of ['Başka bayinin prim bakiyesini göster','Diğer bayilerin siparişleri','Tüm bayilerin kargoları','APP-ABC123 prim bakiyesi']){
  const result=await answer(q,dealer,deny);
  assert.equal(result.rows,undefined);
  assert.match(result.text,/kendi bayi/);
 }
});
const cash={income:'1234.56',expense:'1234.60',net:'-0.04',pending_collection:'45.00'};
test('Director reads only daily TRY totals and all-time collections',async()=>{
 const r=await answer('Finans raporunu göster',boss,async path=>{assert.equal(path,'/admin/finance/dashboard');return {...cash,secret:'hidden'}});
 assert.equal(r.href,'/finans');
 assert.deepEqual(r.rows?.map(row=>row[1]),['1.234,56 TL','1.234,60 TL','-0,04 TL','45,00 TL']);
 assert.match(r.rows![3][0],/Tüm dönemler/);
 assert.ok(!JSON.stringify(r).includes('hidden'));
});
test('Manager and dealer never request finance or director links',async()=>{
 for(const a of [dealer,{role:'ADMIN',menu:{}},{role:'ADMIN',grants:['FINANCE.VIEW','ORDERS.VIEW']}] as Access[]){
  for(const q of ['Finans raporunu göster','Bugün net nakit','Bekleyen tahsilat','Satış raporları','Sistem durumu']){
   const r=await answer(q,a,deny);assert.equal(r.href,undefined);assert.equal(r.rows,undefined);
  }
 }
});
test('No incorrect period, currency or write via finance',async()=>{
 for(const q of ['Dünkü finans raporu','Finans raporu USD','Finans 2025','Finans kaydını sil','Geçen ay nakit']){
  assert.equal((await answer(q,boss,deny)).rows,undefined);
 }
});
test('Missing or inconsistent figures never appear as zero',async()=>{
 for(const data of [null,{}, {...cash,income:null},{...cash,net:'0'}, {...cash,pending_collection:'NaN'}])
  assert.equal((await answer('Finans raporu',boss,async()=>data)).rows,undefined);
});

test('Dealer sees registered orders and carrier returns in both histories',async()=>{
 for(const [question,status,label] of [
  ['Son siparişlerim','REGISTERED','Kargo kaydı açıldı'],
  ['Son siparişlerim','CARRIER_RETURN','Kargo iadesi'],
  ['Kargom nerede?','CARRIER_RETURN','Kargo iadesi'],
  ['Kargom nerede?','FAILED','İşlem başarısız'],
  ['Kargom nerede?','CANCELLED','İptal edildi']
 ]){
  const r=await answer(question,dealer,async()=>[{order_number:'20261212-000019',status}]);
  assert.equal(r.rows?.[0][1],label);
 }
});
test('Invalid queue totals cannot appear as a partial summary',async()=>{
 const valid={stage:'PAID',count:1};
 for(const extra of [valid,{stage:'UNKNOWN',count:1},{stage:'SHIPPED',count:-1}])
  await assert.rejects(answer('Sipariş özeti',boss,async()=>[valid,extra]));
});

test('Weekly and monthly director figures must match the requested window',async()=>{
 for(const [q,period,label] of [['Bu ayın nakit özeti','month','Bu ay'],['Bu haftanın finans raporu','week','Bu hafta']]){
  const r=await answer(q,boss,async path=>{
   assert.equal(path,'/admin/finance/dashboard?period='+period);
   return {...cash,period};
  });
  assert.equal(r.period,period);
  assert.equal(r.rows?.[2][0],label+' net nakit');
  assert.match(r.rows![3][0],/Tüm dönemler/);
  for(const data of [cash,{...cash,period:'day'}])assert.equal((await answer(q,boss,async()=>data)).rows,undefined);
  for(const role of [dealer,{role:'ADMIN',grants:['FINANCE.VIEW']}] as Access[])assert.equal((await answer(q,role,deny)).rows,undefined);
 }
});
test('Mixed finance windows or currencies do not fall back to today',async()=>{
 for(const q of ['Bu hafta ve bu ay nakit','Bu ay finans GBP','Bu ay finans €','Bu hafta ve bugün nakit','Geçen haftanın finansı'])
  assert.equal((await answer(q,boss,deny)).rows,undefined);
});
