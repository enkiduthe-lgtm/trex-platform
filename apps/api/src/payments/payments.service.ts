import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { DatabaseService } from '../database/database.service';
import { MockPaymentProvider } from './mock-payment.provider';
import { assertMockIntegrationAllowed } from '../config/mock-integration-policy';
import { PaytrCallbackDto } from './dto/paytr-callback.dto';
import { PaytrPaymentProvider } from './paytr-payment.provider';
import { nextOrderNumber } from '../orders/order-number';
import { cents, codFee, formatCents } from '../orders/order-pricing';

import {snapshotShares} from '../dealers/order-shares';
@Injectable()
export class PaymentsService {
  constructor(private readonly db: DatabaseService, private readonly provider: MockPaymentProvider, private readonly paytr?: PaytrPaymentProvider) {}
  private async releaseFailedStoreCart(client:PoolClient,paymentId:string){
    const {rows:[cart]}=await client.query<{id:string}>(`SELECT s.id FROM checkout_sessions s
      JOIN payments p ON p.checkout_id=s.id
      WHERE p.id=$1 AND p.provider='paytr' AND p.status='FAILED'
      AND s.referral_dealer_id IS NOT NULL AND s.status='OPEN'
      AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.checkout_id=s.id)
      FOR UPDATE OF s`,[paymentId]);
    if(!cart)return;
    const held=await client.query<{id:string;product_id:string;warehouse_id:string;quantity:number}>(`SELECT id,product_id,warehouse_id,quantity
      FROM stock_reservations WHERE reference_type='checkout' AND reference_id=$1 AND status='ACTIVE'
      ORDER BY product_id,warehouse_id,id FOR UPDATE`,[cart.id]);
    for(const r of held.rows){
      const stock=await client.query(`UPDATE inventory SET reserved_quantity=reserved_quantity-$1,updated_at=now()
        WHERE product_id=$2 AND warehouse_id=$3 AND reserved_quantity>=$1 RETURNING product_id`,[r.quantity,r.product_id,r.warehouse_id]);
      if(!stock.rowCount)throw new ConflictException('Ayrılan stok doğrulanamadı.');
      await client.query("UPDATE stock_reservations SET status='RELEASED',released_at=now() WHERE id=$1",[r.id]);
      await client.query(`INSERT INTO inventory_movements(product_id,warehouse_id,movement_type,quantity_delta,reference_type,reference_id)
        VALUES($1,$2,'RELEASE',0,'stock_reservation',$3)`,[r.product_id,r.warehouse_id,r.id]);
    }
    await client.query("UPDATE checkout_sessions SET status='EXPIRED' WHERE id=$1",[cart.id]);
  }
  async storeStatus(checkoutId:string,guestKey:string){
    const {rows:[row]}=await this.db.query<{provider:string|null;status:string|null;order_number:string|null;order_status:string|null;payable:boolean}>(
      `SELECT p.provider,p.status,o.order_number,o.status AS order_status,(s.status='OPEN' AND s.expires_at>now()) AS payable
       FROM checkout_sessions s JOIN carts c ON c.id=s.cart_id
       LEFT JOIN payments p ON p.checkout_id=s.id
       LEFT JOIN orders o ON o.checkout_id=s.id AND o.archived_at IS NULL
       WHERE s.id=$1 AND s.referral_dealer_id IS NOT NULL AND c.session_key_hash=$2`,
      [checkoutId,createHash('sha256').update(guestKey).digest('hex')]);
    if(!row)throw new NotFoundException('Ödeme bulunamadı.');
    if(!row.provider)return {status:row.payable?'NOT_STARTED':'EXPIRED'};
    const manualMethod=row.provider==='bank_transfer'?'TRANSFER':
      ['cash_on_delivery_cash','cash_on_delivery'].includes(row.provider)?'COD':null;
    if(manualMethod){
      if(!row.order_number||!row.order_status||['CANCELLED','REFUNDED'].includes(row.order_status)
        ||!['PENDING','SUCCEEDED'].includes(row.status??''))return {status:'REVIEW'};
      return {status:'ORDER_CREATED',orderNumber:row.order_number,method:manualMethod,
        awaitingTransfer:manualMethod==='TRANSFER'&&row.order_status==='PENDING_PAYMENT'&&row.status==='PENDING'};
    }
    if(row.provider!=='paytr')return {status:'REVIEW'};
    if(row.status==='SUCCEEDED'&&row.order_number)return {status:'PAID',orderNumber:row.order_number};
    if(row.status==='FAILED')return {status:'FAILED'};
    return {status:row.status==='PENDING'&&row.payable?'PENDING':'REVIEW'};
  }

