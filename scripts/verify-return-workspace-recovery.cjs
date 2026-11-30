// Actual return component with controlled reads/writes. No live API or file export.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),ts=require(path.join(root,'node_modules/typescript'));
const compile=source=>ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const controls={exports:{}};vm.runInNewContext(compile(fs.readFileSync(path.join(root,'apps/admin/app/lib/async-controls.ts'),'utf8')),controls);
const nodes=tree=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(nodes):[tree,...nodes(tree.props?.children)];
const text=tree=>typeof tree==='string'||typeof tree==='number'?String(tree):!tree?'':Array.isArray(tree)?tree.map(text).join(''):text(tree.props?.children);
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const row=(status='REQUESTED',overrides={})=>({id:'return-1',payment_provider:'bank_transfer',status,reason:'Synthetic return',requested_at:'2026-11-30T08:00:00Z',order_number:'TEST-ORDER',refundable_amount:'100.00',available_refund_amount:'100.00',currency:'TRY',item_count:'1',items:[{id:'return-item',product_name:'Test tea',sku:'TEST',quantity:1}],refund_amount:null,refund_currency:null,refund_account_name:null,last_action:null,last_action_at:null,last_action_actor_email:null,...overrides});
const page=rows=>({rows,next:null,totals:{count:rows.length,open:rows.length,overdue:0,refundedTry:'0'}});
const warehouses=[{id:'warehouse',name:'Test warehouse',code:'TEST'}],accounts=[{id:'account',name:'Test account',currency:'TRY'}];

function mount(){
 const states=[],refs=[],effects=[],requests=[],downloads=[],notices=[],timers=new Map(),events=new Map(),documentEvents=new Map();
 let stateIndex,refIndex,effectIndex,pendingEffects,tree,disposed=false,nextTimer=0;
 const react={
  useState(initial){const n=stateIndex++;if(!(n in states))states[n]=typeof initial==='function'?initial():initial;return [states[n],value=>{assert(!disposed,'Disposed return views must not receive late state updates');states[n]=typeof value==='function'?value(states[n]):value;}];},
  useRef(initial){const n=refIndex++;return refs[n]??(refs[n]={current:initial});},
  useEffect(callback,deps){const n=effectIndex++,old=effects[n];if(!old||deps.some((v,i)=>!Object.is(v,old.deps[i])))pendingEffects.push({n,callback,deps});},
 };
 const box={exports:{},Error,URLSearchParams,Date,Intl,setTimeout:fn=>{const id=++nextTimer;timers.set(id,fn);return id;},clearTimeout:id=>timers.delete(id),
  document:{visibilityState:'visible',addEventListener:(name,fn)=>documentEvents.set(name,fn),removeEventListener:name=>documentEvents.delete(name)},
  window:{setInterval:fn=>++nextTimer,clearInterval(){},addEventListener:(name,fn)=>events.set(name,fn),removeEventListener:name=>events.delete(name)},
  require(name){
   if(name==='react')return react;
   if(name==='react/jsx-runtime')return {jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})};
   if(name.endsWith('/admin-nav'))return {AdminNav:()=>null};
   if(name.endsWith('/api'))return {api:(route,init)=>new Promise((resolve,reject)=>{const request={route,init,settled:false};request.resolve=value=>{request.settled=true;resolve(value);};request.reject=error=>{request.settled=true;reject(error);};requests.push(request);})};
   if(name.endsWith('/async-controls'))return controls.exports;
   if(name.endsWith('/finance-report'))return {financeDateTime:value=>value};
   if(name.endsWith('/xlsx'))return {downloadXlsx:(...args)=>downloads.push(args)};
   if(name.endsWith('/panel-feedback'))return {notifyPanelError:(...args)=>notices.push(args)};
   throw Error(name);
  },
 };
 vm.runInNewContext(compile(fs.readFileSync(path.join(root,'apps/admin/app/iadeler/page.tsx'),'utf8')),box);
 function render(commit=true){stateIndex=refIndex=effectIndex=0;pendingEffects=[];tree=box.exports.default();if(commit){for(const next of pendingEffects){effects[next.n]?.cleanup?.();effects[next.n]={deps:next.deps,cleanup:next.callback()};}return render(false);}return tree;}
 function pending(route){return requests.find(request=>!request.settled&&(typeof route==='function'?route(request):request.route===route));}
 function listRequest(){return pending(request=>!request.init&&request.route.startsWith('/returns/admin?'));}
 function button(label){return nodes(tree).find(node=>node.type==='button'&&text(node).trim()===label);}
 function click(label){const target=button(label);assert(target,'Missing button '+label);if(target.props.onClick)target.props.onClick();else {const form=nodes(tree).find(node=>node.type==='form'&&nodes(node).includes(target));assert(form);form.props.onSubmit({preventDefault(){}});}return target;}
 function savedHandler(label){const target=button(label);assert(target);if(target.props.onClick)return target.props.onClick;const form=nodes(tree).find(node=>node.type==='form'&&nodes(node).includes(target));assert(form);return ()=>form.props.onSubmit({preventDefault(){}});}
 function runTimers(){for(const [id,callback]of [...timers]){timers.delete(id);callback();}}
 function dispose(){for(const effect of effects)effect?.cleanup?.();disposed=true;}
 render();return {requests,downloads,notices,render,pending,listRequest,button,click,savedHandler,runTimers,dispose,focus:()=>events.get('focus')?.(),get tree(){return tree;},get writes(){return requests.filter(request=>request.init?.method==='POST');}};
}
async function settleOptions(h,{role='SUPER_ADMIN',profile={configured:true,grants:['RETURNS.VIEW','RETURNS.APPROVE']},locations=warehouses,finance=accounts,financeError=false}={}){
 const auth=h.pending('/auth/me');assert(auth,'Expected pending role read');auth.resolve({user:{role}});await flush();
 if(role==='ADMIN'){const access=h.pending('/admin/access/me');assert(access);access.resolve(profile);await flush();}
 const depot=h.pending('/returns/admin/inspection-warehouses');if(depot)depot.resolve(locations);
 const account=h.pending('/returns/admin/refund-accounts');if(account)financeError?account.reject(Error('Finance offline')):account.resolve(finance);
 await flush();h.render();
}
async function ready(h,rows=[row()],options){await settleOptions(h,options);h.runTimers();const read=h.listRequest();assert(read);read.resolve(page(rows));await flush();h.render();}

