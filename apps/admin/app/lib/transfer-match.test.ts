import assert from 'node:assert/strict';
import {test} from 'node:test';
import {approvalTarget,matchingOrders} from './transfer-match';

const row={collection_version:'a'.repeat(32),candidates:['A','B']};
test('order shortcut can only approve the requested matching order',()=>{
  assert.deepEqual(matchingOrders(row,'B'),['B']);
  assert.equal(approvalTarget(row,'B','A'),'B');
  assert.equal(approvalTarget({...row,candidates:['A']},'B'),'');
  assert.equal(approvalTarget(row,'C','A'),'');
});
test('unfiltered transfers require a valid choice for equal amounts',()=>{
  assert.equal(approvalTarget(row,''),'');
  assert.equal(approvalTarget(row,'','C'),'');
  assert.equal(approvalTarget(row,'','B'),'B');
  assert.equal(approvalTarget({...row,candidates:['A']},''),'A');
});
test('unknown version or missing candidates cannot be approved',()=>{
  assert.equal(approvalTarget({candidates:['A']},'A'),'');
  assert.equal(approvalTarget({collection_version:row.collection_version},'A'),'');
});
