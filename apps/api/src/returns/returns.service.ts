import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { RequestReturnDto } from './dto/request-return.dto';
import { InspectReturnDto, RefundReturnDto } from './dto/return-operation.dto';
import { CommissionsService } from '../commissions/commissions.service';
import { cents } from '../orders/order-pricing';

const cashRefundBalance = `
  SELECT
    COALESCE((SELECT SUM(t.amount) FROM finance_transactions t JOIN finance_accounts a ON a.id=t.account_id
      WHERE t.order_id=o.id AND t.kind='COLLECTION' AND t.payment_status='PAID' AND t.approved_at IS NOT NULL AND a.currency=o.currency),0) AS collected,
    COALESCE((SELECT SUM(t.amount) FROM finance_transactions t JOIN finance_accounts a ON a.id=t.account_id
      WHERE t.order_id=o.id AND t.kind='REFUND' AND t.payment_status='REFUNDED' AND a.currency=o.currency),0) AS refunded
`;

const walletRefundBalance = `
  SELECT
    COALESCE((SELECT s.amount FROM dealer_commission_spends s WHERE s.order_id=o.id),0) AS spent,
    COALESCE((SELECT SUM(f.amount) FROM dealer_prim_refunds f WHERE f.order_id=o.id),0) AS refunded
`;

const stockWasDeducted = `(
  o.status IN ('SHIPPED','DELIVERED')
  OR EXISTS (
    SELECT 1 FROM shipments s WHERE s.order_id=o.id AND s.provider='aras' AND s.tracking_direction_code='3'
  )
  OR (
    EXISTS (SELECT 1 FROM packing_sessions pk JOIN picking_sessions ps ON ps.id=pk.picking_session_id WHERE ps.order_id=o.id AND pk.packed_at IS NOT NULL)
    AND EXISTS (SELECT 1 FROM stock_reservations sr WHERE sr.reference_type='checkout' AND sr.reference_id=o.checkout_id AND sr.status='CONSUMED')
  )
)`;

const pageSize = 100;
const openReturn = "r.status NOT IN ('REFUNDED','REJECTED','CANCELLED')";
const overdueReturn = `(${openReturn} AND r.requested_at <= now() - interval '24 hours')`;
const returnStatuses = ['REQUESTED','APPROVED','RECEIVED','INSPECTED','REFUNDED','REJECTED','CANCELLED','ATTENTION'];
type ReturnFilters = { query?: string; status?: string; before?: string };
const returnFilters = `WHERE o.archived_at IS NULL
    AND ($1::text IS NULL OR r.status::text=$1 OR ($1='ATTENTION' AND ${overdueReturn}))
    AND ($2::text IS NULL OR strpos(lower(translate(concat_ws(' ',o.order_number,r.reason,
      CASE r.status WHEN 'REQUESTED' THEN 'Talep alındı' WHEN 'APPROVED' THEN 'Onaylandı'
        WHEN 'RECEIVED' THEN 'Depoya ulaştı' WHEN 'INSPECTED' THEN 'İncelendi'
        WHEN 'REFUNDED' THEN 'İade ödendi' WHEN 'REJECTED' THEN 'Reddedildi'
        WHEN 'CANCELLED' THEN 'İptal' END),'IİĞÜŞÖÇ','ıiğüşöç')),$2)>0)`;

@Injectable()
export class ReturnsService {
  constructor(private readonly db: DatabaseService, private readonly commissions: CommissionsService) {}

  async refundAccounts() {
    return (await this.db.query('SELECT id,name,currency FROM finance_accounts WHERE is_active ORDER BY name,id')).rows;
  }

  async inspectionWarehouses() {
    return (await this.db.query('SELECT id,name,code FROM warehouses WHERE is_active ORDER BY name,id')).rows;
  }

