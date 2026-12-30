// Run from repository root with @electric-sql/pglite and sharp available. No external database.
process.env.TSX_TSCONFIG_PATH=require('node:path').resolve('apps/api/tsconfig.json');
require('tsx/cjs');
const fs=require('node:fs'),assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {citext}=require('@electric-sql/pglite/contrib/citext');
const {pgcrypto}=require('@electric-sql/pglite/contrib/pgcrypto');
const {randomUUID}=require('node:crypto');
require('reflect-metadata');
const {TransferProofService}=require('../../apps/api/src/dealers/transfer-proof.service.ts');
const database=new PGlite('memory://',{extensions:{citext,pgcrypto}});
const use=client=>({query:async(text,values)=>{const r=await client.query(text,values);return {rows:r.rows,rowCount:r.rows.length||r.affectedRows}}});
const db={...use(database),transaction:fn=>database.transaction(tx=>fn(use(tx)))};
async function migrate(){
 const dir='./apps/api/migrations/';
 for(const f of fs.readdirSync(dir).filter(f=>f.endsWith('.sql')).sort()){
  const sql=fs.readFileSync(dir+f,'utf8');
  try{
   if(/ALTER\s+TYPE\s+[^;]+\s+ADD\s+VALUE/i.test(sql)){
    for(const stmt of sql.split(';').map(x=>x.trim()).filter(Boolean))await database.exec(stmt);
   }else await database.transaction(tx=>tx.exec(sql));
  }catch(e){console.log(f,e.message);throw e;}
 }
 console.log('migrations OK');
 assert.deepEqual((await db.query('SELECT name FROM dealer_levels WHERE is_active ORDER BY sort_order')).rows.map(l=>l.name),['Standart','Gold','Platinum']);
}
async function start(){
 await migrate();
 const svc=new TransferProofService(db);
 const user=async role=>({role,id:(await db.query("INSERT INTO users (email,role,password_hash) VALUES ($1,$2,'test') RETURNING id",[randomUUID()+'@example.invalid',role])).rows[0].id});
 const [me,another,manager,director,warehouse]=await Promise.all(['DEALER','DEALER','ADMIN','SUPER_ADMIN','WAREHOUSE'].map(user));
 const dealer=async account=>{
  const {rows}=await db.query("INSERT INTO dealers (company_name,code,status) VALUES ('DEMO',$1,'ACTIVE') RETURNING id",[randomUUID()]);
  await db.query("INSERT INTO dealer_user_accounts (dealer_id,user_id) VALUES ($1,$2)",[rows[0].id,account.id]);return rows[0].id;
 };
 const shop=await dealer(me),shop2=await dealer(another);
 async function createOrder(provider){
  const cart=(await db.query("INSERT INTO carts(session_key_hash,expires_at) VALUES ($1,now()+interval '1 day') RETURNING id",[randomUUID()])).rows[0].id;
  const check=(await db.query("INSERT INTO checkout_sessions(cart_id,total_amount,expires_at) VALUES ($1,500,now()+interval '1 day') RETURNING id",[cart])).rows[0].id;
  const id=(await db.query("INSERT INTO orders(order_number,checkout_id,total_amount,currency,sales_channel) VALUES ($1,$2,500,'TRY','DEALER_PORTAL') RETURNING id",[randomUUID(),check])).rows[0].id;
  await db.query("INSERT INTO payments(checkout_id,provider,provider_reference,amount,currency) VALUES($1,$2,$3,500,'TRY')",[check,provider,randomUUID()]);
  await db.query("INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,'order.dealer.created','order',$2,$3)",[me.id,id,{dealerId:shop}]);
  return id;
 }
 const id=await createOrder('bank_transfer'),paytr=await createOrder('paytr'),site=await createOrder('trextea_site');
 const file={mimetype:'image/png',buffer:await require('sharp')({create:{width:64,height:64,channels:3,background:'#fff'}}).png().toBuffer()};
 const file2={mimetype:'image/jpeg',buffer:await require('sharp')(file.buffer).jpeg().toBuffer()};
 assert.equal((await svc.info(me,id)).canUpload,true);
 for(const bad of [another,warehouse])await assert.rejects(svc.info(bad,id));
 for(const bad of [another,manager,director,warehouse])await assert.rejects(svc.upload(bad,id,file));
 for(const otherOrder of [paytr,site])await assert.rejects(svc.upload(me,otherOrder,file));
 await assert.rejects(svc.upload(me,id,{mimetype:'image/jpeg',buffer:file.buffer}));
 const one=await svc.upload(me,id,file);
 assert.equal((await svc.queue(manager,0))[0].order_id,id);
 await assert.rejects(svc.queue(another,0));
 assert.equal((await svc.upload(me,id,file)).id,one.id);
 await assert.rejects(svc.upload(me,id,file2));
 assert.equal((await svc.info(manager,id)).proof.status,'PENDING');
 await assert.rejects(svc.download(another,id,one.id));
 await assert.rejects(svc.download(director,paytr,one.id));
 for(const role of [manager,director,me])assert.deepEqual(Buffer.from((await svc.download(role,id,one.id)).content),file.buffer);
 await db.query("INSERT INTO staff_access_profiles(user_id,grants,updated_by) VALUES($1,'{ORDERS.VIEW,ORDERS.EDIT}',$2)",[manager.id,director.id]);
 await assert.rejects(svc.info(manager,id));
 await db.query("UPDATE staff_access_profiles SET grants='{ORDERS.VIEW,FINANCE.VIEW}' WHERE user_id=$1",[manager.id]);
 await assert.rejects(svc.review(manager,id,one.id,'CHECKED'));
 await db.query("UPDATE staff_access_profiles SET grants='{ORDERS.VIEW,ORDERS.EDIT,FINANCE.VIEW}' WHERE user_id=$1",[manager.id]);
 await assert.rejects(svc.review(me,id,one.id,'CHECKED'));
 await assert.rejects(svc.review(manager,id,one.id,'REPLACE',' '));
 await svc.review(manager,id,one.id,'REPLACE','Tutar eksik');
 assert.equal((await svc.info(me,id)).proof.reason,'Tutar eksik');
 await assert.rejects(svc.upload(me,id,file));
 const two=await svc.upload(me,id,file2);assert.equal(two.revision,2);
 await assert.rejects(svc.review(director,id,one.id,'CHECKED'));
 const results=await Promise.allSettled([svc.review(director,id,two.id,'CHECKED'),svc.review(manager,id,two.id,'REPLACE','Yeni belge')]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 assert.equal((await svc.info(me,id)).proof.status,'CHECKED');
 assert.equal((await svc.queue(director,0)).length,0);
 const state=(await db.query('SELECT o.status as order_status,p.status AS pay_status FROM orders o JOIN payments p USING(checkout_id) WHERE o.id=$1',[id])).rows[0];
 assert.deepEqual(state,{order_status:'PENDING_PAYMENT',pay_status:'PENDING'});
 await db.query("UPDATE payments SET status='SUCCEEDED' WHERE checkout_id=(SELECT checkout_id FROM orders WHERE id=$1)",[id]);
 await assert.rejects(svc.upload(me,id,file));
 assert.equal((await svc.info(me,id)).pending,false);
 console.log('transfer proof integration OK');
 await require('./more.cjs')({db,shop,shop2,me,another,manager,director,createOrder,user,dealer,id});
 await require('./aras-finance.cjs')({db,director,createOrder});
}
const watchdog=setTimeout(()=>{console.error("Integration test stalled");process.exit(1)},150000);
start().catch(e=>{console.error(e.message,e.detail,e.stack?.slice(0,580));process.exitCode=1}).finally(()=>{clearTimeout(watchdog);return database.close()});
