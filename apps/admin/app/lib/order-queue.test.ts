import test from 'node:test';
import assert from 'node:assert/strict';
import {orderQueueStatus,nextPreparationAction,needsTransferMatching} from './order-queue';

test('a completed full return takes precedence over an older carrier state', () => {
  const returned = {status:'PROCESSING', sales_status:'REFUNDED', shipment_status:'CREATED', packed_at:'2026-11-06'};
  assert.equal(orderQueueStatus(returned),'REFUNDED');
  assert.equal(nextPreparationAction(returned),null);
  assert.equal(needsTransferMatching({...returned,status:'PENDING_PAYMENT',payment_method:'bank_transfer'}),false);
});

test('registration is separate from dispatch and real tracking',()=>{
  assert.equal(orderQueueStatus({status:'PROCESSING',shipment_status:'CREATED'}),'REGISTERED');
  assert.equal(orderQueueStatus({status:'PROCESSING',shipment_status:'IN_TRANSIT'}),'SHIPPED');
  assert.equal(orderQueueStatus({status:'PROCESSING',shipment_status:'DELIVERED'}),'DELIVERED');
  assert.equal(orderQueueStatus({status:'PROCESSING',shipment_status:null}),'PROCESSING');
});
test('shipment history never reopens cancelled or refunded orders',()=>{
  for(const status of ['CANCELLED','REFUNDED']) {
    for(const shipment_status of ['CREATED','IN_TRANSIT','DELIVERED']) {
      assert.equal(orderQueueStatus({status,shipment_status,tracking_direction_code:'3'}),status);
    }
  }
});

test('a confirmed delivery leaves the shipped queue even when the order snapshot is older',()=>{
  assert.equal(orderQueueStatus({status:'SHIPPED',shipment_status:'DELIVERED'}),'DELIVERED');
  assert.equal(orderQueueStatus({status:'DELIVERED',shipment_status:'IN_TRANSIT'}),'DELIVERED');
  assert.equal(orderQueueStatus({status:'SHIPPED',shipment_status:'DELIVERED',tracking_direction_code:'3'}),'CARRIER_RETURN');
});

test('carrier returns leave the active queues until the refund is complete', () => {
  const returned = {status:'SHIPPED',shipment_status:'FAILED',tracking_direction_code:'3'};
  assert.equal(orderQueueStatus(returned),'CARRIER_RETURN');
  assert.equal(orderQueueStatus({...returned,sales_status:'REFUNDED'}),'REFUNDED');
  assert.equal(orderQueueStatus({...returned,tracking_direction_code:null}),'SHIPPED');
});

test('preparation proceeds in sequence and never restarts a registered or terminal shipment',()=>{
  assert.equal(nextPreparationAction({status:'PAID'}),'prepare');
  assert.equal(nextPreparationAction({status:'PROCESSING',preparation_status:'COMPLETED'}),'pack');
  assert.equal(nextPreparationAction({status:'PROCESSING',packed_at:'2026-11-06'}),'ship');
  assert.equal(nextPreparationAction({status:'PROCESSING',packed_at:'2026-11-06',shipment_status:'FAILED'}),'ship');
  assert.equal(nextPreparationAction({status:'PROCESSING',packed_at:'2026-11-06',shipment_status:'FAILED',tracking_direction_code:'3'}),null);
  for(const status of ['PENDING_PAYMENT','SHIPPED','DELIVERED','CANCELLED','REFUNDED'])assert.equal(nextPreparationAction({status}),null);
  for(const shipment_status of ['CREATED','IN_TRANSIT','DELIVERED','RETURNED'])assert.equal(nextPreparationAction({status:'PROCESSING',shipment_status}),null);
});

test('only pending bank transfers offer transfer matching',()=>{
  assert.equal(needsTransferMatching({status:'PENDING_PAYMENT',payment_method:'bank_transfer'}),true);
  assert.equal(needsTransferMatching({status:'PENDING_PAYMENT',payment_method:'bank_transfer',payment_status:'FAILED'}),false);
  for(const payment_method of ['cash','cash_on_delivery_cash','cash_on_delivery_card','paytr','dealer_commission',null,undefined]) {
    assert.equal(needsTransferMatching({status:'PENDING_PAYMENT',payment_method}),false);
  }
  for(const status of ['PAID','PROCESSING','SHIPPED','DELIVERED','CANCELLED','REFUNDED']) {
    assert.equal(needsTransferMatching({status,payment_method:'bank_transfer'}),false);
  }
});

test('preparation reflects payment status and shipment requires a package barcode', () => {
  assert.equal(nextPreparationAction({status:'PROCESSING', payment_method:'bank_transfer', payment_status:'PENDING'}), null);
  assert.equal(nextPreparationAction({status:'PROCESSING', payment_method:'cash_on_delivery_card', payment_status:'FAILED'}), null);
  assert.equal(nextPreparationAction({status:'PROCESSING', payment_method:'cash_on_delivery_card', payment_status:'PENDING'}), 'prepare');
  assert.equal(nextPreparationAction({status:'PROCESSING', payment_method:'bank_transfer', payment_status:'SUCCEEDED'}), 'prepare');
  assert.equal(nextPreparationAction({status:'PROCESSING', packed_at:'2026-11-06', package_barcode:null}), null);
  assert.equal(nextPreparationAction({status:'PROCESSING', packed_at:'2026-11-06', package_barcode:'TRX-PKG-1'}), 'ship');
});
test('an approved return pauses new fulfillment but preserves carrier visibility',()=>{
  for(const order of [{status:'PAID'},{status:'PROCESSING',preparation_status:'COMPLETED'},{status:'PROCESSING',packed_at:'now',package_barcode:'PACK'}]){
    assert.equal(nextPreparationAction({...order,fulfillment_hold:true}),null);
  }
  assert.equal(orderQueueStatus({status:'SHIPPED',shipment_status:'DELIVERED',fulfillment_hold:true}),'DELIVERED');
});

test('an unpacked cancelled pick can restart only once the partial return hold is lifted',()=>{
  const order = {status:'PAID',preparation_status:'CANCELLED'};
  assert.equal(nextPreparationAction(order),'prepare');
  assert.equal(nextPreparationAction({...order,fulfillment_hold:true}),null);
  assert.equal(nextPreparationAction({...order,sales_status:'REFUNDED'}),null);
  assert.equal(nextPreparationAction({...order,status:'CANCELLED'}),null);
});

test('Processing orders must still pass payment checks before packing or shipping',()=>{
 for(const stage of [{preparation_status:'COMPLETED'},{packed_at:'now',package_barcode:'PKG'}]){
  for(const payment_status of ['FAILED','REFUNDED','PENDING',null]){
   assert.equal(nextPreparationAction({status:'PROCESSING',payment_method:'bank_transfer',payment_status,...stage}),null);
  }
  for(const payment_method of ['cash_on_delivery_cash','cash_on_delivery_card']){
   assert.equal(nextPreparationAction({status:'PROCESSING',payment_method,payment_status:'PENDING',...stage}),stage.packed_at?'ship':'pack');
  }
  assert.equal(nextPreparationAction({status:'PROCESSING',payment_status:'SUCCEEDED',...stage}),stage.packed_at?'ship':'pack');
 }
});
