const {PGlite}=require('@electric-sql/pglite');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const source=fs.readFileSync('apps/api/src/dealers/dealer-ownership.ts','utf8').split('export const dealerInvoiceSource = ')[1].split(String.fromCharCode(96))[1];
(async()=>{
 const db=new PGlite();
 try{
 await db.exec(`CREATE TABLE orders(id text,archived_at timestamp,sales_channel text);
 CREATE TABLE dealers(id text,archived_at timestamp,status text,tax_number text);
 CREATE TABLE dealer_user_accounts(user_id text,dealer_id text);
 CREATE TABLE audit_logs(id int,created_at timestamp,entity_type text,entity_id text,action text,metadata jsonb);
 CREATE TABLE order_invoices(order_id text,customer_type text,tax_number text,identity_number text,provider_status text,provider_invoice_id text);
 INSERT INTO orders VALUES('o',null,'DEALER_PORTAL');
 INSERT INTO dealers VALUES('a',null,'ACTIVE','1234567890'),('b',null,'ACTIVE','1234567890');
 INSERT INTO dealer_user_accounts VALUES('alice','a'),('bob','b');
 INSERT INTO audit_logs VALUES(1,now(),'order','o','order.dealer.created','{"dealerId":"a"}');
 INSERT INTO order_invoices VALUES('o','CORPORATE','1234567890',null,'ISSUED','pdf');`);
 async function check(user,want){
 const list=await db.query('SELECT EXISTS(SELECT 1 '+source+') AS allowed FROM orders o',[user]);
 const file=await db.query('SELECT inv.provider_invoice_id FROM orders o JOIN LATERAL (SELECT inv.provider_invoice_id '+source+') inv ON true WHERE o.id=$2',[user,'o']);
 assert.equal(list.rows[0].allowed,want);assert.equal(file.rows.length,Number(want));}
 await check('alice',true);await check('bob',false);
 for(const change of ["UPDATE orders SET archived_at=now()","UPDATE orders SET sales_channel='RETAIL'","UPDATE order_invoices SET provider_status='CANCELLED'","UPDATE order_invoices SET provider_status='DRAFT'","UPDATE order_invoices SET provider_invoice_id=''","UPDATE order_invoices SET tax_number='0000000000'","UPDATE dealers SET status='SUSPENDED'","DELETE FROM audit_logs","INSERT INTO audit_logs VALUES(2,now(),'order','o','order.dealer.created','{\"dealerId\":\"b\"}')"]){
 await db.exec('BEGIN;'+change);await check('alice',false);await db.exec('ROLLBACK');}
 await db.exec("UPDATE order_invoices SET customer_type='INDIVIDUAL',identity_number='12345678901',tax_number=null; UPDATE dealers SET tax_number='12345678901'");
 await check('alice',true);await check('bob',false);console.log('13 invoice scenarios passed for listing and download');
 }finally{await db.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1});
