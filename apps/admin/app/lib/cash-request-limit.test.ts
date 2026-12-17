import test from 'node:test';
import assert from 'node:assert/strict';
import {cashRequestLimit} from './dealer-wallet-data';
test('cash requests respect both current and eligible balances after returns',()=>{
  assert.equal(cashRequestLimit({available:'99.99',eligible:'100.00'}),99.99);
  assert.equal(cashRequestLimit({available:'100.00',eligible:'70.00'}),70);
  assert.equal(cashRequestLimit({available:'-0.01',eligible:'70.00'}),0);
  assert.equal(cashRequestLimit({available:'100',eligible:'invalid'}),0);
});
