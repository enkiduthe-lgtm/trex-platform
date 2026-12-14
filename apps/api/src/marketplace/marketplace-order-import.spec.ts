import type { PoolClient } from 'pg';
import { importMarketplaceOrders } from './marketplace-order-import';
import type { OrderLine } from './marketplace-order-provider';

const line:OrderLine = {
  external_id:'line-1', order_number:'external-1', package_number:null, remote_status:'Open', ordered_at:null,
  sku:'SKU', product_name:'Tea', quantity:2, unit_cents:1000, tracking_code:null, carrier_barcode:null,
  delivery:{name:'Recipient',phone:'5551234567',city:'Bursa',district:'Nilüfer',address:'Address',email:null,postalCode:null},
};

function fixture(existing = false, available = true) {
  const query = jest.fn(async (sql:string) => {
    if (sql.includes('FROM warehouses')) return {rows:[{id:'warehouse'}],rowCount:1};
    if (sql.startsWith('SELECT 1 FROM marketplace_trex_orders')) return {rows:[],rowCount:Number(existing)};
    if (sql.includes('FROM marketplace_product_matches')) return {rows:[{id:'product',name:'Tea',sku:'SKU',external_sku:'SKU'}],rowCount:1};
    if (sql.includes('INSERT INTO marketplace_trex_orders')) return {rows:[],rowCount:1};
    if (sql.startsWith('UPDATE inventory')) return {rows:[],rowCount:Number(available)};
    return {rows:[{id:'id',value:'20261211-000001'}],rowCount:1};
  });
  return {query,client:{query} as unknown as PoolClient};
}

it('skips a previously imported order before reserving inventory',async()=>{
  const {client,query}=fixture(true);
  await expect(importMarketplaceOrders(client,'HEPSIBURADA','account',[line])).resolves.toEqual({created:0,pending:0});
  expect(query.mock.calls.some(([sql])=>sql.startsWith('UPDATE inventory'))).toBe(false);
});

it('rolls back the import claim when stock is short',async()=>{
  const {client,query}=fixture(false,false);
  await expect(importMarketplaceOrders(client,'HEPSIBURADA','account',[line])).resolves.toEqual({created:0,pending:1});
  expect(query).toHaveBeenCalledWith('ROLLBACK TO SAVEPOINT marketplace_order');
  expect(query).toHaveBeenCalledWith(expect.stringContaining('SET import_review_reason=$4'),
    ['HEPSIBURADA','account',line.order_number,expect.stringContaining('stok')]);
  expect(query.mock.calls.some(([sql])=>sql.includes('INSERT INTO orders('))).toBe(false);
});

it('reserves total physical units once when lines match the same product',async()=>{
  const {client,query}=fixture();
  await expect(importMarketplaceOrders(client,'HEPSIBURADA','account',[line,{...line,external_id:'line-2',quantity:3}])).resolves.toEqual({created:1,pending:0});
  expect(query.mock.calls.filter(([sql])=>sql.startsWith('UPDATE inventory'))).toEqual([
    [expect.stringContaining('physical_quantity-reserved_quantity'),[5,'product','warehouse']],
  ]);
});
