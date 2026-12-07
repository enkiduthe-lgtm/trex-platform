// Actual dealer card component with controlled route changes; no real account reads.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),ts=require(path.join(root,'node_modules/typescript'));
const compile=source=>ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const nodes=tree=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(nodes):[tree,...nodes(tree.props?.children)];
const text=tree=>typeof tree==='string'||typeof tree==='number'?String(tree):!tree?'':Array.isArray(tree)?tree.map(text).join(''):text(tree.props?.children);
const detail=id=>({dealer:{id,company_name:'Company '+id,code:id,status:'ACTIVE',dealer_level_name:'Gold'},orders:[{id:'order-'+id,order_number:'ORDER-'+id,status:'DELIVERED',currency:'TRY',total_amount:'100.00',created_at:'2026-11-30T10:00:00Z'}],returns:[],commissions:[],requests:[],deductions:[],spends:[],commercial:{bankAccounts:[{id:'bank-'+id,account_holder:'Account '+id,iban:'SYNTHETIC-'+id}],balances:[{currency:'TRY',balance:'10.00'}]}});
function mount(){
 const states=[],effects=[],requests=[];let index,effectIndex,pending,tree,id='a',disposed=false;
 const react={useState(initial){const n=index++;if(!(n in states))states[n]=initial;return [states[n],value=>{assert(!disposed,'Disposed dealer card received state');states[n]=typeof value==='function'?value(states[n]):value;}];},useEffect(callback,deps){const n=effectIndex++,old=effects[n];if(!old||deps.some((value,i)=>!Object.is(value,old.deps[i])))pending.push({n,callback,deps});}};
 const box={exports:{},Error,Date,require(name){if(name==='react')return react;if(name==='react/jsx-runtime')return {jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})};if(name==='next/link')return {default:'a'};if(name==='next/navigation')return {useParams:()=>({id})};if(name.endsWith('/admin-nav'))return {AdminNav:()=>null};if(name.endsWith('/dealer-level-badge'))return {DealerLevelBadge:()=>null};if(name.endsWith('/dealer-purchase-prices'))return {DealerPurchasePrices:()=>null};if(name.endsWith('/profile-avatar'))return {ProfileAvatar:()=>null};if(name.endsWith('.css'))return {default:new Proxy({},{get:(_,key)=>String(key)})};if(name.endsWith('/api'))return {api:route=>new Promise((resolve,reject)=>requests.push({route,resolve,reject}))};throw Error(name);}};
 vm.runInNewContext(compile(fs.readFileSync(path.join(root,'apps/admin/app/bayiler/[id]/page.tsx'),'utf8')),box);
 function render(commit=true){index=effectIndex=0;pending=[];tree=box.exports.default();if(commit){for(const next of pending){effects[next.n]?.cleanup?.();effects[next.n]={deps:next.deps,cleanup:next.callback()};}return render(false);}return tree;}
 function click(label,commit=true){const button=nodes(tree).find(node=>node.type==='button'&&text(node)===label);assert(button);button.props.onClick();render(commit);}
 function dispose(){for(const effect of effects)effect?.cleanup?.();disposed=true;}
 render();return {requests,render,click,dispose,navigate(next,commit=true){id=next;render(commit);},get tree(){return tree;}};
}
async function main(){
 const app=mount();app.requests[0].resolve(detail('a'));await flush();app.render();assert(text(app.tree).includes('SYNTHETIC-a'));
 app.navigate('b',false);assert(!text(app.tree).includes('SYNTHETIC-a'));assert(!text(app.tree).includes('Company a'),'Old dealer header must disappear before route effects');app.render();app.requests[1].resolve(detail('wrong'));await flush();app.render();assert(text(app.tree).includes('doğrulanamadı'));assert(!text(app.tree).includes('SYNTHETIC-wrong'));
 app.click('Tekrar Dene',false);assert(!text(app.tree).includes('doğrulanamadı'),'Retry must not keep the previous attempt error');app.render();app.requests[2].resolve(detail('B'));await flush();app.render();assert(text(app.tree).includes('SYNTHETIC-B'),'UUID identity matching is case-insensitive');
 app.navigate('c');const old=app.requests[3];app.navigate('d');app.requests[4].resolve(detail('d'));await flush();app.render();old.resolve(detail('c'));await flush();app.render();assert(text(app.tree).includes('SYNTHETIC-d'));assert(!text(app.tree).includes('SYNTHETIC-c'));
 for(const mutate of [v=>delete v.commercial,v=>delete v.orders,v=>v.orders[0].refunded_amount='NaN',v=>v.orders[0].net_amount={},v=>v.requests=[{id:'request',amount:'bad',currency:'TRY',due_date:'2026-12-05'}],v=>v.commercial.bankAccounts=[null]]){app.click('Bilgileri Yenile');const value=detail('d');mutate(value);app.requests.at(-1).resolve(value);await flush();app.render();assert(text(app.tree).includes('doğrulanamadı'));assert(!text(app.tree).includes('SYNTHETIC-d'));app.click('Tekrar Dene');app.requests.at(-1).resolve(detail('d'));await flush();app.render();}
 app.navigate('closed');app.dispose();app.requests.at(-1).reject(new Error('Late error'));await flush();console.log('Dealer card route checks passed: immediate old-data hiding, response identity, retry isolation, late-route responses, malformed financial sections and disposal. No live reads or writes.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
