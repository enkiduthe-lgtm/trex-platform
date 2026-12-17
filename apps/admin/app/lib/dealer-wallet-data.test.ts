import test from 'node:test';
import assert from 'node:assert/strict';
import {validateDealerWallet} from './dealer-wallet-data';

const wallet=(balance_sufficient:unknown)=>({
  balance:{available:'-0.01',eligible:'0.00'},deductions:[],earnings:[],sales:[],spends:[],
  requests:[{id:'request',currency:'TRY',amount:'100.00',created_at:'2026-12-01',
    status:'APPROVED',due_date:'2026-12-05',paid_at:null,balance_sufficient}]
});
test('keeps the insufficient balance warning on approved requests',()=>{
  assert.equal(validateDealerWallet(wallet(false)).requests[0].balance_sufficient,false);
});
test('rejects malformed balance checks',()=>{
  assert.throws(()=>validateDealerWallet(wallet('false')));
});
