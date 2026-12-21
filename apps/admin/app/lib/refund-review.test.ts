import test from 'node:test';
import assert from 'node:assert/strict';
import {inspect,differences,amount,type Row} from './refund-review';
const r:Row={order_number:'test',sku:'5',archived:true,pending:0,settled:2,role:'DEALER',recipient:null,currency:'TRY',earned:'10',status:'PAID',excess:'4.00',over_deducted:'0'};
test('known deduction remains visible without payment detail',()=>{
  assert.match(inspect(r).label,/Eksik kesinti.*elle kontrol/);
  assert.equal(inspect({...r,excess:'0'}).review,true);
});
test('missing earning on settled vs pending',()=>{
  assert.ok(inspect({...r,earned:null}).review);
  assert.ok(!inspect({...r,earned:null,settled:0,pending:2}).review);
});
test('separate roles, currencies and payment gaps, exclude invalid quantities',()=>{
  const totals=differences([r,{...r,excess:'0.01'},{...r,invalid_quantity:true},{...r,currency:'USD'},{...r,role:'DIRECTOR',paid:'10',paid_excess:'4'},{...r,role:'EXECUTIVE',excess:'0',over_deducted:'0.30'}]);
  assert.deepEqual(totals.map(t=>[t.missing,t.extra,t.payment]),[[401n,0n,0n],[400n,0n,0n],[400n,0n,400n],[0n,30n,0n]]);
});
test('exact formatting and unavailable values',()=>{
  assert.equal(amount('9007199254740993.01','TRY'),'9.007.199.254.740.993,01 TRY');
  assert.equal(amount('','TRY'),'—');
  assert.ok(inspect({...r,status:'AVAILABLE',excess:''}).review);
  assert.ok(!inspect({...r,status:'AVAILABLE',excess:'0.00'}).review);
});