  async request(dto: RequestReturnDto) {
    if (!dto.items.length || new Set(dto.items.map(item=>item.orderItemId.toLowerCase())).size!==dto.items.length || !dto.reason.trim()) {
      throw new ConflictException('İade nedeni ve en az bir farklı ürün satırı gerekli');
    }
    return this.db.transaction(async client => {
      const order = await client.query<{id:string;checkout_id:string;status:string;has_shipment:boolean;has_packed_order:boolean;payment_status:string|null;has_approved_collection:boolean}>(`SELECT o.id,o.checkout_id,o.status::text AS status,
        EXISTS(SELECT 1 FROM shipments s WHERE s.order_id=o.id) AS has_shipment,
        EXISTS(SELECT 1 FROM packing_sessions pk JOIN picking_sessions ps ON ps.id=pk.picking_session_id WHERE ps.order_id=o.id AND pk.packed_at IS NOT NULL) AS has_packed_order,
        (SELECT p.status::text FROM payments p WHERE p.checkout_id=o.checkout_id ORDER BY p.created_at,p.id LIMIT 1) AS payment_status,
        EXISTS(SELECT 1 FROM finance_transactions t JOIN finance_accounts a ON a.id=t.account_id WHERE t.order_id=o.id AND t.kind='COLLECTION' AND t.payment_status='PAID' AND t.approved_at IS NOT NULL AND t.amount>0 AND a.currency=o.currency) AS has_approved_collection
        FROM orders o JOIN checkout_sessions cs ON cs.id=o.checkout_id
        WHERE o.id=$1 AND o.archived_at IS NULL AND lower(cs.contact_email)=lower($2)
          AND NOT EXISTS(SELECT 1 FROM payments paid WHERE paid.checkout_id=o.checkout_id AND paid.status='REFUNDED')
          AND o.status IN ('PAID','PROCESSING','SHIPPED','DELIVERED') FOR UPDATE OF o`, [dto.orderId,dto.contactEmail.trim()]);
      if (!order.rowCount) throw new NotFoundException('İade edilebilir sipariş bulunamadı');
      const isPreShipment=['PAID','PROCESSING'].includes(order.rows[0].status)&&!order.rows[0].has_shipment&&!order.rows[0].has_packed_order;
      if(isPreShipment){
        const ordered=(await client.query<{id:string;quantity:number}>('SELECT id,quantity FROM order_items WHERE order_id=$1 ORDER BY id',[dto.orderId])).rows;
        const requested=new Map(dto.items.map(item=>[item.orderItemId.toLowerCase(),item.quantity]));
        const fullOrder=requested.size===ordered.length&&ordered.every(item=>requested.get(item.id.toLowerCase())===item.quantity);
        if(!fullOrder&&order.rows[0].payment_status!=='SUCCEEDED'&&!order.rows[0].has_approved_collection)
          throw new ConflictException('Gönderim öncesi kısmi iade yalnızca tahsilatı tamamlanmış siparişte yapılabilir; tahsil edilmemiş siparişin tamamını iptal edin');
      }
      for (const item of dto.items) {
        const orderItem = await client.query<{ quantity: number }>('SELECT quantity FROM order_items WHERE id=$1 AND order_id=$2', [item.orderItemId, dto.orderId]);
        if (!orderItem.rows[0] || item.quantity > orderItem.rows[0].quantity) throw new ConflictException('İade miktarı sipariş miktarını aşıyor');
        const requested = await client.query<{ quantity: string }>(`SELECT COALESCE(SUM(ri.quantity),0)::text AS quantity FROM return_items ri JOIN returns r ON r.id=ri.return_id WHERE ri.order_item_id=$1 AND r.status NOT IN ('REJECTED','CANCELLED')`, [item.orderItemId]);
        if (Number(requested.rows[0]?.quantity ?? 0) + item.quantity > orderItem.rows[0].quantity) throw new ConflictException('Bu ürün için kalan iade hakkı aşılıyor');
      }
      const created = await client.query<{ id: string }>('INSERT INTO returns (order_id,reason) VALUES ($1,$2) RETURNING id', [dto.orderId,dto.reason.trim()]);
      for (const item of dto.items) await client.query('INSERT INTO return_items (return_id,order_item_id,quantity) VALUES ($1,$2,$3)', [created.rows[0].id,item.orderItemId,item.quantity]);
      await client.query('INSERT INTO audit_logs(action,entity_type,entity_id,metadata) VALUES ($1,$2,$3,$4)',['return.requested','return',created.rows[0].id,JSON.stringify({orderId:dto.orderId})]);
      return { returnId:created.rows[0].id,status:'REQUESTED' };
    });
  }

  async listAdmin() {
    return (await this.adminRows(null, null, null, null, pageSize)).map(({ page_open, ...row }) => row);
  }

  async pageAdmin({ query, status, before }: ReturnFilters) {
    if (query !== undefined && (typeof query !== 'string' || query.length > 200)) {
      throw new BadRequestException('Arama metni en fazla 200 karakter olabilir.');
    }
    if (status !== undefined && !returnStatuses.includes(status)) {
      throw new BadRequestException('Geçersiz iade durumu.');
    }
    if (before !== undefined && (typeof before !== 'string' || !/^[01]:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(before))) {
      throw new BadRequestException('Geçersiz iade sayfası.');
    }
    const search = query?.trim().toLocaleLowerCase('tr-TR') || null;
    const [bucket, cursorId] = before?.split(':') ?? [];
    const [matches, totals] = await Promise.all([
      this.adminRows(status ?? null, search, cursorId ?? null, bucket === '1', pageSize + 1),
      before ? null : this.db.query<{ count: number; open: number; overdue: number; refundedTry: string }>(
        `SELECT count(*)::int AS count, count(*) FILTER (WHERE ${openReturn})::int AS open,
          count(*) FILTER (WHERE ${overdueReturn})::int AS overdue,
          COALESCE(SUM(rr.amount) FILTER (WHERE rr.currency='TRY' AND r.status='REFUNDED'),0)::text AS "refundedTry"
          FROM returns r JOIN orders o ON o.id=r.order_id
          LEFT JOIN return_refunds rr ON rr.return_id=r.id
          ${returnFilters}`, [status ?? null, search]),
    ]);
    const last = matches.length > pageSize ? matches[pageSize - 1] : undefined;
    return {
      rows: matches.slice(0, pageSize).map(({ page_open, ...row }) => row),
      next: last ? `${last.page_open ? '1' : '0'}:${last.id}` : null,
      totals: totals?.rows[0] ?? null,
    };
  }

