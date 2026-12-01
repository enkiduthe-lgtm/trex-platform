// Run the actual edit components with controlled reads/writes. No live requests.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),ts=require(path.join(root,'node_modules/typescript'));
function helper(file){const box={exports:{},Error,require:name=>helper(path.join(path.dirname(file),name))};vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'apps/admin/app/lib',file+'.ts'),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,box);return box.exports;}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const fixture=id=>({id,order_number:'ORDER-'+id,currency:'TRY',financial_editable:true,price_editable:true,edit_version:'version-'+id,contact_email:'test@example.test',address:{recipient_name:'Recipient '+id,phone:'05000000000',city:'BURSA',district:'Test',address_line:'Test address',postal_code:''},items:[{id:'item-'+id,product_name:'Product '+id,quantity:1,unit_amount:'10.00'}],payments:[{provider:'bank_transfer',status:'PENDING'}]});
const nodes=tree=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(nodes):[tree,...nodes(tree.props?.children)];
const form=tree=>nodes(tree).find(node=>node.type==='form');
const text=tree=>typeof tree==='string'||typeof tree==='number'?String(tree):!tree?'':Array.isArray(tree)?tree.map(text).join(''):text(tree.props?.children);

function mount(kind,initialRoute='A'){
 const file=kind==='edit'?'duzenle':'fiyatlar',states=[],refs=[],effects=[],requests=[],redirects=[];
 let route=initialRoute,role='SUPER_ADMIN',allowed=true,accessError='',checking=false,stateIndex,refIndex,effectIndex,pending,tree,disposed=false;
 const accessRef={current:{ready:true,role,permissions:{edit:true}}};
 const react={
  useState(initial){const n=stateIndex++;if(!(n in states))states[n]=typeof initial==='function'?initial():initial;return [states[n],value=>{assert(!disposed,'Disposed components must not receive late state updates');states[n]=typeof value==='function'?value(states[n]):value;}];},
  useRef(initial){const n=refIndex++;return refs[n]??(refs[n]={current:initial});},
  useEffect(callback,deps){const n=effectIndex++,old=effects[n];if(!old||deps.some((v,i)=>!Object.is(v,old.deps[i])))pending.push({n,callback,deps});},
 };
 const box={exports:{},Error,require(name){
  if(name==='react')return react;
  if(name==='react/jsx-runtime')return {jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})};
  if(name==='next/link')return {default:'a'};
  if(name==='next/navigation')return {useParams:()=>({id:route}),useRouter:()=>({push:url=>redirects.push(url)})};
  if(name.endsWith('/admin-nav'))return {AdminNav:()=>null};
  if(name.endsWith('/use-order-permissions'))return {useOrderPermissions:()=>({permissions:{edit:allowed},role,loading:false,checking,error:accessError,accessRef,refresh(){}})};
  if(name.endsWith('/admin-order-review'))return helper('admin-order-review');
  if(name.endsWith('/api')){const api=(url,init)=>new Promise((resolve,reject)=>requests.push({url,init,resolve,reject}));return {api,apiInView:(_scope,...args)=>api(...args)};}
  if(name.endsWith('.css'))return {default:new Proxy({},{get:(_,key)=>String(key)})};
  throw Error(name);
 }};
 const source=fs.readFileSync(path.join(root,`apps/admin/app/siparisler/[id]/${file}/page.tsx`),'utf8');
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText,box);
 function render(commit=true){stateIndex=refIndex=effectIndex=0;pending=[];tree=box.exports.default();if(commit){for(const next of pending){effects[next.n]?.cleanup?.();effects[next.n]={deps:next.deps,cleanup:next.callback()};}return render(false);}return tree;}
 function navigate(id,commit=true){route=id;return render(commit);}
 function access(value,error=''){allowed=value;accessError=error;accessRef.current={ready:value,role,permissions:{edit:value}};return render();}
 function changeRole(value,commit=true){role=value;accessRef.current={ready:true,role,permissions:{edit:allowed}};return commit?render():undefined;}
 function check(value,commit=true){checking=value;accessRef.current.ready=!value;return commit?render():undefined;}
 function dispose(){for(const effect of effects)effect?.cleanup?.();disposed=true;}
 function typePrice(value){const input=nodes(tree).find(node=>node.type==='input'&&node.props.step==='0.01');assert(input);input.props.onChange({target:{value}});render();}
 function price(){return nodes(tree).find(node=>node.type==='input'&&node.props.step==='0.01')?.props.value;}
 function typeReason(value){const input=nodes(tree).find(node=>node.type==='input'&&node.props.maxLength===500);assert(input);input.props.onChange({target:{value}});render();}
 function submit(){const current=form(tree);assert(current,'A current authorized order form is required');return current.props.onSubmit({preventDefault(){}});}
 render();return {requests,redirects,render,navigate,access,changeRole,check,dispose,typePrice,typeReason,price,submit,get tree(){return tree;},get writes(){return requests.filter(r=>r.init?.method==='PATCH');}};
}
async function load(h,id='A'){const request=h.requests.find(r=>!r.init&&r.url==='/admin/orders/'+id);assert(request);request.resolve(fixture(id));await flush();h.render();assert(form(h.tree));h.typeReason('Test correction');}

