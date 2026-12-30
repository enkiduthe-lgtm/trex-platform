import { companyExpense, companyIncome, realizedCash } from '../finance/finance-cash-sql';
import { canCancelOrder, confirmedPaytrFailure, unstartedPanelPaytr, hasOpenFulfillmentReturn, hasShipmentWithFixedDelivery, manualCancellationChannels, manualCancellationStatuses, manualPaymentProviders, netItemQuantity, netOrderAmount, orderDeliveryEditable, orderPriceEditable, orderQueueStages, orderQueueStatusSql, reportOrderStatus } from './report-order-status';
import { reportPeriod } from './report-period';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { RequestUser } from '../auth/auth.types';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto';
import { editVersion } from './edit-version';
import { ShippingService } from '../shipping/shipping.service';
import { CreateInvoiceDraftDto } from './dto/create-invoice-draft.dto';
import { ParasutInvoiceOutcomeUnknown, ParasutInvoiceProvider } from './parasut-invoice.provider';

const hasPendingPaytrForm = `EXISTS (
  SELECT 1 FROM payments p WHERE p.checkout_id=o.checkout_id AND p.provider='paytr'
  AND p.status='PENDING' AND p.panel_form_issued IS DISTINCT FROM false
)`;
const pendingPaytrArchiveMessage = 'PayTR ödeme sonucu bekleniyor. Sipariş sonuç kesinleşmeden arşivlenemez.';

@Injectable()
export class OrdersService {
  constructor(private readonly db: DatabaseService,private readonly shipping?: ShippingService, private readonly parasut?: ParasutInvoiceProvider) {}

