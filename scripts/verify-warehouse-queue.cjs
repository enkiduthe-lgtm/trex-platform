const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { PGlite } = require(path.resolve(process.argv[2], 'node_modules/@electric-sql/pglite'));

async function main() {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE orders(id int PRIMARY KEY,order_number text,checkout_id int,status text,archived_at timestamptz,created_at timestamptz DEFAULT now());
      CREATE TABLE warehouses(id int PRIMARY KEY,name text);
      CREATE TABLE stock_reservations(reference_type text,reference_id int,status text,warehouse_id int);
      CREATE TABLE order_items(order_id int,quantity int);
      CREATE TABLE picking_sessions(id int,order_id int,status text);
      CREATE TABLE packing_sessions(picking_session_id int,packed_at timestamptz);
      CREATE TABLE returns(status text,order_id int);
      CREATE TABLE inventory(product_id int,warehouse_id int,physical_quantity int,reserved_quantity int);
      CREATE TABLE inventory_reorder_levels(product_id int,warehouse_id int,minimum_quantity int);
      INSERT INTO orders(id,order_number,checkout_id,status,archived_at) VALUES
        (1,'ACTIVE',1,'PAID',NULL),(2,'ARCHIVED',2,'PAID',now()),(3,'PICKING',3,'PAID',NULL),(4,'ARCHIVED-PICK',4,'PAID',now());
      INSERT INTO warehouses VALUES (1,'Ana Depo');
      INSERT INTO stock_reservations VALUES ('checkout',1,'ACTIVE',1),('checkout',1,'ACTIVE',1),('checkout',2,'ACTIVE',1);
      INSERT INTO order_items VALUES (1,3),(1,2),(2,99);
      INSERT INTO picking_sessions VALUES (1,3,'OPEN'),(2,4,'IN_PROGRESS');
      INSERT INTO returns VALUES ('REQUESTED',1),('REQUESTED',2);
    `);
    const source = fs.readFileSync(path.join(__dirname,'../apps/api/src/warehouse/warehouse.service.ts'),'utf8');
    function sql(method) {
      return source.slice(source.indexOf('async '+method+'(')).match(/this\.db\.query[^\x60]*\x60([^\x60]+)\x60/)[1];
    }
    const queue = (await db.query(sql('listPickQueue'))).rows;
    assert.deepEqual(queue,[{id:1,order_number:'ACTIVE',warehouse_name:'Ana Depo',item_count:5}]);
    const dashboard = (await db.query(sql('dashboard'))).rows[0];
    assert.equal(dashboard.waiting,'2');
    assert.equal(dashboard.picking,'0');
    assert.equal(dashboard.returns_pending,'1');
    await db.exec("UPDATE picking_sessions SET status='IN_PROGRESS' WHERE id=1");
    const duringPicking = (await db.query(sql('dashboard'))).rows[0];
    assert.equal(duringPicking.waiting,'1');
    assert.equal(duringPicking.picking,'1');
    await db.exec('UPDATE orders SET archived_at=NULL WHERE id=2');
    assert.equal((await db.query(sql('listPickQueue'))).rows.length,2);
    console.log('Warehouse queue passed: no duplicated quantities, archived orders excluded, restored orders visible.');

    await db.exec(`
      ALTER TABLE packing_sessions ADD COLUMN id int, ADD COLUMN package_barcode text UNIQUE,
        ADD COLUMN verification_code text, ADD COLUMN packed_by int;
      ALTER TABLE picking_sessions ADD COLUMN warehouse_id int;
      ALTER TABLE order_items ADD COLUMN product_id int;
      ALTER TABLE stock_reservations ADD COLUMN id int, ADD COLUMN product_id int, ADD COLUMN quantity int;
      ALTER TABLE inventory ADD COLUMN updated_at timestamptz;
      CREATE TABLE inventory_lots(id int,product_id int,warehouse_id int,available_quantity int,expiry_date date,created_at timestamptz);
      CREATE TABLE inventory_movements(product_id int,warehouse_id int,movement_type text,quantity_delta int,reference_type text,reference_id int,created_by int);
      CREATE TABLE audit_logs(actor_user_id int,action text,entity_type text,entity_id int,metadata jsonb);
      INSERT INTO packing_sessions(picking_session_id,id,package_barcode) VALUES (999,999,'TRX-PKG-2000000000000');
      INSERT INTO orders(id,order_number,checkout_id,status) VALUES (5,'PACK-A',5,'PAID'),(6,'PACK-B',6,'PROCESSING'),(7,'MISSING',7,'PAID');
      INSERT INTO picking_sessions VALUES (5,5,'COMPLETED',1),(6,6,'COMPLETED',1),(7,7,'COMPLETED',1);
      INSERT INTO packing_sessions(picking_session_id,id) VALUES (5,5),(6,6),(7,7);
      INSERT INTO order_items VALUES (5,1,1),(5,1,1),(6,2,1),(7,2,1);
      INSERT INTO stock_reservations VALUES ('checkout',5,'ACTIVE',1,5,1,2),('checkout',6,'ACTIVE',1,6,1,2),('checkout',7,'ACTIVE',1,7,1,1);
      INSERT INTO inventory VALUES (1,1,8,5,NULL);
      INSERT INTO inventory_lots VALUES (1,1,1,8,NULL,now());
    `);
    await db.exec(fs.readFileSync(path.join(__dirname,'../apps/api/migrations/079_packing_barcode_sequence.sql'),'utf8'));
    await db.exec(`ALTER TABLE order_items ADD COLUMN id serial;
      ALTER TABLE returns ADD COLUMN id int;
      CREATE TABLE return_items(return_id int,order_item_id int,quantity int);
      CREATE TABLE payments(checkout_id int,status text,provider text);`);
    const report = {exports:{}};
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../apps/api/src/orders/report-order-status.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,report);
    const box = { exports:{}, require(name) {
      if (name === '@nestjs/common') return {Injectable:()=>type=>type,ConflictException:Error,NotFoundException:Error};
      if (name === '../orders/report-order-status') return report.exports;
      return {};
    }};
    vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,experimentalDecorators:true}}).outputText,box);
    const serviceDb = {
      transaction: work => db.transaction(async tx => work({
        query: async (statement,params) => {
          const result = await tx.query(statement,params);
          return {...result,rowCount:result.rows.length || result.affectedRows};
        },
      })),
    };
    const warehouse = new box.exports.WarehouseService(serviceDb);
    const first = await warehouse.completePacking(5,1);
    const second = await warehouse.completePacking(6,1);
    assert.equal(first.packageBarcode,'TRX-PKG-2000000000001');
    assert.equal(second.packageBarcode,'TRX-PKG-2000000000002');
    assert.equal((await warehouse.completePacking(5,1)).packageBarcode,first.packageBarcode);
    await assert.rejects(()=>warehouse.completePacking(7,1),/sipariş ürünleriyle eşleşmiyor/);
    assert.deepEqual((await db.query('SELECT physical_quantity,reserved_quantity FROM inventory')).rows,[{physical_quantity:4,reserved_quantity:1}]);
    await db.exec(`ALTER TABLE warehouses ADD COLUMN is_active boolean DEFAULT true;
      ALTER TABLE inventory ADD CONSTRAINT inventory_key UNIQUE(product_id,warehouse_id);
      ALTER TABLE inventory_lots ADD COLUMN lot_code text, ADD COLUMN location_code text;
      ALTER TABLE inventory_lots ADD CONSTRAINT lot_key UNIQUE(product_id,warehouse_id,lot_code);
      ALTER TABLE return_items ADD COLUMN id serial;
      CREATE TABLE return_item_dispositions(return_id int,return_item_id int UNIQUE,warehouse_id int,disposition text,quantity int,notes text,created_by int);
      CREATE TABLE return_inspections(return_id int PRIMARY KEY,accepted boolean,notes text,inspected_by int);
      CREATE TABLE shipments(order_id int,provider text,tracking_direction_code text);
      INSERT INTO returns(id,order_id,status) VALUES(100,6,'RECEIVED');
      INSERT INTO return_items(return_id,order_item_id,quantity) SELECT 100,id,quantity FROM order_items WHERE order_id=6;`);
    const returnsBox={exports:{},require:box.require};
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../apps/api/src/returns/returns.service.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,experimentalDecorators:true}}).outputText,returnsBox);
    const returnsService=new returnsBox.exports.ReturnsService(serviceDb);
    await assert.rejects(()=>warehouse.completePacking(6,1),/Onaylı iade/);
    await assert.rejects(()=>returnsService.inspect(100,{warehouseId:999,disposition:'SELLABLE'},1),/Aktif bir depo/);
    assert.equal((await db.query('SELECT status FROM returns WHERE id=100')).rows[0].status,'RECEIVED','Failed inspection must roll back the return transition');
    await returnsService.inspect(100,{warehouseId:1,disposition:'SELLABLE'},1);
    assert.deepEqual((await db.query('SELECT physical_quantity,reserved_quantity FROM inventory')).rows,[{physical_quantity:6,reserved_quantity:1}]);
    await db.exec(`
      CREATE TABLE picking_items(id int,picking_session_id int,order_item_id int,expected_quantity int,picked_quantity int);
      ALTER TABLE order_items ADD COLUMN product_name text;
      CREATE TABLE products(id int,barcode text);
      INSERT INTO products VALUES(1,'TEST-BARCODE');
      INSERT INTO orders(id,order_number,checkout_id,status) VALUES(8,'HELD-PICK',8,'PAID');
      INSERT INTO order_items(order_id,quantity,product_id) VALUES(8,1,1);
      INSERT INTO picking_sessions(id,order_id,status,warehouse_id) VALUES(8,8,'IN_PROGRESS',1);
      INSERT INTO picking_items SELECT 8,8,id,1,0 FROM order_items WHERE order_id=8;
      INSERT INTO returns(id,order_id,status) VALUES(108,8,'APPROVED');`);
    const attempts=[()=>warehouse.createPick(8,1,1),()=>warehouse.startQueuedPick(8,1),()=>warehouse.updatePickedQuantity(8,8,1,1),()=>warehouse.scanPickBarcode(8,'TEST-BARCODE',1),()=>warehouse.completePick(8,1)];
    for(const attempt of attempts)await assert.rejects(attempt,/Onaylı iade/);
    await db.exec("UPDATE returns SET status='REFUNDED' WHERE id=108; INSERT INTO return_items(return_id,order_item_id,quantity) SELECT 108,id,1 FROM order_items WHERE order_id=8");
    for(const attempt of attempts)await assert.rejects(attempt,/Tamamen iade/);
    assert.equal((await db.query('SELECT picked_quantity FROM picking_items WHERE id=8')).rows[0].picked_quantity,0);
    assert.equal((await db.query('SELECT status FROM picking_sessions WHERE id=8')).rows[0].status,'IN_PROGRESS');
    assert.equal(Number((await db.query('SELECT SUM(available_quantity) AS n FROM inventory_lots')).rows[0].n),6);
    await assert.rejects(()=>returnsService.inspect(100,{warehouseId:1,disposition:'SELLABLE'},1),/gönderim ve depoya teslim/);
    assert.equal((await db.query('SELECT physical_quantity FROM inventory')).rows[0].physical_quantity,6,'Repeated inspection must never restock twice');
    assert.deepEqual((await db.query('SELECT count(*)::int AS packages FROM packing_sessions WHERE packed_at IS NOT NULL AND package_barcode=verification_code')).rows,[{packages:2}]);
    await db.exec("INSERT INTO returns(id,order_id,status) VALUES (99,5,'REFUNDED'); INSERT INTO return_items(return_id,order_item_id,quantity) SELECT 99,id,quantity FROM order_items WHERE order_id=5");
    await assert.rejects(()=>warehouse.prepareOrder(5,1),/Tamamen iade/);
    await assert.rejects(()=>warehouse.completePacking(5,1),/Tamamen iade/);
    assert.deepEqual((await db.query('SELECT physical_quantity,reserved_quantity FROM inventory')).rows,[{physical_quantity:6,reserved_quantity:1}]);
    console.log('Packing passed: existing barcode preserved, unique new barcodes, correct stock deductions, safe retry and partial reservation rejected.');
  } finally {
    await db.close();
  }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
