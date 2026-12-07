import test from 'node:test';
import assert from 'node:assert/strict';
import { orderPermissions } from './order-permissions';

test('finance workspace creation, editing, deletion and transfer approval stay separate',()=>{
 const profile=(...grants:string[])=>orderPermissions('ADMIN',{configured:true,grants:['FINANCE.VIEW',...grants]});
 const view=profile();assert.equal(view.financeCreate,false);assert.equal(view.financeEdit,false);assert.equal(view.financeDelete,false);assert.equal(view.financeApprove,false);
 const create=profile('FINANCE.CREATE');assert.equal(create.financeCreate,true);assert.equal(create.financeApprove,false);
 const approve=profile('FINANCE.APPROVE');assert.equal(approve.financeApprove,true);assert.equal(approve.financeCreate,false);
 const edit=profile('FINANCE.EDIT','FINANCE.DELETE');assert.equal(edit.financeEdit,true);assert.equal(edit.financeDelete,true);assert.equal(edit.financeCreate,false);
});

test('view-only managers do not receive mutation or finance actions', () => {
  const result = orderPermissions('ADMIN', { configured: true, grants: ['ORDERS.VIEW'] });
  const {viewOrders,...actions}=result;
  assert.equal(viewOrders,true);
  assert.equal(Object.values(actions).some(Boolean), false);
});
test('order creation and editing permissions remain independent', () => {
  const create = orderPermissions('ADMIN', { configured: true, grants: ['ORDERS.VIEW', 'ORDERS.CREATE'] });
  assert.equal(create.create, true);
  assert.equal(create.edit, false);
  const edit = orderPermissions('ADMIN', { configured: true, grants: ['ORDERS.VIEW', 'ORDERS.EDIT'] });
  assert.equal(edit.create, false);
  assert.equal(edit.edit, true);
});
test('preparation permission does not authorize shipping or finance', () => {
  const result = orderPermissions('ADMIN', { configured: true, grants: ['STOCK.VIEW', 'STOCK.EDIT'] });
  assert.equal(result.prepare, true);
  assert.equal(result.ship, false);
  assert.equal(result.transfers, false);
});
test('mutation grants also require view permission', () => {
  const result = orderPermissions('ADMIN', { configured: true, grants: ['ORDERS.CREATE', 'SHIPPING.CREATE', 'STOCK.EDIT'] });
  assert.equal(Object.values(result).some(Boolean), false);
});
test('director, warehouse and legacy manager behavior follow their roles', () => {
  assert.equal(Object.values(orderPermissions('SUPER_ADMIN')).every(Boolean), true);
  assert.equal(orderPermissions('WAREHOUSE').prepare, true);
  assert.equal(orderPermissions('WAREHOUSE').ship, true);
  assert.equal(orderPermissions('WAREHOUSE').create, false);
  assert.equal(orderPermissions('ADMIN', { configured: false, grants: null }).edit, true);
  assert.equal(Object.values(orderPermissions('DEALER')).some(Boolean), false);
});

test('shipping creation does not authorize manual delivery or customer access', () => {
  const result = orderPermissions('ADMIN', { configured: true, grants: ['SHIPPING.VIEW', 'SHIPPING.CREATE'] });
  assert.equal(result.viewShipping, true);
  assert.equal(result.ship, true);
  assert.equal(result.verify, true);
  assert.equal(result.updateShipment, false);
  assert.equal(result.viewCustomer, false);
  assert.equal(result.viewDealer, false);
});
test('manual shipping status and customer cards require their own permissions', () => {
  const result = orderPermissions('ADMIN', { configured: true, grants: ['SHIPPING.VIEW', 'SHIPPING.APPROVE', 'CUSTOMERS.VIEW'] });
  assert.equal(result.updateShipment, true);
  assert.equal(result.viewCustomer, true);
  assert.equal(result.viewDealer, false);
  assert.equal(result.ship, false);
  assert.equal(result.edit, false);
});