  async list(channel?:string,before?:string,stage?:string, filters: { query?: string; from?: string; to?: string } = {}) {
    const {from,to}=filters;
    for(const date of [from,to]) {
      if(date!==undefined&&(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date))throw new BadRequestException('Geçerli Bir Tarih Seçin');
    }
    if(from&&to&&from>to)throw new BadRequestException('Başlangıç Tarihi Bitiş Tarihinden Sonra Olamaz');
    if(filters.query!==undefined&&(typeof filters.query!=='string'||filters.query.length>200))throw new BadRequestException('Arama Metni En Fazla 200 Karakter Olabilir');
    const query=filters.query?.trim().toLocaleLowerCase('tr-TR')||null;
    if(stage!==undefined&&!orderQueueStages.includes(stage))throw new BadRequestException('Geçersiz Sipariş Durumu');
    if(before!==undefined&&(typeof before!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(before)))throw new BadRequestException("Geçersiz Sipariş Sayfası");
    if(channel!==undefined&&typeof channel!=='string')throw new BadRequestException('Geçersiz satış kanalı');
    const normalized=channel?.trim().toUpperCase();
    const allowed=['PUBLIC_WEB','ADMIN_ORDER','RETAIL','WHOLESALE','INSTAGRAM','DEALER_PORTAL','MARKETPLACE'];
    if(normalized&&!allowed.includes(normalized)) throw new BadRequestException('Geçersiz satış kanalı');
    return (await this.db.query(`SELECT o.id,o.customer_id,o.order_number,o.admin_note,o.status, ${reportOrderStatus} AS sales_status,${hasOpenFulfillmentReturn} AS fulfillment_hold,${canCancelOrder} AS can_cancel,o.total_amount,o.cod_service_fee,o.currency,o.created_at,o.sales_channel,o.marketplace_name,o.commission_amount,
      p.provider AS payment_method,p.status AS payment_status,ps.status AS preparation_status,pk.packed_at,pk.package_barcode,
      dealer.id AS dealer_id,COALESCE(NULLIF(dealer.company_name,''),dealer.contact_name) AS dealer_name,
      o.shipping_cost_amount,s.provider AS shipping_provider,s.tracking_number,s.status AS shipment_status,s.tracking_direction_code,s.tracking_checked_at,s.tracking_error,COALESCE(c.email,cs.contact_email) AS customer_email,COALESCE(NULLIF(trim(concat_ws(' ',c.first_name,c.last_name)),''),NULLIF(trim(cs.contact_name),''),oa.recipient_name) AS customer_name,
      (SELECT COALESCE(SUM(items.quantity),0)::int FROM order_items items WHERE items.order_id=o.id) AS item_count,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('product_name',lines.product_name,'sku',lines.sku,'quantity',lines.quantity,'net_quantity',lines.net_quantity) ORDER BY lines.product_name,lines.sku)
        FROM (SELECT product_id,product_name,sku,SUM(quantity)::int AS quantity,SUM(${netItemQuantity})::int AS net_quantity FROM order_items oi
          WHERE order_id=o.id GROUP BY product_id,product_name,sku) lines),'[]'::jsonb) AS products
      FROM orders o LEFT JOIN customers c ON c.id=o.customer_id LEFT JOIN checkout_sessions cs ON cs.id=o.checkout_id LEFT JOIN order_addresses oa ON oa.order_id=o.id LEFT JOIN shipments s ON s.order_id=o.id
      LEFT JOIN payments p ON p.checkout_id=o.checkout_id
      LEFT JOIN picking_sessions ps ON ps.order_id=o.id
      LEFT JOIN packing_sessions pk ON pk.picking_session_id=ps.id
      LEFT JOIN LATERAL (
        SELECT metadata->>'dealerId' AS dealer_id FROM audit_logs
        WHERE o.sales_channel='DEALER_PORTAL' AND entity_type='order' AND action='order.dealer.created' AND entity_id=o.id::text
        ORDER BY created_at,id LIMIT 1
      ) origin ON true
      LEFT JOIN dealers dealer ON dealer.id::text=lower(origin.dealer_id)
      WHERE o.archived_at IS NULL AND ($1::sales_channel_code IS NULL OR o.sales_channel=$1::sales_channel_code) AND ($2::uuid IS NULL OR (o.created_at,o.id)<(SELECT created_at,id FROM orders WHERE id=$2::uuid)) AND ($3::text IS NULL OR (${orderQueueStatusSql})=$3)
        AND ($4::date IS NULL OR o.created_at >= ($4::date::timestamp AT TIME ZONE 'Europe/Istanbul'))
        AND ($5::date IS NULL OR o.created_at < (($5::date+1)::timestamp AT TIME ZONE 'Europe/Istanbul'))
        AND ($6::text IS NULL OR
          strpos(lower(translate(concat_ws(' ',o.order_number,
            COALESCE(NULLIF(trim(concat_ws(' ',c.first_name,c.last_name)),''),NULLIF(trim(cs.contact_name),''),oa.recipient_name),
            COALESCE(c.email,cs.contact_email),o.sales_channel,o.marketplace_name,dealer.company_name,dealer.contact_name,dealer.code,
            CASE o.sales_channel WHEN 'RETAIL' THEN 'Perakende' WHEN 'WHOLESALE' THEN 'Toptan'
              WHEN 'PUBLIC_WEB' THEN 'Site' WHEN 'INSTAGRAM' THEN 'Instagram' WHEN 'DEALER_PORTAL' THEN 'Sistem Bayi'
              WHEN 'MARKETPLACE' THEN 'Pazaryeri' WHEN 'ADMIN_ORDER' THEN 'Yönetici Siparişi' END
          ),'IİĞÜŞÖÇ','ıiğüşöç')),$6)>0
          OR EXISTS (SELECT 1 FROM order_items item WHERE item.order_id=o.id
            AND strpos(lower(translate(concat_ws(' ',item.product_name,item.sku),'IİĞÜŞÖÇ','ıiğüşöç')),$6)>0)
        )
      GROUP BY o.id,c.id,cs.id,oa.id,s.id,p.id,ps.id,pk.id,dealer.id ORDER BY o.created_at DESC,o.id DESC LIMIT 100`,[normalized ?? null,before??null,stage??null,from??null,to??null,query])).rows;
  }
  async queueCounts(client: Pick<DatabaseService, 'query'> = this.db) {
    return (await client.query(`SELECT ${orderQueueStatusSql} AS stage,count(*)::int AS count
      FROM orders o LEFT JOIN shipments s ON s.order_id=o.id
      WHERE o.archived_at IS NULL GROUP BY 1`)).rows;
  }
  async watchlist(actor:RequestUser){
    if(actor?.role!=='SUPER_ADMIN')throw new ForbiddenException();
    const result=await this.db.query(`WITH candidates AS (
      SELECT o.id,o.order_number,
        CASE WHEN s.status='IN_TRANSIT' THEN 'transit' ELSE 'preparation' END AS kind,
        CASE WHEN s.status='IN_TRANSIT' THEN s.dispatched_at ELSE o.created_at END AS since
      FROM orders o LEFT JOIN shipments s ON s.order_id=o.id
      WHERE o.archived_at IS NULL AND (${reportOrderStatus})<>'REFUNDED'
        AND NOT ${hasOpenFulfillmentReturn} AND s.tracking_direction_code IS DISTINCT FROM '3'
        AND ((o.status IN ('PROCESSING','PAID') AND (s.id IS NULL OR s.status IN ('PENDING','CREATED','FAILED'))
              AND o.created_at<=now()-interval '24 hours')
          OR (o.status IN ('PROCESSING','SHIPPED') AND s.status='IN_TRANSIT'
              AND s.dispatched_at<=now()-interval '72 hours'))
    ), grouped AS (
      SELECT id,order_number,kind,floor(extract(epoch FROM now()-since)/3600)::int AS hours,
             count(*) OVER(PARTITION BY kind)::int AS total,
             row_number() OVER(PARTITION BY kind ORDER BY since,id) AS position
      FROM candidates
    ) SELECT id,order_number,kind,hours,total FROM grouped WHERE position<=5 ORDER BY kind,position`);
    return result.rows;
  }
  async dashboardSummary() {
    const periodBounds = `WITH today AS (SELECT (now() AT TIME ZONE 'Europe/Istanbul')::date AS day),
        periods AS (
          SELECT bounds.* FROM today CROSS JOIN LATERAL (VALUES
            ('today',day,day),('yesterday',day-1,day-1),('week',day-6,day),
            ('month',date_trunc('month',day::timestamp)::date,day),
            ('year',date_trunc('year',day::timestamp)::date,day),('all',NULL::date,NULL::date)
          ) bounds(period,date_from,date_to)
        )`;
    const withinPeriod = `(p.date_from IS NULL OR o.created_at>=p.date_from::timestamp AT TIME ZONE 'Europe/Istanbul')
      AND (p.date_to IS NULL OR o.created_at<(p.date_to+1)::timestamp AT TIME ZONE 'Europe/Istanbul')`;
    return this.db.transaction(async client=>{
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const clock=await client.query<{generated_at:string}>('SELECT now()::text AS generated_at');
    const [periods, trend, stages, carriers, recent] = await Promise.all([
      client.query(`${periodBounds}, history AS (
          SELECT o.currency,o.created_at,${reportOrderStatus} AS status,${netOrderAmount} AS amount
          FROM orders o WHERE o.archived_at IS NULL
        )
        SELECT p.period,o.currency,count(*)::int AS total_count,
          count(*) FILTER (WHERE o.status NOT IN ('CANCELLED','REFUNDED'))::int AS sales_count,
          COALESCE(SUM(o.amount) FILTER (WHERE o.status NOT IN ('CANCELLED','REFUNDED')),0)::text AS amount
        FROM periods p JOIN history o ON ${withinPeriod}
        GROUP BY p.period,o.currency`),
      client.query(`SELECT date_trunc('day',o.created_at AT TIME ZONE 'Europe/Istanbul') AT TIME ZONE 'Europe/Istanbul' AS created_at,
          o.currency,SUM(${netOrderAmount})::text AS amount
        FROM orders o WHERE o.archived_at IS NULL AND (${reportOrderStatus}) NOT IN ('CANCELLED','REFUNDED')
          AND o.created_at>=(((now() AT TIME ZONE 'Europe/Istanbul')::date-6)::timestamp AT TIME ZONE 'Europe/Istanbul')
          AND o.created_at<(((now() AT TIME ZONE 'Europe/Istanbul')::date+1)::timestamp AT TIME ZONE 'Europe/Istanbul')
        GROUP BY 1,2 ORDER BY 1,2`),
      this.queueCounts(client),
      client.query(`SELECT s.provider,count(*)::int AS count FROM shipments s JOIN orders o ON o.id=s.order_id
        WHERE o.archived_at IS NULL GROUP BY s.provider ORDER BY count DESC,s.provider LIMIT 4`),
      client.query(`${periodBounds}
        SELECT p.period,o.id,o.order_number,o.total_amount,o.currency,o.created_at,
          ${orderQueueStatusSql} AS status,
          COALESCE(NULLIF(trim(concat_ws(' ',c.first_name,c.last_name)),''),NULLIF(trim(cs.contact_name),''),oa.recipient_name) AS customer_name,
          COALESCE(c.email,cs.contact_email) AS customer_email,
          (SELECT COALESCE(SUM(oi.quantity),0)::text FROM order_items oi WHERE oi.order_id=o.id) AS item_count
        FROM periods p CROSS JOIN LATERAL (
          SELECT o.* FROM orders o WHERE o.archived_at IS NULL AND ${withinPeriod}
          ORDER BY o.created_at DESC,o.id DESC LIMIT 5
        ) o
        LEFT JOIN customers c ON c.id=o.customer_id
        LEFT JOIN checkout_sessions cs ON cs.id=o.checkout_id
        LEFT JOIN order_addresses oa ON oa.order_id=o.id
        LEFT JOIN shipments s ON s.order_id=o.id
        ORDER BY p.period,o.created_at DESC,o.id DESC`),
    ]);
    return { generatedAt:new Date(clock.rows[0].generated_at).toISOString(), periods:periods.rows, trend:trend.rows, stages, carriers:carriers.rows, recent:recent.rows };
    });
  }
  async deletionCandidates(actor:RequestUser) {
    if(actor.role!=='SUPER_ADMIN')throw new ForbiddenException('Bu İşlemi Yalnız Müdür Yapabilir');
    return (await this.db.query("SELECT id,order_number,status,total_amount,currency FROM orders WHERE archived_at IS NULL AND status='CANCELLED' ORDER BY created_at DESC,id")).rows;
  }
  async testArchiveCandidate(number:string,actor:RequestUser) {
    if(actor.role!=='SUPER_ADMIN')throw new ForbiddenException('Bu İşlemi Yalnız Müdür Yapabilir');
    if(typeof number!=='string'||!number.trim()||number.length>64)throw new BadRequestException('Geçerli Sipariş Numarası Girin');
    const order=(await this.db.query<{id:string;order_number:string;status:string;total_amount:string;currency:string;paytr_payment_pending:boolean}>(`SELECT id,order_number,status,total_amount,currency,
      ${hasPendingPaytrForm} AS paytr_payment_pending
      FROM orders o WHERE order_number=$1 AND archived_at IS NULL AND status IN ('PENDING_PAYMENT','PAID','PROCESSING')`,[number.trim()])).rows[0];
    if(!order)throw new NotFoundException('Arşivlenebilir Deneme Siparişi Bulunamadı');
    const {paytr_payment_pending,...candidate}=order;
    if(paytr_payment_pending)throw new ConflictException(pendingPaytrArchiveMessage);
    return candidate;
  }
  async archivedOrders(actor:RequestUser) {
    if(actor.role!=='SUPER_ADMIN')throw new ForbiddenException('Bu İşlemi Yalnız Müdür Yapabilir');
    return (await this.db.query('SELECT o.id,o.order_number,o.status,o.total_amount,o.cod_service_fee,o.currency,o.archived_at,o.archive_reason,u.email AS archived_by_email FROM orders o LEFT JOIN users u ON u.id=o.archived_by WHERE o.archived_at IS NOT NULL ORDER BY o.archived_at DESC,o.id')).rows;
  }
  async archiveOrder(id:string,reason:string|null,actor:RequestUser,testOrderNumber?:string) {
    if(actor.role!=='SUPER_ADMIN')throw new ForbiddenException('Bu İşlemi Yalnız Müdür Yapabilir');
    if(reason!==null&&reason.trim().length<3)throw new BadRequestException('Silme Nedeni En Az Üç Karakter Olmalı');
    return this.db.transaction(async client=>{
      const order=(await client.query<{status:string;archived_at:string|null;order_number:string}>('SELECT status,archived_at,order_number FROM orders WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if(!order)throw new NotFoundException('Sipariş Bulunamadı');
      const testArchive=Boolean(testOrderNumber&&testOrderNumber.trim()===order.order_number&&['PENDING_PAYMENT','PAID','PROCESSING'].includes(order.status));
      if(testOrderNumber&&!testArchive)throw new ConflictException('Deneme Sipariş Numarası Veya Durumu Doğrulanamadı');
      if(reason!==null&&order.status!=='CANCELLED'&&!testArchive)throw new ConflictException('Önce Siparişi İptal Edin. Ödeme Ve Stok İşlemleri Tamamlanmadan Silinemez.');
      if((reason!==null)===Boolean(order.archived_at))return {id,replayed:true};
      if(testArchive){
        // PayTR form issuance and callbacks also take the order lock first.
        const pending=await client.query<{blocked:boolean}>(`SELECT ${hasPendingPaytrForm} AS blocked FROM orders o WHERE o.id=$1`,[id]);
        if(pending.rows[0]?.blocked)throw new ConflictException(pendingPaytrArchiveMessage);
      }
      await client.query('UPDATE orders SET archived_at=CASE WHEN $2::text IS NULL THEN NULL ELSE now() END,archived_by=CASE WHEN $2::text IS NULL THEN NULL ELSE $3::uuid END,archive_reason=$2 WHERE id=$1',[id,reason?.trim()??null,actor.id]);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[actor.id,reason===null?'order.list.restored':'order.list.deleted','order',id,JSON.stringify({reason:reason?.trim()??null,testArchive,orderNumber:order.order_number})]);
      return {id,replayed:false};
    });
  }
  async exportLines(orderIds: string[]) {
    if (!orderIds.length || orderIds.length > 100 || orderIds.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) {
      throw new BadRequestException('En Fazla 100 Geçerli Sipariş Seçin.');
    }
    return this.salesReport(undefined, undefined, undefined, undefined, undefined, undefined, [...new Set(orderIds)]);
  }
  async salesReport(dateFrom?:string,dateTo?:string,channel?:string,product?:string,status?:string,customer?:string,orderIds?:string[],currency?:string) {
    const normalized=channel?.trim().toUpperCase()||null; const allowed=['PUBLIC_WEB','ADMIN_ORDER','RETAIL','WHOLESALE','INSTAGRAM','DEALER_PORTAL','MARKETPLACE'];
    if(normalized&&!allowed.includes(normalized)) throw new BadRequestException('Geçersiz satış kanalı');
    if(currency&&!['TRY','USD','EUR'].includes(currency)) throw new BadRequestException('Geçerli Bir Para Birimi Seçin.');
    for (const value of [dateFrom,dateTo]) if (value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10)!==value)) throw new BadRequestException('Geçerli Bir Tarih Seçin');
    if (dateFrom && dateTo && dateFrom > dateTo) throw new BadRequestException('Başlangıç Tarihi Bitiş Tarihinden Sonra Olamaz');
    if (status && !['PENDING_PAYMENT','PAID','PROCESSING','SHIPPED','DELIVERED','CANCELLED','REFUNDED'].includes(status)) throw new BadRequestException('Geçersiz Sipariş Durumu');
    return (await this.db.query(`SELECT o.id,c.id AS customer_id,COALESCE(c.email,cs.contact_email) AS customer_email,oi.id AS item_id,o.order_number,report.status,o.sales_channel,o.marketplace_name,o.total_amount,o.cod_service_fee,o.currency,o.created_at,
      COALESCE(NULLIF(trim(concat_ws(' ',c.first_name,c.last_name)),''),NULLIF(trim(cs.contact_name),''),oa.recipient_name,'Misafir') AS customer_name,
      oi.product_name,oi.sku,oi.quantity,oi.unit_amount,(oi.quantity*oi.unit_amount)::text AS line_total,
      units.net_quantity::int, (units.net_quantity*oi.unit_amount)::text AS net_line_total,
      COALESCE(payment.provider,'') AS payment_method,s.provider AS shipping_provider,s.status AS shipment_status,s.tracking_direction_code
      FROM orders o JOIN order_items oi ON oi.order_id=o.id LEFT JOIN customers c ON c.id=o.customer_id LEFT JOIN checkout_sessions cs ON cs.id=o.checkout_id LEFT JOIN order_addresses oa ON oa.order_id=o.id
      LEFT JOIN shipments s ON s.order_id=o.id
      CROSS JOIN LATERAL (SELECT ${reportOrderStatus} AS status) report
      CROSS JOIN LATERAL (SELECT CASE WHEN report.status IN ('CANCELLED','REFUNDED') THEN 0 ELSE ${netItemQuantity} END AS net_quantity) units
      LEFT JOIN LATERAL (SELECT provider FROM payments WHERE checkout_id=o.checkout_id ORDER BY created_at DESC,id DESC LIMIT 1) payment ON true
      WHERE o.archived_at IS NULL
        AND o.created_at>=COALESCE($1::date::timestamp AT TIME ZONE 'Europe/Istanbul','-infinity'::timestamptz)
        AND o.created_at<COALESCE(($2::date+1)::timestamp AT TIME ZONE 'Europe/Istanbul','infinity'::timestamptz)
        AND ($3::sales_channel_code IS NULL OR o.sales_channel=$3::sales_channel_code)
        AND ($4::text IS NULL OR oi.product_name ILIKE '%'||$4||'%' OR oi.sku ILIKE '%'||$4||'%')
        AND ($5::text IS NULL OR report.status=$5)
        AND ($6::text IS NULL OR concat_ws(' ',c.first_name,c.last_name,cs.contact_name,oa.recipient_name,c.email,cs.contact_email) ILIKE '%'||$6||'%')
        AND ($7::uuid[] IS NULL OR o.id=ANY($7::uuid[]))
        AND ($8::text IS NULL OR o.currency=$8)
      ORDER BY o.created_at DESC,o.order_number,oi.id`,[dateFrom||null,dateTo||null,normalized,product?.trim()||null,status||null,customer?.trim()||null,orderIds??null,currency||null])).rows;
  }
  async specialReport(dateFrom?:string,dateTo?:string,currency='TRY') {
    const period=reportPeriod(30,dateFrom,dateTo,currency),range=[period.dateFrom,period.dateTo,period.currency];
    const bounds=(column:string)=>`${column}>=($1::date::timestamp AT TIME ZONE 'Europe/Istanbul') AND ${column}<(($2::date+1)::timestamp AT TIME ZONE 'Europe/Istanbul')`;
    const cash=`${bounds('t.occurred_at')} AND a.currency=$3`,sales=`${bounds('o.created_at')} AND o.currency=$3 AND o.archived_at IS NULL`,prim=`${bounds('e.created_at')} AND e.currency=$3 AND e.recipient_user_id IS NOT NULL AND (e.entry_kind='REVERSAL' OR e.status<>'PENDING')`;
    const salesStatus = `CROSS JOIN LATERAL (SELECT ${reportOrderStatus} AS status) report`;
    const [summary,products,payments,collections,expenses,stock,channelProducts,commissions]=await Promise.all([
      this.db.query(`WITH cash AS(SELECT COALESCE(SUM(t.amount) FILTER(WHERE t.kind='COLLECTION'),0)::text incoming_transfers,COALESCE(SUM(t.amount) FILTER(WHERE t.kind IN ('EXPENSE','REFUND','COMMISSION','PRIME_EXPENSE')),0)::text expenses FROM finance_transactions t JOIN finance_accounts a ON a.id=t.account_id WHERE ${cash} AND ${realizedCash}),
      sales AS(SELECT COALESCE(SUM(${netOrderAmount}) FILTER(WHERE report.status NOT IN ('CANCELLED','REFUNDED')),0)::text sales FROM orders o ${salesStatus} WHERE ${sales}),
      units AS(SELECT COALESCE(SUM(${netItemQuantity}) FILTER(WHERE report.status NOT IN ('CANCELLED','REFUNDED')),0)::int units_sold FROM order_items oi JOIN orders o ON o.id=oi.order_id ${salesStatus} WHERE ${sales}),
      prim AS(SELECT COALESCE(SUM(e.amount) FILTER(WHERE e.recipient_kind='STAFF' AND e.staff_role IS NULL),0)::text staff_commission,COALESCE(SUM(e.amount) FILTER(WHERE e.recipient_kind='MANAGER' AND e.staff_role IS NULL),0)::text manager_commission,COALESCE(SUM(e.amount) FILTER(WHERE e.staff_role='EXECUTIVE'),0)::text executive_commission,COALESCE(SUM(e.amount) FILTER(WHERE e.staff_role='DIRECTOR'),0)::text director_commission,COALESCE(SUM(e.amount),0)::text commission_total FROM commission_entries e WHERE ${prim}) SELECT * FROM cash CROSS JOIN sales CROSS JOIN units CROSS JOIN prim`,range),
      this.db.query(`SELECT oi.product_name AS label,oi.sku,report.status,COALESCE(SUM(oi.quantity),0)::int quantity,COALESCE(SUM(oi.quantity*oi.unit_amount),0)::text amount FROM order_items oi JOIN orders o ON o.id=oi.order_id ${salesStatus} WHERE ${sales} GROUP BY oi.product_name,oi.sku,report.status ORDER BY SUM(oi.quantity*oi.unit_amount) DESC`,range),
      this.db.query(`SELECT p.provider AS label,p.status,COALESCE(SUM(p.amount),0)::text amount,count(*)::int quantity FROM payments p JOIN orders o ON o.checkout_id=p.checkout_id WHERE ${sales} AND p.currency=$3 GROUP BY p.provider,p.status ORDER BY p.provider,p.status`,range),
      this.db.query(`SELECT a.name AS account_name,COALESCE(t.cost_center,'Departman Yok') AS department,COALESCE(t.payment_status,'PAID') AS status,COALESCE(SUM(t.amount),0)::text amount,count(*)::int quantity FROM finance_transactions t JOIN finance_accounts a ON a.id=t.account_id WHERE t.kind='COLLECTION' AND ${cash} GROUP BY a.id,a.name,t.cost_center,t.payment_status ORDER BY SUM(t.amount) DESC`,range),
      this.db.query(`SELECT t.kind,COALESCE(t.cost_center,'Departman Yok') AS department,COALESCE(t.expense_category,'Kategori Yok') AS category,COALESCE(t.payment_status,'PAID') AS status,COALESCE(SUM(t.amount),0)::text amount,count(*)::int quantity FROM finance_transactions t JOIN finance_accounts a ON a.id=t.account_id WHERE t.kind IN ('EXPENSE','REFUND','COMMISSION','PRIME_EXPENSE') AND ${cash} GROUP BY t.kind,t.cost_center,t.expense_category,t.payment_status ORDER BY SUM(t.amount) DESC`,range),
      this.db.query(`SELECT p.name AS product_name,p.sku,COALESCE(SUM(i.physical_quantity-i.reserved_quantity),0)::int quantity FROM products p LEFT JOIN inventory i ON i.product_id=p.id GROUP BY p.id ORDER BY quantity,p.name`),
      this.db.query(`SELECT o.sales_channel,report.status,oi.product_name,oi.sku,COALESCE(SUM(oi.quantity),0)::int quantity,COALESCE(SUM(oi.quantity*oi.unit_amount),0)::text amount FROM orders o JOIN order_items oi ON oi.order_id=o.id ${salesStatus} WHERE ${sales} GROUP BY o.sales_channel,report.status,oi.product_name,oi.sku ORDER BY SUM(oi.quantity*oi.unit_amount) DESC`,range),
      this.db.query(`SELECT COALESCE(u.email,'Bilinmiyor') AS person,COALESCE(e.staff_role,e.recipient_kind) AS recipient_kind,o.sales_channel,oi.product_name,oi.sku,COALESCE(SUM(oi.quantity) FILTER(WHERE e.entry_kind='EARN'),0)::int quantity,COALESCE(SUM(e.amount) FILTER(WHERE e.entry_kind='EARN'),0)::text earned,COALESCE(SUM(e.amount) FILTER(WHERE e.entry_kind='REVERSAL'),0)::text reversed,COALESCE(SUM(e.amount),0)::text amount FROM commission_entries e LEFT JOIN users u ON u.id=e.recipient_user_id JOIN orders o ON o.id=e.order_id JOIN order_items oi ON oi.id=e.order_item_id WHERE ${prim} GROUP BY e.recipient_user_id,u.email,e.staff_role,e.recipient_kind,o.sales_channel,oi.product_name,oi.sku ORDER BY person,recipient_kind,SUM(e.amount) DESC`,range)
    ]);
    return {...period,stockAsOf:new Date().toISOString(),summary:summary.rows[0]??{},products:products.rows,payments:payments.rows,collections:collections.rows,expenses:expenses.rows,stock:stock.rows,channelProducts:channelProducts.rows,commissions:commissions.rows};
  }
  async listNotes() {
    return (await this.db.query<{id:string;admin_note:string|null}>(
      'SELECT id,admin_note FROM orders WHERE archived_at IS NULL AND admin_note IS NOT NULL ORDER BY created_at DESC,id DESC LIMIT 100',
    )).rows;
  }
  async updateNote(id:string,note:string|undefined,userId:string,expectedNote?:string|null) {
    const value=note?.trim()||null;
    return this.db.transaction(async client=>{
      const order=await client.query<{id:string;admin_note:string|null}>(
        'SELECT id,admin_note FROM orders WHERE id=$1 AND archived_at IS NULL FOR UPDATE',[id],
      );
      if(!order.rows[0])throw new NotFoundException('Aktif sipariş bulunamadı');
      if(order.rows[0].admin_note===value)return order.rows[0];
      if(expectedNote!==undefined&&order.rows[0].admin_note!==expectedNote){
        throw new ConflictException('Sipariş açıklaması başka bir işlemde değişti. Güncel açıklamayı yükleyip taslağınızı kontrol edin.');
      }
      const updated=await client.query<{id:string;admin_note:string|null}>(
        'UPDATE orders SET admin_note=$1 WHERE id=$2 RETURNING id,admin_note',[value,id],
      );
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',
        [userId,'order.admin_note.updated','order',id,JSON.stringify({hasNote:Boolean(value)})],
      );
      return updated.rows[0];
    });
  }
  async invoice(orderId:string) { return (await this.db.query('SELECT * FROM order_invoices WHERE order_id=$1',[orderId])).rows[0]??null; }
  async invoicePdf(orderId: string, expectedProviderId?:string) {
    const invoice = await this.invoice(orderId);
    if(expectedProviderId!==undefined&&invoice?.provider_invoice_id!==expectedProviderId)throw new NotFoundException('Fatura değişti.');
    if (!invoice) throw new NotFoundException('Bu Sipariş İçin Henüz Fatura Hazırlanmamış.');
    if (invoice.provider_status !== 'ISSUED' || !invoice.provider_invoice_id) throw new ConflictException('Fatura Henüz Paraşüt’e Gönderilmemiş. Önce Fatura Hazırlığını Tamamlayın.');
    if (!this.parasut) throw new ServiceUnavailableException('Paraşüt Bağlantısı Kullanılamıyor.');
    return this.parasut.pdf(invoice.provider_invoice_id);
  }
  async createInvoiceDraft(orderId:string,dto:CreateInvoiceDraftDto,actor:RequestUser) {
    const individual=dto.customerType==='INDIVIDUAL';
    if(individual&&!dto.identityNumber) throw new BadRequestException('Bireysel fatura için T.C. kimlik no zorunludur');
    if(!individual&&(!dto.companyName||!dto.taxNumber)) throw new BadRequestException('Kurumsal fatura için firma unvanı ve vergi no zorunludur');
    return this.db.transaction(async client=>{
      const order=await client.query<{status:string}>('SELECT status FROM orders WHERE id=$1 AND archived_at IS NULL FOR UPDATE',[orderId]);
      if(!order.rows[0]) throw new NotFoundException('Sipariş bulunamadı');
      if(['CANCELLED','REFUNDED'].includes(order.rows[0].status)) throw new ConflictException('Kapalı sipariş için fatura taslağı oluşturulamaz');
      const row=await client.query<{id:string}>(`INSERT INTO order_invoices(order_id,customer_type,recipient_name,identity_number,company_name,tax_number,tax_office,billing_address,billing_city,billing_district,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(order_id) DO UPDATE SET customer_type=EXCLUDED.customer_type,recipient_name=EXCLUDED.recipient_name,identity_number=EXCLUDED.identity_number,company_name=EXCLUDED.company_name,tax_number=EXCLUDED.tax_number,tax_office=EXCLUDED.tax_office,billing_address=EXCLUDED.billing_address,billing_city=EXCLUDED.billing_city,billing_district=EXCLUDED.billing_district,provider_status='DRAFT',failure_reason=NULL,updated_at=now() WHERE order_invoices.provider_status IN ('DRAFT','FAILED') RETURNING id`,[orderId,dto.customerType,dto.recipientName.trim(),individual?dto.identityNumber: null,individual?null:dto.companyName!.trim(),individual?null:dto.taxNumber!,individual?null:dto.taxOffice?.trim()||null,dto.billingAddress.trim(),dto.billingCity?.trim()||null,dto.billingDistrict?.trim()||null,actor.id]);
      if(!row.rowCount) throw new ConflictException('Paraşüt’e gönderilmiş fatura taslağı değiştirilemez');
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[actor.id,'invoice.parasut.draft_created','order',orderId,JSON.stringify({invoiceId:row.rows[0].id,customerType:dto.customerType})]); return {id:row.rows[0].id,status:'DRAFT'};
    });
  }
  async issueInvoice(orderId: string, actor: RequestUser) {
    if (!this.parasut) throw new ServiceUnavailableException('Paraşüt bağlantısı kullanılamıyor');
    const result = await this.db.transaction(async client => {
      const order = (await client.query<{ status: string; currency: string; cod_service_fee: string; discount_amount: string; order_number: string; created_at: string; customer_email: string | null }>(`
        SELECT o.status,o.currency,o.cod_service_fee,COALESCE(cs.discount_amount,0)::text AS discount_amount,o.order_number,o.created_at,COALESCE(c.email,cs.contact_email) AS customer_email
        FROM orders o LEFT JOIN customers c ON c.id=o.customer_id LEFT JOIN checkout_sessions cs ON cs.id=o.checkout_id
        WHERE o.id=$1 AND o.archived_at IS NULL FOR UPDATE OF o`, [orderId])).rows[0];
      if (!order) throw new NotFoundException('Sipariş bulunamadı');
      if (['CANCELLED','REFUNDED'].includes(order.status)) throw new ConflictException('Kapalı sipariş için yeni fatura düzenlenemez');
      if (order.currency !== 'TRY') throw new ConflictException('Paraşüt gönderimi şu anda TL siparişler için kullanılabilir.');
      if (Number(order.discount_amount)>0) throw new ConflictException('Kuponlu siparişin indirimli faturasını Paraşüt’te hazırlayın.');
      const invoice = (await client.query<{
        id: string; customer_type: 'INDIVIDUAL' | 'CORPORATE'; recipient_name: string; identity_number: string | null; company_name: string | null; tax_number: string | null; tax_office: string | null; billing_address: string; billing_city: string | null; billing_district: string | null; provider_status: string;
      }>('SELECT * FROM order_invoices WHERE order_id=$1 FOR UPDATE', [orderId])).rows[0];
      if (!invoice) throw new NotFoundException('Önce fatura taslağını kaydedin');
      if (invoice.provider_status === 'ISSUED') throw new ConflictException('Bu fatura zaten Paraşüt’e gönderildi');
      if (invoice.provider_status === 'PENDING_PROVIDER') throw new ConflictException('Fatura gönderiminin sonucu bekleniyor. Paraşüt’teki kaydı kontrol edin.');
      if (!['DRAFT','FAILED'].includes(invoice.provider_status)) throw new ConflictException('Fatura bu durumda gönderilemez');
      const lines = (await client.query<{ product_name: string; quantity: number; unit_amount: string }>('SELECT product_name,quantity,unit_amount FROM order_items WHERE order_id=$1 ORDER BY id', [orderId])).rows;
      if (!lines.length) throw new BadRequestException('Sipariş kalemi bulunamadı');
      if(Number(order.cod_service_fee)>0)lines.push({product_name:'Kapıda Ödeme Hizmet Bedeli',quantity:1,unit_amount:order.cod_service_fee});
      await client.query("UPDATE order_invoices SET provider_status='PENDING_PROVIDER',failure_reason=NULL,updated_at=now() WHERE id=$1", [invoice.id]);
      return { invoice, order, lines };
    });
    let sent: Awaited<ReturnType<ParasutInvoiceProvider['issue']>>;
    try {
      sent = await this.parasut.issue({ customerType: result.invoice.customer_type, recipientName: result.invoice.recipient_name, identityNumber: result.invoice.identity_number, companyName: result.invoice.company_name, taxNumber: result.invoice.tax_number, taxOffice: result.invoice.tax_office, billingAddress: result.invoice.billing_address, billingCity: result.invoice.billing_city, billingDistrict: result.invoice.billing_district, email: result.order.customer_email, orderNumber: result.order.order_number, issueDate: new Intl.DateTimeFormat('sv-SE',{ timeZone:'Europe/Istanbul',year:'numeric',month:'2-digit',day:'2-digit' }).format(new Date(result.order.created_at)), lines: result.lines.map(line => ({ description: line.product_name, quantity: Number(line.quantity), unitPrice: Number(line.unit_amount) })) });
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 1000) : 'Bilinmeyen Paraşüt hatası';
      await this.db.query("UPDATE order_invoices SET provider_status=$2,failure_reason=$3,updated_at=now() WHERE order_id=$1 AND provider_status='PENDING_PROVIDER'",
        [orderId, error instanceof ParasutInvoiceOutcomeUnknown ? 'PENDING_PROVIDER' : 'FAILED', message]);
      throw error;
    }
    await this.db.transaction(async client => {
      await client.query("UPDATE order_invoices SET provider_status='ISSUED',provider_invoice_id=$2,invoice_number=$3,provider_payload=$4,updated_at=now() WHERE order_id=$1", [orderId, sent.providerInvoiceId, sent.invoiceNumber, JSON.stringify(sent.payload)]);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)', [actor.id, 'invoice.parasut.issued', 'order', orderId, JSON.stringify({ providerInvoiceId: sent.providerInvoiceId })]);
    });
    return this.invoice(orderId);
  }
  async reportSummary(days=30,dateFrom?:string,dateTo?:string,currency='TRY',actor?:RequestUser) {
    const period=reportPeriod(days,dateFrom,dateTo,currency),params=[period.dateFrom,period.dateTo,period.currency];
    const start="($1::date::timestamp AT TIME ZONE 'Europe/Istanbul')",end="(($2::date+1)::timestamp AT TIME ZONE 'Europe/Istanbul')";
    const where=`archived_at IS NULL AND created_at>=${start} AND created_at<${end} AND currency=$3`;
    const scoped = `WITH report_orders AS (SELECT o.id,o.created_at,o.total_amount,${netOrderAmount} AS net_amount,o.sales_channel,${reportOrderStatus} AS status FROM orders o WHERE ${where})`;
    return this.db.transaction(async client=>{
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const [totals,statuses,channels,daily,topProducts,financial]=await Promise.all([
      client.query(`${scoped} SELECT count(*)::int order_count,COALESCE(SUM(net_amount) FILTER(WHERE status NOT IN ('CANCELLED','REFUNDED')),0)::text revenue,COALESCE(ROUND(AVG(net_amount) FILTER(WHERE status NOT IN ('CANCELLED','REFUNDED')),2),0)::text average_order FROM report_orders`,params),
      client.query(`${scoped} SELECT status,count(*)::int count,COALESCE(SUM(total_amount),0)::text amount FROM report_orders GROUP BY status ORDER BY count DESC,status`,params),
      client.query(`${scoped} SELECT sales_channel,count(*)::int count,COALESCE(SUM(net_amount) FILTER(WHERE status NOT IN ('CANCELLED','REFUNDED')),0)::text amount FROM report_orders GROUP BY sales_channel ORDER BY SUM(net_amount) FILTER(WHERE status NOT IN ('CANCELLED','REFUNDED')) DESC NULLS LAST,sales_channel`,params),
      client.query(`${scoped} SELECT to_char(day,'YYYY-MM-DD') label,COALESCE(SUM(o.net_amount) FILTER(WHERE o.status NOT IN ('CANCELLED','REFUNDED')),0)::text amount,count(o.id)::int count FROM generate_series($1::date::timestamp,$2::date::timestamp,interval '1 day') day LEFT JOIN report_orders o ON o.created_at>=(day AT TIME ZONE 'Europe/Istanbul') AND o.created_at<((day+interval '1 day') AT TIME ZONE 'Europe/Istanbul') GROUP BY day ORDER BY day`,params),
      client.query(`${scoped} SELECT oi.product_name AS label,oi.sku,SUM(items.quantity)::int count,SUM(items.quantity*oi.unit_amount)::text amount FROM order_items oi JOIN report_orders o ON o.id=oi.order_id CROSS JOIN LATERAL(SELECT ${netItemQuantity} AS quantity) items WHERE o.status NOT IN ('CANCELLED','REFUNDED') AND items.quantity>0 GROUP BY oi.product_name,oi.sku ORDER BY count DESC,SUM(items.quantity*oi.unit_amount) DESC,oi.product_name,oi.sku LIMIT 10`,params),
      client.query(`WITH amounts AS(SELECT COALESCE(SUM(t.amount) FILTER(WHERE ${companyIncome}),0) income,COALESCE(SUM(t.amount) FILTER(WHERE ${companyExpense}),0) expense FROM finance_transactions t JOIN finance_accounts a ON a.id=t.account_id WHERE t.occurred_at>=${start} AND t.occurred_at<${end} AND a.currency=$3 AND ${realizedCash} AND ($4::boolean OR NOT EXISTS(SELECT 1 FROM commission_entries e WHERE e.finance_transaction_id=t.id AND e.staff_role='DIRECTOR' AND e.recipient_user_id<>$5::uuid))) SELECT income::text,expense::text,(income-expense)::text net FROM amounts`,[...params,!actor||actor.role==='SUPER_ADMIN',actor?.id??null])
    ]);
    return {...period,generatedAt:new Date().toISOString(),totals:totals.rows[0],financial:financial.rows[0],statuses:statuses.rows,channels:channels.rows,daily:daily.rows,topProducts:topProducts.rows};
    });
  }
  async operationalSummary(days=30,dateFrom?:string,dateTo?:string) {
    const period=reportPeriod(days,dateFrom,dateTo),bounds=(column:string)=>`${column}>=($1::date::timestamp AT TIME ZONE 'Europe/Istanbul') AND ${column}<(($2::date+1)::timestamp AT TIME ZONE 'Europe/Istanbul')`;
    return (await this.db.query(`SELECT
      (SELECT count(*)::int FROM returns r JOIN orders o ON o.id=r.order_id
        WHERE o.archived_at IS NULL AND r.status NOT IN ('REFUNDED','REJECTED','CANCELLED') AND ${bounds('r.requested_at')}) returns_open,
      (SELECT count(*)::int FROM returns r JOIN orders o ON o.id=r.order_id
        WHERE o.archived_at IS NULL AND r.status='REFUNDED' AND ${bounds('r.completed_at')}) returns_refunded,
      (SELECT count(*)::int FROM shipments s JOIN orders o ON o.id=s.order_id
        WHERE o.archived_at IS NULL AND s.status IN ('CREATED','IN_TRANSIT') AND s.tracking_direction_code IS DISTINCT FROM '3' AND ${bounds('s.created_at')}) shipments_active,
      (SELECT count(*)::int FROM shipments s JOIN orders o ON o.id=s.order_id
        WHERE o.archived_at IS NULL AND s.status='FAILED' AND s.tracking_direction_code IS DISTINCT FROM '3' AND ${bounds('s.updated_at')}) shipments_failed,
      (SELECT count(*)::int FROM shipments s JOIN orders o ON o.id=s.order_id
        WHERE o.archived_at IS NULL AND s.tracking_direction_code='3' AND ${bounds('COALESCE(s.tracking_checked_at,s.updated_at)')}) shipments_returned,
      (SELECT count(*)::int FROM support_tickets t LEFT JOIN orders o ON o.id=t.order_id
        WHERE o.archived_at IS NULL AND t.status IN ('OPEN','IN_PROGRESS','WAITING_CUSTOMER') AND t.due_at<now() AND ${bounds('t.due_at')}) support_overdue`,[period.dateFrom,period.dateTo])).rows[0];
  }
  async detail(id:string) {
    const result=await this.db.query<{contact_name:string|null;contact_email:string|null}>(`SELECT o.id,o.customer_id,dealer.id AS dealer_id,COALESCE(NULLIF(dealer.company_name,''),dealer.contact_name) AS dealer_name,COALESCE(origin.level_name,level.name) AS dealer_level_name,o.order_number,o.status,${reportOrderStatus} AS sales_status,${hasOpenFulfillmentReturn} AS fulfillment_hold,${canCancelOrder} AS can_cancel,o.sales_channel,o.total_amount,o.cod_service_fee,o.currency,o.created_at,COALESCE(c.email,cs.contact_email) AS customer_email,cs.contact_email,cs.contact_name,
      o.archived_at,o.archive_reason,o.admin_note,COALESCE(cs.discount_amount,0)::text AS discount_amount,
      ${orderDeliveryEditable} AS delivery_editable,
      (${orderPriceEditable} AND COALESCE(cs.discount_amount,0)=0) AS price_editable,
      (${orderPriceEditable} AND COALESCE(cs.discount_amount,0)=0
      AND NOT EXISTS(SELECT 1 FROM picking_sessions ps WHERE ps.order_id=o.id AND ps.status<>'OPEN')
      AND NOT EXISTS(SELECT 1 FROM packing_sessions pk JOIN picking_sessions ps ON ps.id=pk.picking_session_id WHERE ps.order_id=o.id)) AS financial_editable
      FROM orders o LEFT JOIN customers c ON c.id=o.customer_id LEFT JOIN checkout_sessions cs ON cs.id=o.checkout_id
      LEFT JOIN LATERAL (
        SELECT metadata->>'dealerId' AS dealer_id, lower(metadata->>'dealerLevelId') AS level_id,
          NULLIF(trim(metadata->>'dealerLevelName'),'') AS level_name
        FROM audit_logs WHERE o.sales_channel='DEALER_PORTAL' AND entity_type='order'
          AND action='order.dealer.created' AND entity_id=o.id::text
        ORDER BY created_at,id LIMIT 1
      ) origin ON true
      LEFT JOIN dealers dealer ON dealer.id::text=lower(origin.dealer_id)
      LEFT JOIN dealer_levels level ON level.id::text=origin.level_id
      WHERE o.id=$1`,[id]);
    if(!result.rows[0]) throw new NotFoundException('Sipariş bulunamadı');
    const [address,items,payments,supportTickets,shipments,returns,activity,fulfillment]=await Promise.all([
      this.db.query<{recipient_name:string;phone:string;city:string;district:string;address_line:string;postal_code:string|null}>('SELECT recipient_name,phone,city,district,address_line,postal_code FROM order_addresses WHERE order_id=$1',[id]),
      this.db.query<{id:string;quantity:number;unit_amount:string}>(`SELECT oi.id,oi.product_name,oi.sku,oi.quantity,oi.unit_amount,oi.currency,
        (${netItemQuantity})::int AS net_quantity,
        CASE WHEN packed.id IS NOT NULL THEN COALESCE(pi.expected_quantity,0) END AS packed_quantity
        FROM order_items oi
        LEFT JOIN LATERAL (
          SELECT ps.id FROM picking_sessions ps JOIN packing_sessions pk ON pk.picking_session_id=ps.id
          WHERE ps.order_id=oi.order_id AND pk.packed_at IS NOT NULL
            AND EXISTS (SELECT 1 FROM picking_items picked WHERE picked.picking_session_id=ps.id)
        ) packed ON true
        LEFT JOIN picking_items pi ON pi.picking_session_id=packed.id AND pi.order_item_id=oi.id
        WHERE oi.order_id=$1 ORDER BY oi.id`,[id]),
      this.db.query<{provider_reference:string}>('SELECT p.id,p.provider,p.status,p.amount,p.currency,p.created_at,p.verified_at,p.provider_reference FROM payments p JOIN orders o ON o.checkout_id=p.checkout_id WHERE o.id=$1 ORDER BY p.created_at DESC',[id]),
      this.db.query('SELECT id,ticket_number,subject,status,priority,created_at FROM support_tickets WHERE order_id=$1 ORDER BY created_at DESC',[id]),
      this.db.query(`SELECT s.id,s.status,s.tracking_number,s.provider,s.created_at,s.provider_reference,s.failure_reason,pk.package_barcode,
        se.description AS last_event_description,se.occurred_at AS last_event_at
        FROM shipments s
        LEFT JOIN LATERAL (
          SELECT pk.package_barcode FROM packing_sessions pk
          JOIN picking_sessions ps ON ps.id=pk.picking_session_id
          WHERE ps.order_id=s.order_id ORDER BY pk.packed_at DESC NULLS LAST LIMIT 1
        ) pk ON true
        LEFT JOIN LATERAL (
          SELECT description,occurred_at FROM shipment_events
          WHERE shipment_id=s.id ORDER BY occurred_at DESC LIMIT 1
        ) se ON true
        WHERE s.order_id=$1 ORDER BY s.created_at DESC`,[id]),
      this.db.query(`SELECT id,status,reason,requested_at,completed_at
        FROM returns WHERE order_id=$1 ORDER BY requested_at DESC`,[id]),
      this.db.query(`SELECT a.action,a.created_at,u.email AS actor_email
        FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id
        WHERE a.entity_type='order' AND a.entity_id=$1 ORDER BY a.created_at DESC LIMIT 100`,[id]),
      this.db.query(`SELECT ps.id AS picking_id,ps.status AS picking_status,ps.created_at AS picking_started_at,ps.completed_at AS picking_completed_at,
        pk.packed_at,pk.package_barcode,s.status AS shipment_status,s.tracking_number,s.tracking_direction_code
        FROM picking_sessions ps
        LEFT JOIN packing_sessions pk ON pk.picking_session_id=ps.id
        LEFT JOIN shipments s ON s.order_id=ps.order_id
        WHERE ps.order_id=$1 ORDER BY ps.created_at DESC,s.created_at DESC LIMIT 1`,[id]),
    ]);
    const edit_version=editVersion(result.rows[0],address.rows[0]??null,items.rows,payments.rows[0]?.provider_reference);
    return {...result.rows[0],address:address.rows[0]??null,items:items.rows,payments:payments.rows.map(({provider_reference,...payment})=>payment),supportTickets:supportTickets.rows,shipments:shipments.rows,returns:returns.rows,activity:activity.rows,fulfillment:fulfillment.rows[0]??null,edit_version};
  }
  async track(number:string,email:string) {
    const result=await this.db.query(`SELECT o.order_number,${orderQueueStatusSql} AS status,o.total_amount,o.cod_service_fee,o.currency,o.created_at,
      CASE WHEN s.tracking_direction_code='3' THEN 'CARRIER_RETURN' ELSE s.status::text END AS shipment_status,
      CASE WHEN s.provider='aras' THEN NULLIF(s.tracking_number,o.order_number) ELSE s.tracking_number END AS tracking_number
      FROM orders o JOIN checkout_sessions cs ON cs.id=o.checkout_id LEFT JOIN shipments s ON s.order_id=o.id
      WHERE o.archived_at IS NULL AND o.order_number=$1 AND lower(cs.contact_email)=lower($2)`,[number.trim(),email.trim()]);
    if(!result.rows[0]) throw new NotFoundException('Sipariş bulunamadı');
    return result.rows[0];
  }
  async cancel(id:string,actor:RequestUser) {
    if(!['ADMIN','SUPER_ADMIN','DEALER'].includes(actor.role)) throw new ForbiddenException('Sipariş iptali için yönetici yetkisi gerekli');
    return this.db.transaction(async client=>{
      const order=(await client.query<{checkout_id:string;status:string;sales_status:string;sales_channel:string}>(
        `SELECT o.checkout_id,o.status,${reportOrderStatus} AS sales_status,o.sales_channel
        FROM orders o WHERE o.id=$1 AND o.archived_at IS NULL FOR UPDATE OF o`,[id])).rows[0];
      if(!order) throw new NotFoundException('Sipariş bulunamadı');
      if(actor.role==='DEALER' && !(await client.query("SELECT 1 FROM audit_logs WHERE entity_id=$1 AND entity_type='order' AND actor_user_id=$2 AND action='order.dealer.created'",[id,actor.id])).rowCount)throw new NotFoundException('Sipariş Bulunamadı');
      if(order.status==='CANCELLED') return {id,status:'CANCELLED',replayed:true};
      if(order.sales_status==='REFUNDED') throw new ConflictException('Tamamen İade Edilmiş Sipariş İptal Edilemez');
      if(!manualCancellationChannels.includes(order.sales_channel)||!manualCancellationStatuses.includes(order.status)) throw new ConflictException('Bu sipariş güvenli iptal kapsamı dışında; iade akışını kullanın');
      // Read again after taking the order lock. A carrier registration or a return
      // approval can commit without changing the order row.
      const returnState=(await client.query<{fulfillment_hold:boolean;sales_status:string;shipment_blocks_cancel:boolean}>(`SELECT
        ${hasShipmentWithFixedDelivery} AS shipment_blocks_cancel,
        ${reportOrderStatus} AS sales_status,${hasOpenFulfillmentReturn} AS fulfillment_hold FROM orders o WHERE o.id=$1`,[id])).rows[0];
      const fulfillmentHold=returnState.fulfillment_hold;
      order.sales_status=returnState.sales_status;
      if(order.sales_status==='REFUNDED') throw new ConflictException('Tamamen İade Edilmiş Sipariş İptal Edilemez');
      if(fulfillmentHold) throw new ConflictException('Onaylı iade süreci tamamlanmadan sipariş iptal edilemez. Önce iade sürecini kontrol edin.');
      if(returnState.shipment_blocks_cancel) throw new ConflictException('Kargo kaydı oluşturulmuş veya sonucu belirsiz sipariş iptal edilemez. Gönderi durumunu kontrol edin.');
      await client.query('SELECT id FROM checkout_sessions WHERE id=$1 FOR UPDATE',[order.checkout_id]);
      const payment=(await client.query<{id:string;status:string;provider:string;paytr_failure_confirmed:boolean;paytr_unstarted:boolean}>(
        `SELECT id,status,provider, (${confirmedPaytrFailure}) AS paytr_failure_confirmed, (${unstartedPanelPaytr}) AS paytr_unstarted FROM payments p WHERE checkout_id=$1 FOR UPDATE OF p`,[order.checkout_id])).rows[0];
      const isCommission=payment?.provider==='dealer_commission'&&payment.status==='SUCCEEDED';
      const failedPaytr=order.status==='PENDING_PAYMENT' && payment?.paytr_failure_confirmed;
      const unstartedPaytr=order.status==='PENDING_PAYMENT' && payment?.paytr_unstarted;
      if(payment?.provider==='paytr' && payment.status==='PENDING' && !unstartedPaytr) throw new ConflictException('PayTR ödeme sonucunu bekleyin. Sonuç kesinleşmeden sipariş iptal edilemez.');
      if(!payment||(!isCommission&&!failedPaytr&&!unstartedPaytr&&(payment.status!=='PENDING'||!manualPaymentProviders.includes(payment.provider)))) throw new ConflictException('Tahsil edilmiş sipariş için iade işlemi gerekli');
      const collected=await client.query('SELECT id FROM finance_transactions WHERE order_id=$1 AND approved_at IS NOT NULL LIMIT 1',[id]);
      if(collected.rowCount) throw new ConflictException('Kısmi tahsilat yapılmış sipariş için iade işlemi gerekli');
      await client.query('SELECT id FROM picking_sessions WHERE order_id=$1 FOR UPDATE',[id]);
      const packed=await client.query('SELECT pk.id FROM packing_sessions pk JOIN picking_sessions ps ON ps.id=pk.picking_session_id WHERE ps.order_id=$1 AND pk.packed_at IS NOT NULL LIMIT 1',[id]);
      if(packed.rowCount) throw new ConflictException('Paketlenmiş sipariş için iade işlemi gerekli');
      const committedInvoice=await client.query("SELECT order_id FROM order_invoices WHERE order_id=$1 AND provider_status IN ('PENDING_PROVIDER','ISSUED') FOR UPDATE",[id]);
      if(committedInvoice.rowCount) throw new ConflictException('Faturası gönderilmiş veya fatura sonucu beklenen sipariş normal iptal edilemez. Önce fatura ve iade sürecini kontrol edin.');
      const reservations=(await client.query<{id:string;product_id:string;warehouse_id:string;quantity:number;status:'ACTIVE'|'CONSUMED'}>(
        "SELECT id,product_id,warehouse_id,quantity,status FROM stock_reservations WHERE reference_type='checkout' AND reference_id=$1 AND status IN ('ACTIVE','CONSUMED') ORDER BY product_id,warehouse_id,id FOR UPDATE",[order.checkout_id])).rows;
      if (reservations.some(reservation => reservation.status === 'CONSUMED')) {
        throw new ConflictException('Bu sipariş için fiziksel stok çıkışı yapılmış. İptal yerine iade işlemini kullanın.');
      }
      let spend:{dealer_id:string;amount:string}|undefined;
      if(isCommission){
        spend=(await client.query<{dealer_id:string;amount:string}>(`
          SELECT s.dealer_id,s.amount FROM dealer_commission_spends s
          JOIN orders o ON o.id=s.order_id
          JOIN payments p ON p.checkout_id=o.checkout_id AND p.id=$2
          WHERE s.order_id=$1 AND s.amount>0 AND s.amount=p.amount AND s.amount=o.total_amount
            AND o.currency='TRY' AND p.currency='TRY' FOR UPDATE OF s`,[id,payment.id])).rows[0];
        if(!spend)throw new ConflictException('Prim kullanımı, ödeme ve sipariş tutarı doğrulanamadı. İptal uygulanmadı.');
        await client.query('SELECT id FROM dealers WHERE id=$1 FOR UPDATE',[spend.dealer_id]);
        const priorRefund=await client.query(`
          SELECT 1 FROM dealer_prim_refunds WHERE order_id=$1
          UNION ALL SELECT 1 FROM return_refunds WHERE payment_id=$2 LIMIT 1`,[id,payment.id]);
        if(priorRefund.rowCount)throw new ConflictException('Bu sipariş için iade kaydı var. İptal yerine iade hareketlerini kontrol edin.');
      }
      let releasedQuantity=0;
      for(const reservation of reservations) {
        const stock=await client.query('UPDATE inventory SET reserved_quantity=reserved_quantity-$1,updated_at=now() WHERE product_id=$2 AND warehouse_id=$3 AND reserved_quantity>=$1 RETURNING product_id',[reservation.quantity,reservation.product_id,reservation.warehouse_id]);
        if(!stock.rowCount) throw new ConflictException('Ayrılan stok doğrulanamadı; iptal uygulanmadı');
        await client.query("UPDATE stock_reservations SET status='RELEASED',released_at=now() WHERE id=$1",[reservation.id]);
        await client.query("INSERT INTO inventory_movements(product_id,warehouse_id,movement_type,quantity_delta,reference_type,reference_id,created_by) VALUES ($1,$2,'RELEASE',0,'order_cancel',$3,$4)",[reservation.product_id,reservation.warehouse_id,id,actor.id]);
        releasedQuantity+=reservation.quantity;
      }
      await client.query("UPDATE picking_sessions SET status='CANCELLED' WHERE order_id=$1 AND status IN ('OPEN','IN_PROGRESS','COMPLETED')",[id]);
      if(spend){
        await client.query('INSERT INTO dealer_prim_refunds(dealer_id,order_id,amount,created_by) VALUES($1,$2,$3,$4)',[spend.dealer_id,id,spend.amount,actor.id]);
      }
      if (!failedPaytr) {
        await client.query('UPDATE payments SET status=$1 WHERE id=$2',[isCommission?'REFUNDED':'FAILED',payment.id]);
        await client.query("UPDATE payment_attempts SET status=$1 WHERE payment_id=$2 AND status IN ('PENDING','SUCCEEDED') AND provider_request_id=(SELECT provider_reference FROM payments WHERE id=$2)",[isCommission?'REFUNDED':'FAILED',payment.id]);
      }
      await client.query("UPDATE checkout_sessions SET status='EXPIRED' WHERE id=$1",[order.checkout_id]);
      await client.query("UPDATE orders SET status='CANCELLED' WHERE id=$1",[id]);
      await client.query("INSERT INTO order_status_history(order_id,status,actor_user_id) VALUES ($1,'CANCELLED',$2)",[id,actor.id]);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,$2,$3,$4,$5)',[actor.id,'order.cancelled','order',id,JSON.stringify({previousStatus:order.status,releasedQuantity})]);
      return {id,status:'CANCELLED',releasedQuantity,replayed:false};
    });
  }
  async updateStatus(id:string,dto:UpdateOrderStatusDto,actor:RequestUser) {
    if(dto.status==='CANCELLED') return this.cancel(id,actor);
    if(!['SUPER_ADMIN','ADMIN','WAREHOUSE'].includes(actor.role)) throw new ForbiddenException('Sipariş operasyonu yetkisi gerekli');
    if (dto.status === 'PROCESSING') {
      const order = (await this.db.query<{status:string}>('SELECT status FROM orders WHERE id=$1 AND archived_at IS NULL',[id])).rows[0];
      if (!order) throw new NotFoundException('Sipariş bulunamadı');
      if (order.status !== 'PROCESSING') throw new ConflictException('Siparişi Hazırla ve Paketle adımlarından ilerletin');
      return {id,status:dto.status};
    }
    if (!this.shipping) throw new ServiceUnavailableException('Kargo işlemleri şu anda kullanılamıyor');
    await this.shipping.updateStatus(id,{status:dto.status==='SHIPPED'?'IN_TRANSIT':'DELIVERED'},actor.id);
    return {id,status:dto.status};
  }
}