  async initialize(checkoutId: string, guestKey: string, userIp = '127.0.0.1') {
    const usePaytr = process.env.PAYMENT_PROVIDER === 'paytr'; if (!usePaytr) assertMockIntegrationAllowed('PAYMENT_PROVIDER');
    const checkout = await this.db.query<{ id: string; total_amount: string; currency: string }>("SELECT s.id,s.total_amount,s.currency FROM checkout_sessions s JOIN carts c ON c.id=s.cart_id WHERE s.id=$1 AND s.status='OPEN' AND s.expires_at>now() AND c.session_key_hash=$2", [checkoutId,createHash('sha256').update(guestKey).digest('hex')]);
    if (!checkout.rows[0]) throw new NotFoundException('Open checkout not found');
    const existing = await this.db.query<{ id: string; provider_reference: string; status: string }>('SELECT id,provider_reference,status FROM payments WHERE checkout_id=$1', [checkoutId]);
    if (existing.rows[0]) return { paymentId: existing.rows[0].id, providerReference: existing.rows[0].provider_reference, status: existing.rows[0].status };
    const external = usePaytr ? await this.initializePaytr(checkoutId, checkout.rows[0].total_amount, checkout.rows[0].currency, userIp) : await this.provider.initialize({ amount: checkout.rows[0].total_amount, currency: checkout.rows[0].currency, reference: checkoutId });
    return this.db.transaction(async client => {
    const payable = await client.query("SELECT id FROM checkout_sessions WHERE id=$1 AND status='OPEN' AND expires_at>now() FOR UPDATE", [checkoutId]);
    if (!payable.rows[0]) throw new ConflictException('Ödeme başlatılırken sepetin süresi doldu. Sepetinizi yeniden doğrulayın.');
    const concurrent = await client.query<{ id: string; provider_reference: string; status: string }>('SELECT id,provider_reference,status FROM payments WHERE checkout_id=$1', [checkoutId]);
    if (concurrent.rows[0]) return { paymentId: concurrent.rows[0].id, providerReference: concurrent.rows[0].provider_reference, status: concurrent.rows[0].status };
    const payment = await client.query<{ id: string }>(`INSERT INTO payments (checkout_id,provider,provider_reference,amount,currency) SELECT id,$2,$3,$4,$5 FROM checkout_sessions WHERE id=$1 AND status='OPEN' AND expires_at>now() RETURNING id`, [checkoutId, usePaytr ? 'paytr' : 'mock', external.providerReference, checkout.rows[0].total_amount, checkout.rows[0].currency]);
    if(!payment.rows[0]) throw new ConflictException('Ödeme başlatılırken sepetin süresi doldu. Sepetinizi yeniden doğrulayın.');
    await client.query('INSERT INTO payment_attempts (payment_id,provider_request_id) VALUES ($1,$2)', [payment.rows[0].id, external.providerReference]);
    return { paymentId: payment.rows[0].id, providerReference: external.providerReference, redirectUrl: external.redirectUrl, status: 'PENDING' };
    });
  }
  async initializeManual(checkoutId: string, guestKey: string, method: 'TRANSFER' | 'COD' | 'CASH') {
    const provider = method === 'TRANSFER' ? 'bank_transfer' : method === 'COD' ? 'cash_on_delivery_cash' : 'cash';
    return this.db.transaction(async (client: PoolClient) => {
      const checkout = await client.query<{ id: string; total_amount: string; currency: string; payable: boolean; referral_dealer_id:string|null }>("SELECT s.id,s.total_amount,s.currency,s.referral_dealer_id,(s.status='OPEN' AND s.expires_at>now()) AS payable FROM checkout_sessions s JOIN carts c ON c.id=s.cart_id WHERE s.id=$1 AND c.session_key_hash=$2 FOR UPDATE OF s", [checkoutId,createHash('sha256').update(guestKey).digest('hex')]);
      if (!checkout.rows[0]) throw new NotFoundException('Open checkout not found');
      if(method==='CASH'&&checkout.rows[0].referral_dealer_id)throw new ConflictException('Mağaza siparişlerinde elden tahsilat kullanılamaz.');
      const existing = await client.query<{ id: string; provider: string; provider_reference: string; status: string; order_id: string | null; order_number: string | null }>(
        'SELECT p.id,p.provider,p.provider_reference,p.status,o.id AS order_id,o.order_number FROM payments p LEFT JOIN orders o ON o.checkout_id=p.checkout_id WHERE p.checkout_id=$1', [checkoutId]);
      if (existing.rows[0]) {
        const payment = existing.rows[0];
        if (payment.provider !== provider && !(method === 'COD' && payment.provider === 'cash_on_delivery')) throw new ConflictException('Bu sipariş için farklı bir ödeme yöntemi seçilmiş.');
        return { paymentId: payment.id, providerReference: payment.provider_reference, status: payment.status, orderId: payment.order_id, orderNumber: payment.order_number, method, replayed: true };
      }
      if (!checkout.rows[0].payable) throw new ConflictException('Sepetin ödeme süresi doldu. Yeni bir sepet işlemi başlatın.');
      const isCod = method === 'COD';
      if (isCod && checkout.rows[0].currency !== 'TRY') throw new ConflictException('Kapıda ödeme yalnız TL olabilir');
      const codServiceFee = codFee(isCod ? 'COD_CASH' : method);
      const total = cents(checkout.rows[0].total_amount) + codServiceFee;
      if (total > 999999999999n) throw new ConflictException('Sipariş Tutarı Kayıt Sınırını Aşıyor');
      if(isCod) await client.query('UPDATE checkout_sessions SET total_amount=$2 WHERE id=$1',[checkoutId,formatCents(total)]);
      const reference = `${provider}_${randomUUID()}`;
      const payment = await client.query<{ id: string }>('INSERT INTO payments (checkout_id,provider,provider_reference,amount,currency) VALUES ($1,$2,$3,$4,$5) RETURNING id', [checkoutId,provider,reference,formatCents(total),checkout.rows[0].currency]);
      await client.query('INSERT INTO payment_attempts (payment_id,provider_request_id) VALUES ($1,$2)', [payment.rows[0].id,reference]);
      const order = await this.completeSuccessfulPayment(client,payment.rows[0].id,checkoutId,{ orderStatus: isCod ? 'PROCESSING' : 'PENDING_PAYMENT', createPick: isCod, markPaymentSucceeded: false });
      if (isCod) await client.query('UPDATE orders SET cod_service_fee=$2 WHERE id=$1',[order.orderId,formatCents(codServiceFee)]);
      return { paymentId: payment.rows[0].id, providerReference: reference, status: 'PENDING', orderId: order.orderId, orderNumber: order.orderNumber, method, replayed: false };
    });
  }
  private async initializePaytr(checkoutId:string, amount:string, currency:string, userIp:string, panelReference?:string, connection: Pick<DatabaseService,'query'> = this.db) {
    if (!this.paytr) throw new ConflictException('PayTR sağlayıcısı hazır değil');
    const details = await connection.query<{contact_email:string;contact_name:string;phone:string;address_line:string;city:string;district:string}>(
      `SELECT s.contact_email,s.contact_name,a.phone,a.address_line,a.city,a.district
      FROM checkout_sessions s JOIN checkout_addresses a ON a.checkout_id=s.id WHERE s.id=$1`,[checkoutId]);
    const data=details.rows[0];
    if (!data?.contact_email) throw new ConflictException('PayTR için müşteri e-postası gerekli');
    const items=await connection.query<{product_name:string;quantity:number;unit_amount:string}>(
      'SELECT product_name,quantity,unit_amount FROM checkout_items WHERE checkout_id=$1',[checkoutId]);
    const basket=Buffer.from(JSON.stringify(items.rows.map(item=>[item.product_name,item.unit_amount,item.quantity]))).toString('base64');
    return this.paytr.initialize({amount,currency,panel:!!panelReference,reference:panelReference??checkoutId,
      email:data.contact_email,name:data.contact_name,phone:data.phone,address:`${data.address_line}, ${data.district}/${data.city}`,basket,userIp});
  }
  async openPanelPayment(orderId:string, userIp:string, dealerUserId?:string) {
    return this.db.transaction(async client => {
      const order = (await client.query<{checkout_id:string;total_amount:string;currency:string}>(`SELECT o.checkout_id,o.total_amount,o.currency
        FROM orders o
        WHERE o.id=$1 AND o.archived_at IS NULL AND o.status='PENDING_PAYMENT'
        AND EXISTS(SELECT 1 FROM audit_logs a WHERE a.entity_id=o.id::text AND a.entity_type='order'
          AND a.action IN ('order.admin.created','order.dealer.created') AND ($2::uuid IS NULL OR EXISTS(
          SELECT 1 FROM dealer_user_accounts u JOIN dealers d ON d.id=u.dealer_id WHERE u.user_id=$2
          AND d.id::text=a.metadata->>'dealerId' AND d.archived_at IS NULL AND d.status='ACTIVE')))
        FOR UPDATE OF o`,[orderId,dealerUserId??null])).rows[0];
      if (!order) throw new NotFoundException('Ödemeye açık sipariş bulunamadı.');
      const item = (await client.query<{id:string;checkout_id:string;amount:string;currency:string;provider_reference:string;status:string;panel_form_issued:boolean|null}>(
        `SELECT id,checkout_id,amount,currency,provider_reference,status,panel_form_issued FROM payments
        WHERE checkout_id=$1 AND provider='paytr' AND status IN ('PENDING','FAILED') AND amount=$2 AND currency=$3 FOR UPDATE`,
        [order.checkout_id,order.total_amount,order.currency])).rows[0];
      if(!item)throw new NotFoundException('Ödemeye açık sipariş bulunamadı.');
      const reservation = await client.query<{valid:boolean}>(`
        WITH required AS (
          SELECT product_id, SUM(quantity) AS quantity FROM order_items WHERE order_id=$1 GROUP BY product_id
        ), reserved AS (
          SELECT product_id, warehouse_id, quantity FROM stock_reservations
          WHERE reference_type='checkout' AND reference_id=$2 AND status='ACTIVE'
        ), held AS (
          SELECT product_id, warehouse_id, SUM(quantity) AS quantity FROM reserved GROUP BY product_id,warehouse_id
        )
        SELECT (SELECT count(DISTINCT warehouse_id) FROM reserved)=1 AND EXISTS(SELECT 1 FROM required)
        AND NOT EXISTS (
          SELECT 1 FROM held h
          LEFT JOIN warehouses w ON w.id=h.warehouse_id
          LEFT JOIN inventory i ON i.warehouse_id=h.warehouse_id AND i.product_id=h.product_id
          WHERE w.is_active IS DISTINCT FROM true OR i.product_id IS NULL
            OR i.reserved_quantity<h.quantity OR i.physical_quantity<i.reserved_quantity
            OR i.reserved_quantity < (
              SELECT SUM(r.quantity) FROM stock_reservations r
              WHERE r.product_id=h.product_id AND r.warehouse_id=h.warehouse_id AND r.status='ACTIVE'
            )
        ) AND NOT EXISTS(
          SELECT 1 FROM required FULL JOIN held USING (product_id)
          WHERE required.quantity IS DISTINCT FROM held.quantity
        ) AS valid`, [orderId,item.checkout_id]);
      if (!reservation.rows[0]?.valid) throw new ConflictException('Stok rezervasyonu eksik veya farklı. Ödeme açılmadan önce sipariş stoklarını kontrol edin.');
      const retry = item.status === 'FAILED';
      const reference = retry ? randomUUID().replace(/-/g,'') : item.provider_reference;
      const paymentForm = await this.initializePaytr(item.checkout_id,item.amount,item.currency,userIp,reference,client);
      if (retry) {
        await client.query("UPDATE payments SET status='PENDING',provider_reference=$2,panel_form_issued=true WHERE id=$1",[item.id,reference]);
        await client.query('INSERT INTO payment_attempts(payment_id,provider_request_id) VALUES ($1,$2)',[item.id,reference]);
      } else if (item.panel_form_issued !== true) {
        await client.query('UPDATE payments SET panel_form_issued=true WHERE id=$1',[item.id]);
      }
      return paymentForm;
    });
  }
  async receivePaytrCallback(dto: PaytrCallbackDto) {
    const key = process.env.PAYTR_MERCHANT_KEY; const salt = process.env.PAYTR_MERCHANT_SALT;
    if (!key || !salt) throw new ConflictException('PayTR gizli ayarları eksik');
    const expected = createHmac('sha256', key).update(`${dto.merchant_oid}${salt}${dto.status}${dto.total_amount}`).digest('base64');
    const received = Buffer.from(dto.hash); const calculated = Buffer.from(expected);
    if (received.length !== calculated.length || !timingSafeEqual(received, calculated)) throw new ConflictException('Geçersiz PayTR bildirimi');
    return this.db.transaction(async client => {
      await client.query(`INSERT INTO payment_callbacks(provider,event_id,payload) VALUES ('paytr',$1,$2) ON CONFLICT (provider,event_id) DO NOTHING`, [dto.merchant_oid, JSON.stringify(dto)]);
      // Panel operations lock the order before its payment. Use the same order here for retries and cancellation.
      const order = (await client.query<{id:string;status:string;archived_at:Date|null;total_amount:string;currency:string}>(`
        SELECT o.id,o.status,o.archived_at,o.total_amount,o.currency FROM orders o JOIN payments p ON p.checkout_id=o.checkout_id
        WHERE p.provider='paytr' AND p.provider_reference=$1 FOR UPDATE OF o`,[dto.merchant_oid])).rows[0];
      const payment = await client.query<{id:string;status:string;amount:string;currency:string;verified_at:Date|null}>(
        "SELECT id,status,amount,currency,verified_at FROM payments WHERE provider='paytr' AND provider_reference=$1 FOR UPDATE", [dto.merchant_oid]);
      if (!payment.rowCount && dto.status==='failed'){
        const previous=await client.query("SELECT 1 FROM payment_attempts a JOIN payments p ON p.id=a.payment_id WHERE a.provider_request_id=$1 AND a.status='FAILED' AND p.provider='paytr'",[dto.merchant_oid]);
        if(previous.rowCount)return {response:'OK',matched:true,replayed:true};
      }
      if (!payment.rowCount) throw new ConflictException('PayTR bildirimi ödeme kaydıyla eşleşmedi; yeniden denenmeli');
      const recorded = payment.rows[0];
      if (dto.status === 'failed') {
        if (recorded.status === 'FAILED') return { response: 'OK', accepted: true, matched: true, replayed: true };
        if (recorded.status !== 'PENDING') throw new ConflictException('PayTR ödeme durumu ile bildirim uyuşmuyor.');
        await client.query(`UPDATE payments SET status='FAILED' WHERE id=$1 AND status='PENDING'`, [payment.rows[0].id]);
        await client.query(`UPDATE payment_attempts SET status='FAILED' WHERE payment_id=$1 AND status='PENDING' AND provider_request_id=(SELECT provider_reference FROM payments WHERE id=$1)`, [payment.rows[0].id]);
        if(!order)await this.releaseFailedStoreCart(client,payment.rows[0].id);
        await client.query('INSERT INTO audit_logs(action,entity_type,entity_id) VALUES ($1,$2,$3)', ['payment.failed','payment',payment.rows[0].id]);
        return { response: 'OK', accepted: true, matched: true };
      }
      const expectedAmount = cents(recorded.amount);
      const callbackCurrency = dto.currency === 'TL' ? 'TRY' : dto.currency;
      if (expectedAmount <= 0n || !/^\d+$/.test(dto.total_amount) || BigInt(dto.total_amount) < expectedAmount ||
          (dto.payment_amount !== undefined && (!/^\d+$/.test(dto.payment_amount) || BigInt(dto.payment_amount) !== expectedAmount)) ||
          (callbackCurrency && callbackCurrency !== recorded.currency.trim())) {
        throw new ConflictException('PayTR tutarı veya para birimi doğrulanamadı.');
      }
      if (recorded.status === 'SUCCEEDED' || (recorded.status === 'REFUNDED' && recorded.verified_at)) {
        return { response: 'OK', accepted: true, matched: true, replayed: true };
      }
      if (recorded.status !== 'PENDING') throw new ConflictException('PayTR ödeme durumu ile bildirim uyuşmuyor.');
      if(order){
        if(order.archived_at || order.status!=='PENDING_PAYMENT')throw new ConflictException('PayTR sipariş durumu doğrulanamadı.');
        if(cents(order.total_amount)!==expectedAmount||order.currency.trim()!==recorded.currency.trim()){
          throw new ConflictException('Sipariş tutarı veya para birimi PayTR ödeme kaydıyla uyuşmuyor. Tahsilatı kontrol edin.');
        }
        await client.query("UPDATE payments SET status='SUCCEEDED',verified_at=now() WHERE id=$1",[payment.rows[0].id]);
        await client.query("UPDATE payment_attempts SET status='SUCCEEDED' WHERE payment_id=$1 AND status='PENDING' AND provider_request_id=$2",[payment.rows[0].id,dto.merchant_oid]);
        await client.query("UPDATE orders SET status='PAID' WHERE id=$1",[order.id]);
        await client.query("INSERT INTO order_status_history(order_id,status) VALUES ($1,'PAID')",[order.id]);
        return { response:'OK', accepted:true, matched:true, orderId:order.id };
      }
      const completed = await this.completeSuccessfulPayment(client, payment.rows[0].id, undefined, { allowExpiredCheckout: true });
      return { response: 'OK', accepted: true, matched: true, ...completed };
    });
  }
  async verify(paymentId: string) {
    assertMockIntegrationAllowed('PAYMENT_PROVIDER');
    return this.db.transaction(async (client: PoolClient) => {
      const payment = await client.query<{ id: string; checkout_id: string; provider_reference: string; status: string }>("SELECT id,checkout_id,provider_reference,status FROM payments WHERE id=$1 AND provider='mock' FOR UPDATE", [paymentId]);
      if (!payment.rows[0]) throw new NotFoundException('Payment not found');
      if (payment.rows[0].status === 'SUCCEEDED') return { status: 'SUCCEEDED', replayed: true };
      const result = await this.provider.verify(payment.rows[0].provider_reference);
      if (result !== 'SUCCEEDED') { await client.query('UPDATE payments SET status=$1 WHERE id=$2', [result, paymentId]); throw new ConflictException('Payment is not successful'); }
      return this.completeSuccessfulPayment(client, payment.rows[0].id, payment.rows[0].checkout_id);
    });
  }
  private async completeSuccessfulPayment(client: PoolClient, paymentId: string, knownCheckoutId?: string, options: { orderStatus?: 'PAID' | 'PENDING_PAYMENT' | 'PROCESSING'; createPick?: boolean; markPaymentSucceeded?: boolean; allowExpiredCheckout?: boolean } = {}) {
      const payment = knownCheckoutId ? { checkout_id: knownCheckoutId } : (await client.query<{ checkout_id: string }>('SELECT checkout_id FROM payments WHERE id=$1 FOR UPDATE', [paymentId])).rows[0];
      if (!payment) throw new NotFoundException('Payment not found');
      const checkout = await client.query<{ total_amount: string; currency: string; cart_id: string; coupon_id:string|null; discount_amount:string; referral_dealer_id?:string }>("SELECT total_amount,currency,cart_id,coupon_id,discount_amount,referral_dealer_id FROM checkout_sessions WHERE id=$1 AND status='OPEN' AND (expires_at > now() OR $2::boolean) FOR UPDATE", [payment.checkout_id, options.allowExpiredCheckout === true]);
      if (!checkout.rows[0]) throw new ConflictException('Checkout is no longer payable');
      const items = await client.query<{ product_id: string; product_name: string; sku: string; quantity: number; unit_amount: string; currency: string }>('SELECT product_id,product_name,sku,quantity,unit_amount,currency FROM checkout_items WHERE checkout_id=$1', [payment.checkout_id]);
      if (!items.rows.length || items.rows.some(item=>item.currency!==checkout.rows[0].currency)) throw new ConflictException('Sipariş kalemleri doğrulanamadı');
      const reservations = await client.query<{product_id:string;warehouse_id:string;quantity:number}>("SELECT product_id,warehouse_id,quantity FROM stock_reservations WHERE reference_type='checkout' AND reference_id=$1 AND status='ACTIVE' ORDER BY product_id,warehouse_id,id FOR UPDATE",[payment.checkout_id]);
      const warehouseIds=new Set(reservations.rows.map(row=>row.warehouse_id));
      const expected=new Map<string,number>();
      for(const item of items.rows) expected.set(item.product_id,(expected.get(item.product_id)??0)+item.quantity);
      const held=new Map<string,number>();
      for(const row of reservations.rows) held.set(row.product_id,(held.get(row.product_id)??0)+row.quantity);
      if(warehouseIds.size!==1 || held.size!==expected.size || [...expected].some(([product,quantity])=>held.get(product)!==quantity)) throw new ConflictException('Sipariş stok rezervasyonu doğrulanamadı');
      const warehouseId=reservations.rows[0].warehouse_id;
      for(const [product,quantity] of [...expected].sort(([a],[b])=>a.localeCompare(b))) {
        const stock=await client.query<{physical_quantity:number;reserved_quantity:number}>('SELECT physical_quantity,reserved_quantity FROM inventory WHERE product_id=$1 AND warehouse_id=$2 FOR UPDATE',[product,warehouseId]);
        if(!stock.rows[0] || stock.rows[0].reserved_quantity<quantity || stock.rows[0].physical_quantity<stock.rows[0].reserved_quantity) throw new ConflictException('Ayrılan stok doğrulanamadı');
      }
      // Read a fresh snapshot after locking all inventory rows, including waits on other checkouts.
      const coverage=await client.query<{valid:boolean}>(`
        SELECT w.is_active AND NOT EXISTS (
          SELECT 1 FROM stock_reservations r
          JOIN inventory i ON i.product_id=r.product_id AND i.warehouse_id=r.warehouse_id
          WHERE r.warehouse_id=$1 AND r.product_id=ANY($2::uuid[]) AND r.status='ACTIVE'
          GROUP BY r.product_id,i.reserved_quantity
          HAVING SUM(r.quantity)>i.reserved_quantity
        ) AS valid FROM warehouses w WHERE w.id=$1 FOR SHARE OF w`,[warehouseId,[...expected.keys()]]);
      if(!coverage.rows[0]?.valid) throw new ConflictException('Depo aktif değil veya tüm siparişlerin stok rezervasyonları karşılanamıyor.');
      const orderNumber = await nextOrderNumber(client);
      const orderStatus = options.orderStatus ?? 'PAID';
      const order = await client.query<{ id: string; order_number: string }>('INSERT INTO orders (order_number,checkout_id,total_amount,currency,status) VALUES ($1,$2,$3,$4,$5) RETURNING id,order_number', [orderNumber, payment.checkout_id, checkout.rows[0].total_amount, checkout.rows[0].currency, orderStatus]);
      if (checkout.rows[0].coupon_id) {
        const coupon = await client.query<{usage_limit:number|null;used_count:number}>('SELECT usage_limit,used_count FROM coupons WHERE id=$1 FOR UPDATE', [checkout.rows[0].coupon_id]);
        if (!coupon.rows[0] || (coupon.rows[0].usage_limit !== null && coupon.rows[0].used_count >= coupon.rows[0].usage_limit)) throw new ConflictException('Coupon is no longer available');
        await client.query('INSERT INTO coupon_redemptions (coupon_id,order_id,discount_amount) VALUES ($1,$2,$3)', [checkout.rows[0].coupon_id, order.rows[0].id, checkout.rows[0].discount_amount]);
        await client.query('UPDATE coupons SET used_count=used_count+1 WHERE id=$1', [checkout.rows[0].coupon_id]);
      }
      for (const item of items.rows) await client.query('INSERT INTO order_items (order_id,product_id,product_name,sku,quantity,unit_amount,currency) VALUES ($1,$2,$3,$4,$5,$6,$7)', [order.rows[0].id, item.product_id, item.product_name, item.sku, item.quantity, item.unit_amount, item.currency]);
      if(checkout.rows[0].referral_dealer_id) await snapshotShares(client,order.rows[0].id,checkout.rows[0].referral_dealer_id);
      const address = await client.query<{ recipient_name: string; phone: string; city: string; district: string; address_line: string; postal_code: string | null }>('SELECT recipient_name,phone,city,district,address_line,postal_code FROM checkout_addresses WHERE checkout_id=$1', [payment.checkout_id]);
      if (!address.rows[0]) throw new ConflictException('Checkout address is missing');
      await client.query('INSERT INTO order_addresses (order_id,recipient_name,phone,city,district,address_line,postal_code) VALUES ($1,$2,$3,$4,$5,$6,$7)', [order.rows[0].id, address.rows[0].recipient_name, address.rows[0].phone, address.rows[0].city, address.rows[0].district, address.rows[0].address_line, address.rows[0].postal_code]);
      if (options.createPick !== false) {
        const pick = await client.query<{ id: string }>(`INSERT INTO picking_sessions(order_id,warehouse_id,status) VALUES ($1,$2,'OPEN') RETURNING id`, [order.rows[0].id, warehouseId]);
        for (const item of items.rows) {
          const orderItem = await client.query<{ id: string }>(`SELECT id FROM order_items WHERE order_id=$1 AND product_id=$2`, [order.rows[0].id, item.product_id]);
          if (orderItem.rows[0]) await client.query('INSERT INTO picking_items(picking_session_id,order_item_id,expected_quantity) VALUES ($1,$2,$3)', [pick.rows[0].id, orderItem.rows[0].id, item.quantity]);
        }
      }
      if (options.markPaymentSucceeded !== false) { await client.query("UPDATE payments SET status='SUCCEEDED',verified_at=now() WHERE id=$1", [paymentId]); await client.query("UPDATE payment_attempts SET status='SUCCEEDED' WHERE payment_id=$1 AND status='PENDING' AND provider_request_id=(SELECT provider_reference FROM payments WHERE id=$1)", [paymentId]); }
      await client.query("UPDATE checkout_sessions SET status='COMPLETED',completed_at=now() WHERE id=$1", [payment.checkout_id]); await client.query('INSERT INTO order_status_history (order_id,status) VALUES ($1,$2)', [order.rows[0].id, orderStatus]);
      await client.query('INSERT INTO audit_logs(action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4)', [options.markPaymentSucceeded === false ? 'order.created.pending_payment' : 'payment.completed', 'order', order.rows[0].id, JSON.stringify({ paymentId, checkoutId: payment.checkout_id, orderStatus, totalAmount: checkout.rows[0].total_amount, currency: checkout.rows[0].currency })]);
      return { status: options.markPaymentSucceeded === false ? 'PENDING' : 'SUCCEEDED', orderId: order.rows[0].id, orderNumber: order.rows[0].order_number, replayed: false };
  }
}