test('manager collection access is read-only even with finance write grants', () => {
  const view = orderPermissions('ADMIN', { configured: true, grants: ['FINANCE.VIEW'] });
  assert.equal(view.transfers, true);
  assert.equal(view.transferHistory, true);
  assert.equal(view.createTransfer, false);
  assert.equal(view.approveTransfer, false);
  const entry = orderPermissions('ADMIN', { configured: true, grants: ['FINANCE.VIEW', 'FINANCE.CREATE'] });
  assert.equal(entry.createTransfer, false);
  assert.equal(entry.financeCreate, true);
  assert.equal(entry.approveTransfer, false);
  const approval = orderPermissions('ADMIN', { configured: true, grants: ['FINANCE.VIEW', 'FINANCE.APPROVE'] });
  assert.equal(approval.approveTransfer, false);
  assert.equal(orderPermissions('SUPER_ADMIN').approveTransfer, true);
  assert.equal(approval.createTransfer, false);
});
test('legacy managers retain collection viewing without write access or full history', () => {
  const result = orderPermissions('ADMIN', { configured: false, grants: null });
  assert.equal(result.transfers, true);
  assert.equal(result.approveTransfer, false);
  assert.equal(result.createTransfer, false);
  assert.equal(result.transferHistory, false);
});

test('dealer approval and level editing require separate grants', () => {
  const approve = orderPermissions('ADMIN', { configured: true, grants: ['DEALERS.VIEW', 'DEALERS.APPROVE'] });
  assert.equal(approve.approveDealer, true);
  assert.equal(approve.editDealer, false);
  assert.equal(approve.createDealer, false);
  const edit = orderPermissions('ADMIN', { configured: true, grants: ['DEALERS.VIEW', 'DEALERS.EDIT'] });
  assert.equal(edit.editDealer, true);
  assert.equal(edit.approveDealer, false);
  assert.equal(edit.createDealer, false);
});
test('dealer creation requires both view and create permission', () => {
  assert.equal(orderPermissions('ADMIN', { configured: true, grants: ['DEALERS.CREATE'] }).createDealer, false);
  assert.equal(orderPermissions('ADMIN', { configured: true, grants: ['DEALERS.VIEW', 'DEALERS.CREATE'] }).createDealer, true);
});

test('expense creation and deletion require independent finance grants',()=>{
 const create=orderPermissions('ADMIN',{configured:true,grants:['FINANCE.VIEW','FINANCE.CREATE']});
 assert.equal(create.createExpense,true);assert.equal(create.deleteExpense,false);
 const remove=orderPermissions('ADMIN',{configured:true,grants:['FINANCE.VIEW','FINANCE.DELETE']});
 assert.equal(remove.createExpense,false);assert.equal(remove.deleteExpense,true);
 assert.equal(orderPermissions('ADMIN',{configured:true,grants:['FINANCE.DELETE']}).deleteExpense,false);
});

test('current-account posting requires its own view and create grants',()=>{
 assert.equal(orderPermissions('SUPER_ADMIN').currentCreate,true);
 assert.equal(orderPermissions('DEALER').currentCreate,false);
 assert.equal(orderPermissions('ADMIN',{configured:true,grants:['CURRENT.VIEW']}).currentCreate,false);
 assert.equal(orderPermissions('ADMIN',{configured:true,grants:['CURRENT.CREATE']}).currentCreate,false);
 assert.equal(orderPermissions('ADMIN',{configured:true,grants:['CURRENT.VIEW','CURRENT.CREATE']}).currentCreate,true);
 assert.equal(orderPermissions('ADMIN',{configured:true,grants:['FINANCE.VIEW','FINANCE.CREATE']}).currentCreate,false);
});

