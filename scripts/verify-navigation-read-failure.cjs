// Render actual navigation with controlled role/access states. No authentication requests.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),ts=require(path.join(root,'node_modules/typescript')),React=require(path.join(root,'node_modules/react')),{renderToStaticMarkup}=require(path.join(root,'node_modules/react-dom/server'));
const compile=file=>ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const rules={exports:{}};vm.runInNewContext(compile('apps/admin/app/lib/navigation-access.ts'),rules);
function render(role,profile){
 const values=[profile,0,null,false,'','',role,{}];let index=0;
 const box={exports:{},require(name){
  if(name==='react')return {...React,useState(initial){const n=index++;return [n<values.length?values[n]:typeof initial==='function'?initial():initial,()=>{}];},useRef:value=>({current:value}),useEffect(){},useMemo:fn=>fn(),useCallback:fn=>fn};
  if(name==='react/jsx-runtime')return require(path.join(root,'node_modules/react/jsx-runtime'));
  if(name==='next/link')return {default:props=>React.createElement('a',props,props.children)};
  if(name==='next/navigation')return {usePathname:()=>'/siparisler',useSearchParams:()=>new URLSearchParams(),useRouter:()=>({replace(){throw Error('Unexpected navigation');}})};
  if(name==='../lib/navigation-access')return rules.exports;
  if(name==='../lib/api')return {api(){throw Error('Unexpected request');},logout(){throw Error('Unexpected logout');}};
  throw Error(name);
 }};
 vm.runInNewContext(compile('apps/admin/app/components/admin-nav.tsx'),box);
 return renderToStaticMarkup(React.createElement(box.exports.AdminNav));
}
for(const profile of [undefined,null]){
 const html=render('ADMIN',profile);
 assert(!html.includes('href="/siparisler"'));
 assert(!html.includes('href="/bildirimler"'));
 assert(!html.includes('href="/primler/yonetim"'));
 if(profile===null)assert(html.includes('Yetkileri Yeniden Kontrol Et'));
 else assert(html.includes('Menü yetkileri kontrol ediliyor'));
}
const scoped=render('ADMIN',{configured:true,grants:['ORDERS.VIEW']});
assert(scoped.includes('href="/siparisler"'));assert(!scoped.includes('href="/siparisler/yeni"'));assert(!scoped.includes('href="/bildirimler"'));
const director=render('SUPER_ADMIN',null);assert(director.includes('href="/siparisler"'));assert(director.includes('href="/bildirimler"'));
assert(!director.includes('Yetkileri Yeniden Kontrol Et'));
console.log('Navigation checks passed: pending/failed manager access hides protected links and offers recovery; scoped grants and unrestricted director navigation remain intact.');
