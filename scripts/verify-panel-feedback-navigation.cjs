// Actual API client, feedback helper and dialog component; synthetic requests only.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),ts=require(path.join(root,'node_modules/typescript'));
const compile=file=>ts.transpileModule(fs.readFileSync(path.join(root,'apps/admin/app',file),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const response=(status,body={})=>({status,ok:status>=200&&status<300,json:async()=>body});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const outcome=promise=>promise.then(value=>({value}),error=>({error}));
function setup(handler){
 const store=new Map(),listeners=new Map(),notices=[],calls=[],states=[],refs=[],effects=[];
 const location={pathname:'/siparisler',search:'',hash:'',replace(value){location.pathname=value;}};
 const window={location,localStorage:{getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value),removeItem:key=>store.delete(key)},addEventListener(name,callback){const set=listeners.get(name)??new Set();set.add(callback);listeners.set(name,set);},removeEventListener(name,callback){listeners.get(name)?.delete(callback);},dispatchEvent(event){notices.push(event.detail);for(const callback of listeners.get(event.type)??[])callback(event);return true;}};
 const dialog={open:false,showModal(){this.open=true;},close(){this.open=false;}};
 let stateIndex,refIndex,effectIndex,pending,dirty,tree;
 const react={useState(initial){const n=stateIndex++;if(!(n in states))states[n]=initial;return [states[n],value=>{if(!Object.is(states[n],value)){states[n]=value;dirty=true;}}];},useRef(initial){const n=refIndex++;return refs[n]??(refs[n]={current:initial??dialog});},useEffect(callback,deps){const n=effectIndex++,old=effects[n];if(!old||deps.some((value,i)=>!Object.is(value,old.deps[i])))pending.push({n,callback,deps});}};
 const modules={};
 function load(file){if(modules[file])return modules[file];const box={exports:{},window,Error,FormData,CustomEvent,atob,fetch:(url,init)=>{calls.push({url,init});return handler(url,init);},require(name){if(name==='react')return react;if(name==='react/jsx-runtime')return {jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})};if(name==='next/navigation')return {usePathname:()=>location.pathname,useSearchParams:()=>new URLSearchParams(location.search)};if(name.endsWith('.css'))return {default:new Proxy({},{get:(_,key)=>String(key)})};if(name.endsWith('/panel-feedback'))return load('lib/panel-feedback.ts');throw Error(name);}};vm.runInNewContext(compile(file),box);return modules[file]=box.exports;}
 const api=load('lib/api.ts'),feedback=load('lib/panel-feedback.ts'),component=load('components/panel-feedback.tsx');
 function render(){for(let i=0;i<6;i++){dirty=false;stateIndex=refIndex=effectIndex=0;pending=[];tree=component.PanelFeedback();for(const next of pending){effects[next.n]?.cleanup?.();effects[next.n]={deps:next.deps,cleanup:next.callback()};}if(!dirty)return tree;}throw Error('Unstable component');}
 function navigate(pathname,search=''){location.pathname=pathname;location.search=search;render();}
 render();return {api,feedback,dialog,location,window,notices,calls,render,navigate,get tree(){return tree;}};
}
async function main(){
 // All roles share this helper: old order writes must not interrupt dealer/director screens.
 for(const destination of ['/bayi-portal','/primler/yonetim','/panel']){
  for(const offline of [false,true]){
   const pending=deferred(),app=setup(()=>pending.promise),result=outcome(app.api.api('/admin/orders/one',{method:'PATCH',body:'{}'}));
   app.navigate(destination);offline?pending.reject(new Error('Transport lost')):pending.resolve(response(422,{message:'Old order validation'}));
   const settled=await result;assert(settled.error);app.render();assert.equal(app.notices.length,0);assert.equal(app.dialog.open,false);assert.equal(app.calls.length,1,'Navigation must never resend an uncertain write');
  }
 }
 const body=deferred(),reading=setup(()=>({status:409,ok:false,json:()=>body.promise}));const delayed=outcome(reading.api.api('/admin/orders/one',{method:'POST'}));await flush();reading.navigate('/bayi-portal');body.resolve({message:'Old body'});assert((await delayed).error);assert.equal(reading.notices.length,0,'Late response bodies retain their original screen');
 const pending=deferred(),returning=setup(()=>pending.promise);const original=outcome(returning.api.api('/admin/orders/one',{method:'POST'}));returning.navigate('/panel');returning.navigate('/siparisler');pending.resolve(response(500));await original;assert.equal(returning.notices.length,0,'Returning to the original URL must not revive its old feedback');
 const settings=deferred(),tabs=setup(()=>settings.promise);tabs.navigate('/yonetim/ayarlar','?tab=genel');const saving=outcome(tabs.api.api('/admin/settings',{method:'PUT'}));tabs.navigate('/yonetim/ayarlar','?tab=doviz');tabs.navigate('/yonetim/ayarlar','?tab=genel');settings.resolve(response(500));await saving;assert.equal(tabs.notices.length,0,'Query-only tab changes also invalidate old messages');
 // An auth retry keeps the original feedback scope and unchanged write body.
 const refresh=deferred(),retry=setup((url,init)=>url.endsWith('/auth/refresh')?refresh.promise:init.headers.Authorization==='Bearer renewed'?response(422,{message:'After refresh'}):response(401));
 retry.api.setToken('expired');const request=outcome(retry.api.api('/admin/orders',{method:'POST',body:'{"original":true}',headers:{'Idempotency-Key':'original'}}));await flush();retry.navigate('/bayi-portal');refresh.resolve(response(200,{accessToken:'renewed'}));assert((await request).error);assert.equal(retry.notices.length,0);assert.equal(retry.calls.length,3);assert.equal(retry.calls[2].init.body,'{"original":true}');assert.equal(retry.calls[2].init.headers['Idempotency-Key'],'original');assert.deepEqual(Object.keys(retry.calls[2].init).sort(),['body','cache','credentials','headers','method']);
 for(const [status,kind] of [[409,'warning'],[422,'warning'],[500,'error']]){
  const current=setup(()=>response(status,{message:'Current action'}));await outcome(current.api.api('/admin/orders',{method:'POST'}));current.render();assert.equal(current.notices.length,1);assert.equal(current.notices[0].kind,kind);assert.equal(current.dialog.open,true);current.navigate('/panel');assert.equal(current.dialog.open,false,'Navigation closes existing feedback');
 }
 const network=setup(()=>Promise.reject(new Error('Offline')));await outcome(network.api.api('/dealer-portal/orders',{method:'POST'}));network.render();assert.equal(network.dialog.open,true);assert(network.notices[0].message.includes('tekrar göndermeyin'));assert.equal(network.calls.length,1);
 const hash=deferred(),anchor=setup(()=>hash.promise);const anchored=outcome(anchor.api.api('/admin/orders',{method:'POST'}));anchor.location.hash='#musteri';anchor.render();hash.resolve(response(409));await anchored;anchor.render();assert.equal(anchor.dialog.open,true,'An in-page anchor must not hide the current operation warning');
 const background=setup(()=>response(503));await outcome(background.api.api('/admin/orders'));assert.equal(background.notices.length,0);
 const receiver=setup(()=>response(200));const oldScope=receiver.feedback.capturePanelFeedbackScope();receiver.navigate('/panel');receiver.window.dispatchEvent(new CustomEvent(receiver.feedback.panelFeedbackEvent,{detail:{message:'Old queued notice',kind:'error',scope:oldScope}}));receiver.render();assert.equal(receiver.dialog.open,false,'The dialog independently rejects a stale queued event');
 for(const fails of [false,true]){const pending=deferred(),tab=setup(()=>pending.promise);let current=true;const write=outcome(tab.api.apiInView(()=>current,'/dealer-portal/payout-requests',{method:'POST',body:'{}'}));current=false;fails?pending.reject(new Error('Closed tab transport failure')):pending.resolve(response(409,{message:'Closed tab validation'}));assert((await write).error);assert.equal(tab.notices.length,0,'A closed internal tab must not open a dialog on the same URL');assert.equal(tab.calls.length,1);}
 const active=setup(()=>response(422,{message:'Active tab validation'}));await outcome(active.api.apiInView(()=>true,'/dealer-portal/payout-requests',{method:'POST'}));active.render();assert.equal(active.dialog.open,true,'The active internal tab retains its warning dialog');
 const renewed=deferred();let sameTab=true;const internal=setup((url,init)=>url.endsWith('/auth/refresh')?renewed.promise:init.headers.Authorization==='Bearer new'?response(500):response(401));internal.api.setToken('old');const checking=outcome(internal.api.apiInView(()=>sameTab,'/dealer-portal/payout-requests',{method:'POST',body:'{"original":true}'}));await flush();sameTab=false;renewed.resolve(response(200,{accessToken:'new'}));assert((await checking).error);assert.equal(internal.notices.length,0,'Token renewal preserves the internal-view feedback guard');assert.equal(internal.calls[2].init.body,'{"original":true}');
 console.log('Panel feedback navigation passed: late HTTP/network/body errors, leave-and-return and query tabs, auth retry scope/body, current warning/error dialogs, unknown-write protection and hash navigation. No live writes.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