test('support viewing, creating and editing do not imply customer or order access',()=>{
 const view=orderPermissions('ADMIN',{configured:true,grants:['SUPPORT.VIEW']});
 assert.equal(view.supportCreate,false);assert.equal(view.supportEdit,false);assert.equal(view.supportMessage,false);assert.equal(view.viewCustomer,false);assert.equal(view.viewOrders,false);
 const create=orderPermissions('ADMIN',{configured:true,grants:['SUPPORT.VIEW','SUPPORT.CREATE']});
 assert.equal(create.supportCreate,true);assert.equal(create.supportMessage,true);assert.equal(create.supportEdit,false);assert.equal(create.viewOrders,false);
 const edit=orderPermissions('ADMIN',{configured:true,grants:['SUPPORT.VIEW','SUPPORT.EDIT']});
 assert.equal(edit.supportEdit,true);assert.equal(edit.supportCreate,false);assert.equal(edit.supportMessage,false);
 assert.equal(orderPermissions('ADMIN',{configured:true,grants:['SUPPORT.CREATE','SUPPORT.EDIT']}).supportEdit,false);
 assert.equal(orderPermissions('SUPER_ADMIN').supportEdit,true);assert.equal(orderPermissions('DEALER').supportCreate,false);
});

test('notification actions require their own view and create grants',()=>{
 const view=orderPermissions('ADMIN',{configured:true,grants:['NOTIFICATIONS.VIEW']});
 assert.equal(view.notificationCreate,false);assert.equal(view.notificationRetry,false);
 const create=orderPermissions('ADMIN',{configured:true,grants:['NOTIFICATIONS.VIEW','NOTIFICATIONS.CREATE']});
 assert.equal(create.notificationCreate,true);assert.equal(create.notificationRetry,true);
 assert.equal(orderPermissions('ADMIN',{configured:true,grants:['NOTIFICATIONS.CREATE']}).notificationCreate,false);
 assert.equal(orderPermissions('ADMIN',{configured:true,grants:['SUPPORT.VIEW','SUPPORT.CREATE']}).notificationCreate,false);
 assert.equal(orderPermissions('SUPER_ADMIN').notificationRetry,true);assert.equal(orderPermissions('DEALER').notificationCreate,false);
});

test('campaign creation and activation approval require distinct grants',()=>{
 const create=orderPermissions('ADMIN',{configured:true,grants:['CAMPAIGNS.VIEW','CAMPAIGNS.CREATE']});
 assert.equal(create.campaignCreate,true);assert.equal(create.campaignApprove,false);
 const approve=orderPermissions('ADMIN',{configured:true,grants:['CAMPAIGNS.VIEW','CAMPAIGNS.APPROVE']});
 assert.equal(approve.campaignApprove,true);assert.equal(approve.campaignCreate,false);
 assert.equal(orderPermissions('ADMIN',{configured:true,grants:['CAMPAIGNS.APPROVE']}).campaignApprove,false);
 assert.equal(orderPermissions('DEALER').campaignCreate,false);
});

test('commission views require their own access and never grant other actions',()=>{
 const view=orderPermissions('ADMIN',{configured:true,grants:['COMMISSIONS.VIEW']});
 assert.equal(view.viewCommissions,true);assert.equal(view.viewOrders,false);assert.equal(view.financeApprove,false);
 assert.equal(orderPermissions('ADMIN',{configured:true,grants:['COMMISSIONS.APPROVE']}).viewCommissions,false);
 assert.equal(orderPermissions('ADMIN',{configured:true,grants:['ORDERS.VIEW']}).viewCommissions,false);
 assert.equal(orderPermissions('SUPER_ADMIN').viewCommissions,true);assert.equal(orderPermissions('FINANCE').viewCommissions,true);
 assert.equal(orderPermissions('ADMIN',{configured:false,grants:null}).viewCommissions,true);
 assert.equal(orderPermissions('WAREHOUSE').viewCommissions,false);assert.equal(orderPermissions('DEALER').viewCommissions,false);
});
