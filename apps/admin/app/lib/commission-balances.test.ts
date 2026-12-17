import test from 'node:test';
import assert from 'node:assert/strict';
import {verifiedCommissionBalances} from './commission-balances';
const tl={currency:'TRY',amount:'-0.01'};
test('retains negative and zero balances',()=>{
  const rows=[tl,{currency:'EUR',amount:'0'}];
  assert.deepEqual(verifiedCommissionBalances(rows),rows);
});
test('rejects missing, duplicated or malformed commission balances',()=>{
  for(const rows of [null,[],[tl,tl],[{...tl,currency:'EUR'}],[{...tl,amount:1}],[{...tl,amount:'1.234'}],[null]])
    assert.throws(()=>verifiedCommissionBalances(rows));
});