async function main(){
 // Even cached handlers are blocked synchronously before the pending refresh rerenders.
 const refreshing=mount();await ready(refreshing);const oldApprove=refreshing.savedHandler('İadeyi onayla');refreshing.focus();oldApprove();assert.equal(refreshing.writes.length,0);refreshing.render();assert.equal(refreshing.button('İadeyi onayla').props.disabled,true);
 const authReads=refreshing.requests.filter(request=>request.route==='/auth/me').length;refreshing.focus();assert.equal(refreshing.requests.filter(request=>request.route==='/auth/me').length,authReads,'Option refreshes must coalesce');
 await settleOptions(refreshing);assert.equal(refreshing.button('İadeyi onayla').props.disabled,false);refreshing.dispose();
 // Invalid manager permissions do not fall back to the legacy unrestricted profile.
 const invalid=mount();await ready(invalid,[row()],{role:'ADMIN',profile:{configured:'false',grants:[]}});assert(!invalid.button('İadeyi onayla'));assert(text(invalid.tree).includes('yetkileri doğrulanamadı'));
 invalid.click('İade Yetkilerini Ve Seçeneklerini Yenile');await settleOptions(invalid,{role:'ADMIN'});assert.equal(invalid.button('İadeyi onayla').props.disabled,false);invalid.dispose();
 // Stored selections must still belong to the newly loaded account/warehouse lists.
 const depot=mount();await ready(depot,[row('RECEIVED')]);const depotSelect=nodes(depot.tree).find(node=>node.type==='select'&&node.props.required);depotSelect.props.onChange({target:{value:'warehouse'}});depot.render();depot.focus();await settleOptions(depot,{locations:[{id:'new-warehouse',name:'New depot',code:'NEW'}]});assert.equal(depot.button('İncelemeyi tamamla').props.disabled,true);depot.click('İncelemeyi tamamla');assert.equal(depot.writes.length,0);assert(text(depot.render()).includes('kullanılabilir bir iade deposu'));assert.equal(depot.notices[0][1],409);depot.dispose();
 const account=mount();await ready(account,[row('INSPECTED')]);const accountSelect=nodes(account.tree).find(node=>node.type==='select'&&node.props.required);accountSelect.props.onChange({target:{value:'account'}});account.render();account.focus();await settleOptions(account,{finance:[{id:'euro',name:'EUR account',currency:'EUR'}]});assert.equal(account.button('Finans İadesini Kaydet').props.disabled,true);account.click('Finans İadesini Kaydet');assert.equal(account.writes.length,0);assert(text(account.render()).includes('uygun güncel bir ödeme hesabı'));account.dispose();
 const wallet=mount();await ready(wallet,[row('INSPECTED',{payment_provider:'dealer_commission'})],{financeError:true});assert.equal(wallet.button('Prim Bakiyesine Geri Ver').props.disabled,false);wallet.click('Prim Bakiyesine Geri Ver');assert.equal(wallet.writes.length,1);assert.equal(JSON.parse(wallet.writes[0].init.body).accountId,undefined);wallet.dispose();wallet.writes[0].resolve({});await flush();assert.equal(wallet.requests.filter(request=>request.route.startsWith('/returns/admin?')).length,1);
 // A saved transition with a failed follow-up read retains the success receipt and blocks replay.
 const saved=mount();await ready(saved);const savedApprove=saved.savedHandler('İadeyi onayla');saved.click('İadeyi onayla');savedApprove();assert.equal(saved.writes.length,1,'A double click before rerender must not repeat the write');saved.writes[0].resolve({});await flush();saved.listRequest().reject(Error('Refresh offline'));await flush();saved.render();assert(text(saved.tree).includes('İade işlemi kaydedildi.'));assert(text(saved.tree).includes('Refresh offline'));savedApprove();assert.equal(saved.writes.length,1);saved.dispose();
 // Unknown transport results cause only a read, never an automatic repeat write.
 const unknown=mount();await ready(unknown);const staleApprove=unknown.savedHandler('İadeyi onayla');unknown.click('İadeyi onayla');unknown.writes[0].reject(Error('Connection lost'));await flush();assert.equal(unknown.writes.length,1);unknown.listRequest().resolve(page([row('APPROVED')]));await flush();unknown.render();staleApprove();assert.equal(unknown.writes.length,1);assert(unknown.button('Depoya teslim al'));unknown.dispose();
 // Pending option results and exports cannot update state or download after disposal.
 const closedOptions=mount();closedOptions.dispose();closedOptions.pending('/auth/me').resolve({user:{role:'SUPER_ADMIN'}});await flush();assert.equal(closedOptions.requests.length,1,'A late role read after disposal must not start warehouse/account reads');
 const closedAccess=mount();closedAccess.pending('/auth/me').resolve({user:{role:'ADMIN'}});await flush();const pendingAccess=closedAccess.pending('/admin/access/me');assert(pendingAccess);closedAccess.dispose();pendingAccess.resolve({configured:true,grants:['RETURNS.VIEW','RETURNS.APPROVE']});await flush();assert.equal(closedAccess.requests.length,2,'A late manager-profile read after disposal must not start option reads');
 const exported=mount();await ready(exported);exported.click('Excel’e Aktar');const pendingExport=exported.listRequest();assert(pendingExport);exported.dispose();pendingExport.resolve(page([row()]));await flush();assert.equal(exported.downloads.length,0);
 console.log('Return workspace checks passed: fresh option/access gates, retry recovery, stale account/warehouse selections, wallet refund independence, saved/unknown outcome recovery, duplicate prevention and disposal-safe reads/exports. No live writes.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
