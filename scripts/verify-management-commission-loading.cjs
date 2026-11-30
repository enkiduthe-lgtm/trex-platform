// Exercise actual commission page handlers with isolated reads/writes. No live requests.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),ts=require(path.join(root,'node_modules/typescript'));
const compile=source=>ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
function helper(name){const box={exports:{},require:module=>module.startsWith('.')?helper(path.join(path.dirname(name),module)):require(module)};vm.runInNewContext(compile(fs.readFileSync(path.join(root,'apps/admin/app/lib',name+'.ts'),'utf8')),box);return box.exports;}
const entry={id:'earned',order_item_id:'item',recipient_user_id:'executive',staff_role:'EXECUTIVE',staff_channel_group:'RETAIL',staff_unit_amount:'6.00',staff_share_count:3,amount:'12.00',currency:'TRY',status:'CONFIRMED',entry_kind:'EARN',created_at:'2026-11-21T10:00:00Z',paid_at:null,staff_paid_amount:null,note:null,order_number:'NOV-ORDER',product_name:'Test Tea',sku:'tea',quantity:2,recipient_email:'private@example.test'};
const pool=(number='NOV-ORDER',own=false)=>({canManage:!own,canSeeAll:!own,settings:own?null:{executive_count:3,executive_ids:['a','b','c'],director_id:'director'},rates:[],users:[],products:[],entries:[{...entry,order_number:number}]});
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const nodes=tree=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(nodes):[tree,...nodes(tree.props?.children)];
const text=tree=>typeof tree==='string'||typeof tree==='number'?String(tree):!tree?'':Array.isArray(tree)?tree.map(text).join(''):text(tree.props?.children);
const button=(tree,label)=>nodes(tree).find(node=>node.type==='button'&&text(node)===label);
function mount(){
 const states=[],refs=[],effects=[],requests=[],downloads=[];let stateIndex,refIndex,effectIndex,pending,tree,disposed=false;
 const react={useState(initial){const n=stateIndex++;if(!(n in states))states[n]=n===1?'2026-11':typeof initial==='function'?initial():initial;return [states[n],value=>{assert(!disposed,'Disposed page received a late state update');states[n]=typeof value==='function'?value(states[n]):value;}];},useRef(initial){const n=refIndex++;return refs[n]??(refs[n]={current:initial});},useEffect(callback,deps){const n=effectIndex++,old=effects[n];if(!old||deps.some((value,index)=>!Object.is(value,old.deps[index])))pending.push({n,callback,deps});}};
 const box={exports:{},Error,Intl,Date,document:{getElementById:()=>({scrollIntoView(){}})},require(name){
  if(name==='react')return react;if(name==='react/jsx-runtime')return {jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})};
  if(name==='next/link')return {default:'a'};if(name.endsWith('/admin-nav'))return {AdminNav:()=>null};if(name.endsWith('/metric-chart'))return {MetricChart:()=>null};
  if(name.endsWith('.css'))return {default:new Proxy({},{get:(_,key)=>String(key)})};
  if(name.endsWith('/api'))return {api:(route,init)=>new Promise((resolve,reject)=>requests.push({route,init,resolve,reject}))};
  if(name.endsWith('/xlsx'))return {downloadXlsx:(...args)=>downloads.push(args)};
  if(name.startsWith('../../lib/'))return helper(name.slice('../../lib/'.length));throw Error(name);
 }};
 vm.runInNewContext(compile(fs.readFileSync(path.join(root,'apps/admin/app/primler/yonetim/page.tsx'),'utf8')),box);
 function render(commit=true){stateIndex=refIndex=effectIndex=0;pending=[];tree=box.exports.default();if(commit){for(const next of pending){effects[next.n]?.cleanup?.();effects[next.n]={deps:next.deps,cleanup:next.callback()};}return render(false);}return tree;}
 function changeMonth(month,commit=true){const input=nodes(tree).find(node=>node.type==='input'&&node.props['aria-label']==='Hakediş Ayı');assert(input);input.props.onChange({target:{value:month}});return render(commit);}
 function submitSettings(){const form=nodes(tree).find(node=>node.type==='form');assert(form);form.props.onSubmit({preventDefault(){}});}
 function editCount(value){const input=nodes(tree).find(node=>node.type==='input'&&node.props.max==='100');assert(input);input.props.onChange({target:{value:String(value)}});render();}
 function dispose(){for(const effect of effects)effect?.cleanup?.();disposed=true;}
 render();return {requests,downloads,render,changeMonth,submitSettings,editCount,dispose,get tree(){return tree;},get writes(){return requests.filter(request=>request.init?.method==='POST');}};
}
async function settle(h,request,data=pool(),finance={accounts:[{id:'tl',name:'TL Account',currency:'TRY'},{id:'eur',name:'Euro',currency:'EUR'}]}){
 request.resolve(data);await flush();if(data.canSeeAll){const account=h.requests.at(-1);assert.equal(account.route,'/admin/commissions');finance instanceof Error?account.reject(finance):account.resolve(finance);await flush();}h.render();
}
async function main(){
 const app=mount();await settle(app,app.requests[0],pool(),new Error('Finance unavailable'));assert(text(app.tree).includes('NOV-ORDER'));assert(text(app.tree).includes('Ürün Ve Kanal Prim Tutarları'));assert(text(app.tree).includes('Finance unavailable'));
 const count=app.requests.length;button(app.tree,'Ödendi Kaydet').props.onClick();assert.equal(app.requests.length,count,'Unavailable payment accounts must not be submitted');
 button(app.tree,'Ödeme Hesaplarını Yenile').props.onClick();app.requests.at(-1).resolve({accounts:[{id:'tl',name:'TL Account',currency:'TRY'},{id:'eur',name:'Euro',currency:'EUR'}]});await flush();app.render();assert(text(app.tree).includes('TL Account'));assert(!text(app.tree).includes('Euro'));assert(text(app.tree).includes('NOV-ORDER'));
 // Old records are hidden immediately, even before the month effect runs. Cached export/save handlers are inert.
 const cachedExport=button(app.tree,"Excel'e Aktar").props.onClick,cachedSave=nodes(app.tree).find(node=>node.type==='form').props.onSubmit;
 const before=app.requests.length;app.changeMonth('2026-10',false);assert(!text(app.tree).includes('NOV-ORDER'));cachedExport();cachedSave({preventDefault(){}});assert.equal(app.downloads.length,0);assert.equal(app.requests.length,before);
 app.render();app.requests.at(-1).reject(new Error('October unavailable'));await flush();app.render();assert(!text(app.tree).includes('NOV-ORDER'));assert(text(app.tree).includes('October unavailable'));
 // A restricted own-only response never initiates finance lookup or exposes director settings.
 const own=mount();await settle(own,own.requests[0],pool('OWN-ORDER',true));assert.equal(own.requests.length,1);assert(!text(own.tree).includes('Ürün Ve Kanal Prim Tutarları'));
 // Same-period failed writes preserve the draft; repeated clicks never overlap.
 const retry=mount();await settle(retry,retry.requests[0]);retry.editCount(4);retry.submitSettings();retry.submitSettings();assert.equal(retry.writes.length,1);retry.writes[0].reject(new Error('Save failed'));await flush();retry.render();assert(text(retry.tree).includes('Save failed'));assert.equal(nodes(retry.tree).find(node=>node.type==='input'&&node.props.max==='100').props.value,4);
 retry.submitSettings();assert.equal(retry.writes.length,2);retry.writes[1].resolve({});await flush();const followup=retry.requests.at(-1);assert(!followup.init);followup.reject(new Error('Refresh offline'));await flush();retry.render();assert(text(retry.tree).includes('Kaydedildi.'));assert(text(retry.tree).includes('Refresh offline'));assert(text(retry.tree).includes('tekrar göndermeyin'));
 // A late old-period write cannot update the new period or trigger another load.
 for(const fails of [false,true]){
  const moving=mount();await settle(moving,moving.requests[0]);moving.submitSettings();const write=moving.writes[0];moving.changeMonth('2026-10');await settle(moving,moving.requests.at(-1),pool('OCT-ORDER',true));const length=moving.requests.length;fails?write.reject(new Error('Old write error')):write.resolve({});await flush();moving.render();assert.equal(moving.requests.length,length);assert(text(moving.tree).includes('OCT-ORDER'));assert(!text(moving.tree).includes('Old write error'));moving.dispose();
 }
 const staleFinance=mount();await settle(staleFinance,staleFinance.requests[0]);button(staleFinance.tree,'Ödeme Hesaplarını Yenile').props.onClick();const oldAccounts=staleFinance.requests.at(-1);staleFinance.changeMonth('2026-10');await settle(staleFinance,staleFinance.requests.at(-1),pool('OCT-FINANCE'),{accounts:[{id:'new-tl',name:'New Account',currency:'TRY'}]});
 const beforeRefresh=staleFinance.requests.length;button(staleFinance.tree,'Ödeme Hesaplarını Yenile').props.onClick();assert.equal(staleFinance.requests.length,beforeRefresh+1,'New-period account refresh must not wait for an old-period request');const newAccounts=staleFinance.requests.at(-1);staleFinance.render();
 oldAccounts.resolve({accounts:[{id:'old-tl',name:'Old Account',currency:'TRY'}]});await flush();staleFinance.render();assert(text(staleFinance.tree).includes('New Account'));assert(!text(staleFinance.tree).includes('Old Account'));const duringRefresh=staleFinance.requests.length;button(staleFinance.tree,'Hesaplar Yükleniyor…').props.onClick();assert.equal(staleFinance.requests.length,duringRefresh,'Old finally must not release the newer account refresh lock');
 newAccounts.resolve({accounts:[{id:'fresh-tl',name:'Fresh Account',currency:'TRY'}]});await flush();staleFinance.render();assert(text(staleFinance.tree).includes('Fresh Account'));assert(!button(staleFinance.tree,'Ödeme Hesaplarını Yenile').props.disabled);staleFinance.dispose();
 // Finance/pool callbacks and successful saves must remain inert after disposal.
 const closed=mount();await settle(closed,closed.requests[0]);closed.submitSettings();const length=closed.requests.length;closed.dispose();closed.writes[0].resolve({});await flush();assert.equal(closed.requests.length,length);
 const reading=mount();reading.dispose();reading.requests[0].resolve(pool());await flush();assert.equal(reading.requests.length,1,'Disposed pool responses must not start a finance request');
 const finance=mount();finance.requests[0].resolve(pool());await flush();finance.dispose();finance.requests[1].resolve({accounts:[{id:'stale',currency:'TRY'}]});await flush();
 app.dispose();own.dispose();retry.dispose();
 console.log('Management commission loading passed: month-bound records/export/write guards, own-only finance privacy, isolated account retry, preserved failed drafts, recorded-success/read-failure receipts, late-write isolation and disposal. No live writes.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
