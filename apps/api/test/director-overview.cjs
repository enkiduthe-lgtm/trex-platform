// Run with node apps/api/test/director-overview.cjs. Set PG_BIN to the PostgreSQL bin directory.
process.env.TSX_TSCONFIG_PATH=require('path').resolve(__dirname,'../tsconfig.json');require('tsx/cjs')
const {OrdersService}=require('../src/orders/orders.service.ts'),{DealersService}=require('../src/dealers/dealers.service.ts')
const fs=require('fs');
const {spawnSync}=require('child_process'),path=require('path'),os=require('os');
if(!process.env.PG_BIN)throw Error('Set PG_BIN to a local PostgreSQL bin directory');
const tools=path.resolve(process.env.PG_BIN);
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'trex-pg-check-'));
function run(exe,args,input){
 const p=spawnSync(path.join(tools,exe+(process.platform==='win32'?'.exe':'')),args,{input,encoding:'utf8',windowsHide:true,timeout:150000});
 if(p.status!==0||/ERROR:|FATAL:/.test(p.stderr||''))throw Error(p.error?.code||p.stderr?.slice(-500)||'pg error');
 return p.stdout
}
async function test(){
try{
 const sql=[],db={query(q){sql.push(q);return {rows:[]}}};
 const o=new OrdersService(db),d=new DealersService(db),assert=require('node:assert/strict');
 for(const role of ['ADMIN','DEALER','FINANCE']){await assert.rejects(o.watchlist({role}),{status:403});await assert.rejects(d.ranking({role}),{status:403})}
 assert.equal(sql.length,0);await o.watchlist({role:'SUPER_ADMIN'});await d.ranking({role:'SUPER_ADMIN'});
 const lines=[
 "CREATE TABLE orders(id int,order_number text,status text,created_at timestamptz,archived_at timestamptz,currency text,total_amount numeric); CREATE TABLE shipments(id int,order_id int,status text,tracking_direction_code text,dispatched_at timestamptz); CREATE TABLE returns(id int,order_id int,status text); CREATE TABLE order_items(id int,order_id int,quantity int); CREATE TABLE return_items(order_item_id int,return_id int,quantity int);CREATE TABLE return_refunds(return_id int,amount numeric,currency text);CREATE TABLE dealers(id uuid,company_name text,code text,status text,archived_at timestamptz);CREATE TABLE audit_logs(id int,entity_id text,metadata jsonb,entity_type text,action text,created_at timestamptz);",
 "INSERT INTO orders SELECT x,x::text,case when x<=3 then 'PROCESSING' when x<=6 then 'SHIPPED' when x=7 then 'CANCELLED' else 'DELIVERED' end,case when x>=8 then now() when x=3 then now()-interval '23 hours' else now()-interval '25 hours' end,null,'TRY',500 FROM generate_series(1,9)x;",
 "INSERT INTO shipments VALUES (4,4,'IN_TRANSIT','1',now()-interval '73 hours'),(5,5,'IN_TRANSIT','1',now()-interval '71 hours'),(6,6,'IN_TRANSIT','3',now()-interval '80 hours'); INSERT INTO returns VALUES(2,2,'APPROVED'),(8,8,'REFUNDED'),(9,9,'REFUNDED'); INSERT INTO order_items VALUES(8,8,5),(9,9,5);INSERT INTO return_items VALUES(8,8,2),(9,9,5); INSERT INTO return_refunds VALUES(8,200,'TRY'),(9,500,'TRY');",
 "INSERT INTO dealers VALUES('11111111-1111-4111-8111-111111111111','Demo','A','ACTIVE',NULL);INSERT INTO audit_logs SELECT x,case when x=10 then '8' else x::text end,jsonb_build_object('dealerId',id),'order','order.dealer.created',now() FROM dealers,generate_series(8,10)x;",
 "SELECT 'watch_'||string_agg(id::text,',' ORDER BY id) FROM ("+sql[0]+") q;",
 "SELECT 'rank_'||place||'_'||orders||'_'||amount FROM ("+sql[1]+") q;"];
 run('initdb',['-D',dir,'--encoding=UTF8','--locale=C','--username=trex_check','--auth=trust']);
 const out=run('postgres',['--single','-D',dir,'postgres'],lines.map(s=>s.replace(/\s+/g,' ')).join('\n')+'\n')
 if(!out.includes('watch_1,4"')||!out.includes('rank_1_1_300'))throw Error(out.slice(-430));
 console.log('SQL and roles OK watch_1,4 rank_1_1_300')
}finally{if(path.dirname(dir)===path.resolve(os.tmpdir())&&path.basename(dir).startsWith('trex-pg-check-'))fs.rmSync(dir,{force:true,recursive:true,maxRetries:4})}}
test()