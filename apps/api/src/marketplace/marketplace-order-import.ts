import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { nextOrderNumber } from '../orders/order-number';
import { formatCents } from '../orders/order-pricing';
import type { OrderLine } from './marketplace-order-provider';

type Product = { id:string; name:string; sku:string };
type Priced = Product & { quantity:number; amount:bigint };

export async function importMarketplaceOrders(client:PoolClient, provider:string, accountKey:string, lines:OrderLine[]) {
  const groups = new Map<string, OrderLine[]>();
  for (const line of lines) {
    const group = groups.get(line.order_number);
    if (group) group.push(line);
    else groups.set(line.order_number, [line]);
  }
  let created = 0, pending = 0;
  const warehouse = (await client.query<{id:string}>(`SELECT id FROM warehouses WHERE is_active
    ORDER BY CASE WHEN code='GENEL_STOK' THEN 0 ELSE 1 END,name,id LIMIT 1 FOR SHARE`)).rows[0];

  async function markPending(external:string, reason:string) {
    pending++;
    await client.query(`UPDATE marketplace_order_inbox SET import_review_reason=$4
      WHERE provider=$1 AND environment='production' AND account_key=$2 AND order_number=$3`,[provider,accountKey,external,reason]);
  }

  for (const [external, orderLines] of [...groups].sort(([a],[b])=>a.localeCompare(b))) {
    const key = [provider, accountKey, external];
    const prior = await client.query('SELECT 1 FROM marketplace_trex_orders WHERE provider=$1 AND external_order_number=$2',[provider,external]);
    if (prior.rowCount) continue;
    const address = orderLines[0].delivery;
    const statuses = provider === 'HEPSIBURADA' ? ['open'] : ['created','picking'];
    let reason:string|undefined;
    if (!orderLines.every(line=>statuses.includes(line.remote_status?.toLowerCase() ?? ''))) reason='Mağaza durumu aktarıma uygun değil.';
    else if (!address || !orderLines.every(line=>JSON.stringify(line.delivery)===JSON.stringify(address))) reason='Teslimat bilgileri eksik veya sipariş satırlarında farklı.';
    else if (orderLines.some(line=>!line.sku)) reason='Mağazadan ürün SKU kodu gelmedi.';
    else if (orderLines.some(line=>line.line_cents==null && line.unit_cents==null)) reason='Satış tutarı veya para birimi doğrulanamadı.';
    else if (!warehouse) reason='Aktif sevk deposu bulunamadı.';
    if (reason || !warehouse || !address) {
      await markPending(external,reason ?? 'Aktarım bilgisi eksik.');
      continue;
    }

    const load = await client.query<Product & { external_sku:string }>(`SELECT p.id,p.name,p.sku,m.external_sku
      FROM marketplace_product_matches m JOIN products p ON p.id=m.product_id AND p.status='ACTIVE'
      WHERE m.provider=$1 AND m.environment='production' AND m.account_key=$2 AND m.external_sku=ANY($3::text[])
      FOR SHARE OF m,p`,[provider,accountKey,orderLines.map(line=>line.sku)]);
    const matches = new Map(load.rows.map(product=>[product.external_sku,product]));
    if (!orderLines.every(line=>matches.has(line.sku!))) { await markPending(external,"Bir veya daha fazla ürün aktif bir TREX ürünüyle eşleşmemiş."); continue; }

    const items:Priced[] = orderLines.flatMap(line=>{
      const product=matches.get(line.sku!)!;
      if (line.line_cents == null) return [{...product,quantity:line.quantity,amount:BigInt(line.unit_cents!)}];
      const quantity=BigInt(line.quantity), amount=BigInt(line.line_cents);
      const remainder=Number(amount%quantity), unit=amount/quantity;
      const result=[{...product,quantity:line.quantity-remainder,amount:unit}];
      if (remainder) result.push({...product,quantity:remainder,amount:unit+1n});
      return result;
    });
    items.sort((a,b)=>a.id.localeCompare(b.id));
    const stock = new Map<string,number>();
    for (const item of items) stock.set(item.id,(stock.get(item.id)??0)+item.quantity);
    const total = items.reduce((amount,item)=>amount+item.amount*BigInt(item.quantity),0n);
    if (total<=0n || total>999999999999n || [...stock.values()].some(q=>q>2147483647)) { await markPending(external,"Sipariş tutarı veya ürün adedi kayıt sınırını aşıyor ya da geçersiz."); continue; }

    await client.query('SAVEPOINT marketplace_order');
    const claimed = await client.query(`INSERT INTO marketplace_trex_orders(provider,account_key,external_order_number)
      VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING provider`,key);
    let reserved = Boolean(claimed.rowCount);
    if (reserved) for (const [product,quantity] of stock) {
      const result = await client.query(`UPDATE inventory SET reserved_quantity=reserved_quantity+$1,updated_at=now()
        WHERE product_id=$2 AND warehouse_id=$3 AND physical_quantity-reserved_quantity >= $1 RETURNING product_id`,[quantity,product,warehouse.id]);
      if (!result.rowCount) { reserved=false; break; }
    }
    if (!reserved) {
      await client.query('ROLLBACK TO SAVEPOINT marketplace_order');
      await client.query('RELEASE SAVEPOINT marketplace_order');
      if (claimed.rowCount) await markPending(external,"Sevk deposunda ayrılabilir stok siparişin tamamına yetmiyor.");
      continue;
    }

    const amount = formatCents(total);
    const cart = (await client.query<{id:string}>(`INSERT INTO carts(session_key_hash,currency,expires_at)
      VALUES($1,'TRY',now()+interval '30 days') RETURNING id`,[createHash('sha256').update(randomUUID()).digest('hex')])).rows[0].id;
    const checkout = (await client.query<{id:string}>(`INSERT INTO checkout_sessions(cart_id,status,total_amount,contact_email,contact_name,currency,expires_at,completed_at)
      VALUES($1,'COMPLETED',$2,$3,$4,'TRY',now()+interval '30 days',now()) RETURNING id`,[cart,amount,address.email,address.name])).rows[0].id;
    const order = (await client.query<{id:string}>(`INSERT INTO orders(order_number,checkout_id,status,total_amount,currency,sales_channel,marketplace_name,admin_note)
      VALUES($1,$2,'PAID',$3,'TRY','MARKETPLACE',$4,$5) RETURNING id`,
      [await nextOrderNumber(client),checkout,amount,provider==='N11'?'n11':'Hepsiburada','Mağaza sipariş no: '+external])).rows[0].id;
    const delivery = [address.name,address.phone,address.city,address.district,address.address,address.postalCode];
    await client.query('INSERT INTO checkout_addresses(checkout_id,recipient_name,phone,city,district,address_line,postal_code) VALUES($1,$2,$3,$4,$5,$6,$7)',[checkout,...delivery]);
    await client.query('INSERT INTO order_addresses(order_id,recipient_name,phone,city,district,address_line,postal_code) VALUES($1,$2,$3,$4,$5,$6,$7)',[order,...delivery]);
    for (const item of items) {
      const values = [item.id,item.name,item.sku,item.quantity,formatCents(item.amount)];
      await client.query("INSERT INTO checkout_items(checkout_id,product_id,product_name,sku,quantity,unit_amount,currency) VALUES($1,$2,$3,$4,$5,$6,'TRY')",[checkout,...values]);
      await client.query("INSERT INTO order_items(order_id,product_id,product_name,sku,quantity,unit_amount,currency) VALUES($1,$2,$3,$4,$5,$6,'TRY')",[order,...values]);
    }
    for (const [product,quantity] of stock) {
      await client.query("INSERT INTO stock_reservations(product_id,warehouse_id,quantity,reference_type,reference_id,expires_at) VALUES($1,$2,$3,'checkout',$4,now()+interval '30 days')",[product,warehouse.id,quantity,checkout]);
      await client.query("INSERT INTO inventory_movements(product_id,warehouse_id,movement_type,quantity_delta,reference_type,reference_id) VALUES($1,$2,'RESERVATION',0,'order',$3)",[product,warehouse.id,order]);
    }
    await client.query("INSERT INTO payments(checkout_id,provider,provider_reference,amount,currency,status,verified_at) VALUES($1,'marketplace',$2,$3,'TRY','SUCCEEDED',now())",[checkout,order,amount]);
    await client.query("INSERT INTO order_status_history(order_id,status) VALUES($1,'PAID')",[order]);
    await client.query('UPDATE marketplace_trex_orders SET order_id=$4 WHERE provider=$1 AND account_key=$2 AND external_order_number=$3',[...key,order]);
    await client.query('RELEASE SAVEPOINT marketplace_order');
    created++;
  }
  return {created,pending};
}
