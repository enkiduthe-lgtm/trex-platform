// Local mock only. Run with Playwright and Chrome installed.
const {chromium}=require('playwright'),assert=require('node:assert/strict');
const esbuild=require('esbuild');
(async()=>{
 const build=await esbuild.build({stdin:{contents:`import Shop from './apps/admin/app/magaza/[token]/page';import {createRoot} from 'react-dom/client';createRoot(document.querySelector('#app')).render(<Shop/>);`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,jsx:'automatic',outdir:'test-build',plugins:[{name:'router',setup(b){
 b.onResolve({filter:/^next\/navigation$/},()=>({path:'router',namespace:'stub'}));
 b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const useParams=()=>({token:"demo"})'}));
 }}]});
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
 for(const width of [360,1280]){
 const page=await browser.newPage({viewport:{width,height:850}});
 page.setDefaultTimeout(12000);
 const checks=[],payments=[];
 let carts=0,statusReads=0,starts=0;
 await page.route('**/*',async r=>{
  const path=new URL(r.request().url()).pathname;
  if(path==='/')return r.fulfill({contentType:'text/html',body:'<div id="app"></div>'});
  let json={};
  if(path==='/v1/shops/demo')json={products:[{id:'p',name:'Çay',amount:'450.00'}],code:'B1',warehouse:'w',cod:'75.00',legal:[]};
  if(path==='/v1/payments/store-status')json=++statusReads===1?{status:'PENDING'}:{status:'PAID',orderNumber:'CARD-2'};
  if(path==='/v1/payments/initialize')starts++;
  if(path==='/v1/carts/guest'){carts++;json={id:'cart',guestKey:'test'}}
  if(path==='/v1/checkout'){
   checks.push([r.request().headers()['idempotency-key'],r.request().postData()]);
   if(checks.length===1)return r.abort();
   json={checkoutId:'one'};
  }
  if(path==='/v1/payments/manual'){
   payments.push(r.request().postData());
   if(payments.length===1)return r.abort();
   json={orderNumber:'TEST-1'};
  }
  return r.fulfill({json});
 });
 await page.goto('http://localhost/?urun=p');
 for(const f of build.outputFiles)if(f.path.endsWith('.css'))await page.addStyleTag({content:f.text});else await page.addScriptTag({content:f.text});
 for(const [name,value] of Object.entries({recipientName:'Test Test',contactEmail:'test@example.org',phone:'05550000000',city:'Bursa',district:'Test',addressLine:'Test adres'}))await page.locator('[name='+name+']').fill(value);
 await page.locator('select').selectOption('COD');
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.locator('button').click();
 await page.getByText(/Sepet yanıtı/).waitFor();
 await page.locator('button').click();
 await page.getByText(/Ödeme sonucu/).waitFor();
 await page.locator('button').click();
 await page.getByText('TEST-1').waitFor();
 assert.equal(carts,1);assert.equal(checks.length,2);assert.ok(checks[0][0]);assert.deepEqual(checks[0],checks[1]);
 assert.equal(payments.length,2);assert.equal(payments[0],payments[1]);
 console.log(width,'checkout and payment retries OK');
 await page.evaluate(()=>sessionStorage.setItem('trex-store-card-demo',JSON.stringify({checkoutId:'demo',guestKey:'test'})));
 await page.reload();
 for(const f of build.outputFiles)if(f.path.endsWith('.css'))await page.addStyleTag({content:f.text});else await page.addScriptTag({content:f.text});
 await page.getByText(/PayTR sonucu bekleniyor/).waitFor();
 await page.getByText('Ödeme durumunu kontrol et').click();
 await page.getByText('CARD-2').waitFor();
 assert.equal(starts,0);assert.equal(carts,1);
 assert.equal(await page.evaluate(()=>sessionStorage.getItem('trex-store-card-demo')),null);
 console.log(width,'pending to paid after reload without reinitialization OK');
 await page.route('**/payments/store-status',r=>r.fulfill({json:{status:'FAILED'}}));
 await page.evaluate(()=>sessionStorage.setItem('trex-store-card-demo',JSON.stringify({checkoutId:'failed',guestKey:'test'})));
 await page.reload();
 for(const f of build.outputFiles)if(f.path.endsWith('.css'))await page.addStyleTag({content:f.text});else await page.addScriptTag({content:f.text});
 await page.getByText(/Ödeme başarısız oldu/).waitFor();
 await Promise.all([page.waitForEvent('load'),page.getByText('Ürünlere dön').click()]);
 assert.equal(await page.evaluate(()=>sessionStorage.getItem('trex-store-card-demo')),null);
 for(const f of build.outputFiles)if(f.path.endsWith('.css'))await page.addStyleTag({content:f.text});else await page.addScriptTag({content:f.text});
 await page.getByText('Ürün seçimi').waitFor();
 assert.equal(starts,0);assert.equal(carts,1);
 console.log(width,'failed payment reset without new payment OK');
 await page.close();
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
