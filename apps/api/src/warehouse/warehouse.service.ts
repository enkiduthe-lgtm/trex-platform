import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';
import { CreateWarehouseDto } from './dto/create-warehouse.dto';
import { ReceiveStockDto } from './dto/receive-stock.dto';
import { UpdateReorderLevelDto } from './dto/update-reorder-level.dto';
import { CreateInventoryCountDto } from './dto/create-inventory-count.dto';
import { CreateInventoryTransferDto } from './dto/create-inventory-transfer.dto';
import { reportOrderStatus, hasOpenFulfillmentReturn, netItemQuantity } from '../orders/report-order-status';

type ProductQuantity = { product_id: string; quantity: number|string; sku?: string|null };
type FulfillmentState = { sales_status?: string; fulfillment_hold?: boolean };
type PickingSession = { id: string; status: string; warehouse_id: string };
function assertPickingAvailable(order: FulfillmentState) {
  if (order.sales_status === 'REFUNDED') throw new ConflictException('Tamamen iade edilmiş siparişin depo işlemleri ilerletilemez.');
  if (order.fulfillment_hold) throw new ConflictException('Onaylı iade süreci tamamlanmadan siparişin depo işlemleri ilerletilemez.');
}

function describeReservationMismatch(items: ProductQuantity[], reservations: ProductQuantity[]) {
  const amounts = new Map<string, {sku?:string|null; required:number; reserved:number}>();
  for (const item of items) {
    const entry = amounts.get(item.product_id) ?? {sku:item.sku,required:0,reserved:0};
    entry.required += Number(item.quantity);
    amounts.set(item.product_id,entry);
  }
  for (const reservation of reservations) {
    const entry = amounts.get(reservation.product_id) ?? {sku:reservation.sku,required:0,reserved:0};
    entry.sku ||= reservation.sku;
    entry.reserved += Number(reservation.quantity);
    amounts.set(reservation.product_id,entry);
  }
  const failures = [...amounts.values()].filter(row=>row.required!==row.reserved);
  const details = failures.slice(0,4).map(row=>`${row.sku || 'Ürün'}: gereken ${row.required}, ayrılan ${row.reserved}`);
  if (failures.length > 4) details.push(`+${failures.length-4} ürün`);
  return details.join(' · ');
}
@Injectable()
export class WarehouseService {
  constructor(private readonly db: DatabaseService) {}
  private async openPickingSession(client: PoolClient, orderId: string, warehouseId: string, userId: string, cancelledPickId?: string) {
    if (!cancelledPickId) {
      const { rows: [pick] } = await client.query<{ id: string }>(
        "INSERT INTO picking_sessions(order_id,warehouse_id,assigned_to,status) VALUES($1,$2,$3,'IN_PROGRESS') RETURNING id",
        [orderId, warehouseId, userId],
      );
      return pick.id;
    }

    const reopened = await client.query<{ id: string }>(`UPDATE picking_sessions ps
      SET warehouse_id=$2,assigned_to=$3,status='IN_PROGRESS',completed_at=NULL
      WHERE ps.id=$1 AND ps.status='CANCELLED' AND NOT EXISTS (
        SELECT 1 FROM packing_sessions pk WHERE pk.picking_session_id=ps.id
          AND (pk.packed_at IS NOT NULL OR pk.package_barcode IS NOT NULL)
      ) RETURNING ps.id`, [cancelledPickId, warehouseId, userId]);
    if (!reopened.rowCount) throw new ConflictException('İptal edilen toplama kaydı güvenle yeniden başlatılamadı.');

    await client.query(`INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata)
      SELECT $1,'warehouse.pick.reopened','picking_session',$2::text,jsonb_build_object(
        'orderId',$3::text,
        'previousItems',COALESCE((SELECT jsonb_agg(to_jsonb(pi) ORDER BY pi.id) FROM picking_items pi WHERE pi.picking_session_id=$2::uuid),'[]'::jsonb),
        'previousScans',COALESCE((SELECT jsonb_agg(to_jsonb(sc) ORDER BY sc.id) FROM picking_scans sc WHERE sc.picking_session_id=$2::uuid),'[]'::jsonb)
      )`, [userId, cancelledPickId, orderId]);
    await client.query('DELETE FROM picking_items WHERE picking_session_id=$1', [cancelledPickId]);
    return cancelledPickId;
  }
  async deleteStock(warehouseId:string,productId:string,userId:string) {
    return this.db.transaction(async client=>{
      await client.query('SELECT id FROM warehouses WHERE id=$1 FOR UPDATE',[warehouseId]);
      const stock=await client.query<{physical_quantity:number;reserved_quantity:number}>('SELECT physical_quantity,reserved_quantity FROM inventory WHERE warehouse_id=$1 AND product_id=$2 FOR UPDATE',[warehouseId,productId]);
      if(!stock.rows[0]) throw new NotFoundException('Stok kaydı bulunamadı');
      const reservations=await client.query("SELECT 1 FROM stock_reservations WHERE warehouse_id=$1 AND product_id=$2 AND status='ACTIVE' LIMIT 1",[warehouseId,productId]);
      if(stock.rows[0].reserved_quantity>0 || reservations.rowCount) throw new ConflictException('Siparişe rezerve stok silinemez. Önce ilgili siparişi tamamlayın veya iptal edin.');
      await client.query('UPDATE inventory_lots SET available_quantity=0 WHERE warehouse_id=$1 AND product_id=$2',[warehouseId,productId]);
      await client.query("INSERT INTO inventory_movements(product_id,warehouse_id,movement_type,quantity_delta,reference_type,created_by) VALUES ($1,$2,'ADJUSTMENT',$3,'stock_deleted',$4)",[productId,warehouseId,-stock.rows[0].physical_quantity,userId]);
      await client.query('DELETE FROM inventory WHERE warehouse_id=$1 AND product_id=$2',[warehouseId,productId]);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,$2,$3,$4,$5)',[userId,'inventory.deleted','inventory',`${productId}:${warehouseId}`,JSON.stringify(stock.rows[0])]);
      return {deleted:true};
    });
  }
  async deleteLocation(id:string,userId:string) {
    try { return await this.db.transaction(async client=>{
      const warehouse=await client.query('SELECT * FROM warehouses WHERE id=$1 FOR UPDATE',[id]);
      if(!warehouse.rows[0]) throw new NotFoundException('Depo bulunamadı');
      const dependencies=await client.query("SELECT 1 FROM inventory WHERE warehouse_id=$1 AND (physical_quantity>0 OR reserved_quantity>0) UNION ALL SELECT 1 FROM stock_reservations WHERE warehouse_id=$1 AND status='ACTIVE' UNION ALL SELECT 1 FROM picking_sessions WHERE warehouse_id=$1 LIMIT 1",[id]);
      if(dependencies.rowCount) throw new ConflictException('Depoda stok, rezervasyon veya sipariş toplama kaydı var. Stokları önce silin; sipariş geçmişine bağlı depolar silinemez.');
      const lots=await client.query('SELECT 1 FROM inventory_lots WHERE warehouse_id=$1 AND available_quantity>0 LIMIT 1',[id]);
      if(lots.rowCount) throw new ConflictException('Depoda kullanılabilir lot stoğu var. Önce stokları silin.');
      const movements=await client.query('SELECT * FROM inventory_movements WHERE warehouse_id=$1',[id]);
      const reservations=await client.query('SELECT * FROM stock_reservations WHERE warehouse_id=$1',[id]);
      const lotRows=await client.query('SELECT * FROM inventory_lots WHERE warehouse_id=$1',[id]);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,$2,$3,$4,$5)',[userId,'warehouse.deleted','warehouse',id,JSON.stringify({warehouse:warehouse.rows[0],movements:movements.rows,reservations:reservations.rows,lots:lotRows.rows})]);
      await client.query('DELETE FROM inventory WHERE warehouse_id=$1',[id]);
      await client.query('DELETE FROM inventory_lots WHERE warehouse_id=$1',[id]);
      await client.query('DELETE FROM inventory_movements WHERE warehouse_id=$1',[id]);
      await client.query('DELETE FROM stock_reservations WHERE warehouse_id=$1',[id]);
      await client.query('DELETE FROM warehouses WHERE id=$1',[id]);
      return {deleted:true};
    }); } catch(error:unknown) {
      if((error as {code?:string}).code==='23503') throw new ConflictException('Depo başka kayıtlara bağlı; geçmiş kayıtları korumak için silme geri alındı.');
      throw error;
    }
  }
  async dashboard() {
    const result = await this.db.query<{ waiting: string; picking: string; packing: string; critical_stock: string; returns_pending: string }>(`
      WITH stages AS (
        SELECT count(*) FILTER (WHERE ((ps.id IS NULL OR ps.status='CANCELLED') AND o.status='PAID') OR ps.status='OPEN')::text AS waiting,
          count(*) FILTER (WHERE ps.status='IN_PROGRESS')::text AS picking,
          count(*) FILTER (WHERE ps.status='COMPLETED' AND pk.packed_at IS NULL)::text AS packing
        FROM orders o LEFT JOIN picking_sessions ps ON ps.order_id=o.id
        LEFT JOIN packing_sessions pk ON pk.picking_session_id=ps.id
        WHERE o.archived_at IS NULL AND o.status IN ('PAID','PROCESSING')
          AND (${reportOrderStatus})<>'REFUNDED' AND NOT ${hasOpenFulfillmentReturn}
      )
      SELECT stages.*,
        (SELECT count(*)::text FROM inventory i LEFT JOIN inventory_reorder_levels rl
         ON rl.product_id=i.product_id AND rl.warehouse_id=i.warehouse_id
         WHERE i.physical_quantity-i.reserved_quantity <= COALESCE(rl.minimum_quantity,5)) AS critical_stock,
        (SELECT count(*)::text FROM returns r JOIN orders o ON o.id=r.order_id
         WHERE o.archived_at IS NULL AND r.status NOT IN ('REFUNDED','REJECTED','CANCELLED')) AS returns_pending
      FROM stages`);
    return result.rows[0];
  }
  async listLocations() { return (await this.db.query<{id:string;code:string;name:string;is_active:boolean}>('SELECT id,code,name,is_active FROM warehouses ORDER BY is_active DESC,name')).rows; }
  async stockReport() {
    return (await this.db.query(`SELECT p.id,p.name,p.sku,p.status,
      COALESCE(SUM(i.physical_quantity),0)::text AS physical_quantity,
      COALESCE(SUM(i.reserved_quantity),0)::text AS reserved_quantity,
      COALESCE(SUM(i.physical_quantity-i.reserved_quantity),0)::text AS available_quantity,
      COALESCE(bool_or(i.physical_quantity-i.reserved_quantity<=COALESCE(rl.minimum_quantity,5)),true) AS is_critical
      FROM products p LEFT JOIN inventory i ON i.product_id=p.id
      LEFT JOIN inventory_reorder_levels rl ON rl.product_id=i.product_id AND rl.warehouse_id=i.warehouse_id
      GROUP BY p.id ORDER BY p.name,p.id`)).rows;
  }
  async listStock() { return (await this.db.query(`SELECT i.product_id,i.warehouse_id,p.name AS product_name,p.sku,w.name AS warehouse_name,i.physical_quantity,i.reserved_quantity,i.physical_quantity-i.reserved_quantity AS available_quantity FROM inventory i JOIN products p ON p.id=i.product_id JOIN warehouses w ON w.id=i.warehouse_id ORDER BY p.name,w.name`)).rows; }
  async receiptProducts() {
    return (await this.db.query("SELECT id,name,sku FROM products WHERE status='ACTIVE' ORDER BY name,id")).rows;
  }
  async listLots() { return (await this.db.query(`SELECT l.id,l.product_id,l.warehouse_id,l.lot_code,l.expiry_date,l.available_quantity,l.location_code,l.created_at,
      p.name AS product_name,p.sku,w.name AS warehouse_name,
      CASE WHEN l.expiry_date IS NULL THEN NULL ELSE (l.expiry_date-current_date)::int END AS days_remaining
    FROM inventory_lots l
    JOIN products p ON p.id=l.product_id
    JOIN warehouses w ON w.id=l.warehouse_id
    WHERE l.available_quantity>0
    ORDER BY l.expiry_date ASC NULLS LAST,p.name,w.name,l.created_at ASC
    LIMIT 500`)).rows; }
  async listInventoryMovements() { return (await this.db.query(`SELECT m.id,m.movement_type,m.quantity_delta,m.reference_type,m.reference_id,m.created_at,m.note,p.name AS product_name,p.sku,w.name AS warehouse_name,u.email AS created_by_email
    FROM inventory_movements m
    JOIN products p ON p.id=m.product_id
    JOIN warehouses w ON w.id=m.warehouse_id
    LEFT JOIN users u ON u.id=m.created_by
    ORDER BY m.created_at DESC,m.id DESC`)).rows; }
  async expiryAlerts() { return (await this.db.query(`SELECT l.id,l.lot_code,l.expiry_date,l.available_quantity,l.location_code,p.name AS product_name,p.sku,w.name AS warehouse_name,
      (l.expiry_date-current_date)::int AS days_remaining
    FROM inventory_lots l
    JOIN products p ON p.id=l.product_id
    JOIN warehouses w ON w.id=l.warehouse_id
    WHERE l.available_quantity>0 AND l.expiry_date IS NOT NULL AND l.expiry_date<=current_date+interval '60 days'
    ORDER BY l.expiry_date ASC,p.name LIMIT 100`)).rows; }
  async listInventoryCounts() { return (await this.db.query(`SELECT c.id,c.product_id,c.warehouse_id,p.name AS product_name,w.name AS warehouse_name,c.expected_quantity,c.actual_quantity,c.difference_quantity,c.reason,c.counted_at,u.email AS counted_by_email
    FROM inventory_counts c JOIN products p ON p.id=c.product_id JOIN warehouses w ON w.id=c.warehouse_id JOIN users u ON u.id=c.counted_by
    ORDER BY c.counted_at DESC LIMIT 50`)).rows; }
  async listInventoryTransfers() { return (await this.db.query(`SELECT t.id,t.product_id,t.quantity,t.note,t.transferred_at,p.name AS product_name,p.sku,source.name AS source_warehouse_name,destination.name AS destination_warehouse_name,u.email AS transferred_by_email
    FROM inventory_transfers t JOIN products p ON p.id=t.product_id JOIN warehouses source ON source.id=t.source_warehouse_id JOIN warehouses destination ON destination.id=t.destination_warehouse_id JOIN users u ON u.id=t.transferred_by
    ORDER BY t.transferred_at DESC LIMIT 50`)).rows; }
  async createInventoryTransfer(dto:CreateInventoryTransferDto,userId:string) {
    if(dto.sourceWarehouseId===dto.destinationWarehouseId) throw new ConflictException('Kaynak ve hedef depo aynı olamaz');
    return this.db.transaction(async client=>{
      const warehouses=await client.query<{id:string}>(`SELECT id FROM warehouses WHERE id=ANY($1::uuid[]) AND is_active=true ORDER BY id FOR UPDATE`,[[dto.sourceWarehouseId,dto.destinationWarehouseId]]);
      if(warehouses.rowCount!==2) throw new NotFoundException('Kaynak veya hedef aktif depo bulunamadı');
      const source=await client.query<{physical_quantity:number;reserved_quantity:number}>(`SELECT physical_quantity,reserved_quantity FROM inventory WHERE product_id=$1 AND warehouse_id=$2 FOR UPDATE`,[dto.productId,dto.sourceWarehouseId]);
      const available=(source.rows[0]?.physical_quantity??0)-(source.rows[0]?.reserved_quantity??0);
      if(available<dto.quantity) throw new ConflictException(`Transfer için kullanılabilir stok yetersiz. Kullanılabilir adet: ${Math.max(available,0)}`);
      const lots=await client.query<{id:string;lot_code:string;expiry_date:string|null;location_code:string|null;available_quantity:number}>(`SELECT id,lot_code,expiry_date,location_code,available_quantity FROM inventory_lots WHERE product_id=$1 AND warehouse_id=$2 AND available_quantity>0 ORDER BY expiry_date ASC NULLS LAST,created_at ASC FOR UPDATE`,[dto.productId,dto.sourceWarehouseId]);
      let remaining=dto.quantity; const allocations:Array<{lotCode:string;expiryDate:string|null;locationCode:string|null;quantity:number}>=[];
      for(const lot of lots.rows){if(remaining<=0) break;const quantity=Math.min(remaining,lot.available_quantity);await client.query('UPDATE inventory_lots SET available_quantity=available_quantity-$1 WHERE id=$2',[quantity,lot.id]);allocations.push({lotCode:lot.lot_code,expiryDate:lot.expiry_date,locationCode:lot.location_code,quantity});remaining-=quantity;}
      if(remaining>0) throw new ConflictException('Lot stokları transfer adedini karşılamıyor; transfer kaydedilmedi');
      const transfer=await client.query<{id:string}>(`INSERT INTO inventory_transfers(product_id,source_warehouse_id,destination_warehouse_id,quantity,note,transferred_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[dto.productId,dto.sourceWarehouseId,dto.destinationWarehouseId,dto.quantity,dto.note?.trim()||null,userId]);
      await client.query('UPDATE inventory SET physical_quantity=physical_quantity-$1,updated_at=now() WHERE product_id=$2 AND warehouse_id=$3',[dto.quantity,dto.productId,dto.sourceWarehouseId]);
      await client.query(`INSERT INTO inventory(product_id,warehouse_id,physical_quantity) VALUES($1,$2,$3) ON CONFLICT(product_id,warehouse_id) DO UPDATE SET physical_quantity=inventory.physical_quantity+EXCLUDED.physical_quantity,updated_at=now()`,[dto.productId,dto.destinationWarehouseId,dto.quantity]);
      for(const allocation of allocations) await client.query(`INSERT INTO inventory_lots(product_id,warehouse_id,lot_code,expiry_date,available_quantity,location_code) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(product_id,warehouse_id,lot_code) DO UPDATE SET available_quantity=inventory_lots.available_quantity+EXCLUDED.available_quantity,expiry_date=COALESCE(EXCLUDED.expiry_date,inventory_lots.expiry_date),location_code=COALESCE(EXCLUDED.location_code,inventory_lots.location_code)`,[dto.productId,dto.destinationWarehouseId,allocation.lotCode,allocation.expiryDate,allocation.quantity,allocation.locationCode]);
      await client.query(`INSERT INTO inventory_movements(product_id,warehouse_id,movement_type,quantity_delta,reference_type,reference_id,created_by) VALUES($1,$2,'TRANSFER_OUT',$3,'inventory_transfer',$4,$5),($1,$6,'TRANSFER_IN',$7,'inventory_transfer',$4,$5)`,[dto.productId,dto.sourceWarehouseId,-dto.quantity,transfer.rows[0].id,userId,dto.destinationWarehouseId,dto.quantity]);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[userId,'inventory.transferred','inventory_transfer',transfer.rows[0].id,JSON.stringify({...dto,allocations})]);
      return {id:transfer.rows[0].id,quantity:dto.quantity,allocations};
    });
  }
  async createInventoryCount(dto:CreateInventoryCountDto,userId:string) { return this.db.transaction(async client=>{
    const inventory=await client.query<{physical_quantity:number;reserved_quantity:number}>(`SELECT physical_quantity,reserved_quantity FROM inventory WHERE product_id=$1 AND warehouse_id=$2 FOR UPDATE`,[dto.productId,dto.warehouseId]);
    const row=inventory.rows[0];
    if(!row) throw new NotFoundException('Sayım yapılacak stok kaydı bulunamadı');
    if(dto.actualQuantity<row.reserved_quantity) throw new ConflictException(`Fiili adet, rezerve stoktan (${row.reserved_quantity}) düşük olamaz`);
    const difference=dto.actualQuantity-row.physical_quantity;
    if(difference<0){
      let remaining=Math.abs(difference);
      const lots=await client.query<{id:string;available_quantity:number}>(`SELECT id,available_quantity FROM inventory_lots WHERE product_id=$1 AND warehouse_id=$2 AND available_quantity>0 ORDER BY expiry_date DESC NULLS FIRST,created_at DESC FOR UPDATE`,[dto.productId,dto.warehouseId]);
      for(const lot of lots.rows){if(remaining<=0)break;const deducted=Math.min(remaining,lot.available_quantity);await client.query('UPDATE inventory_lots SET available_quantity=available_quantity-$1 WHERE id=$2',[deducted,lot.id]);remaining-=deducted;}
      if(remaining>0) throw new ConflictException('Lot stokları sayım farkını karşılamıyor; sayım kaydedilmedi');
    } else if(difference>0) {
      const lotCode=`COUNT-${new Date().toISOString().slice(0,10).replaceAll('-','')}-${String(Date.now()).slice(-6)}`;
      await client.query('INSERT INTO inventory_lots(product_id,warehouse_id,lot_code,available_quantity,location_code) VALUES($1,$2,$3,$4,$5)',[dto.productId,dto.warehouseId,lotCode,difference,'SAYIM']);
    }
    await client.query('UPDATE inventory SET physical_quantity=$1,updated_at=now() WHERE product_id=$2 AND warehouse_id=$3',[dto.actualQuantity,dto.productId,dto.warehouseId]);
    const count=await client.query<{id:string}>(`INSERT INTO inventory_counts(product_id,warehouse_id,expected_quantity,actual_quantity,difference_quantity,reason,counted_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[dto.productId,dto.warehouseId,row.physical_quantity,dto.actualQuantity,difference,dto.reason.trim(),userId]);
    await client.query(`INSERT INTO inventory_movements(product_id,warehouse_id,movement_type,quantity_delta,reference_type,reference_id,created_by) VALUES($1,$2,'ADJUSTMENT',$3,'inventory_count',$4,$5)`,[dto.productId,dto.warehouseId,difference,count.rows[0].id,userId]);
    await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[userId,'inventory.counted','inventory',`${dto.productId}:${dto.warehouseId}`,JSON.stringify({expectedQuantity:row.physical_quantity,actualQuantity:dto.actualQuantity,difference,reason:dto.reason.trim(),countId:count.rows[0].id})]);
    return {id:count.rows[0].id,expectedQuantity:row.physical_quantity,actualQuantity:dto.actualQuantity,difference};
  }); }
  async reorderSuggestions() { return (await this.db.query(`SELECT
      i.product_id,i.warehouse_id,p.name AS product_name,p.sku,w.name AS warehouse_name,
      i.physical_quantity,i.reserved_quantity,i.physical_quantity-i.reserved_quantity AS available_quantity,
      COALESCE(rl.minimum_quantity,5) AS minimum_quantity,
      COALESCE(rl.target_quantity,20) AS target_quantity,
      GREATEST(0,COALESCE(rl.target_quantity,20)-(i.physical_quantity-i.reserved_quantity)) AS suggested_quantity,
      latest_cost.amount::text AS latest_unit_cost,latest_cost.currency AS latest_cost_currency,latest_cost.supplier_id AS latest_supplier_id,s.name AS latest_supplier_name
    FROM inventory i
    JOIN products p ON p.id=i.product_id
    JOIN warehouses w ON w.id=i.warehouse_id
    LEFT JOIN inventory_reorder_levels rl ON rl.product_id=i.product_id AND rl.warehouse_id=i.warehouse_id
    LEFT JOIN LATERAL (SELECT pc.amount,pc.currency,pc.supplier_id FROM product_costs pc WHERE pc.product_id=i.product_id ORDER BY pc.starts_at DESC,pc.created_at DESC LIMIT 1) latest_cost ON true
    LEFT JOIN suppliers s ON s.id=latest_cost.supplier_id
    WHERE i.physical_quantity-i.reserved_quantity <= COALESCE(rl.minimum_quantity,5)
    ORDER BY available_quantity ASC,p.name,w.name`)).rows; }
  async updateReorderLevel(warehouseId:string,productId:string,dto:UpdateReorderLevelDto,userId:string) {
    if(dto.targetQuantity<dto.minimumQuantity) throw new ConflictException('Hedef stok, minimum stok seviyesinden düşük olamaz');
    return this.db.transaction(async client=>{
      const stock=await client.query('SELECT 1 FROM inventory WHERE warehouse_id=$1 AND product_id=$2 FOR UPDATE',[warehouseId,productId]);
      if(!stock.rowCount) throw new NotFoundException('Bu ürün için depo stoku bulunamadı');
      const level=await client.query<{product_id:string;warehouse_id:string;minimum_quantity:number;target_quantity:number}>(`INSERT INTO inventory_reorder_levels(product_id,warehouse_id,minimum_quantity,target_quantity,updated_by)
        VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(product_id,warehouse_id) DO UPDATE SET minimum_quantity=EXCLUDED.minimum_quantity,target_quantity=EXCLUDED.target_quantity,updated_by=EXCLUDED.updated_by,updated_at=now()
        RETURNING product_id,warehouse_id,minimum_quantity,target_quantity`,[productId,warehouseId,dto.minimumQuantity,dto.targetQuantity,userId]);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[userId,'inventory.reorder_level.updated','inventory',`${productId}:${warehouseId}`,JSON.stringify(dto)]);
      return level.rows[0];
    });
  }
  async createLocation(dto:CreateWarehouseDto,userId:string) {
    try {
      const row=await this.db.query<{id:string;code:string;name:string;is_active:boolean}>('INSERT INTO warehouses(code,name,is_active) VALUES ($1,$2,$3) RETURNING id,code,name,is_active',[dto.code.trim().toUpperCase(),dto.name.trim(),dto.isActive ?? true]);
      await this.db.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,$2,$3,$4,$5)',[userId,'warehouse.created','warehouse',row.rows[0].id,JSON.stringify({code:row.rows[0].code})]);
      return row.rows[0];
    } catch (error:unknown) { if ((error as {code?:string}).code==='23505') throw new ConflictException('Bu depo kodu zaten kullanılıyor'); throw error; }
  }
  private async resolveReceiptWarehouse(client: PoolClient, warehouseId?: string) {
    if (warehouseId) {
      const selected = await client.query<{ id: string }>('SELECT id FROM warehouses WHERE id=$1 AND is_active=true', [warehouseId]);
      if (!selected.rowCount) throw new NotFoundException('Aktif depo bulunamadı');
      return selected.rows[0].id;
    }
    const current = await client.query<{ id: string; is_active: boolean }>("SELECT id,is_active FROM warehouses WHERE code='GENEL_STOK' FOR UPDATE");
    if (current.rowCount) {
      if (!current.rows[0].is_active) await client.query('UPDATE warehouses SET is_active=true WHERE id=$1', [current.rows[0].id]);
      return current.rows[0].id;
    }
    const created = await client.query<{ id: string }>("INSERT INTO warehouses(code,name,is_active) VALUES ('GENEL_STOK','Genel Stok',true) RETURNING id");
    return created.rows[0].id;
  }
  async receiveStock(dto:ReceiveStockDto,userId:string) { return this.db.transaction(async client=>{
    const exists=await client.query("SELECT 1 FROM products WHERE id=$1 AND status='ACTIVE'",[dto.productId]); if(!exists.rowCount) throw new NotFoundException('Aktif ürün bulunamadı');
    const warehouseId=await this.resolveReceiptWarehouse(client,dto.warehouseId);
    const lotCode=dto.lotCode?.trim() || `GENEL-${new Date().toISOString().slice(0,10).replaceAll('-','')}-${String(Date.now()).slice(-6)}`;
    const inventory=await client.query<{physical_quantity:number}>('INSERT INTO inventory(product_id,warehouse_id,physical_quantity) VALUES ($1,$2,$3) ON CONFLICT(product_id,warehouse_id) DO UPDATE SET physical_quantity=inventory.physical_quantity+EXCLUDED.physical_quantity,updated_at=now() RETURNING physical_quantity',[dto.productId,warehouseId,dto.quantity]);
    await client.query('INSERT INTO inventory_lots(product_id,warehouse_id,lot_code,expiry_date,available_quantity,location_code) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(product_id,warehouse_id,lot_code) DO UPDATE SET available_quantity=inventory_lots.available_quantity+EXCLUDED.available_quantity,expiry_date=COALESCE(EXCLUDED.expiry_date,inventory_lots.expiry_date),location_code=COALESCE(EXCLUDED.location_code,inventory_lots.location_code)',[dto.productId,warehouseId,lotCode,dto.expiryDate ?? null,dto.quantity,dto.locationCode?.trim() || null]);
    await client.query(`INSERT INTO inventory_movements(product_id,warehouse_id,movement_type,quantity_delta,reference_type,created_by,created_at,note)
      VALUES ($1,$2,'RECEIPT',$3,$4,$5,CASE WHEN $6::text IS NULL THEN now()
        WHEN $6 ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN $6::date::timestamp AT TIME ZONE 'Europe/Istanbul'
        ELSE $6::timestamptz END,$7)`,[dto.productId,warehouseId,dto.quantity,'stock_receipt',userId,dto.receivedAt ?? null,dto.note?.trim()||null]);
    await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,$2,$3,$4,$5)',[userId,'inventory.received','inventory',`${dto.productId}:${warehouseId}`,JSON.stringify({quantity:dto.quantity,lotCode,receivedAt:dto.receivedAt ?? null,expiryDate:dto.expiryDate ?? null,locationCode:dto.locationCode ?? null,note:dto.note ?? null})]);
    return {...inventory.rows[0],warehouseId};
  }); }
  async listPicks() { return (await this.db.query(`SELECT ps.id, ps.status, ps.created_at, o.order_number, w.name AS warehouse_name, u.email AS assigned_email, pk.package_barcode,pk.packed_at, COALESCE(SUM(pi.expected_quantity),0) AS expected_items, COALESCE(SUM(pi.picked_quantity),0) AS picked_items FROM picking_sessions ps JOIN orders o ON o.id=ps.order_id JOIN warehouses w ON w.id=ps.warehouse_id LEFT JOIN users u ON u.id=ps.assigned_to LEFT JOIN packing_sessions pk ON pk.picking_session_id=ps.id LEFT JOIN picking_items pi ON pi.picking_session_id=ps.id WHERE o.archived_at IS NULL GROUP BY ps.id,o.order_number,w.name,u.email,pk.package_barcode,pk.packed_at ORDER BY ps.created_at DESC LIMIT 50`)).rows; }
  async listPickQueue() { return (await this.db.query(`SELECT o.id,o.order_number,w.name AS warehouse_name,items.item_count
    FROM orders o
    JOIN LATERAL (
      SELECT DISTINCT sr.warehouse_id FROM stock_reservations sr
      WHERE sr.reference_type='checkout' AND sr.reference_id=o.checkout_id AND sr.status='ACTIVE'
    ) reservation ON true
    JOIN warehouses w ON w.id=reservation.warehouse_id
    CROSS JOIN LATERAL (SELECT COALESCE(SUM(${netItemQuantity}),0) AS item_count FROM order_items oi WHERE oi.order_id=o.id) items
    WHERE o.archived_at IS NULL AND o.status='PAID' AND (${reportOrderStatus})<>'REFUNDED'
      AND NOT ${hasOpenFulfillmentReturn} AND items.item_count>0
      AND NOT EXISTS(SELECT 1 FROM picking_sessions ps WHERE ps.order_id=o.id AND ps.status IN ('OPEN','IN_PROGRESS','COMPLETED'))
    ORDER BY o.created_at ASC,o.id,w.id LIMIT 100`)).rows; }
  async getPick(id:string) {
    const pick = await this.db.query<{id:string;status:string;order_number:string;warehouse_name:string;package_barcode:string|null;packed_at:string|null}>(`SELECT ps.id,ps.status,o.order_number,w.name AS warehouse_name,pk.package_barcode,pk.packed_at FROM picking_sessions ps JOIN orders o ON o.id=ps.order_id JOIN warehouses w ON w.id=ps.warehouse_id LEFT JOIN packing_sessions pk ON pk.picking_session_id=ps.id WHERE ps.id=$1 AND o.archived_at IS NULL`,[id]);
    if (!pick.rows[0]) throw new NotFoundException('Toplama listesi bulunamadı');
    const items = await this.db.query<{id:string;product_name:string;sku:string;barcode:string|null;expected_quantity:number;picked_quantity:number;lot_code:string|null;expiry_date:string|null;location_code:string|null}>(`SELECT pi.id,oi.product_name,oi.sku,p.barcode,pi.expected_quantity,pi.picked_quantity,l.lot_code,l.expiry_date,l.location_code FROM picking_items pi JOIN order_items oi ON oi.id=pi.order_item_id LEFT JOIN products p ON p.id=oi.product_id LEFT JOIN LATERAL (SELECT lot_code,expiry_date,location_code FROM inventory_lots WHERE product_id=oi.product_id AND warehouse_id=(SELECT warehouse_id FROM picking_sessions WHERE id=pi.picking_session_id) AND available_quantity>0 ORDER BY expiry_date ASC NULLS LAST LIMIT 1) l ON true WHERE pi.picking_session_id=$1 ORDER BY oi.product_name`,[id]);
    return { ...pick.rows[0], items: items.rows };
  }
  async criticalStock() { return (await this.db.query(`SELECT p.id, p.name, w.name AS warehouse_name, i.physical_quantity, i.reserved_quantity, i.physical_quantity-i.reserved_quantity AS available_quantity
    FROM inventory i JOIN products p ON p.id=i.product_id JOIN warehouses w ON w.id=i.warehouse_id
    LEFT JOIN inventory_reorder_levels rl ON rl.product_id=i.product_id AND rl.warehouse_id=i.warehouse_id
    WHERE i.physical_quantity-i.reserved_quantity <= COALESCE(rl.minimum_quantity,5)
    ORDER BY available_quantity ASC,p.name,w.id LIMIT 100`)).rows; }
  async createPick(orderId: string, warehouseId: string, userId: string) {
    return this.db.transaction(async client => {
      const { rows: [order] } = await client.query<{ checkout_id: string } & FulfillmentState>(`
        SELECT o.checkout_id,${reportOrderStatus} AS sales_status,${hasOpenFulfillmentReturn} AS fulfillment_hold
        FROM orders o WHERE o.id=$1 AND o.archived_at IS NULL AND o.status='PAID' FOR UPDATE OF o`, [orderId]);
      if (!order) throw new NotFoundException('Hazırlanacak onaylı sipariş bulunamadı');
      assertPickingAvailable(order);
      const { rows: [previous] } = await client.query<PickingSession>('SELECT id,status,warehouse_id FROM picking_sessions WHERE order_id=$1 FOR UPDATE', [orderId]);
      if (previous && previous.status !== 'CANCELLED') return { id: previous.id, replayed: true };
      const reservation = await client.query(`SELECT 1 FROM stock_reservations
        WHERE reference_type='checkout' AND reference_id=$1 AND warehouse_id=$2 AND status='ACTIVE' LIMIT 1`, [order.checkout_id, warehouseId]);
      if (!reservation.rowCount) throw new ConflictException('Siparişin aktif stok rezervasyonu seçilen depoda bulunmuyor');
      const { rows: items } = await client.query<{ id: string; quantity: number }>(`
        SELECT oi.id,${netItemQuantity} AS quantity FROM order_items oi WHERE oi.order_id=$1 AND ${netItemQuantity}>0`, [orderId]);
      if (!items.length) throw new ConflictException('Hazırlanacak ürün kalmadı.');
      const pickId = await this.openPickingSession(client, orderId, warehouseId, userId, previous?.id);
      for (const item of items) {
        await client.query('INSERT INTO picking_items (picking_session_id,order_item_id,expected_quantity) VALUES ($1,$2,$3)', [pickId,item.id,item.quantity]);
      }
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',
        [userId,'warehouse.pick.started','picking_session',pickId,JSON.stringify({orderId,warehouseId,source:'manual'})]);
      return { id: pickId, replayed: false };
    });
  }
  async prepareOrder(orderId: string, userId: string) {
    return this.db.transaction(async client => {
      const order = (await client.query<{checkout_id:string;status:string}>(`
        SELECT o.checkout_id,o.status FROM orders o WHERE o.id=$1 AND o.archived_at IS NULL FOR UPDATE OF o
      `, [orderId])).rows[0];
      if (!order) throw new NotFoundException('Sipariş Bulunamadı');
      const current = (await client.query<FulfillmentState & {preparation_allowed:boolean}>(`
        SELECT ${reportOrderStatus} AS sales_status,${hasOpenFulfillmentReturn} AS fulfillment_hold,
          EXISTS(SELECT 1 FROM payments p WHERE p.checkout_id=o.checkout_id AND (p.status='SUCCEEDED'
            OR (p.status='PENDING' AND p.provider IN ('cash_on_delivery_cash','cash_on_delivery_card')))) AS preparation_allowed
        FROM orders o WHERE o.id=$1
      `, [orderId])).rows[0];
      if (!current) throw new NotFoundException('Sipariş Bulunamadı');
      if(current.sales_status==='REFUNDED')throw new ConflictException('Tamamen iade edilmiş sipariş hazırlanamaz.');
      if(current.fulfillment_hold)throw new ConflictException('Onaylı iade süreci tamamlanmadan sipariş hazırlanamaz.');
      if (!['PAID', 'PROCESSING'].includes(order.status)) throw new ConflictException('Yalnızca Ödemesi Onaylanan Sipariş Hazırlanabilir');
      const previous = (await client.query<PickingSession>('SELECT id,status,warehouse_id FROM picking_sessions WHERE order_id=$1 FOR UPDATE', [orderId])).rows[0];
      const existing = previous?.status === 'CANCELLED' ? undefined : previous;
      if (existing?.status === 'COMPLETED') return { id: existing.id, status: 'COMPLETED', replayed: true };
      if ((order.status !== 'PAID' && !current.preparation_allowed) || (existing && !['OPEN', 'IN_PROGRESS'].includes(existing.status))) throw new ConflictException('Sipariş Hazırlama Aşamasında Değil');
      const reservations = await client.query<ProductQuantity & {warehouse_id:string}>(`
        SELECT sr.warehouse_id,sr.product_id,sr.quantity,p.sku FROM stock_reservations sr JOIN products p ON p.id=sr.product_id
        WHERE sr.reference_type='checkout' AND sr.reference_id=$1 AND sr.status='ACTIVE'
        ORDER BY sr.product_id,sr.warehouse_id,sr.id FOR UPDATE OF sr`,[order.checkout_id]);
      const warehouses = [...new Set(reservations.rows.map(row => row.warehouse_id))];
      const items = await client.query<ProductQuantity & {id:string}>(`SELECT oi.id,oi.product_id,oi.sku,${netItemQuantity} AS quantity
        FROM order_items oi WHERE oi.order_id=$1 AND ${netItemQuantity}>0 ORDER BY oi.id`,[orderId]);
      if (!items.rows.length) throw new ConflictException('Hazırlanacak ürün kalmadı.');
      if (warehouses.length > 1) throw new ConflictException('Aktif stok rezervasyonları birden fazla depoya dağılmış. Hazırlık tamamlanamadı.');
      if (existing && warehouses.length && existing.warehouse_id !== warehouses[0]) {
        throw new ConflictException('Stok rezervasyonu hazırlık kaydındaki depodan farklı bir depoda. Hazırlık tamamlanamadı.');
      }
      const mismatch = describeReservationMismatch(items.rows,reservations.rows);
      if (mismatch) throw new ConflictException(`Stok rezervasyonu siparişle eşleşmiyor. ${mismatch}.`);
      const pickId = existing?.id ?? await this.openPickingSession(client, orderId, warehouses[0], userId, previous?.id);
      if (!existing) {
        for (const item of items.rows) await client.query('INSERT INTO picking_items(picking_session_id,order_item_id,expected_quantity,picked_quantity) VALUES($1,$2,$3,$3)', [pickId, item.id, Number(item.quantity)]);
      } else {
        await client.query('UPDATE picking_items SET picked_quantity=expected_quantity WHERE picking_session_id=$1', [pickId]);
      }
      await client.query("UPDATE picking_sessions SET status='COMPLETED',completed_at=now() WHERE id=$1", [pickId]);
      await client.query('INSERT INTO packing_sessions(picking_session_id,packed_by) SELECT $1,$2 WHERE NOT EXISTS(SELECT 1 FROM packing_sessions WHERE picking_session_id=$1)', [pickId, userId]);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)', [userId, 'warehouse.order.prepared', 'order', orderId, JSON.stringify({ pickId, source: 'prepare_button' })]);
      return { id: pickId, status: 'COMPLETED', replayed: false };
    });
  }
  async startQueuedPick(orderId:string,userId:string) { return this.db.transaction(async client=>{
    const order=await client.query<{id:string;checkout_id:string}&FulfillmentState>(`SELECT o.id,o.checkout_id,${reportOrderStatus} AS sales_status,${hasOpenFulfillmentReturn} AS fulfillment_hold FROM orders o WHERE o.id=$1 AND o.archived_at IS NULL AND o.status='PAID' FOR UPDATE OF o`,[orderId]);
    if(!order.rowCount) throw new NotFoundException('Hazırlanacak onaylı sipariş bulunamadı');
    assertPickingAvailable(order.rows[0]);
    const { rows: [previous] } = await client.query<PickingSession>('SELECT id,status,warehouse_id FROM picking_sessions WHERE order_id=$1 FOR UPDATE',[orderId]);
    if(previous && previous.status!=='CANCELLED') return {id:previous.id,replayed:true};
    const reservations=await client.query<{warehouse_id:string}>('SELECT warehouse_id FROM stock_reservations WHERE reference_type=\'checkout\' AND reference_id=$1 AND status=\'ACTIVE\' FOR UPDATE',[order.rows[0].checkout_id]);
    const warehouseIds=[...new Set(reservations.rows.map((reservation)=>reservation.warehouse_id))];
    if(warehouseIds.length!==1) throw new ConflictException('Sipariş için tek bir depo rezervasyonu gerekli');
    const items=await client.query<{id:string;quantity:number}>(`SELECT oi.id,${netItemQuantity} AS quantity FROM order_items oi WHERE oi.order_id=$1 AND ${netItemQuantity}>0`,[orderId]);
    if(!items.rows.length) throw new ConflictException('Hazırlanacak ürün kalmadı.');
    const pickId = await this.openPickingSession(client, orderId, warehouseIds[0], userId, previous?.id);
    for(const item of items.rows) await client.query('INSERT INTO picking_items(picking_session_id,order_item_id,expected_quantity) VALUES($1,$2,$3)',[pickId,item.id,item.quantity]);
    await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,$2,$3,$4)',[userId,'warehouse.pick.started','order',orderId]);
    return {id:pickId,replayed:false};
  }); }
  async updatePickedQuantity(pickId:string,itemId:string,pickedQuantity:number,userId:string) { return this.db.transaction(async client=>{
    const item=await client.query<{id:string;expected_quantity:number;status:string}&FulfillmentState>(`SELECT pi.id,pi.expected_quantity,ps.status,${reportOrderStatus} AS sales_status,${hasOpenFulfillmentReturn} AS fulfillment_hold FROM picking_items pi JOIN picking_sessions ps ON ps.id=pi.picking_session_id JOIN orders o ON o.id=ps.order_id WHERE pi.id=$1 AND pi.picking_session_id=$2 AND o.archived_at IS NULL AND o.status IN ('PAID','PROCESSING') FOR UPDATE OF o,ps,pi`,[itemId,pickId]);
    const row=item.rows[0];
    if(!row) throw new NotFoundException('Toplama kalemi bulunamadı');
    assertPickingAvailable(row);
    if(!['OPEN','IN_PROGRESS'].includes(row.status)) throw new ConflictException('Bu toplama listesi artık düzenlenemez');
    if(pickedQuantity>row.expected_quantity) throw new ConflictException('Toplanan adet, sipariş adedini geçemez');
    await client.query('UPDATE picking_items SET picked_quantity=$1 WHERE id=$2',[pickedQuantity,itemId]);
    await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,$2,$3,$4,$5)',[userId,'warehouse.pick_item.updated','picking_item',itemId,JSON.stringify({pickId,pickedQuantity})]);
    return {id:itemId,pickId,pickedQuantity,expectedQuantity:row.expected_quantity};
  }); }
  async scanPickBarcode(pickId:string,barcode:string,userId:string) { return this.db.transaction(async client=>{
    const normalizedBarcode=barcode.trim();
    const item=await client.query<{id:string;expected_quantity:number;picked_quantity:number;status:string;product_name:string}&FulfillmentState>(`SELECT pi.id,pi.expected_quantity,pi.picked_quantity,ps.status,oi.product_name,${reportOrderStatus} AS sales_status,${hasOpenFulfillmentReturn} AS fulfillment_hold
      FROM picking_sessions ps
      JOIN picking_items pi ON pi.picking_session_id=ps.id
      JOIN order_items oi ON oi.id=pi.order_item_id
      JOIN products p ON p.id=oi.product_id
      JOIN orders o ON o.id=ps.order_id
      WHERE ps.id=$1 AND p.barcode=$2 AND o.archived_at IS NULL AND o.status IN ('PAID','PROCESSING') ORDER BY pi.id FOR UPDATE OF o,ps,pi`,[pickId,normalizedBarcode]);
    if(!item.rows.length) throw new NotFoundException('Bu barkod toplama listesindeki bir ürüne ait değil');
    const row=item.rows.find(line=>line.picked_quantity<line.expected_quantity)??item.rows[0];
    assertPickingAvailable(row);
    if(!['OPEN','IN_PROGRESS'].includes(row.status)) throw new ConflictException('Bu toplama listesi artık taranamaz');
    if(row.picked_quantity>=row.expected_quantity) throw new ConflictException('Bu ürünün sipariş adedi zaten tamamlandı');
    const pickedQuantity=row.picked_quantity+1;
    await client.query('UPDATE picking_items SET picked_quantity=$1 WHERE id=$2',[pickedQuantity,row.id]);
    await client.query('INSERT INTO picking_scans(picking_session_id,picking_item_id,barcode,scanned_by) VALUES ($1,$2,$3,$4)',[pickId,row.id,normalizedBarcode,userId]);
    await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,$2,$3,$4,$5)',[userId,'warehouse.pick_item.scanned','picking_item',row.id,JSON.stringify({pickId,barcode:normalizedBarcode,pickedQuantity})]);
    return {id:row.id,pickId,productName:row.product_name,pickedQuantity,expectedQuantity:row.expected_quantity};
  }); }
  async completePick(id:string,userId:string) { return this.db.transaction(async client=>{ const pick=await client.query<{id:string}&FulfillmentState>(`SELECT ps.id,${reportOrderStatus} AS sales_status,${hasOpenFulfillmentReturn} AS fulfillment_hold FROM picking_sessions ps JOIN orders o ON o.id=ps.order_id WHERE ps.id=$1 AND o.archived_at IS NULL AND o.status IN ('PAID','PROCESSING') AND ps.status IN ('OPEN','IN_PROGRESS') FOR UPDATE OF o,ps`,[id]); if(!pick.rowCount) throw new NotFoundException('Aktif toplama listesi bulunamadı'); assertPickingAvailable(pick.rows[0]); const missing=await client.query('SELECT 1 FROM picking_items WHERE picking_session_id=$1 AND picked_quantity<expected_quantity LIMIT 1',[id]); if(missing.rowCount) throw new ConflictException('Tüm ürünler toplanmadan liste tamamlanamaz'); await client.query('UPDATE picking_sessions SET status=\'COMPLETED\',completed_at=now() WHERE id=$1',[id]); await client.query('INSERT INTO packing_sessions(picking_session_id,packed_by) VALUES ($1,$2) ON CONFLICT (picking_session_id) DO NOTHING',[id,userId]); await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,$2,$3,$4)',[userId,'warehouse.pick.completed','picking_session',id]); return {id,status:'COMPLETED'}; }); }
  async completePacking(pickId: string, userId: string) {
    return this.db.transaction(async client => {
      const packing = (await client.query<{ id: string; order_id: string; checkout_id: string; warehouse_id: string; package_barcode: string | null; packed_at: string | null }>(
        `SELECT pk.id,ps.order_id,o.checkout_id,ps.warehouse_id,pk.package_barcode,pk.packed_at
         FROM packing_sessions pk JOIN picking_sessions ps ON ps.id=pk.picking_session_id JOIN orders o ON o.id=ps.order_id
         WHERE pk.picking_session_id=$1 AND o.archived_at IS NULL AND ps.status='COMPLETED'
           AND (o.status IN ('PAID','PROCESSING') OR (o.status IN ('SHIPPED','DELIVERED') AND pk.packed_at IS NOT NULL))
         FOR UPDATE OF o,ps,pk`, [pickId],
      )).rows[0];
      if (!packing) throw new NotFoundException('Açık paketleme kaydı bulunamadı');
      // A return can commit while the locking SELECT is waiting on the order.
      const current = (await client.query<FulfillmentState>(`
        SELECT ${reportOrderStatus} AS sales_status,${hasOpenFulfillmentReturn} AS fulfillment_hold FROM orders o WHERE o.id=$1
      `, [packing.order_id])).rows[0];
      if (!current) throw new NotFoundException('Paketlenecek sipariş bulunamadı');
      if(current.sales_status==='REFUNDED')throw new ConflictException('Tamamen iade edilmiş sipariş paketlenemez.');
      if(current.fulfillment_hold)throw new ConflictException('Onaylı iade süreci tamamlanmadan sipariş paketlenemez.');
      if (packing.packed_at && packing.package_barcode) {
        return { pickId, status: 'READY_FOR_SHIPMENT', packageBarcode: packing.package_barcode };
      }
      if (packing.packed_at) throw new ConflictException('Tamamlanan paketin barkodu bulunamadı');

      const reservations = (await client.query<ProductQuantity & { id: string; warehouse_id: string; quantity: number }>(
        `SELECT sr.id,sr.product_id,sr.warehouse_id,sr.quantity,p.sku FROM stock_reservations sr JOIN products p ON p.id=sr.product_id
         WHERE sr.reference_type='checkout' AND sr.reference_id=$1 AND sr.status='ACTIVE'
         ORDER BY sr.product_id,sr.warehouse_id,sr.id FOR UPDATE OF sr`,[packing.checkout_id],
      )).rows;
      if (!reservations.length) throw new ConflictException('Paketleme için aktif stok rezervasyonu bulunamadı');
      const items = (await client.query<ProductQuantity>(`SELECT oi.product_id,oi.sku,${netItemQuantity} AS quantity
        FROM order_items oi WHERE oi.order_id=$1 AND ${netItemQuantity}>0`,[packing.order_id])).rows;
      if (!items.length) throw new ConflictException('Paketlenecek ürün kalmadı.');
      if (reservations.some(reservation=>reservation.warehouse_id!==packing.warehouse_id)) {
        throw new ConflictException('Stok rezervasyonu paketleme kaydındaki depodan farklı bir depoda.');
      }
      const mismatch = describeReservationMismatch(items,reservations);
      if (mismatch) throw new ConflictException(`Paketleme için stok rezervasyonu sipariş ürünleriyle eşleşmiyor. ${mismatch}.`);

      for (const reservation of reservations) {
        const stock = await client.query(
          `UPDATE inventory SET physical_quantity=physical_quantity-$1,reserved_quantity=reserved_quantity-$1,updated_at=now()
           WHERE product_id=$2 AND warehouse_id=$3 AND physical_quantity >= $1 AND reserved_quantity >= $1 RETURNING product_id`,
          [reservation.quantity, reservation.product_id, reservation.warehouse_id],
        );
        if (!stock.rowCount) throw new ConflictException('Paketleme için rezerve stok bulunamadı');

        let remaining = reservation.quantity;
        const lots = await client.query<{ id: string; available_quantity: number }>(
          `SELECT id,available_quantity FROM inventory_lots
           WHERE product_id=$1 AND warehouse_id=$2 AND available_quantity>0
           ORDER BY expiry_date ASC NULLS LAST,created_at ASC,id FOR UPDATE`, [reservation.product_id, reservation.warehouse_id],
        );
        for (const lot of lots.rows) {
          if (remaining === 0) break;
          const consumed = Math.min(remaining, lot.available_quantity);
          await client.query('UPDATE inventory_lots SET available_quantity=available_quantity-$1 WHERE id=$2', [consumed, lot.id]);
          remaining -= consumed;
        }
        if (remaining > 0) throw new ConflictException('Paketleme için lot kayıtlarında yeterli kullanılabilir stok yok');

        await client.query("UPDATE stock_reservations SET status='CONSUMED' WHERE id=$1", [reservation.id]);
        await client.query(
          `INSERT INTO inventory_movements(product_id,warehouse_id,movement_type,quantity_delta,reference_type,reference_id,created_by)
           VALUES ($1,$2,'FULFILLMENT',$3,'order',$4,$5)`,
          [reservation.product_id, reservation.warehouse_id, -reservation.quantity, packing.order_id, userId],
        );
      }

      const { package_barcode: packageBarcode } = (await client.query<{ package_barcode: string }>(
        `WITH barcode AS (SELECT 'TRX-PKG-' || nextval('packing_barcode_number')::text AS value)
         UPDATE packing_sessions SET packed_by=$1,packed_at=now(),package_barcode=barcode.value,verification_code=barcode.value
         FROM barcode WHERE id=$2 RETURNING package_barcode`, [userId, packing.id],
      )).rows[0];
      await client.query("UPDATE orders SET status='PROCESSING' WHERE id=$1 AND status='PAID'", [packing.order_id]);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',
        [userId, 'warehouse.package.completed', 'packing_session', packing.id, JSON.stringify({ pickId, orderId: packing.order_id, packageBarcode })]);
      return { pickId, status: 'READY_FOR_SHIPMENT', packageBarcode };
    });
  }
}
