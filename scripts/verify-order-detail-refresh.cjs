// Real detail handlers with controlled responses; no production or carrier writes.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),ts=require(path.join(root,'node_modules/typescript'));
const source=fs.readFileSync(path.join(root,'apps/admin/app/siparisler/[id]/page.tsx'),'utf8').replace(/\r\n/g,'\n');
const transpile=code=>ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
function extract(start,end){const a=source.indexOf(start),b=source.indexOf(end,a);assert(a>=0&&b>a);return source.slice(a,b);}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function setup(){
 const state={data:{status:'SHIPPED',shipments:[{provider:'aras'}]},refreshing:false,refreshError:'',lastReadAt:null,operationBusy:false,error:'',operationMessage:'Previous successful operation'},requests=[],events=new Map(),visibility=new Map();let tick,cleanup,locked=false;
 const box=vm.createContext({Error,Date,Promise,id:'first',role:'SUPER_ADMIN',canUpdateShipment:true,...state,readVersion:{current:0},readInFlight:{current:false},alive:{current:true},orderRef:{current:'first'},dataRef:{current:state.data},
  actionLock:{current:{acquire(){if(locked)return false;locked=true;return true;},release(){locked=false;},isLocked(){return locked;}}},
  api:(route,init)=>new Promise((resolve,reject)=>requests.push({route,init,resolve,reject})),
  window:{setInterval(fn,interval){assert.equal(interval,30000);tick=fn;return 1;},clearInterval(){tick=null;},addEventListener:(name,fn)=>events.set(name,fn),removeEventListener:name=>events.delete(name)},
  document:{visibilityState:'visible',addEventListener:(name,fn)=>visibility.set(name,fn),removeEventListener:name=>visibility.delete(name)},useEffect:fn=>{cleanup=fn();},
 });
 for(const key of Object.keys(state))box['set'+key[0].toUpperCase()+key.slice(1)]=value=>{state[key]=value;box[key]=value;if(key==='data')box.dataRef.current=value;};
 vm.runInContext(transpile(extract('  async function refreshOrder() {','  async function startPreparation() {')),box);
 vm.runInContext(transpile(extract("  useEffect(() => {\n    const refresh = () =>",'  useEffect(()=>{\n    let active=true;setInvoice(null);')),box);
 return {box,state,requests,events,visibility,tick:()=>tick(),cleanup:()=>cleanup()};
}
async function main(){
 const fresh=setup();fresh.tick();fresh.events.get('focus')();fresh.visibility.get('visibilitychange')();assert.equal(fresh.requests.length,1,'Concurrent refresh events coalesce');
 fresh.requests[0].resolve({status:'DELIVERED',shipments:[{provider:'aras',tracking_number:'123'}]});await flush();assert.equal(fresh.state.data.status,'DELIVERED');assert(fresh.state.lastReadAt);assert.equal(fresh.state.operationMessage,'Previous successful operation');assert.equal(fresh.requests[0].init,undefined);
 fresh.tick();fresh.requests[1].reject(Error('Offline'));await flush();assert.equal(fresh.state.data.status,'DELIVERED');assert(fresh.state.refreshError);fresh.tick();fresh.requests[2].resolve(fresh.state.data);await flush();assert.equal(fresh.state.refreshError,'');
 for(const mutate of [b=>b.document.visibilityState='hidden',b=>b.dataRef.current=null,b=>b.dataRef.current.archived_at='now',b=>b.actionLock.current.acquire()]){const guarded=setup();mutate(guarded.box);guarded.tick();assert.equal(guarded.requests.length,0);}
 const stale=setup();stale.tick();stale.box.orderRef.current='second';stale.requests[0].resolve({status:'DELIVERED'});await flush();assert.equal(stale.state.data.status,'SHIPPED','Previous order response cannot replace the new route');
 const write=setup();write.tick();write.box.actionLock.current.acquire();write.requests[0].resolve({status:'DELIVERED'});await flush();assert.equal(write.state.data.status,'SHIPPED','Background read cannot overwrite a mutation');write.box.actionLock.current.release();
 const superseded=setup();superseded.tick();const afterWrite=superseded.box.refreshOrder();superseded.requests[1].resolve({status:'DELIVERED'});await afterWrite;superseded.requests[0].resolve({status:'SHIPPED'});await flush();assert.equal(superseded.state.data.status,'DELIVERED');
 const closed=setup();closed.tick();closed.box.alive.current=false;closed.requests[0].reject(Error('Late failure'));await flush();assert.equal(closed.state.refreshError,'');
 const sync=setup();const syncing=sync.box.syncOrderTracking();await sync.box.syncOrderTracking();assert.equal(sync.requests.length,1);assert.equal(sync.requests[0].route,'/admin/orders/first/shipment/sync');assert.equal(sync.requests[0].init.method,'POST');sync.requests[0].resolve({checked:1,updated:1,failed:0});await flush();sync.requests[1].resolve({status:'DELIVERED',shipments:[{provider:'aras'}]});await syncing;assert.equal(sync.state.data.status,'DELIVERED');assert(sync.state.operationMessage.includes('Yeni gönderi oluşturulmadı'));assert.equal(sync.box.actionLock.current.isLocked(),false);
 const manager=setup();manager.box.role='ADMIN';const managerSync=manager.box.syncOrderTracking();assert.equal(manager.requests[0].route,'/admin/orders/first/shipment/sync');manager.requests[0].resolve({checked:1,updated:1,failed:0});await flush();manager.requests[1].resolve(manager.state.data);await managerSync;
 for(const mutate of [b=>b.role='DEALER',b=>b.canUpdateShipment=false,b=>b.data.status='DELIVERED',b=>b.data.archived_at='now',b=>b.data.shipments=[{provider:'mock'}]]){const denied=setup();mutate(denied.box);await denied.box.syncOrderTracking();assert.equal(denied.requests.length,0);}
 const receipt=setup();const operation=receipt.box.syncOrderTracking();receipt.requests[0].resolve({checked:1,updated:1,failed:0});await flush();receipt.requests[1].reject(Error('Read offline'));await operation;assert.equal(receipt.state.data,null);assert(receipt.state.operationMessage.includes('1 takip kaydı'));assert(receipt.state.error.includes('İşlem kaydedildi'));assert.equal(receipt.requests.filter(request=>request.init?.method==='POST').length,1);
 fresh.cleanup();assert.equal(fresh.events.size+fresh.visibility.size,0);
 console.log('Order detail refresh passed: live delivery reads, single-flight polling, focus/visibility, offline recovery, route/unmount/write isolation, authorized manager/director tracking sync and safe post-operation recovery. No real orders or Aras calls.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
