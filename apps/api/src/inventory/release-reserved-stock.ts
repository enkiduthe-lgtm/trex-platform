import type { PoolClient } from 'pg';

// Caller holds the active reservation row until the transaction finishes.
export async function releaseReservedStock(client: PoolClient, quantity: number, product: string, warehouse: string) {
  // After waiting for concurrent stock writes, read the active total in a fresh statement.
  await client.query('SELECT 1 FROM inventory WHERE product_id=$1 AND warehouse_id=$2 FOR UPDATE', [product, warehouse]);
  return client.query(`UPDATE inventory SET reserved_quantity=reserved_quantity-$1,updated_at=now()
    WHERE product_id=$2 AND warehouse_id=$3 AND $1>0 AND reserved_quantity>=$1
      AND reserved_quantity >= (
        SELECT SUM(quantity) FROM stock_reservations
        WHERE product_id=$2 AND warehouse_id=$3 AND status='ACTIVE'
      )
    RETURNING product_id`, [quantity, product, warehouse]);
}
