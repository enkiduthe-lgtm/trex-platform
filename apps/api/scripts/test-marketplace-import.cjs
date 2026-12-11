const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
require('reflect-metadata');
require.extensions['.ts']=(module,filename)=>module._compile(ts.transpileModule(fs.readFileSync(filename,'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,experimentalDecorators:true}
}).outputText,filename);

const pglite=process.env.PGLITE_MODULE||'@electric-sql/pglite';
const {PGlite}=require(pglite);
const {citext}=require(path.isAbsolute(pglite)?path.join(pglite,'dist/contrib/citext.cjs'):'@electric-sql/pglite/contrib/citext');
const {importMarketplaceOrders}=require('../src/marketplace/marketplace-order-import.ts');
const {normalizeMarketplaceOrders}=require('../src/marketplace/marketplace-order-provider.ts');

async function main() {
  const pg=new PGlite({extensions:{citext}});
  try {
    const dir=path.join(__dirname,'../migrations');
    const migrations=fs.readdirSync(dir).filter(name=>name.endsWith('.sql')).sort();
    for(const name of migrations){
      const sql=fs.readFileSync(path.join(dir,name),'utf8').replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*/m,'');
      if(/ALTER\s+TYPE\s+[^;]+\s+ADD\s+VALUE/i.test(sql)){
        for(const stmt of sql.split(';').map(value=>value.trim()).filter(Boolean))await pg.exec(stmt);
      }else await pg.exec(sql);
    }
    const {rows:[{id:product}]}=await pg.query("INSERT INTO products(sku,slug,name,status) VALUES('STOCK','stock-test','Stock test','ACTIVE') RETURNING id");
    const {rows:[{id:warehouse}]}=await pg.query("INSERT INTO warehouses(code,name) VALUES('GENEL_STOK','Test') ON CONFLICT(code) DO UPDATE SET is_active=true RETURNING id");
    await pg.query('INSERT INTO inventory(product_id,warehouse_id,physical_quantity) VALUES($1,$2,10)',[product,warehouse]);
    const key='a'.repeat(64);
    const fixtures={
      HEPSIBURADA:{items:[{id:'hb-line',orderNumber:'repeat',status:'Open',quantity:2,merchantSku:'HB',unitPrice:{amount:20,currency:'TRY'},recipientName:'Name',phoneNumber:'5551234567',shippingCity:'Bursa',shippingTown:'Nilüfer',shippingAddressDetail:'Address'}]},
      N11:{content:[{id:'123456789012345',orderNumber:'repeat',shipmentPackageStatus:'Created',shippingAddress:{fullName:'Name',gsm:'5551234567',city:'Bursa',district:'Nilüfer',fullAddress:'Address'},lines:[{orderLineId:42,stockCode:'N11',quantity:3,price:20,sellerInvoiceAmount:59.99}]}]},
    };
    const run=(provider,lines,account=key)=>pg.transaction(tx=>importMarketplaceOrders({query:async(sql,values)=>{
      const result=await tx.query(sql,values);
      return {...result,rowCount:result.rows.length||result.affectedRows||0};
    }},provider,account,lines));

    for(const [provider,payload] of Object.entries(fixtures)){
      await pg.query("INSERT INTO marketplace_connections(provider,environment) VALUES($1,'production')",[provider]);
      await pg.query("INSERT INTO marketplace_product_matches(provider,environment,account_key,external_sku,product_id) VALUES($1,'production',$2,$3,$4)",
        [provider,key,provider==='N11'?'N11':'HB',product]);
      const {lines}=normalizeMarketplaceOrders(provider,payload);
      assert.deepEqual(await run(provider,lines),{created:1,pending:0});
      assert.deepEqual(await run(provider,lines),{created:0,pending:0});
      assert.deepEqual(await run(provider,lines,'b'.repeat(64)),{created:0,pending:0});
      assert.deepEqual(await run(provider,lines.map(line=>({...line,order_number:'short',quantity:11}))),{created:0,pending:1});
    }
    assert.deepEqual((await pg.query('SELECT physical_quantity,reserved_quantity FROM inventory WHERE product_id=$1',[product])).rows,
      [{physical_quantity:10,reserved_quantity:5}]);
    assert.deepEqual((await pg.query("SELECT marketplace_name,sum(quantity)::int AS quantity FROM orders JOIN order_items ON orders.id=order_items.order_id WHERE sales_channel='MARKETPLACE' GROUP BY marketplace_name ORDER BY quantity")).rows,
      [{marketplace_name:'Hepsiburada',quantity:2},{marketplace_name:'n11',quantity:3}]);
    assert.deepEqual((await pg.query('SELECT quantity FROM stock_reservations WHERE product_id=$1 ORDER BY quantity',[product])).rows,[{quantity:2},{quantity:3}]);
    assert.equal((await pg.query("SELECT total_amount FROM orders WHERE marketplace_name='n11'")).rows[0].total_amount,'59.99');
    const pdf=Buffer.from('%PDF-1.7\n%%EOF');
    await pg.query('INSERT INTO marketplace_n11_labels(account_key,package_number,pdf) VALUES($1,$2,$3)',[key,'123456789012345',pdf]);
    const result=await pg.query('SELECT pdf FROM marketplace_n11_labels WHERE account_key=$1 AND package_number=$2',[key,'123456789012345']);
    assert.deepEqual(Buffer.from(result.rows[0].pdf),pdf);
    console.log(migrations.length+' migrations applied; both provider imports, retries, stock and n11 PDF storage verified.');
  } finally {await pg.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
