const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
const React=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const bundle=buildSync({entryPoints:['apps/admin/app/components/dealer-guide.tsx'],outfile:'guide.js',bundle:true,write:false,platform:'node',jsx:'automatic',external:['react'],loader:{'.css':'local-css'}});
const result={exports:{}};
new Function('module','require',bundle.outputFiles[0].text)(result,require);
const {badgeFor,DealerGuide}=result.exports;
for(const [count,total,name] of [[0,0,'Bronz'],[9,100000,'Bronz'],[10,19999.99,'Bronz'],[10,20000,'Gümüş'],[49,100000,'Gümüş'],[50,99999.99,'Gümüş'],[50,100000,'Altın']]){
 assert.equal(badgeFor(count,total).name,name);
 const html=renderToStaticMarkup(React.createElement(DealerGuide,{current:name,name:'Platinum'}));
 assert.ok(html.includes(name+' · Mevcut'));
 assert.equal(html.match(/aria-current="true"/g).length,1);
}
assert.ok(!renderToStaticMarkup(React.createElement(DealerGuide)).includes('Mevcut'));
console.log('7 badge thresholds and staff guide OK');
