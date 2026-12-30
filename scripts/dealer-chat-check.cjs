// Run from the repository root with @electric-sql/pglite available in NODE_PATH.
// Isolated, ephemeral PostgreSQL. No DATABASE_URL and no external services.
const fs=require('fs'),ts=require('typescript'),assert=require('node:assert/strict');
require('reflect-metadata');
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,experimentalDecorators:true,emitDecoratorMetadata:true}}).outputText,f);
const {DealerChatController}=require('../apps/api/src/support/dealer-chat.controller.ts');
const {PGlite}=require('@electric-sql/pglite');
(async()=>{
 const db=new PGlite();
 await db.exec("CREATE TABLE dealers(id uuid primary key,parent_dealer_id uuid,company_name text,code text,status text default 'ACTIVE',archived_at timestamp);CREATE TABLE users(id uuid primary key,role text default 'DEALER',is_active boolean default true,panel_avatar int default 0,panel_display_name text,panel_photo_jpeg text,archived_at timestamp);CREATE TABLE staff_access_profiles(user_id uuid,grants text[]);CREATE TABLE dealer_user_accounts(user_id uuid,dealer_id uuid);CREATE TABLE legal_acceptances(user_id uuid,document_id uuid);CREATE TABLE legal_documents(id uuid,code text,is_active boolean,published_at timestamp);");
 await db.exec(fs.readFileSync('apps/api/migrations/117_dealer_chat.sql','utf8'));
 const id=()=>crypto.randomUUID();
 const [a,b,c,d,x]=Array.from({length:5},()=>({user:{id:id(),role:'DEALER'},dealer:id()}));
 for(const [i,p,parent] of [[1,a],[2,b,a],[3,c,b],[4,d,a],[5,x]]){
  await db.query('INSERT INTO dealers(id,parent_dealer_id,company_name) VALUES ($1,$2,$3)',[p.dealer,parent?.dealer||null,'dealer'+i]);
  await db.query('INSERT INTO users(id) VALUES ($1)',[p.user.id]);
  await db.query('INSERT INTO dealer_user_accounts VALUES ($1,$2)',[p.user.id,p.dealer]);
 }
 const raw=new DealerChatController(db);
 const ctl={inbox:async (...args)=>(await raw.inbox(...args)).value,history:async (...args)=>(await raw.history(...args)).value,
 send:raw.send.bind(raw),file:raw.file.bind(raw),seen:raw.seen.bind(raw),group:raw.group.bind(raw)};
 const team='team-'+a.dealer,news='news-'+a.dealer;
 const boss={user:{id:id(),role:'SUPER_ADMIN'}},manager={user:{id:id(),role:'ADMIN'}};
 for(const staff of [boss,manager])await db.query("INSERT INTO users(id,role) VALUES ($1,$2)",[staff.user.id,staff.user.role]);
 await db.query("INSERT INTO staff_access_profiles VALUES ($1,ARRAY['DEALERS.VIEW'])",[manager.user.id]);
 await assert.rejects(ctl.inbox(manager));
 await db.query("UPDATE staff_access_profiles SET grants=ARRAY['DEALERS.VIEW','DEALERS.EDIT']");
 const privateKey='staff-'+manager.user.id+'-'+b.user.id;
 await ctl.send(boss,'company',{id:id(),text:'notice'});
 await assert.rejects(ctl.send(b,'company',{id:id(),text:'bad'}));
 await ctl.send(manager,privateKey,{id:id(),text:'private'});
 await ctl.send(b,privateKey,{id:id(),text:'ok'});
 await assert.rejects(ctl.history(boss,privateKey));
 await assert.rejects(ctl.history(c,privateKey));
 assert.equal((await ctl.history(manager,privateKey)).length,2);
 const {rooms}=await ctl.inbox(a);
 const version=(await raw.inbox(a)).version;assert.equal((await raw.inbox(a,version)).value,undefined);
 const dm=rooms.find(r=>r.name==='dealer2').key;
 assert(!rooms.some(r=>r.name==='dealer5'));
 const msg={id:id(),text:'hello'};
 await ctl.send(a,dm,msg);await ctl.send(a,dm,msg);assert.equal((await ctl.history(b,dm)).length,1);
 await assert.rejects(ctl.send(a,dm,{...msg,text:'other'}));
 await assert.rejects(ctl.history(c,dm));await assert.rejects(ctl.history(x,team));
 await assert.rejects(ctl.send(b,news,{id:id(),text:'no'}));
 await ctl.send(a,news,{id:id(),text:'ok'});assert.equal((await ctl.history(c,news)).length,1);
 await ctl.send(c,team,{id:id(),text:'team'});assert.equal((await ctl.history(d,team)).length,1);
 await ctl.seen(b,dm,{ids:[msg.id]});assert.equal((await ctl.history(a,dm))[0].seen,1);
 await assert.rejects(ctl.group(b,{id:id(),name:'x',members:[d.user.id]}));
 const {key}=await ctl.group(a,{id:id(),name:'test',members:[b.user.id,c.user.id]});
 const file={buffer:Buffer.from('%PDF-1.7\n% sample document\nstartxref\n13\n%%EOF\n'),mimetype:'application/pdf'};
 const mid=id();await ctl.send(b,key,{id:mid,text:''},file);
 const res={setHeader(){}};
 assert((await ctl.file(c,key,mid,'file',res)).getStream());await assert.rejects(ctl.file(d,key,mid,'file',res));
 assert.throws(()=>ctl.send(a,team,{id:id(),text:''},{...file,buffer:Buffer.alloc(60)}));
 await db.query('UPDATE dealers SET parent_dealer_id=null WHERE id=$1',[b.dealer]);
 await assert.rejects(ctl.file(c,key,mid,'file',res));await assert.rejects(ctl.history(b,dm));
 await db.query('UPDATE dealers SET parent_dealer_id=$1 WHERE id=$2',[a.dealer,x.dealer]);
 assert.equal((await ctl.history(x,team)).length,0);
 await db.close();console.log('chat checks OK');
})().catch(e=>{console.error(e.message,e.stack?.slice(0,400));process.exitCode=1})