async function main(){for(const kind of ['edit','prices']){
 const malformed=mount(kind);malformed.requests[0].resolve({...fixture('A'),items:[{...fixture('A').items[0],unit_amount:'NaN'}]});await flush();malformed.render();assert(!form(malformed.tree));assert(text(malformed.tree).includes('doğrulanamadı'));malformed.dispose();
 const held=mount(kind);held.requests[0].resolve({...fixture('A'),fulfillment_hold:true});await flush();held.render();if(kind==='prices')assert(!form(held.tree),'Return holds independently block price changes');else{held.typeReason('Address correction');held.typePrice('12.00');await held.submit();assert.equal(held.writes.length,0);held.typePrice('10.00');const allowed=held.submit();assert.equal(held.writes.length,1,'A held order still allows unchanged-product address corrections');assert.equal(JSON.parse(held.requests.at(-1).init.body).paymentMethod,undefined);held.requests.at(-1).resolve({});await allowed;}held.dispose();
 const checking=mount(kind);await load(checking);checking.typePrice('15.50');const cached=form(checking.tree).props.onSubmit;checking.check(true,false);await cached({preventDefault(){}});assert.equal(checking.writes.length,0);checking.render();assert.equal(checking.price(),'15.50');assert.equal(checking.requests.length,1,'Background access checks keep the order draft and snapshot');checking.check(false);checking.typePrice('');await checking.submit();assert.equal(checking.writes.length,0,'Blank prices cannot turn into zero');checking.typePrice('15.50');checking.typeReason('   ');await checking.submit();assert.equal(checking.writes.length,0);checking.typeReason('Correction');const duringCheck=checking.submit();checking.check(true);checking.requests.at(-1).resolve({});await duringCheck;checking.render();assert(!form(checking.tree),'A confirmed save must not leave a stuck busy form during permission refresh');assert(text(checking.tree).includes('kaydedildi'));assert.deepEqual(checking.redirects,[]);checking.check(false);await cached({preventDefault(){}});assert.equal(checking.writes.length,1,'Confirmed saves cannot be posted again before navigation');checking.dispose();
 // A snapshot is hidden immediately on B, before effects run. A failed B read cannot reopen A.
 const failed=mount(kind);await load(failed);const oldSubmit=form(failed.tree).props.onSubmit;
 assert(!form(failed.navigate('B',false)));failed.render();failed.requests.at(-1).reject(Error('B unavailable'));await flush();failed.render();
 assert(!form(failed.tree));assert(!text(failed.tree).includes('ORDER-A'));assert(text(failed.tree).includes('B unavailable'));
 await oldSubmit({preventDefault(){}});assert.equal(failed.writes.length,0);
 // Late reads and mismatched response identities never become an editable snapshot.
 const late=mount(kind);late.navigate('B');late.requests[1].resolve(fixture('B'));await flush();late.render();late.requests[0].resolve(fixture('A'));await flush();late.render();assert(text(late.tree).includes('ORDER-B'));assert(!text(late.tree).includes('ORDER-A'));
 const mismatch=mount(kind);mismatch.requests[0].resolve(fixture('WRONG'));await flush();mismatch.render();assert(!form(mismatch.tree));assert(text(mismatch.tree).includes('eşleşmiyor'));
 const uuid='D91DB1B6-5BD6-4C68-9564-E063D34E1F68',canonical=mount(kind,uuid);canonical.requests[0].resolve(fixture(uuid.toLowerCase()));await flush();canonical.render();assert(form(canonical.tree),'UUID URL casing must not reject the same saved order');canonical.dispose();
 // Same-order failures preserve entered values and permit only an explicit retry.
 const retry=mount(kind);await load(retry);retry.typePrice('12.34');const rejected=retry.submit();retry.requests.at(-1).reject(Error('Save failed'));await rejected;retry.render();assert.equal(retry.price(),'12.34');assert.equal(retry.writes.length,1);assert(text(retry.tree).includes('Save failed'));
 const saved=retry.submit();retry.requests.at(-1).resolve({});await saved;assert.deepEqual(retry.redirects,['/siparisler/A']);assert.equal(retry.writes.length,2);
 // An old A write cannot redirect B, show its error on B, or unlock B's in-flight write.
 for(const fails of [false,true]){
  const moving=mount(kind);await load(moving);const writeA=moving.submit(),requestA=moving.requests.at(-1);moving.navigate('B');await load(moving,'B');const writeB=moving.submit(),requestB=moving.requests.at(-1);
  fails?requestA.reject(Error('Old A failure')):requestA.resolve({});await writeA;moving.render();assert.deepEqual(moving.redirects,[]);assert(!text(moving.tree).includes('Old A failure'));
  assert(nodes(moving.tree).filter(node=>node.type==='fieldset').every(node=>node.props.disabled));
  requestB.resolve({});await writeB;assert.deepEqual(moving.redirects,['/siparisler/B']);
 }
 // Permission loss or disposal invalidates pending requests and cached form handlers.
 const denied=mount(kind);await load(denied);const pendingWrite=denied.submit(),pendingRequest=denied.requests.at(-1);denied.access(false,'Permission unavailable');assert(!form(denied.tree));assert(!text(denied.tree).includes('Yükleniyor'));pendingRequest.reject(Error('Old permission failure'));await pendingWrite;denied.render();assert.deepEqual(denied.redirects,[]);assert(!text(denied.tree).includes('Old permission failure'));
 const changedRole=mount(kind);await load(changedRole);const oldRoleSubmit=form(changedRole.tree).props.onSubmit;changedRole.changeRole('ADMIN');await oldRoleSubmit({preventDefault(){}});assert.equal(changedRole.writes.length,0,'Cached director form handlers must not submit after a role change');
 const disposed=mount(kind);await load(disposed);const closing=disposed.submit(),closingRequest=disposed.requests.at(-1);disposed.dispose();closingRequest.resolve({});await closing;assert.deepEqual(disposed.redirects,[]);
 failed.dispose();late.dispose();mismatch.dispose();retry.dispose();denied.dispose();changedRole.dispose();
 }
 console.log('Order edit route isolation passed: immediate route hiding, current access checks, invalid/held-price guards, preserved failed edits, confirmed-save recovery, concurrent old/new save isolation and unmount safety. No live writes.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