  private async adminRows(status: string | null, query: string | null, before: string | null, open: boolean | null, limit: number) {
    return (await this.db.query<{ id: string; page_open: boolean } & Record<string, unknown>>(`
    WITH page AS (
      SELECT r.id FROM returns r JOIN orders o ON o.id=r.order_id
      ${returnFilters}
        AND ($3::uuid IS NULL OR (r.id<>$3 AND (${openReturn},r.requested_at,r.id) <
          (SELECT $4::boolean,r.requested_at,r.id FROM returns r WHERE r.id=$3)))
      ORDER BY ${openReturn} DESC,r.requested_at DESC,r.id DESC LIMIT $5
    )
    SELECT (SELECT metadata->>'dealerId' FROM audit_logs WHERE entity_id=o.id::text AND entity_type='order' AND action='order.dealer.created' ORDER BY created_at LIMIT 1) AS dealer_id,p.provider AS payment_provider,r.id,r.status,r.reason,r.requested_at,r.received_at,r.approved_at,r.rejected_at,r.completed_at,o.id AS order_id,o.order_number,o.total_amount,o.currency,
    (o.status IN ('PAID','PROCESSING') AND NOT EXISTS(SELECT 1 FROM shipments sh WHERE sh.order_id=o.id) AND NOT EXISTS(SELECT 1 FROM packing_sessions pk JOIN picking_sessions ps ON ps.id=pk.picking_session_id WHERE ps.order_id=o.id AND pk.packed_at IS NOT NULL)) AS pre_shipment,
    (NOT EXISTS(SELECT 1 FROM order_items oi WHERE oi.order_id=o.id AND COALESCE((SELECT SUM(ri.quantity) FROM return_items ri WHERE ri.return_id=r.id AND ri.order_item_id=oi.id),0)<>oi.quantity)) AS pre_shipment_full_order,
    (EXISTS(SELECT 1 FROM payments paid WHERE paid.checkout_id=o.checkout_id AND paid.status='SUCCEEDED') OR EXISTS(SELECT 1 FROM finance_transactions collected WHERE collected.order_id=o.id AND collected.kind='COLLECTION' AND collected.payment_status='PAID' AND collected.approved_at IS NOT NULL)) AS pre_shipment_partial_allowed,
    COALESCE(SUM(ri.quantity),0) AS item_count,COALESCE(SUM(ri.quantity*oi.unit_amount),0) AS refundable_amount,
    CASE WHEN r.status='INSPECTED' THEN GREATEST(0,LEAST(COALESCE(SUM(ri.quantity*oi.unit_amount),0),available.amount))::text END AS available_refund_amount,
    COALESCE(json_agg(json_build_object('id',ri.id,'product_name',oi.product_name,'sku',oi.sku,'quantity',ri.quantity)) FILTER (WHERE ri.id IS NOT NULL),'[]'::json) AS items,
    rr.amount AS refund_amount,rr.currency AS refund_currency,fa.name AS refund_account_name,last_action.action AS last_action,last_action.created_at AS last_action_at,last_action.actor_email AS last_action_actor_email,${openReturn} AS page_open
    FROM page JOIN returns r ON r.id=page.id JOIN orders o ON o.id=r.order_id LEFT JOIN return_items ri ON ri.return_id=r.id LEFT JOIN order_items oi ON oi.id=ri.order_item_id LEFT JOIN return_refunds rr ON rr.return_id=r.id LEFT JOIN finance_transactions ft ON ft.id=rr.finance_transaction_id LEFT JOIN finance_accounts fa ON fa.id=ft.account_id
    LEFT JOIN payments p ON p.checkout_id=o.checkout_id
    LEFT JOIN LATERAL (${cashRefundBalance}) cash ON r.status='INSPECTED' AND p.provider IS DISTINCT FROM 'dealer_commission'
    LEFT JOIN LATERAL (${walletRefundBalance}) wallet ON r.status='INSPECTED' AND p.provider='dealer_commission'
    CROSS JOIN LATERAL (SELECT CASE
      WHEN o.status='CANCELLED' OR p.status='REFUNDED' OR p.currency<>o.currency THEN 0
      WHEN p.provider='dealer_commission' THEN CASE WHEN p.status='SUCCEEDED' THEN wallet.spent-wallet.refunded ELSE 0 END
      ELSE LEAST(o.total_amount,CASE WHEN p.status='SUCCEEDED' THEN p.amount ELSE cash.collected END)-cash.refunded
    END AS amount) available
    LEFT JOIN LATERAL (SELECT a.action,a.created_at,u.email AS actor_email FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id WHERE a.entity_type='return' AND a.entity_id=r.id::text ORDER BY a.created_at DESC LIMIT 1) last_action ON true
    GROUP BY r.id,o.id,p.provider,available.amount,rr.amount,rr.currency,fa.name,last_action.action,last_action.created_at,last_action.actor_email
    ORDER BY ${openReturn} DESC,r.requested_at DESC,r.id DESC`, [status, query, before, open, limit])).rows;
  }

