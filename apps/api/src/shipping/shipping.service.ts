import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { MockShippingProvider } from './mock-shipping.provider';
import { ArasShippingProvider, ArasSubmissionUncertainException } from './aras-shipping.provider';
import { ShippingProvider, ShippingProviderResult } from './shipping-provider.interface';
import { assertMockIntegrationAllowed } from '../config/mock-integration-policy';
import { UpdateShipmentStatusDto } from './dto/update-shipment-status.dto';
import { NotificationsService } from '../notifications/notifications.service';
import { CommissionsService } from '../commissions/commissions.service';
import { reportOrderStatus, hasOpenFulfillmentReturn } from '../orders/report-order-status';
import { cents, formatCents } from '../orders/order-pricing';
import type { PoolClient } from 'pg';
interface Address { recipient_name: string; phone: string; city: string; district: string; address_line: string; postal_code: string | null; }
// Prefer the barcode sent to Aras. An old shipment without a recorded barcode is unambiguous only when one packed label exists.
const shipmentBarcode = `(
  SELECT max(pk.package_barcode)
  FROM packing_sessions pk JOIN picking_sessions ps ON ps.id=pk.picking_session_id
  WHERE ps.order_id=o.id AND pk.packed_at IS NOT NULL AND NULLIF(btrim(pk.package_barcode),'') IS NOT NULL
    AND (NULLIF(btrim(s.provider_payload->>'packageBarcode'),'') IS NULL
         OR pk.package_barcode=btrim(s.provider_payload->>'packageBarcode'))
  HAVING count(*)=1
)`;
@Injectable()
export class ShippingService {
  constructor(private readonly db: DatabaseService, private readonly mock: MockShippingProvider, private readonly aras: ArasShippingProvider, private readonly notifications?: NotificationsService,private readonly commissions?:CommissionsService) {}
  private provider(): { name: 'mock' | 'aras'; client: ShippingProvider } {
    if (process.env.SHIPPING_PROVIDER === 'aras') return { name: 'aras', client: this.aras };
    assertMockIntegrationAllowed('SHIPPING_PROVIDER');
    return { name: 'mock', client: this.mock };
  }
  private async remainingCodAmount(client: PoolClient, orderId: string, order: { payment_provider: string; total_amount: string; currency: string }) {
    const { rows: [payment] } = await client.query<{ status: string; verified_at: Date | null; collected: string }>(`
      SELECT p.status,p.verified_at,(SELECT COALESCE(SUM(t.amount),0)::text
        FROM finance_transactions t JOIN finance_accounts fa ON fa.id=t.account_id
        WHERE t.order_id=o.id AND t.kind='COLLECTION' AND t.payment_status='PAID'
          AND t.approved_at IS NOT NULL AND fa.currency=o.currency) AS collected
      FROM orders o JOIN payments p ON p.checkout_id=o.checkout_id
      WHERE o.id=$1 AND p.provider=$2 AND p.amount=o.total_amount AND p.currency=o.currency
      ORDER BY p.created_at DESC,p.id DESC LIMIT 1 FOR UPDATE OF p`, [orderId, order.payment_provider]);
    if (!payment || (payment.status !== 'PENDING' && payment.status !== 'SUCCEEDED' && !(payment.status === 'REFUNDED' && payment.verified_at))) {
      throw new ConflictException('Kapıda tahsilat bakiyesi doğrulanamadı. Aras kaydı açılmadan önce ödeme ve iade kayıtlarını kontrol edin.');
    }
    if (payment.status !== 'PENDING') return 0n;
    const remaining = cents(order.total_amount) - cents(payment.collected);
    if (remaining < 0n || order.currency.trim() !== 'TRY') {
      throw new ConflictException('Kapıda tahsilat tutarı veya para birimi doğrulanamadı.');
    }
    return remaining;
  }
  async status() { const provider = process.env.SHIPPING_PROVIDER === 'aras' ? 'aras' : 'mock'; const fields = ['ARAS_CUSTOMER_CODE','ARAS_SET_ORDER_USERNAME','ARAS_SET_ORDER_PASSWORD','ARAS_SET_ORDER_ENDPOINT']; return { provider, ready: provider === 'aras' && fields.every(field=>Boolean(process.env[field])), missing: provider === 'aras' ? fields.filter(field=>!process.env[field]) : [], tracking:{ configured:Boolean(process.env.ARAS_QUERY_USERNAME&&process.env.ARAS_QUERY_PASSWORD&&process.env.ARAS_CUSTOMER_CODE),enabled:process.env.ARAS_TRACKING_ENABLED==='true',intervalMinutes:5} }; }
  async list() { return (await this.db.query(`SELECT s.id,s.order_id,s.provider,s.tracking_number,s.status,s.label_url,s.label_format,s.failure_reason,s.tracking_checked_at,s.tracking_error,s.tracking_status_code,s.tracking_direction_code,s.created_at,s.updated_at,s.dispatched_at,s.delivered_at,o.order_number,o.status AS order_status,o.total_amount,o.currency,oa.recipient_name,oa.city,oa.district,pk.package_barcode FROM shipments s JOIN orders o ON o.id=s.order_id LEFT JOIN order_addresses oa ON oa.order_id=o.id LEFT JOIN picking_sessions ps ON ps.order_id=o.id LEFT JOIN packing_sessions pk ON pk.picking_session_id=ps.id WHERE o.archived_at IS NULL ORDER BY s.created_at DESC,s.id`)).rows; }
  async readyToShip() { return (await this.db.query(`SELECT o.id AS order_id,o.order_number,o.total_amount,o.currency,oa.recipient_name,oa.city,oa.district,pk.package_barcode
    FROM orders o
    LEFT JOIN order_addresses oa ON oa.order_id=o.id
    LEFT JOIN picking_sessions ps ON ps.order_id=o.id
    LEFT JOIN packing_sessions pk ON pk.picking_session_id=ps.id
    LEFT JOIN shipments s ON s.order_id=o.id
    WHERE o.archived_at IS NULL AND o.status='PROCESSING' AND (${reportOrderStatus})<>'REFUNDED' AND NOT ${hasOpenFulfillmentReturn} AND pk.packed_at IS NOT NULL AND pk.package_barcode IS NOT NULL AND s.id IS NULL
    ORDER BY o.created_at ASC LIMIT 100`)).rows; }
  async detail(orderId: string) { const shipment=await this.db.query(`SELECT s.id,s.order_id,s.provider,s.tracking_number,s.status,s.label_url,s.label_format,s.failure_reason,s.tracking_checked_at,s.tracking_error,s.tracking_status_code,s.tracking_direction_code,s.created_at,s.updated_at,s.dispatched_at,s.delivered_at,o.order_number,o.status AS order_status,pk.package_barcode FROM shipments s JOIN orders o ON o.id=s.order_id LEFT JOIN picking_sessions ps ON ps.order_id=o.id LEFT JOIN packing_sessions pk ON pk.picking_session_id=ps.id WHERE s.order_id=$1`,[orderId]); if(!shipment.rows[0]) return null; const events=await this.db.query('SELECT id,status,provider_event_id,description,occurred_at FROM shipment_events WHERE shipment_id=$1 ORDER BY occurred_at DESC,id DESC',[shipment.rows[0].id]); return {...shipment.rows[0],events:events.rows}; }
  async updateStatus(orderId:string,dto:UpdateShipmentStatusDto,userId:string|null,observation?:{reference:string;eventId:string;code:string;direction:string;trackingNumber?:string|null;leaseToken?:string}){
    const changed=await this.db.transaction(async client=>{
      const result=await client.query<{id:string;status:string;order_status:string;sales_status?:string;fulfillment_hold?:boolean;contact_email:string|null;order_number:string;provider:string;provider_reference:string|null;tracking_direction_code:string|null;tracking_status_code:string|null;tracking_number:string|null}>(`SELECT s.id,s.status,s.provider,s.provider_reference,s.tracking_direction_code,s.tracking_status_code,s.tracking_number,o.status AS order_status,${reportOrderStatus} AS sales_status,${hasOpenFulfillmentReturn} AS fulfillment_hold,cs.contact_email,o.order_number FROM shipments s JOIN orders o ON o.id=s.order_id LEFT JOIN checkout_sessions cs ON cs.id=o.checkout_id WHERE s.order_id=$1 AND o.archived_at IS NULL FOR UPDATE OF s,o`,[orderId]);
      const shipment=result.rows[0];if(!shipment)throw new NotFoundException('Gönderi Kaydı Bulunamadı');
      if(shipment.sales_status==='REFUNDED')throw new ConflictException('Tamamen iade edilmiş siparişin kargo akışı ilerletilemez.');
      // Keep lease ownership stable until shipment and order changes commit.
      if(observation?.leaseToken&&!(await client.query("SELECT 1 FROM background_job_leases WHERE name='trex.aras.tracking' AND owner_token=$1 AND lease_until>clock_timestamp() FOR SHARE",[observation.leaseToken])).rowCount)throw new ConflictException('Aras takip çalışma süresi doldu. Yeni kontrolden gelen durum kullanılacak.');
      if(!observation&&shipment.provider==='aras'&&process.env.ARAS_TRACKING_ENABLED==='true'&&process.env.ARAS_QUERY_USERNAME&&process.env.ARAS_QUERY_PASSWORD&&['IN_TRANSIT','DELIVERED','FAILED'].includes(dto.status))throw new ConflictException('Aras Takip Aktif. Gönderi Durumu Aras Üzerinden Güncellenir.');
      if(observation&&!['PROCESSING','SHIPPED'].includes(shipment.order_status)&&!(shipment.status==='DELIVERED'&&shipment.order_status==='DELIVERED')&&!(shipment.status==='CANCELLED'&&shipment.order_status==='CANCELLED'))throw new ConflictException('Sipariş Kargo Takibine Uygun Değil');
      if(observation && (shipment.provider!=='aras'||shipment.provider_reference!==observation.reference))throw new ConflictException('Aras Gönderi Bağlantısı Değişmiş');
      // A fresh leased confirmation may repair order state. Replaying an old
      // terminal shipment must not award commissions or send delivery messages again.
      const reconcileDelivered=Boolean(observation?.leaseToken&&shipment.status==='DELIVERED'&&dto.status==='DELIVERED'&&observation.code==='6'&&['1','2'].includes(observation.direction)&&['PROCESSING','SHIPPED'].includes(shipment.order_status));
      if(observation?.leaseToken&&shipment.status==='DELIVERED'&&['PROCESSING','SHIPPED'].includes(shipment.order_status)&&!reconcileDelivered)throw new ConflictException('Aras eski teslim kaydını yeniden doğrulamadı. Son kayıtlı durum korunuyor.');
      if(observation && (['DELIVERED','CANCELLED'].includes(shipment.status) || shipment.tracking_direction_code==='3')&&!reconcileDelivered)return {id:shipment.id,status:shipment.status};
      if(shipment.tracking_direction_code==='3')throw new ConflictException('Aras tarafından iade bildirilen gönderinin durumu değiştirilemez');
      const replayed=shipment.status===dto.status;
      if(!observation&&!replayed&&dto.status==='IN_TRANSIT'){
        // Re-read the return state after acquiring the order lock.
        const current=(await client.query<{sales_status:string;fulfillment_hold:boolean}>(`
          SELECT ${reportOrderStatus} AS sales_status,${hasOpenFulfillmentReturn} AS fulfillment_hold FROM orders o WHERE o.id=$1
        `,[orderId])).rows[0];
        if(!current||current.sales_status==='REFUNDED')throw new ConflictException('Tamamen iade edilmiş siparişin kargo akışı ilerletilemez.');
        if(current.fulfillment_hold)throw new ConflictException('Onaylı iade süreci tamamlanmadan sipariş kargoya verilemez.');
      }
      const allowed:Record<string,string[]>={CREATED:['IN_TRANSIT','FAILED','CANCELLED'],IN_TRANSIT:['DELIVERED','FAILED'],FAILED:[],DELIVERED:[],CANCELLED:[]};
      if(!replayed&&!allowed[shipment.status]?.includes(dto.status)&&!(observation&&['CREATED','FAILED'].includes(shipment.status)&&['IN_TRANSIT','DELIVERED','FAILED'].includes(dto.status)))throw new ConflictException('Bu Gönderi Durum Geçişine İzin Verilmiyor');
      const nextOrder=dto.status==='IN_TRANSIT'?'SHIPPED':dto.status==='DELIVERED'?'DELIVERED':null;
      if(nextOrder&& !['PROCESSING','SHIPPED','DELIVERED'].includes(shipment.order_status))throw new ConflictException('Ödeme Ve Hazırlık Kontrolü Tamamlanmadan Kargo İlerletilemez');
      if(nextOrder&&shipment.order_status!==nextOrder){
        if(shipment.order_status==='DELIVERED')throw new ConflictException('Teslim Edilmiş Sipariş Geri Alınamaz');
        await client.query('UPDATE orders SET status=$1 WHERE id=$2',[nextOrder,orderId]);
        await client.query('INSERT INTO order_status_history(order_id,status,actor_user_id) VALUES($1,$2,$3)',[orderId,nextOrder,userId]);
      }
      if(reconcileDelivered)await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[userId,'shipment.aras.order_reconciled','shipment',shipment.id,JSON.stringify({orderId,fromOrderStatus:shipment.order_status,toOrderStatus:'DELIVERED',reference:observation!.reference,code:observation!.code,financialEntriesRecalculated:false})]);
      if(!replayed){
        await client.query("UPDATE shipments SET status=$1::shipment_status,dispatched_at=CASE WHEN $1::shipment_status='IN_TRANSIT' THEN COALESCE(dispatched_at,now()) ELSE dispatched_at END,delivered_at=CASE WHEN $1::shipment_status='DELIVERED' THEN COALESCE(delivered_at,now()) ELSE delivered_at END,failure_reason=CASE WHEN $1::shipment_status='FAILED' THEN COALESCE($2,failure_reason,'Teslimat Sorunu') ELSE NULL END,updated_at=now() WHERE id=$3",[dto.status,dto.description?.trim()||null,shipment.id]);
        await client.query('INSERT INTO shipment_events(shipment_id,status,provider_event_id,description) VALUES($1,$2,$3,$4) ON CONFLICT(shipment_id,provider_event_id) DO NOTHING',[shipment.id,dto.status,observation?.eventId??('manual:'+dto.status+':'+Date.now()),dto.description?.trim()||'Yönetim Panelinden Durum Güncellendi']);
        await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[userId,observation?'shipment.aras.synced':'shipment.status_updated','shipment',shipment.id,JSON.stringify({from:shipment.status,to:dto.status})]);
      }
      if(dto.status==='DELIVERED'&&!replayed&&this.commissions){
        await this.commissions.awardForDeliveredOrder(orderId,userId,client);
        const dealer=(await client.query<{dealer_id:string}>("SELECT COALESCE((a.metadata->>'dealerId')::uuid,dua.dealer_id) AS dealer_id FROM audit_logs a LEFT JOIN dealer_user_accounts dua ON dua.user_id=a.actor_user_id WHERE a.entity_type='order' AND a.entity_id=$1 AND a.action IN ('order.dealer.created','order.admin.created') ORDER BY a.created_at LIMIT 1",[orderId])).rows[0];
        if(dealer?.dealer_id){const items=await client.query<{id:string;product_id:string;quantity:number}>('SELECT id,product_id,quantity FROM order_items WHERE order_id=$1 ORDER BY id',[orderId]);for(const item of items.rows)await this.commissions.confirmForOrderItem({dealerId:dealer.dealer_id,orderId,orderItemId:item.id,productId:item.product_id,quantity:item.quantity},client);}
      }
      if(observation){
        if(replayed)await client.query('INSERT INTO shipment_events(shipment_id,status,provider_event_id,description) VALUES($1,$2,$3,$4) ON CONFLICT(shipment_id,provider_event_id) DO NOTHING',[shipment.id,dto.status,observation.eventId,dto.description]);
        await client.query('UPDATE shipments SET tracking_checked_at=now(),tracking_error=NULL,tracking_status_code=$1,tracking_direction_code=$2,tracking_number=COALESCE($4,tracking_number) WHERE id=$3',[observation.code,observation.direction,shipment.id,observation.trackingNumber??null]);
      }
      const notification = dto.status==='IN_TRANSIT'?'SHIPPED':dto.status==='DELIVERED'?'DELIVERED':dto.status==='FAILED'?'DELIVERY_EXCEPTION':null;
      if(notification && !replayed) await this.notifications?.recordOrderStatus(shipment.contact_email,shipment.order_number,notification,client);
      const trackingChanged=!replayed||Boolean(nextOrder&&shipment.order_status!==nextOrder)||
        Boolean(observation&&(observation.code!==shipment.tracking_status_code||
          observation.direction!==shipment.tracking_direction_code||
          (observation.trackingNumber!=null&&observation.trackingNumber!==shipment.tracking_number)));
      return {id:shipment.id,status:dto.status,trackingChanged};
    });
    return {id:changed.id,status:changed.status,...(observation?.leaseToken?{trackingChanged:'trackingChanged' in changed&&changed.trackingChanged}:{})};
  }
  async verifyArasRegistration(orderId: string) {
    const result = await this.db.query<{
      provider:string; provider_reference:string|null; package_barcode:string|null;
      registered_package_barcode:string|null; order_number:string; order_id:string;
    }>(`SELECT s.provider,s.provider_reference,o.id AS order_id,o.order_number,
      NULLIF(btrim(s.provider_payload->>'packageBarcode'),'') AS registered_package_barcode,
      ${shipmentBarcode} AS package_barcode
      FROM shipments s JOIN orders o ON o.id=s.order_id
      WHERE s.order_id=$1 AND o.archived_at IS NULL AND o.status<>'CANCELLED' AND s.status<>'CANCELLED'`,[orderId]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException('Etkin kargo kaydı bulunamadı.');
    if (row.provider!=='aras') throw new ConflictException('Bu Kayıt Aras Gönderisi Değil');
    if (!row.package_barcode?.trim()) {
      throw new ConflictException(row.registered_package_barcode
        ? 'Aras’a kaydedilen parça barkodu bu siparişin paketleme kayıtlarında bulunamadı.'
        : 'Paket barkodu eksik veya birden fazla paket kaydı var. Paketleme kaydını kontrol edin.');
    }
    const integrationCode = row.provider_reference?.trim() || (row.order_id && this.aras.integrationCodeFor(row.order_id));
    if (!integrationCode) throw new ConflictException('Aras entegrasyon kodu kaydedilmemiş.');
    const found=await this.aras.verifyRegisteredShipment(integrationCode,row.package_barcode);
    return {orderNumber:row.order_number,integrationCode,packageBarcode:row.package_barcode,found,checkedAt:new Date().toISOString()};
  }
  private async assertRegistrationAllowed(client:PoolClient,orderId:string) {
    // Read return rows after the order lock is held, including returns approved while it was waiting.
    const current=(await client.query<{sales_status:string;fulfillment_hold:boolean}>(`
      SELECT ${reportOrderStatus} AS sales_status,${hasOpenFulfillmentReturn} AS fulfillment_hold FROM orders o WHERE o.id=$1
    `,[orderId])).rows[0];
    if(!current)throw new NotFoundException('Kargolanabilir sipariş bulunamadı.');
    if(current.sales_status==='REFUNDED')throw new ConflictException('Tamamen iade edilmiş sipariş için kargo kaydı oluşturulamaz.');
    if(current.fulfillment_hold)throw new ConflictException('Onaylı iade süreci tamamlanmadan yeni kargo kaydı oluşturulamaz.');
  }

  async create(orderId: string, userId?: string) {
    const result = await this.db.transaction(async client => {
      const locked = await client.query<{locked:boolean}>(`SELECT pg_try_advisory_xact_lock(hashtextextended('trex.shipment:' || $1::uuid::text,0)) AS locked`,[orderId]);
      if (!locked.rows[0]?.locked) throw new ConflictException('Bu Siparişin Kargo Kaydı Şu Anda İşleniyor.');
      const existing = await client.query<{ id: string; status: string; tracking_number: string | null;provider:string;provider_reference:string|null;provider_payload:unknown;package_barcode:string|null;order_number:string;order_status:string;tracking_direction_code:string|null }>(`SELECT s.id,s.status,s.tracking_number,s.provider,s.provider_reference,s.provider_payload,s.tracking_direction_code,o.order_number,o.status AS order_status,${shipmentBarcode} AS package_barcode FROM shipments s JOIN orders o ON o.id=s.order_id WHERE s.order_id=$1 AND o.archived_at IS NULL FOR UPDATE OF s,o`, [orderId]);
      if(existing.rows[0])await this.assertRegistrationAllowed(client,orderId);
      if (existing.rows[0]?.tracking_direction_code === '3') throw new ConflictException('Aras tarafından iade bildirilen gönderi yeniden kaydedilemez. İade işlemlerini kontrol edin.');
      if (existing.rows[0]?.status === 'CREATED') {
        const row=existing.rows[0];
        if(row.provider!=='aras')return {value:{shipmentId:row.id,trackingNumber:row.tracking_number===row.order_number?null:row.tracking_number,replayed:true}};
        if(!row.provider_reference||!row.package_barcode)throw new ConflictException('Aras gönderi kaydı mevcut ancak doğrulama bilgisi eksik. Yeni gönderim yapılmadı.');
        if(await this.aras.verifyRegisteredShipment(row.provider_reference,row.package_barcode))return {value:{shipmentId:row.id,trackingNumber:row.tracking_number===row.order_number?null:row.tracking_number,replayed:true}};
        throw new ConflictException('Aras gönderi kaydı sorguda henüz görünmüyor. Mevcut kayıt korundu; yeni gönderim yapılmadı.');
      }
      if(existing.rows[0]?.status==='FAILED'&&existing.rows[0].provider==='aras'&&this.isRegistrationPending(existing.rows[0].provider_payload)){
        const row=existing.rows[0];
        if(row.order_status!=='PROCESSING')throw new ConflictException('Aras gönderim denemesi doğrulanmayı bekliyor ancak sipariş hazırlık durumunda değil. Yeni gönderim yapılmadı.');
        if(!row.provider_reference||!row.package_barcode)throw new ConflictException('Aras gönderim denemesi belirsiz. Önce MÖK ve paket barkodunu kontrol edin; yeni gönderim yapılmadı.');
        if(!await this.aras.verifyRegisteredShipment(row.provider_reference,row.package_barcode))throw new ConflictException('Aras gönderim yanıtı belirsiz ve kayıt henüz sorguda görünmüyor. Durum yeniden kontrol edilmeli; yeni gönderim yapılmadı.');
        await client.query("UPDATE shipments SET status='CREATED',failure_reason=NULL,provider_payload=COALESCE(provider_payload,'{}'::jsonb)||$2::jsonb,updated_at=now() WHERE id=$1",[row.id,JSON.stringify({registrationPending:false,registrationVerified:true})]);
        await client.query("INSERT INTO shipment_events(shipment_id,status,provider_event_id,description) VALUES($1,'CREATED',$2,$3) ON CONFLICT(shipment_id,provider_event_id) DO NOTHING",[row.id,`aras-verified:${row.provider_reference}`,'Aras gönderi kaydı yeniden sorgulanarak doğrulandı']);
        await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[userId??null,'shipment.aras.registration_recovered','shipment',row.id,JSON.stringify({orderId,reference:row.provider_reference,packageBarcode:row.package_barcode})]);
        return {value:{shipmentId:row.id,trackingNumber:row.tracking_number===row.order_number?null:row.tracking_number,replayed:true}};
      }
      if(existing.rows[0]&&!['CREATED','FAILED'].includes(existing.rows[0].status))throw new ConflictException('Bu Gönderi Durumunda Yeni Kargo Kaydı Oluşturulamaz');
      const order = await client.query<{ id: string; order_number:string; total_amount:string; currency:string; payment_provider:string }>(`SELECT o.id,o.order_number,o.total_amount,o.currency,(SELECT p.provider FROM payments p WHERE p.checkout_id=o.checkout_id ORDER BY p.created_at DESC,id DESC LIMIT 1) AS payment_provider FROM orders o WHERE o.id=$1 AND o.archived_at IS NULL AND o.status='PROCESSING' FOR UPDATE OF o`, [orderId]); if (!order.rows[0]) throw new NotFoundException('Kargolanabilir sipariş bulunamadı. Sipariş önce paketleme adımını tamamlamalıdır.');
      if (order.rows[0].payment_provider==='marketplace') throw new ConflictException('Bu siparişin gönderimi mağazanın kargo etiketi üzerinden yürütülür.');
      if(!existing.rows[0])await this.assertRegistrationAllowed(client,orderId);
      const address = await client.query<Address>('SELECT recipient_name,phone,city,district,address_line,postal_code FROM order_addresses WHERE order_id=$1', [orderId]); if (!address.rows[0]) throw new ConflictException('Sipariş teslimat adresi bulunamadı');
      const packed = await client.query<{ package_barcode: string | null }>(`SELECT pk.package_barcode FROM packing_sessions pk JOIN picking_sessions ps ON ps.id=pk.picking_session_id WHERE ps.order_id=$1 AND pk.packed_at IS NOT NULL ORDER BY pk.packed_at DESC LIMIT 1`, [orderId]);
      if (!packed.rows[0]?.package_barcode) throw new ConflictException('Kargo kaydı için paketleme tamamlanmalı ve paket barkodu oluşturulmuş olmalı');
      const configured = this.provider();
      const orderData = order.rows[0];
      const isCod = ['cash_on_delivery_cash', 'cash_on_delivery_card'].includes(orderData.payment_provider);
      const codAmount = isCod ? await this.remainingCodAmount(client, orderId, orderData) : null;
      let created: ShippingProviderResult;
      try {
        created = await configured.client.createShipment({ paymentProvider:codAmount === 0n ? undefined : orderData.payment_provider, totalAmount:codAmount === null ? orderData.total_amount : formatCents(codAmount), currency:orderData.currency, orderId, orderNumber:orderData.order_number, recipientName: address.rows[0].recipient_name, phone: address.rows[0].phone, city: address.rows[0].city, district: address.rows[0].district, addressLine: address.rows[0].address_line, postalCode:address.rows[0].postal_code, packageBarcode: packed.rows[0].package_barcode });
      } catch (error) {
        const message=error instanceof Error ? error.message : 'Bilinmeyen kargo sağlayıcı hatası';
        const uncertain=error instanceof ArasSubmissionUncertainException&&configured.name==='aras';
        const providerReference=uncertain?error.integrationCode:null;
        const providerPayload=uncertain?JSON.stringify({registrationPending:true,packageBarcode:packed.rows[0].package_barcode,registrationAttemptedAt:new Date().toISOString()}):null;
        await client.query("INSERT INTO shipments (order_id,provider,status,failure_reason,provider_reference,provider_payload) VALUES ($1,$2,'FAILED',$3,$4,$5) ON CONFLICT (order_id) DO UPDATE SET failure_reason=EXCLUDED.failure_reason,provider_reference=COALESCE(EXCLUDED.provider_reference,shipments.provider_reference),provider_payload=COALESCE(EXCLUDED.provider_payload,shipments.provider_payload),updated_at=now() WHERE shipments.status IN ('CREATED','FAILED')", [orderId,configured.name,message,providerReference,providerPayload]);
        await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,$2,$3,$4,$5)',[userId??null,'shipment.creation_failed','order',orderId,JSON.stringify({provider:configured.name,error:message})]);
        return {error};
      }
      const shipment = await client.query<{ id: string }>(`INSERT INTO shipments (order_id,provider,tracking_number,status,provider_reference,label_url,label_format,provider_payload) VALUES ($1,$2,$3,'CREATED',$4,$5,$6,$7) ON CONFLICT (order_id) DO UPDATE SET provider=EXCLUDED.provider,tracking_number=EXCLUDED.tracking_number,status='CREATED',provider_reference=EXCLUDED.provider_reference,label_url=EXCLUDED.label_url,label_format=EXCLUDED.label_format,provider_payload=EXCLUDED.provider_payload,failure_reason=NULL,updated_at=now() WHERE shipments.status IN ('CREATED','FAILED') RETURNING id`, [orderId, configured.name, created.trackingNumber, created.reference,created.labelUrl??null,created.labelFormat??null,created.payload?JSON.stringify(created.payload):null]);
      if (!shipment.rows[0]) throw new ConflictException('Gönderi Durumu Değişti. Ekranı Yenileyin.');
      await client.query("INSERT INTO shipment_events (shipment_id,status,provider_event_id,description) VALUES ($1,'CREATED',$2,$3) ON CONFLICT DO NOTHING", [shipment.rows[0].id, created.reference,configured.name==='aras'?'Aras Kargo gönderi kaydı oluşturuldu':'Deneme kargo gönderi kaydı oluşturuldu']);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,$2,$3,$4,$5)',[userId??null,'shipment.created','shipment',shipment.rows[0].id,JSON.stringify({provider:configured.name,orderId,trackingNumber:created.trackingNumber,cashOnDeliveryAmount:codAmount===null?undefined:formatCents(codAmount)})]);
      return {value:{shipmentId: shipment.rows[0].id, trackingNumber: created.trackingNumber, labelUrl:created.labelUrl, replayed:false}};
    });
    if ('error' in result) throw result.error;
    return result.value;
  }
  private isRegistrationPending(value:unknown):boolean{
    let parsed=value;
    if(typeof parsed==='string'){try{parsed=JSON.parse(parsed);}catch{return false;}}
    return Boolean(parsed&&typeof parsed==='object'&&(parsed as {registrationPending?:unknown}).registrationPending===true);
  }
}