  private async transition(returnId:string, from:string[], to:string, actorId:string, note:string|undefined, action:string) {
    return this.db.transaction(async client=>{
      const row=await client.query<{order_id:string}>(`WITH active_return AS (
        SELECT r.id FROM returns r JOIN orders o ON o.id=r.order_id
        WHERE r.id=$4 AND r.status=ANY($5::return_status[]) AND o.archived_at IS NULL AND o.status<>'CANCELLED'
        FOR UPDATE OF r,o
      )
      UPDATE returns SET status=$1::return_status,approved_by=CASE WHEN $1::return_status='APPROVED' THEN $2 ELSE approved_by END,approved_at=CASE WHEN $1::return_status='APPROVED' THEN now() ELSE approved_at END,rejected_by=CASE WHEN $1::return_status='REJECTED' THEN $2 ELSE rejected_by END,rejected_at=CASE WHEN $1::return_status='REJECTED' THEN now() ELSE rejected_at END,rejection_reason=CASE WHEN $1::return_status='REJECTED' THEN $3 ELSE rejection_reason END,received_at=CASE WHEN $1::return_status='RECEIVED' THEN now() ELSE received_at END WHERE id IN (SELECT id FROM active_return) RETURNING order_id`,[to,actorId,note?.trim()||null,returnId,from]);
      if(!row.rowCount) throw new ConflictException('İade bu işlem için uygun durumda değil');
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,$2,$3,$4,$5)',[actorId,action,'return',returnId,JSON.stringify({from,to,note:note?.trim()||null,orderId:row.rows[0].order_id})]);
      return {returnId,status:to};
    });
  }
  approve(id:string,notes:string|undefined,actorId:string){return this.transition(id,['REQUESTED'],'APPROVED',actorId,notes,'return.approved');}
  reject(id:string,notes:string|undefined,actorId:string){return this.transition(id,['REQUESTED','APPROVED'],'REJECTED',actorId,notes,'return.rejected');}
  receive(id:string,notes:string|undefined,actorId:string){return this.transition(id,['APPROVED'],'RECEIVED',actorId,notes,'return.received');}

  async cancelBeforeShipment(returnId:string,actorId:string){
    return this.db.transaction(async client=>{
      const returned=(await client.query<{order_id:string;checkout_id:string;order_status:string;has_shipment:boolean;has_packed_order:boolean}>(`SELECT r.order_id,o.checkout_id,o.status::text AS order_status,
        EXISTS(SELECT 1 FROM shipments s WHERE s.order_id=o.id) AS has_shipment,
        EXISTS(SELECT 1 FROM packing_sessions pk JOIN picking_sessions ps ON ps.id=pk.picking_session_id WHERE ps.order_id=o.id AND pk.packed_at IS NOT NULL) AS has_packed_order
        FROM returns r JOIN orders o ON o.id=r.order_id
        WHERE r.id=$1 AND r.status='APPROVED' AND o.archived_at IS NULL
        FOR UPDATE OF r,o`,[returnId])).rows[0];
      if(!returned){
        const saved=(await client.query<{order_id:string;status:string;released_quantity:number;released_count:number}>(`
          SELECT r.order_id,r.status,
            (a.metadata->>'releasedQuantity')::int AS released_quantity,
            (a.metadata->>'releasedReservationCount')::int AS released_count
          FROM returns r JOIN audit_logs a ON a.entity_type='return' AND a.entity_id=r.id::text
          WHERE r.id=$1 AND (
            (r.status='CANCELLED' AND a.action='return.cancelled_before_shipment')
            OR (r.status IN ('INSPECTED','REFUNDED') AND a.action='return.inspected_before_shipment')
          )
          ORDER BY a.created_at DESC LIMIT 1`,[returnId])).rows[0];
        if(!saved) throw new ConflictException('Gönderim öncesi iptal yalnız paketlenmemiş ve kargo kaydı oluşmamış onaylı iadede kullanılabilir');
        return {returnId,status:saved.status,orderId:saved.order_id,releasedQuantity:saved.released_quantity,releasedReservationCount:saved.released_count,refundRequired:saved.status==='INSPECTED',replayed:true};
      }
      if(!['PAID','PROCESSING'].includes(returned.order_status)||returned.has_shipment||returned.has_packed_order)
        throw new ConflictException('Gönderim öncesi iptal yalnız paketlenmemiş ve kargo kaydı oluşmamış onaylı iadede kullanılabilir');
      const competingReturn=await client.query("SELECT 1 FROM returns WHERE order_id=$1 AND id<>$2 AND status IN ('REQUESTED','APPROVED','RECEIVED','INSPECTED') LIMIT 1",[returned.order_id,returnId]);
      if(competingReturn.rowCount)throw new ConflictException('Bu siparişte başka bir açık iade var; önce mevcut iade işlemini tamamlayın');

      const orderItems=(await client.query<{id:string;product_id:string;quantity:number}>('SELECT id,product_id,quantity FROM order_items WHERE order_id=$1 ORDER BY id',[returned.order_id])).rows;
      const returnItems=(await client.query<{order_item_id:string;product_id:string;quantity:number;ordered_quantity:number}>('SELECT ri.order_item_id,oi.product_id,ri.quantity,oi.quantity AS ordered_quantity FROM return_items ri JOIN order_items oi ON oi.id=ri.order_item_id WHERE ri.return_id=$1 AND oi.order_id=$2 ORDER BY oi.product_id,ri.order_item_id FOR UPDATE',[returnId,returned.order_id])).rows;
      const returnedQuantities=new Map(returnItems.map(item=>[item.order_item_id.toLowerCase(),item.quantity]));
      if(!orderItems.length||!returnItems.length||returnedQuantities.size!==returnItems.length||returnItems.some(item=>item.quantity>item.ordered_quantity)||returnItems.some(item=>!orderItems.some(ordered=>ordered.id.toLowerCase()===item.order_item_id.toLowerCase())))
        throw new ConflictException('İade kalemleri sipariş miktarlarıyla eşleşmiyor');
      const priorItems=(await client.query<{order_item_id:string;quantity:number}>('SELECT ri.order_item_id,ri.quantity FROM return_items ri JOIN returns prior ON prior.id=ri.return_id WHERE prior.order_id=$1 AND prior.id<>$2 AND prior.status IN (\'INSPECTED\',\'REFUNDED\') ORDER BY ri.order_item_id FOR UPDATE OF prior,ri',[returned.order_id,returnId])).rows;
      const priorReturned=new Map<string,number>();for(const item of priorItems){const id=item.order_item_id.toLowerCase();priorReturned.set(id,(priorReturned.get(id)??0)+item.quantity);}
      if(returnItems.some(item=>item.quantity+(priorReturned.get(item.order_item_id.toLowerCase())??0)>item.ordered_quantity))
        throw new ConflictException('Daha önce tamamlanan iadeler nedeniyle siparişte bu kadar iade edilebilir adet kalmadı');
      const fullOrder=orderItems.every(item=>(returnedQuantities.get(item.id.toLowerCase())??0)+(priorReturned.get(item.id.toLowerCase())??0)===item.quantity);

      const payment=(await client.query<{id:string;status:string}>('SELECT id,status FROM payments WHERE checkout_id=$1 FOR UPDATE',[returned.checkout_id])).rows[0];
      if(!payment)throw new ConflictException('Sipariş ödeme kaydı doğrulanamadı; iade durumu değiştirilmedi');
      if(payment.status!=='PENDING'&&payment.status!=='SUCCEEDED')throw new ConflictException('Ödeme durumu gönderim öncesi iade için uygun değil');
      const approvedCollection=((await client.query("SELECT 1 FROM finance_transactions t JOIN finance_accounts a ON a.id=t.account_id JOIN orders o ON o.id=t.order_id WHERE t.order_id=$1 AND t.kind='COLLECTION' AND t.payment_status='PAID' AND t.approved_at IS NOT NULL AND t.amount>0 AND a.currency=o.currency LIMIT 1",[returned.order_id])).rowCount??0)>0;
      const collected=payment.status==='SUCCEEDED'||approvedCollection;
      if(!fullOrder&&!collected)throw new ConflictException('Tahsil edilmemiş siparişte gönderim öncesi kısmi iade yapılamaz');

      const reservations=(await client.query<{id:string;product_id:string;warehouse_id:string;quantity:number;status:'ACTIVE'|'CONSUMED'}>(`SELECT id,product_id,warehouse_id,quantity,status FROM stock_reservations
        WHERE reference_type='checkout' AND reference_id=$1 AND status IN ('ACTIVE','CONSUMED') ORDER BY product_id,warehouse_id,id FOR UPDATE`,[returned.checkout_id])).rows;
      if (reservations.some(reservation => reservation.status === 'CONSUMED')) {
        throw new ConflictException('Fiziksel stok çıkışı yapılmış. Ürünleri depoya teslim alarak iade işlemini tamamlayın.');
      }
      const expected=new Map<string,number>();for(const item of orderItems){const remaining=item.quantity-(priorReturned.get(item.id.toLowerCase())??0);if(remaining<0)throw new ConflictException('Önceki iadeler sipariş miktarını aşıyor; stok değiştirilmedi');if(remaining>0)expected.set(item.product_id,(expected.get(item.product_id)??0)+remaining);}
      const reserved=new Map<string,number>();for(const item of reservations)reserved.set(item.product_id,(reserved.get(item.product_id)??0)+item.quantity);
      if(reservations.length&&(expected.size!==reserved.size||[...expected].some(([productId,quantity])=>reserved.get(productId)!==quantity)))
        throw new ConflictException('Aktif stok rezervasyonu sipariş kalemleriyle eşleşmiyor; stok değiştirilmedi');
      if(!fullOrder&&!reservations.length)throw new ConflictException('Kısmi iade için kalan ürünlerin aktif stok rezervasyonu bulunamadı');
      if(!fullOrder&&new Set(reservations.map(item=>item.warehouse_id)).size!==1)
        throw new ConflictException('Kalan ürünler birden fazla depoda rezerve edilmiş; depolar arası sipariş bölünmeden kısmi iade tamamlanamaz');

      const releaseByProduct=new Map<string,number>();
      for(const item of returnItems)releaseByProduct.set(item.product_id,(releaseByProduct.get(item.product_id)??0)+item.quantity);
      let releasedQuantity=0,releasedReservationCount=0;
      for(const reservation of reservations){
        const release=Math.min(reservation.quantity,releaseByProduct.get(reservation.product_id)??0);
        if(release<=0)continue;
        const inventory=await client.query('UPDATE inventory SET reserved_quantity=reserved_quantity-$1,updated_at=now() WHERE product_id=$2 AND warehouse_id=$3 AND reserved_quantity >= $1 RETURNING product_id',[release,reservation.product_id,reservation.warehouse_id]);
        if(!inventory.rowCount)throw new ConflictException('Ayrılmış stok doğrulanamadı; iptal uygulanmadı');
        if(release===reservation.quantity)await client.query("UPDATE stock_reservations SET status='RELEASED',released_at=now() WHERE id=$1",[reservation.id]);
        else await client.query('UPDATE stock_reservations SET quantity=quantity-$1 WHERE id=$2 AND status=\'ACTIVE\'',[release,reservation.id]);
        await client.query("INSERT INTO inventory_movements(product_id,warehouse_id,movement_type,quantity_delta,reference_type,reference_id,created_by) VALUES($1,$2,'RELEASE',0,'return_cancel_before_shipment',$3,$4)",[reservation.product_id,reservation.warehouse_id,returnId,actorId]);
        releaseByProduct.set(reservation.product_id,(releaseByProduct.get(reservation.product_id)??0)-release);
        releasedQuantity+=release;releasedReservationCount++;
      }
      if([...releaseByProduct.values()].some(quantity=>quantity>0))throw new ConflictException('İade edilen adetler aktif rezervasyonlarla eşleşmiyor; stok değiştirilmedi');
      await client.query("UPDATE picking_sessions SET status='CANCELLED' WHERE order_id=$1 AND status IN ('OPEN','IN_PROGRESS','COMPLETED')",[returned.order_id]);
      if(!collected){
        await client.query("UPDATE payments SET status='FAILED' WHERE id=$1",[payment.id]);
        await client.query("UPDATE payment_attempts SET status='FAILED' WHERE payment_id=$1 AND status='PENDING' AND provider_request_id=(SELECT provider_reference FROM payments WHERE id=$1)",[payment.id]);
        await client.query("UPDATE checkout_sessions SET status='EXPIRED' WHERE id=$1",[returned.checkout_id]);
        await client.query("UPDATE orders SET status='CANCELLED' WHERE id=$1",[returned.order_id]);
        await client.query("INSERT INTO order_status_history(order_id,status,actor_user_id) VALUES($1,'CANCELLED',$2)",[returned.order_id,actorId]);
        await client.query("UPDATE returns SET status='CANCELLED',completed_at=now() WHERE id=$1 AND status='APPROVED'",[returnId]);
        await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[actorId,'return.cancelled_before_shipment','return',returnId,JSON.stringify({orderId:returned.order_id,releasedQuantity,releasedReservationCount})]);
        await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[actorId,'order.cancelled','order',returned.order_id,JSON.stringify({source:'return_cancel_before_shipment',releasedQuantity,releasedReservationCount})]);
        return {returnId,status:'CANCELLED',orderId:returned.order_id,releasedQuantity,releasedReservationCount};
      }
      await client.query("UPDATE orders SET status='PAID' WHERE id=$1 AND status='PROCESSING'",[returned.order_id]);
      const note=fullOrder?'Sipariş kargoya verilmeden iptal edildi; stok rezervasyonu bırakıldı. Finans iadesi ayrıca tamamlanmalıdır.':'Gönderim öncesi kısmi iade; iade edilen ürünlerin rezervasyonu bırakıldı, kalan ürünler finans iadesi tamamlanınca depo akışına devam edebilir.';
      await client.query("UPDATE returns SET status='INSPECTED' WHERE id=$1 AND status='APPROVED'",[returnId]);
      await client.query('INSERT INTO return_inspections(return_id,accepted,notes,inspected_by) VALUES($1,true,$2,$3)',[returnId,note,actorId]);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[actorId,'return.inspected_before_shipment','return',returnId,JSON.stringify({orderId:returned.order_id,fullOrder,releasedQuantity,releasedReservationCount,note})]);
      return {returnId,status:'INSPECTED',orderId:returned.order_id,releasedQuantity,releasedReservationCount,refundRequired:true};
    });
  }

  async inspect(returnId:string,dto:InspectReturnDto,actorId:string) {
    return this.db.transaction(async client=>{
      const returned=await client.query<{order_id:string}>(`WITH active_return AS (
        SELECT r.id FROM returns r JOIN orders o ON o.id=r.order_id
        WHERE r.id=$1 AND r.status='RECEIVED' AND o.archived_at IS NULL AND o.status<>'CANCELLED' AND ${stockWasDeducted}
        FOR UPDATE OF r,o
      )
      UPDATE returns SET status='INSPECTED' WHERE id IN (SELECT id FROM active_return) RETURNING order_id`,[returnId]);
      if(!returned.rowCount){
        const saved=(await client.query<{return_item_id:string;warehouse_id:string;disposition:string;notes:string|null}>(`
          SELECT d.return_item_id,d.warehouse_id,d.disposition,d.notes
          FROM returns r JOIN return_item_dispositions d ON d.return_id=r.id
          WHERE r.id=$1 AND r.status IN ('INSPECTED','REFUNDED')
          ORDER BY d.return_item_id`,[returnId])).rows;
        if(!saved.length) throw new ConflictException('İade incelemesi için gönderim ve depoya teslim adımları tamamlanmalıdır');
        const specified=new Map((dto.items??[]).map(item=>[item.returnItemId.toLowerCase(),item.disposition]));
        const sameItems=specified.size===(dto.items?.length??0)&&(!specified.size||specified.size===saved.length);
        const sameInspection=sameItems&&saved.every(item=>
          item.warehouse_id===dto.warehouseId.toLowerCase()
          && item.disposition===(specified.size?specified.get(item.return_item_id):dto.disposition)
          && item.notes===(dto.notes?.trim()||null));
        if(!sameInspection) throw new ConflictException('İade farklı inceleme bilgileriyle tamamlanmış. Kayıtlı depo ve ürün durumunu kontrol edin.');
        return {returnId,status:'INSPECTED',dispositions:saved.map(item=>({returnItemId:item.return_item_id,disposition:item.disposition})),replayed:true};
      }
      const warehouse=await client.query('SELECT id FROM warehouses WHERE id=$1 AND is_active=true FOR UPDATE',[dto.warehouseId]);
      if(!warehouse.rowCount) throw new ConflictException('Aktif bir depo seçin');
      const items=await client.query<{return_item_id:string;product_id:string;quantity:number;ordered_quantity:number;inspected_quantity:string}>(`SELECT ri.id AS return_item_id,oi.product_id,ri.quantity,oi.quantity AS ordered_quantity,
        (SELECT COALESCE(SUM(previous_item.quantity),0)::text FROM return_items previous_item
         JOIN returns previous_return ON previous_return.id=previous_item.return_id
         WHERE previous_item.order_item_id=oi.id AND previous_return.id<>$1
           AND previous_return.status IN ('INSPECTED','REFUNDED')) AS inspected_quantity
        FROM return_items ri JOIN order_items oi ON oi.id=ri.order_item_id
        WHERE ri.return_id=$1 AND oi.order_id=$2 ORDER BY oi.product_id,ri.id FOR UPDATE OF ri`,[returnId,returned.rows[0].order_id]);
      if (!items.rows.length) throw new ConflictException('İncelenecek iade ürünü bulunamadı');
      const specified = new Map((dto.items ?? []).map(item => [item.returnItemId.toLowerCase(), item.disposition]));
      if (specified.size !== (dto.items?.length ?? 0)) throw new ConflictException('Aynı iade kalemi birden fazla kez seçilemez');
      if (specified.size && (specified.size !== items.rows.length || items.rows.some(item => !specified.has(item.return_item_id)))) throw new ConflictException('Her iade kalemi için stok durumu seçin');
      if (items.rows.some(item => item.quantity <= 0 || item.quantity + Number(item.inspected_quantity) > item.ordered_quantity)) {
        throw new ConflictException('İade adedi, önceki iadelerden sonra kalan sipariş adedini aşıyor. Stok değiştirilmedi.');
      }
      const defaultDisposition = dto.disposition;
      if (!specified.size && !defaultDisposition) throw new ConflictException('İade stok durumu zorunludur');
      for(const item of items.rows){
        const disposition = specified.get(item.return_item_id) ?? defaultDisposition!;
        await client.query('INSERT INTO return_item_dispositions(return_id,return_item_id,warehouse_id,disposition,quantity,notes,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',[returnId,item.return_item_id,dto.warehouseId,disposition,item.quantity,dto.notes?.trim()||null,actorId]);
        const movement=disposition==='SELLABLE'?'RECEIPT':disposition==='QUARANTINE'?'RETURN_QUARANTINE':'RETURN_DAMAGED';
        if(disposition==='SELLABLE'){
          await client.query(`INSERT INTO inventory(product_id,warehouse_id,physical_quantity,reserved_quantity) VALUES($1,$2,$3,0) ON CONFLICT(product_id,warehouse_id) DO UPDATE SET physical_quantity=inventory.physical_quantity+EXCLUDED.physical_quantity,updated_at=now()`,[item.product_id,dto.warehouseId,item.quantity]);
          await client.query(`INSERT INTO inventory_lots(product_id,warehouse_id,lot_code,available_quantity,location_code) VALUES($1,$2,$3,$4,'RETURN') ON CONFLICT(product_id,warehouse_id,lot_code) DO UPDATE SET available_quantity=inventory_lots.available_quantity+EXCLUDED.available_quantity`,[item.product_id,dto.warehouseId,`RETURN-${returnId}`,item.quantity]);
        }
        await client.query(`INSERT INTO inventory_movements(product_id,warehouse_id,movement_type,quantity_delta,reference_type,reference_id,created_by) VALUES($1,$2,$3,$4,'return',$5,$6)`,[item.product_id,dto.warehouseId,movement,disposition==='SELLABLE'?item.quantity:0,returnId,actorId]);
      }
      await client.query('INSERT INTO return_inspections(return_id,accepted,notes,inspected_by) VALUES($1,true,$2,$3)',[returnId,dto.notes?.trim()||null,actorId]);
      const dispositions = items.rows.map(item => ({ returnItemId:item.return_item_id, disposition:specified.get(item.return_item_id) ?? defaultDisposition! }));
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[actorId,'return.inspected','return',returnId,JSON.stringify({dispositions,warehouseId:dto.warehouseId,itemCount:items.rows.length})]);
      return {returnId,status:'INSPECTED',dispositions};
    });
  }

  async refund(returnId:string,dto:RefundReturnDto,actorId:string) {
    const result=await this.db.transaction(async client=>{
      const order=(await client.query<{order_id:string;total_amount:string;currency:string;order_number:string;checkout_id:string}>(`SELECT r.order_id,o.total_amount,o.currency,o.order_number,o.checkout_id FROM returns r JOIN orders o ON o.id=r.order_id WHERE r.id=$1 AND r.status='INSPECTED' AND o.archived_at IS NULL AND o.status<>'CANCELLED' FOR UPDATE OF r,o`,[returnId])).rows[0];
      if (!order) {
        const saved = (await client.query<{order_id:string;amount:string;finance_transaction_id:string|null;account_id:string|null;reference_number:string|null}>(`
          SELECT r.order_id,rr.amount,rr.finance_transaction_id,ft.account_id,ft.reference_number
          FROM returns r JOIN return_refunds rr ON rr.return_id=r.id
          LEFT JOIN finance_transactions ft ON ft.id=rr.finance_transaction_id
          WHERE r.id=$1 AND r.status='REFUNDED'`,[returnId])).rows[0];
        if (!saved) throw new ConflictException('Yalnızca aktif siparişlerin incelenmiş iadeleri için ödeme iadesi yapılabilir');
        const sameAccount = (dto.accountId?.toLowerCase() ?? null) === saved.account_id;
        const sameReference = !saved.finance_transaction_id || (dto.referenceNumber?.trim() || null) === saved.reference_number;
        if (cents(saved.amount) !== cents(dto.amount) || !sameAccount || !sameReference) {
          throw new ConflictException('Bu iade farklı ödeme bilgileriyle tamamlanmış. Kayıtlı iade bilgilerini kontrol edin.');
        }
        return {returnId,status:'REFUNDED',financeTransactionId:saved.finance_transaction_id,orderId:saved.order_id,replayed:true};
      }
      // Serialize wallet adjustments with dealer spending and payouts, including older orders
      // that have a commission entry but no dealer order audit marker.
      await client.query(`
        SELECT d.id FROM dealers d
        WHERE d.id IN (
          SELECT (a.metadata->>'dealerId')::uuid FROM audit_logs a
          WHERE a.entity_type='order' AND a.entity_id=$1::text AND a.action='order.dealer.created'
          UNION
          SELECT e.dealer_id FROM commission_entries e WHERE e.order_id=$1::uuid AND e.dealer_id IS NOT NULL
          UNION
          SELECT sp.dealer_id FROM dealer_commission_spends sp WHERE sp.order_id=$1::uuid
        )
        ORDER BY d.id FOR UPDATE OF d`,[order.order_id]);
      const payment=(await client.query<{id:string;amount:string;provider:string;status:string;currency:string}>(
        'SELECT id,amount,provider,status,currency FROM payments WHERE checkout_id=$1 FOR UPDATE',[order.checkout_id],
      )).rows[0];
      if(payment && payment.currency.trim()!==order.currency.trim())throw new ConflictException('Sipariş ve ödeme para birimi eşleşmiyor');
      const amount = cents(dto.amount);
      if (amount === 0n) throw new ConflictException('İade tutarı sıfırdan büyük olmalıdır');
      const maximum = (await client.query<{amount:string;valid:boolean}>(`
        SELECT COALESCE(SUM(ri.quantity*oi.unit_amount),0)::text AS amount,
          COALESCE(bool_and(oi.order_id=$2 AND ri.quantity>0 AND ri.quantity+prior.units<=oi.quantity),false) AS valid
        FROM return_items ri JOIN order_items oi ON oi.id=ri.order_item_id
        CROSS JOIN LATERAL (
          SELECT COALESCE(SUM(previous_item.quantity),0) AS units
          FROM return_items previous_item JOIN returns previous_return ON previous_return.id=previous_item.return_id
          WHERE previous_item.order_item_id=oi.id AND previous_return.order_id=$2
            AND previous_return.id<>$1 AND previous_return.status='REFUNDED'
        ) prior
        WHERE ri.return_id=$1`,[returnId,order.order_id])).rows[0];
      if (!maximum?.valid) throw new ConflictException('İade kalemleri siparişle veya kalan iade adediyle eşleşmiyor. Ödeme kaydedilmedi.');
      if(amount>cents(maximum.amount)) throw new ConflictException('İade tutarı iade edilen ürünlerin toplamını aşamaz');
      const walletPayment=payment?.provider==='dealer_commission' ? payment : null;
      if(walletPayment){
        if(walletPayment.status!=='SUCCEEDED')throw new ConflictException('İade Edilebilir Prim Ödemesi Bulunamadı');
        const spend=(await client.query<{dealer_id:string;amount:string}>('SELECT dealer_id,amount FROM dealer_commission_spends WHERE order_id=$1',[order.order_id])).rows[0];
        if(!spend)throw new ConflictException('Prim Kullanım Kaydı Bulunamadı');
        await client.query('SELECT id FROM dealers WHERE id=$1 FOR UPDATE',[spend.dealer_id]);
        const previous=(await client.query<{refunded:string}>(`SELECT wallet.refunded::text FROM orders o CROSS JOIN LATERAL (${walletRefundBalance}) wallet WHERE o.id=$1`,[order.order_id])).rows[0];
        const totalRefunded = amount + cents(previous.refunded);
        if(totalRefunded>cents(spend.amount))throw new ConflictException('Prim iadesi kalan prim ödemesini aşamaz');
        await client.query('INSERT INTO dealer_prim_refunds(dealer_id,order_id,return_id,amount,created_by) VALUES($1,$2,$3,$4,$5)',[spend.dealer_id,order.order_id,returnId,dto.amount,actorId]);
        await client.query('INSERT INTO return_refunds(return_id,payment_id,amount,currency,created_by) VALUES($1,$2,$3,$4,$5)',[returnId,walletPayment.id,dto.amount,order.currency,actorId]);
        if(totalRefunded===cents(spend.amount)){
          await client.query("UPDATE payments SET status='REFUNDED' WHERE id=$1",[walletPayment.id]);
          await client.query("UPDATE payment_attempts SET status='REFUNDED' WHERE payment_id=$1 AND status IN ('PENDING','SUCCEEDED') AND provider_request_id=(SELECT provider_reference FROM payments WHERE id=$1)",[walletPayment.id]);
        }
        await client.query("UPDATE returns SET status='REFUNDED',completed_at=now() WHERE id=$1",[returnId]);
        await this.commissions.reverseForOrder(order.order_id,actorId,'İade Finansal Olarak Tamamlandı',client,returnId);
        await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[actorId,'return.refunded','return',returnId,JSON.stringify({amount:dto.amount,source:'dealer_commission'})]);
        return {returnId,status:'REFUNDED',financeTransactionId:null,orderId:order.order_id};
      }
      if(!dto.accountId)throw new ConflictException('Nakit İade İçin Ödeme Hesabı Seçin');
      const account=await client.query<{id:string;currency:string}>('SELECT id,currency FROM finance_accounts WHERE id=$1 AND is_active=true FOR UPDATE',[dto.accountId]);
      if(!account.rowCount || account.rows[0].currency.trim()!==order.currency.trim()) throw new ConflictException('İade hesabı siparişle aynı para biriminde aktif bir hesap olmalıdır');
      if(payment?.status==='REFUNDED')throw new ConflictException('Bu siparişin ödemesi tamamen iade edilmiş');
      const balances=(await client.query<{collected:string;refunded:string}>(`SELECT cash.collected::text,cash.refunded::text FROM orders o CROSS JOIN LATERAL (${cashRefundBalance}) cash WHERE o.id=$1`,[order.order_id])).rows[0];
      const confirmed = payment?.status==='SUCCEEDED' ? cents(payment.amount) : cents(balances.collected);
      const totalRefunded = amount + cents(balances.refunded);
      if(confirmed===0n)throw new ConflictException('İade için doğrulanmış tahsilat bulunamadı');
      if(totalRefunded>confirmed || totalRefunded>cents(order.total_amount))throw new ConflictException('İade tutarı siparişin kalan tahsilatını aşamaz');
      const transaction=await client.query<{id:string}>(`INSERT INTO finance_transactions(account_id,order_id,kind,amount,payment_status,counterparty_name,reference_number,description,created_by) VALUES($1,$2,'REFUND',$3,'REFUNDED',$4,$5,$6,$7) RETURNING id`,[dto.accountId,order.order_id,dto.amount,order.order_number,dto.referenceNumber?.trim()||null,`${order.order_number} iade ödemesi`,actorId]);
      await client.query(`INSERT INTO return_refunds(return_id,payment_id,finance_transaction_id,amount,currency,created_by) VALUES($1,$2,$3,$4,$5,$6)`,[returnId,payment?.id??null,transaction.rows[0].id,dto.amount,order.currency,actorId]);
      if(payment && totalRefunded===confirmed){
        await client.query("UPDATE payments SET status='REFUNDED' WHERE id=$1",[payment.id]);
        await client.query("UPDATE payment_attempts SET status='REFUNDED' WHERE payment_id=$1 AND status IN ('PENDING','SUCCEEDED') AND provider_request_id=(SELECT provider_reference FROM payments WHERE id=$1)",[payment.id]);
      }
      await client.query("UPDATE returns SET status='REFUNDED',completed_at=now() WHERE id=$1",[returnId]);
      await this.commissions.reverseForOrder(order.order_id,actorId,'İade Finansal Olarak Tamamlandı',client,returnId);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[actorId,'return.refunded','return',returnId,JSON.stringify({amount:dto.amount,accountId:dto.accountId,transactionId:transaction.rows[0].id})]);
      return {returnId,status:'REFUNDED',financeTransactionId:transaction.rows[0].id,orderId:order.order_id};
    });
    return result;
  }
}
