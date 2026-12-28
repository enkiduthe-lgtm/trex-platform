import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { lockBulkPrice,markQuote } from '../dealers/bulk-price';
import { snapshotShares } from '../dealers/order-shares';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { DatabaseService } from '../database/database.service';
import { RequestUser } from '../auth/auth.types';
import { CreateAdminOrderDto } from './dto/create-admin-order.dto';
import { UpdateAdminOrderPricesDto } from './dto/update-admin-order-prices.dto';
import { UpdateAdminOrderDto } from './dto/update-admin-order.dto';
import { editVersion } from './edit-version';
import { nextOrderNumber } from './order-number';
import { allocatePack, cents, codFee, formatCents } from './order-pricing';
import { dealerWallet,moneyCents } from '../commissions/dealer-wallet';
import { deliveryEditChannels, editableAdminChannels, financialEditStatuses, hasCommittedInvoice, hasOpenFulfillmentReturn, hasShipmentRecord, hasShipmentWithFixedDelivery, manualCancellationStatuses, manualPaymentProviders, reportOrderStatus } from './report-order-status';

const manualSalesChannels = ['RETAIL','WHOLESALE','PUBLIC_WEB','INSTAGRAM','DEALER_PORTAL','MARKETPLACE'] as const;
type ManualSalesChannel = typeof manualSalesChannels[number];
const dealerSelectionMessage = 'Bayi Satış kanalı için ilgili bayiyi seçin.';

const effectivePrice = `SELECT amount,currency FROM product_prices
  WHERE product_id=$1 AND pack_size=1 AND starts_at<=now() AND (ends_at IS NULL OR ends_at>now())
    AND (scope='GLOBAL' OR (scope='CHANNEL' AND channel=$2::sales_channel_code) OR ($2='RETAIL' AND scope='CHANNEL' AND channel='ADMIN_ORDER'))
  ORDER BY CASE WHEN scope='CHANNEL' AND channel=$2::sales_channel_code THEN 0 WHEN scope='CHANNEL' AND channel='ADMIN_ORDER' THEN 1 ELSE 2 END,starts_at DESC,id DESC LIMIT 1`;
const activeDealerPrice = (levelParameter: '$1' | '$2') => `scope='DEALER_LEVEL' AND dealer_level_id=${levelParameter}
  AND currency='TRY' AND starts_at<=now() AND (ends_at IS NULL OR ends_at>now())`;
const activeWarehouseOrder = "WHERE is_active=true ORDER BY CASE WHEN code='GENEL_STOK' THEN 0 ELSE 1 END,name,id";

@Injectable()
export class AdminOrderService {
  constructor(private readonly db: DatabaseService) {}

  async staffOptions(channel?: string, dealerId?: string) {
    if (channel?.trim().toUpperCase() !== 'DEALER_PORTAL') {
      if (dealerId) throw new BadRequestException('Bayi seçimi yalnız Bayi Satış kanalında kullanılabilir.');
      return this.options(undefined, channel);
    }
    const { rows: dealers } = await this.db.query(`SELECT d.id,d.code,d.company_name,l.name AS level_name
      FROM dealers d JOIN dealer_levels l ON l.id=d.dealer_level_id AND l.is_active
      WHERE d.status='ACTIVE' AND d.archived_at IS NULL ORDER BY d.company_name,d.code,d.id`);
    if (!dealerId) return { dealers, exchangeRate: 1, products: [], warehouses: [], customers: [] };
    if (!dealers.some(dealer => dealer.id === dealerId.toLowerCase())) {
      throw new BadRequestException('Aktif fiyat seviyesi olan bir bayi seçin.');
    }
    const options = await this.options(dealerId, 'DEALER_PORTAL');
    return { ...options, dealers };
  }

  async options(dealerId?: string, requestedChannel?: string, currency = 'TRY') {
    const salesChannel = (requestedChannel ?? 'RETAIL').trim().toUpperCase() as ManualSalesChannel;
    if (!dealerId && !manualSalesChannels.includes(salesChannel)) throw new BadRequestException('Geçersiz satış kanalı');
    if (!dealerId && salesChannel === 'DEALER_PORTAL') throw new BadRequestException(dealerSelectionMessage);
    const dealerContext = dealerId ? await this.db.query<{ id:string; dealer_level_id:string|null; price_group_id:string|null }>(
      `SELECT d.id,l.id AS dealer_level_id,d.price_group_id FROM dealers d
       LEFT JOIN dealer_levels l ON l.id=d.dealer_level_id AND l.is_active
       WHERE d.id=$1 AND d.status='ACTIVE' AND d.archived_at IS NULL`, [dealerId]) : null;
    if (dealerId && !dealerContext?.rowCount) throw new ForbiddenException('Aktif bayi hesabı bulunamadı');
    const context = dealerContext?.rows[0];
    const productQuery = dealerId
      ? this.dealerProducts(context?.dealer_level_id??null,currency==='TRY'?dealerId:null)
      : this.db.query(`SELECT p.id,p.name,p.sku,price.amount,price.currency FROM products p
          LEFT JOIN LATERAL (SELECT amount,currency FROM product_prices pp WHERE pp.product_id=p.id AND pack_size=1 AND starts_at<=now() AND (ends_at IS NULL OR ends_at>now())
            AND (scope='GLOBAL' OR (scope='CHANNEL' AND channel=$1::sales_channel_code) OR ($1='RETAIL' AND scope='CHANNEL' AND channel='ADMIN_ORDER'))
            ORDER BY CASE WHEN scope='CHANNEL' AND channel=$1::sales_channel_code THEN 0 WHEN scope='CHANNEL' AND channel='ADMIN_ORDER' THEN 1 ELSE 2 END,starts_at DESC,id DESC LIMIT 1) price ON true
          WHERE p.status='ACTIVE' ORDER BY p.name`, [salesChannel]);
    const [products, warehouses, customers] = await Promise.all([
      productQuery,
      this.db.query(`SELECT id,name FROM warehouses ${activeWarehouseOrder}${dealerId?' LIMIT 1':''}`),
      dealerId ? Promise.resolve({ rows: [] }) : this.db.query('SELECT id,email,first_name,last_name,phone FROM customers WHERE is_active=true ORDER BY first_name,last_name'),
    ]);
    const rate = dealerId ? await this.dealerRate(currency) : 1;
    const converted = dealerId ? products.rows.map(row=>({...row,currency,amount:row.amount===null?null:this.convertFloor(row.amount,rate),packs:row.amount===null?[]:(row.packs??[]).map((pack:{size:number;amount:string})=>({...pack,amount:this.convertFloor(pack.amount,rate)}))})) : products.rows;
    return { exchangeRate:rate, products: converted, warehouses: warehouses.rows, customers: customers.rows };
  }
  private dealerProducts(levelId:string|null,bulkDealer?:string|null) {
    return this.db.query(`WITH dispatch_warehouse AS (
          SELECT id FROM warehouses ${activeWarehouseOrder} LIMIT 1
        ) SELECT p.id,p.name,p.sku,p.description,
          COALESCE((SELECT jsonb_agg(jsonb_build_object('id',b.id,'quantity',b.quantity,'amount',b.amount::text,'kind',b.kind,'expires',b.expires_at)
            ORDER BY b.amount,b.kind DESC,b.id) FROM dealer_bulk_prices b WHERE b.product_id=p.id AND b.dealer_id=$3
            AND b.amount<price.amount AND b.used_order_id IS NULL AND b.withdrawn_at IS NULL AND b.expires_at>now()),'[]'::jsonb) AS bulk,
          COALESCE((SELECT $2::text || '/' || asset.storage_key FROM asset_usages usage JOIN assets asset ON asset.id=usage.asset_id WHERE usage.placement='PRODUCT_MAIN:' || p.id::text AND asset.status='READY' ORDER BY usage.created_at DESC LIMIT 1),p.image_url) AS image_url,price.amount,price.currency,
          COALESCE(stock.physical_quantity-stock.reserved_quantity,0)::int AS available_quantity,
          COALESCE((SELECT jsonb_agg(c.name ORDER BY c.name,c.id) FROM campaign_dealer_products cp
            JOIN campaigns c ON c.id=cp.campaign_id WHERE cp.product_id=p.id AND c.status='ACTIVE'
              AND (c.starts_at IS NULL OR c.starts_at<=now()) AND (c.ends_at IS NULL OR c.ends_at>now())),'[]'::jsonb) AS campaigns,
          COALESCE((SELECT jsonb_agg(jsonb_build_object('size',q.pack_size,'amount',q.amount) ORDER BY q.pack_size) FROM (SELECT DISTINCT ON (pack_size) pack_size,amount FROM product_prices WHERE product_id=p.id AND pack_size>1 AND ${activeDealerPrice('$1')} ORDER BY pack_size,starts_at DESC,id DESC) q),'[]'::jsonb) AS packs FROM products p
          LEFT JOIN LATERAL (SELECT amount,currency FROM product_prices pp WHERE pp.product_id=p.id AND pack_size=1 AND ${activeDealerPrice('$1')}
            ORDER BY starts_at DESC,id DESC LIMIT 1) price ON true
          LEFT JOIN inventory stock ON stock.product_id=p.id AND stock.warehouse_id=(SELECT id FROM dispatch_warehouse)
          WHERE p.status='ACTIVE' ORDER BY p.name`, [levelId, process.env.R2_PUBLIC_BASE_URL?.replace(/\/$/, "") || null,bulkDealer??null]);
  }

  async dealerPurchasePrices(dealerId:string) {
    const {rows:[dealer]}=await this.db.query<{level_id:string|null;level_name:string|null}>(`SELECT l.id AS level_id,l.name AS level_name FROM dealers d LEFT JOIN dealer_levels l ON l.id=d.dealer_level_id WHERE d.id=$1 AND d.archived_at IS NULL`,[dealerId]);
    if(!dealer)throw new NotFoundException('Bayi bulunamadı.');
    if(!dealer.level_id)return {levelName:null,products:[]};

    const {rows}=await this.dealerProducts(dealer.level_id);
    const products=rows.map(({id,name,sku,amount,packs})=>({
      id,name,sku,amount,
      packs:amount===null ? [] : packs.map((pack:{size:number;amount:number})=>({size:pack.size,amount:String(pack.amount)})),
    }));
    return {levelName:dealer.level_name,products};
  }

  private async dealerRate(currency:string) {
    if(currency==='TRY')return 1;
    if(!['EUR','USD'].includes(currency))throw new BadRequestException('Geçersiz Para Birimi');
    const row=await this.db.query<{settings:Record<string,unknown>}>('SELECT settings FROM admin_settings WHERE singleton=true');
    const rate=Number(row.rows[0]?.settings[currency==='USD'?'manualUsdTry':'manualEurTry']);
    if(!Number.isFinite(rate)||rate<0.000001||rate>1000000)throw new ConflictException('Müdür Önce Geçerli Ortak Döviz Kuru Girmeli');
    return Number(rate.toFixed(6));
  }
  private convertFloor(amount:string,rate:number) {
    const divisor=BigInt(Math.round(rate*1000000));
    return formatCents((cents(amount)*1000000n+divisor-1n)/divisor);
  }
  async create(dto: CreateAdminOrderDto, key: string, actor: RequestUser, dealerId?: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key ?? '')) {
      throw new BadRequestException('Sipariş işlem anahtarı gerekli');
    }
    const staffDealerOrder = Boolean(dealerId && actor.role !== 'DEALER');
    if (staffDealerOrder && !['ADMIN','SUPER_ADMIN'].includes(actor.role)) throw new ForbiddenException('Bayi adına sipariş açmak için yönetim yetkisi gerekli.');
    if (staffDealerOrder && (dto.salesChannel !== 'DEALER_PORTAL' || dto.customerId)) {
      throw new BadRequestException('Bayi Satış kanalını seçip alıcı ve teslimat bilgilerini girin.');
    }
    const salesChannel = dealerId ? 'DEALER_PORTAL' : dto.salesChannel;
    if(dto.paymentMethod==='COMMISSION'&&(!dealerId||actor.role!=='DEALER'))throw new ForbiddenException('Primle Ödeme Yalnız Bayinin Kendi Panelinden Yapılabilir');
    if (!salesChannel || !manualSalesChannels.includes(salesChannel)) throw new BadRequestException('Satış kanalı seçimi gerekli');
    if ([dto.recipientName,dto.phone,dto.city,dto.district,dto.addressLine].some(value => !value.trim())) {
      throw new BadRequestException('Teslimat bilgileri boş bırakılamaz');
    }
    const items = [...dto.items].sort((a,b) => a.productId.localeCompare(b.productId));
    const currency = dto.currency ?? 'TRY';
    if (!['TRY','EUR','USD'].includes(currency)) throw new BadRequestException('Geçersiz para birimi');
    if (currency !== 'TRY' && !['TRANSFER','HAND_CASH','TREXTEA_SITE','PAYTR'].includes(dto.paymentMethod)) throw new BadRequestException('Kapıda ödeme yalnız TL olabilir');
    if ((!dealerId || staffDealerOrder) && currency !== 'TRY' && items.some(item=>item.unitAmount===undefined && item.packAmount===undefined)) {
      throw new BadRequestException('Dövizli siparişte her ürünün fiyatını elle girin');
    }
    if (new Set(items.map(item => item.productId)).size !== items.length) {
      throw new BadRequestException('Aynı ürün için tek satır kullanın');
    }
    if(items.some(item=>item.unitAmount!==undefined)&&!dto.priceChangeReason?.trim()) throw new BadRequestException('Özel fiyat için değişiklik nedeni gerekli');
    const serviceFee = codFee(dto.paymentMethod, dto.codServiceFee);
    if (!dealerId && items.some(item=>item.packSize || item.packAmount!==undefined)) throw new BadRequestException('Paket Fiyatı Yalnız Bayi Siparişinde Kullanılır');
    const identity = `admin-order:${actor.id}:${key.toLowerCase()}`;
    const hash = createHash('sha256').update(JSON.stringify(dto)).digest('hex');
    return this.db.transaction(async client => {
      // Serialize retries before checking the unique idempotency record.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [identity]);
      const prior = await client.query<{ request_hash: string; resource_id: string }>(
        "SELECT request_hash,resource_id FROM idempotency_records WHERE key=$1 AND resource_type='admin_order'", [identity]);
      if (prior.rows[0]) {
        if (prior.rows[0].request_hash !== hash) throw new ConflictException('Bu işlem anahtarı farklı siparişte kullanılmış');
        const order = await client.query('SELECT id,order_number,status,total_amount,currency FROM orders WHERE id=$1', [prior.rows[0].resource_id]);
        return { ...order.rows[0], replayed: true };
      }
      if (!dealerId && salesChannel === 'DEALER_PORTAL') throw new BadRequestException(dealerSelectionMessage);
      if(dealerId&&dto.paymentMethod==="HAND_CASH")throw new BadRequestException("Elden tahsilat yeni bayi siparişlerinde kullanılamaz.");
      const dealer = dealerId ? await client.query<{id:string;dealer_level_id:string|null;dealer_level_name:string|null;price_group_id:string|null}>(`
        SELECT d.id,l.id AS dealer_level_id,l.name AS dealer_level_name,d.price_group_id FROM dealers d
        LEFT JOIN dealer_levels l ON l.id=d.dealer_level_id AND l.is_active
        WHERE d.id=$1 AND d.status='ACTIVE' AND d.archived_at IS NULL FOR UPDATE OF d`, [dealerId]) : null;
      if (dealerId && !dealer?.rowCount) throw new ForbiddenException('Aktif bayi hesabı bulunamadı');
      if (dealerId) {
        const acceptance = staffDealerOrder
          ? `EXISTS (SELECT 1 FROM legal_acceptances a JOIN dealer_user_accounts da ON da.user_id=a.user_id
               JOIN users u ON u.id=da.user_id AND u.is_active AND u.role='DEALER'
               WHERE da.dealer_id=$1 AND a.document_id=l.id)`
          : 'EXISTS (SELECT 1 FROM legal_acceptances a WHERE a.user_id=$1 AND a.document_id=l.id)';
        const { rows: [agreement] } = await client.query<{ accepted: boolean }>(`
          SELECT ${acceptance} AS accepted
          FROM legal_documents l WHERE l.code='bayilik-sozlesmesi' AND l.is_active AND l.published_at IS NOT NULL
          ORDER BY l.published_at DESC,l.id DESC LIMIT 1 FOR SHARE OF l`, [staffDealerOrder ? dealerId : actor.id]);
        if (!agreement) throw new ConflictException('Bayilik sözleşmesi henüz yayımlanmadı. Destek bölümünden TREX ekibine ulaşabilirsiniz.');
        if (!agreement.accepted) throw new ConflictException(staffDealerOrder
          ? 'Seçilen bayi güncel Bayilik Sözleşmesini kendi panelinde onaylamalı.'
          : 'Sipariş vermek için güncel Bayilik Sözleşmesini onaylayın.');
      }
      if (dealerId && !dealer?.rows[0].dealer_level_id) throw new ForbiddenException('Sipariş İçin Aktif Bir Bayi Seviyesi Atanmalı.');
      const exchangeRate=dealerId?await this.dealerRate(currency):1;
      const warehouse = dealerId
        ? await client.query<{id:string}>(`SELECT id FROM warehouses ${activeWarehouseOrder} LIMIT 1 FOR SHARE`)
        : await client.query<{id:string}>('SELECT id FROM warehouses WHERE id=$1 AND is_active=true FOR SHARE', [dto.warehouseId]);
      if (!warehouse.rowCount) throw new NotFoundException('Aktif depo bulunamadı');
      if (dealerId && warehouse.rows[0].id !== dto.warehouseId.toLowerCase()) throw new ConflictException('Sipariş deposu değişti. Bayi panelindeki bilgileri yenileyin.');
      if (dto.customerId) {
        const customer = await client.query('SELECT id FROM customers WHERE id=$1 AND is_active=true FOR SHARE', [dto.customerId]);
        if (!customer.rowCount) throw new NotFoundException('Aktif müşteri bulunamadı');
      }
      const priced: { productId: string; quantity: number; name: string; sku: string; amount: string; originalAmount: string; orderItemId?:string }[] = [];
      const quotes:string[]=[];
      if(items.some(i=>i.bulkPriceId)&&(!dealerId||staffDealerOrder||currency!=='TRY'||items.some(i=>!i.bulkPriceId||i.packSize||i.packAmount!==undefined)))
        throw new BadRequestException('Toplu alım için yalnız TL cinsinden toplu ürünlerle ayrı sepet oluşturun.');
      let totalCents = 0n;
      for (const item of items) {
        const product = await client.query<{ name: string; sku: string }>("SELECT name,sku FROM products WHERE id=$1 AND status='ACTIVE' FOR SHARE", [item.productId]);
        if (!product.rows[0]) throw new NotFoundException('Aktif ürün bulunamadı');
        const price = dealerId
          ? (await client.query<{ amount: string; currency: string }>(`SELECT amount,currency FROM product_prices WHERE product_id=$1 AND pack_size=1 AND ${activeDealerPrice('$2')} ORDER BY starts_at DESC,id DESC LIMIT 1`, [item.productId,dealer!.rows[0].dealer_level_id])).rows[0]
          : (await client.query<{ amount: string; currency: string }>(effectivePrice, [item.productId, salesChannel])).rows[0];
        if (!price || price.currency.trim() !== 'TRY') throw new ConflictException(`${product.rows[0].name} için geçerli TL fiyatı gerekli`);
        if(dealerId)price.amount=this.convertFloor(price.amount,exchangeRate);
        if(dealerId&&item.bulkPriceId){
          const special=await lockBulkPrice(client,dealerId,item.productId,item.quantity,item.bulkPriceId,item.unitAmount,price.amount);
          price.amount=special.amount;
          if(special.kind==='QUOTE')quotes.push(special.id);
        }
        let allocations: {quantity:number;amount:string;originalAmount:string}[];
        if (item.packSize) {
          if(item.quantity % item.packSize !== 0 || item.unitAmount !== undefined) throw new BadRequestException('Paket İçin Toplam Paket Fiyatı Ve Paket Katı Adet Girin');
          const pack=(await client.query<{amount:string}>(`SELECT amount FROM product_prices WHERE product_id=$1 AND pack_size=$3 AND ${activeDealerPrice('$2')} ORDER BY starts_at DESC,id DESC LIMIT 1`,[item.productId,dealer!.rows[0].dealer_level_id,item.packSize])).rows[0];
          if(!pack)throw new BadRequestException('Bu Bayi Seviyesinde Paket Fiyatı Tanımlı Değil');
          pack.amount=this.convertFloor(pack.amount,exchangeRate);
          allocations=allocatePack(cents(pack.amount),cents(item.packAmount??pack.amount),item.packSize,item.quantity/item.packSize);
        } else {
          if(item.packAmount!==undefined)throw new BadRequestException('Önce Paket Seçin');
          if (dealerId && item.unitAmount !== undefined && item.unitAmount < Number(price.amount)) throw new ForbiddenException(`${product.rows[0].name} bayi fiyatının altında siparişe eklenemez`);
          allocations=[{quantity:item.quantity,amount:item.unitAmount===undefined?price.amount:item.unitAmount.toFixed(2),originalAmount:price.amount}];
        }
        for(const allocation of allocations) totalCents+=cents(allocation.amount)*BigInt(allocation.quantity);
        if (totalCents > 999999999999n) throw new BadRequestException('Sipariş Tutarı Kayıt Sınırını Aşıyor');
        const stock = await client.query('UPDATE inventory SET reserved_quantity=reserved_quantity+$1,updated_at=now() WHERE product_id=$2 AND warehouse_id=$3 AND physical_quantity-reserved_quantity>=$1 RETURNING product_id', [item.quantity,item.productId,dto.warehouseId]);
        if (!stock.rowCount) throw new ConflictException(`${product.rows[0].name} için yeterli stok yok`);
        for(const allocation of allocations) priced.push({productId:item.productId,...product.rows[0],...allocation});

      }
      if (totalCents <= 0n) throw new BadRequestException('Sipariş toplamı sıfırdan büyük olmalı');
      totalCents += serviceFee;
      if(totalCents>999999999999n)throw new BadRequestException('Sipariş Tutarı Kayıt Sınırını Aşıyor');
      const total = formatCents(totalCents);
      const isCommission=dto.paymentMethod==='COMMISSION';
      if(isCommission){const balance=await dealerWallet(client,dealerId!,currency);if(moneyCents(balance.available)<totalCents)throw new ConflictException('Kesinleşmiş Kullanılabilir Prim Siparişin Tamamına Yetmiyor');}
      // COD may be prepared before collection, but its payment stays PENDING.
      const isCod = dto.paymentMethod === 'COD_CARD' || dto.paymentMethod === 'COD_CASH';
      const orderStatus = isCommission ? 'PAID' : isCod ? 'PROCESSING' : 'PENDING_PAYMENT';
      const cart = await client.query<{ id: string }>("INSERT INTO carts(customer_id,session_key_hash,currency,expires_at) VALUES ($1,$2,$3,now()+interval '30 days') RETURNING id", [dto.customerId ?? null,createHash('sha256').update(randomBytes(48)).digest('hex'),currency]);
      const checkout = await client.query<{ id: string }>("INSERT INTO checkout_sessions(cart_id,status,total_amount,contact_email,contact_name,currency,expires_at,completed_at,whatsapp_updates_phone) VALUES ($1,'COMPLETED',$2,$3,$4,$5,now()+interval '30 days',now(),CASE WHEN $6 THEN whatsapp_order_phone($7) END) RETURNING id", [cart.rows[0].id,total,dto.contactEmail.trim().toLowerCase(),dto.recipientName.trim(),currency,dto.whatsappOrderUpdates===true,dto.phone]);
      const checkoutId = checkout.rows[0].id;
      const orderNumber = await nextOrderNumber(client);
      const order = await client.query<{ id: string; order_number: string; status: string; total_amount: string; currency: string }>("INSERT INTO orders(order_number,checkout_id,customer_id,status,total_amount,currency,sales_channel,admin_note) VALUES ($1,$2,$3,$5,$4,$6,$7::sales_channel_code,$8) RETURNING id,order_number,status,total_amount,currency", [orderNumber,checkoutId,dealerId ? null : (dto.customerId ?? null),total,orderStatus,currency,salesChannel,dto.note?.trim()||null]);
      const orderId = order.rows[0].id;
      await client.query('UPDATE orders SET cod_service_fee=$1 WHERE id=$2',[formatCents(serviceFee),orderId]);
      if(isCommission)await client.query('INSERT INTO dealer_commission_spends(dealer_id,order_id,amount,created_by) VALUES($1,$2,$3,$4)',[dealerId,orderId,total,actor.id]);
      const address = [dto.recipientName.trim(),dto.phone.trim(),dto.city.trim(),dto.district.trim(),dto.addressLine.trim(),dto.postalCode?.trim() || null];
      await client.query('INSERT INTO checkout_addresses(checkout_id,recipient_name,phone,city,district,address_line,postal_code) VALUES ($1,$2,$3,$4,$5,$6,$7)', [checkoutId,...address]);
      await client.query('INSERT INTO order_addresses(order_id,recipient_name,phone,city,district,address_line,postal_code) VALUES ($1,$2,$3,$4,$5,$6,$7)', [orderId,...address]);
      for (const item of priced) {
        const values = [item.productId,item.name,item.sku,item.quantity,item.amount];
        await client.query("INSERT INTO checkout_items(checkout_id,product_id,product_name,sku,quantity,unit_amount,currency) VALUES ($1,$2,$3,$4,$5,$6,$7)", [checkoutId,...values,currency]);
        item.orderItemId=(await client.query<{id:string}>("INSERT INTO order_items(order_id,product_id,product_name,sku,quantity,unit_amount,currency) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [orderId,...values,currency])).rows[0].id;
        await client.query("INSERT INTO stock_reservations(product_id,warehouse_id,quantity,reference_type,reference_id,expires_at) VALUES ($1,$2,$3,'checkout',$4,now()+interval '30 days')", [item.productId,dto.warehouseId,item.quantity,checkoutId]);
        await client.query("INSERT INTO inventory_movements(product_id,warehouse_id,movement_type,quantity_delta,reference_type,reference_id,created_by) VALUES ($1,$2,'RESERVATION',0,'order',$3,$4)", [item.productId,dto.warehouseId,orderId,actor.id]);
      }
      if (isCod) {
        const pick = await client.query<{ id:string }>("INSERT INTO picking_sessions(order_id,warehouse_id,status) VALUES ($1,$2,'OPEN') RETURNING id", [orderId,dto.warehouseId]);
        await client.query('INSERT INTO picking_items(picking_session_id,order_item_id,expected_quantity) SELECT $1,id,quantity FROM order_items WHERE order_id=$2', [pick.rows[0].id,orderId]);
      }
      const provider = dto.paymentMethod === 'PAYTR' ? 'paytr' : isCommission ? 'dealer_commission' : dto.paymentMethod === 'TRANSFER' ? 'bank_transfer' : dto.paymentMethod === 'HAND_CASH' ? 'cash' : dto.paymentMethod === 'TREXTEA_SITE' ? 'trextea_site' : dto.paymentMethod === 'COD_CARD' ? 'cash_on_delivery_card' : 'cash_on_delivery_cash';
      const reference = provider === "paytr" ? randomUUID().replace(/-/g,"") : `${provider}_${randomUUID()}`;
      const payment = await client.query<{ id: string }>("INSERT INTO payments(checkout_id,provider,provider_reference,amount,currency,panel_form_issued) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [checkoutId,provider,reference,total,currency,provider==='paytr'?false:null]);
      await client.query('INSERT INTO payment_attempts(payment_id,provider_request_id) VALUES ($1,$2)', [payment.rows[0].id,reference]);
      if(isCommission){await client.query("UPDATE payments SET status='SUCCEEDED',verified_at=now() WHERE id=$1",[payment.rows[0].id]);await client.query("UPDATE payment_attempts SET status='SUCCEEDED' WHERE payment_id=$1",[payment.rows[0].id]);}
      await client.query('INSERT INTO order_status_history(order_id,status,actor_user_id) VALUES ($1,$3,$2)', [orderId,actor.id,orderStatus]);
      for(const quote of quotes)await markQuote(client,quote,orderId);
      if(dealerId) await snapshotShares(client,orderId,dealerId,Boolean(items[0].bulkPriceId));
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,$2,$3,$4,$5)', [actor.id,dealerId ? 'order.dealer.created' : 'order.admin.created','order',orderId,JSON.stringify({
        bulkPrices:items.filter(i=>i.bulkPriceId).map(i=>({productId:i.productId,bulkPriceId:i.bulkPriceId})),
        commissionModel: dealerId ? 'DEALER_MARGIN_V1' : undefined,
        dealerLevelId: dealer?.rows[0].dealer_level_id ?? null,
        dealerLevelName: dealer?.rows[0].dealer_level_name ?? null,
        dealerId: dealerId ?? null,salesChannel,currency,originalCurrency:'TRY',exchangeRate,priceCurrency:currency,
        paymentMethod:dto.paymentMethod,warehouseId:dto.warehouseId,total,priceChangeReason:dto.priceChangeReason?.trim(),
        prices:priced.map(item=>({productId:item.productId,orderItemId:item.orderItemId,originalAmount:item.originalAmount,unitAmount:item.amount})),
      })]);
      await client.query("INSERT INTO idempotency_records(key,request_hash,resource_type,resource_id,expires_at) VALUES ($1,$2,'admin_order',$3,now()+interval '30 days')", [identity,hash,orderId]);
      return { ...order.rows[0], replayed: false };
    });
  }
  async update(id:string,dto:UpdateAdminOrderDto,actor:RequestUser) {
    if(!['ADMIN','SUPER_ADMIN'].includes(actor.role)) throw new ForbiddenException('Sipariş düzenlemek için yönetici yetkisi gerekli');
    if([dto.reason,dto.recipientName,dto.phone,dto.city,dto.district,dto.addressLine].some(value=>!value.trim())) throw new BadRequestException('Teslimat bilgileri ve değişiklik nedeni gerekli');
    if(new Set(dto.items.map(item=>item.itemId)).size!==dto.items.length) throw new BadRequestException('Tekrarlanan sipariş satırı');
    return this.db.transaction(async client=>{
      const order=(await client.query<{checkout_id:string;status:string;sales_status:string;sales_channel:string;currency:string;total_amount:string;cod_service_fee?:string;discount_amount:string}>(
        `SELECT o.checkout_id,o.status,${reportOrderStatus} AS sales_status,o.sales_channel,o.currency,o.total_amount,o.cod_service_fee,
        cs.discount_amount FROM orders o JOIN checkout_sessions cs ON cs.id=o.checkout_id
        WHERE o.id=$1 AND o.archived_at IS NULL FOR UPDATE OF o`,[id])).rows[0];
      if(!order) throw new NotFoundException('Sipariş bulunamadı');
      const returnState=(await client.query<{fulfillment_hold:boolean;sales_status:string;delivery_locked:boolean;has_shipment:boolean}>(`SELECT
          ${hasShipmentWithFixedDelivery} AS delivery_locked,${hasShipmentRecord} AS has_shipment,
          ${reportOrderStatus} AS sales_status,${hasOpenFulfillmentReturn} AS fulfillment_hold FROM orders o WHERE o.id=$1`,[id])).rows[0];
      const fulfillmentHold=returnState.fulfillment_hold;
      order.sales_status=returnState.sales_status;
      const hasInvoice=(await client.query<{locked:boolean}>(`SELECT ${hasCommittedInvoice} AS locked FROM orders o WHERE o.id=$1`,[id])).rows[0].locked;
      if(order.sales_status==='REFUNDED') throw new ConflictException('Tamamen İade Edilmiş Sipariş Düzenlenemez');
      if(returnState.delivery_locked) throw new ConflictException('Kargo kaydı açılmış veya sonucu belirsiz siparişin teslimat bilgileri panelden değiştirilemez.');
      if(!deliveryEditChannels.includes(order.sales_channel)||!manualCancellationStatuses.includes(order.status)) throw new ConflictException('Bu siparişin teslimat bilgileri düzenlemeye kapalı.');
      const contact=(await client.query<{contact_name:string|null;contact_email:string|null}>('SELECT contact_name,contact_email FROM checkout_sessions WHERE id=$1 FOR UPDATE',[order.checkout_id])).rows[0];
      const payments=(await client.query<{id:string;status:string;provider:string;provider_reference:string}>('SELECT id,status,provider,provider_reference FROM payments WHERE checkout_id=$1 FOR UPDATE',[order.checkout_id])).rows;
      if(payments.length!==1) throw new ConflictException('Ödeme kaydı doğrulanamadı');
      const collected=(await client.query('SELECT id FROM finance_transactions WHERE order_id=$1 AND approved_at IS NOT NULL LIMIT 1',[id])).rowCount;
      const picks=(await client.query<{id:string;status:string}>('SELECT id,status FROM picking_sessions WHERE order_id=$1 FOR UPDATE',[id])).rows;
      const packing=(await client.query('SELECT pk.id FROM packing_sessions pk JOIN picking_sessions ps ON ps.id=pk.picking_session_id WHERE ps.order_id=$1 LIMIT 1',[id])).rowCount;
      const address=(await client.query<{recipient_name:string;phone:string;city:string;district:string;address_line:string;postal_code:string|null}>('SELECT recipient_name,phone,city,district,address_line,postal_code FROM order_addresses WHERE order_id=$1 FOR UPDATE',[id])).rows[0];
      const lines=(await client.query<{id:string;product_id:string;quantity:number;unit_amount:string}>('SELECT id,product_id,quantity,unit_amount FROM order_items WHERE order_id=$1 ORDER BY product_id,id FOR UPDATE',[id])).rows;
      if(!address||!contact) throw new ConflictException('Sipariş bilgileri eksik');
      if(editVersion(contact,address,lines,payments[0].provider_reference)!==dto.version) throw new ConflictException('Sipariş başka bir işlemle değişmiş; ekranı yenileyin');
      if(lines.length!==dto.items.length||lines.some(line=>!dto.items.some(item=>item.itemId===line.id))) throw new BadRequestException('Siparişin bütün ürün satırları gerekli');
      const changes=lines.map(line=>({...line,next:dto.items.find(item=>item.itemId===line.id)!}));
      const financialChanged=changes.some(line=>line.quantity!==line.next.quantity||line.unit_amount!==line.next.unitAmount.toFixed(2));
      const priceChanged=changes.some(line=>line.unit_amount!==line.next.unitAmount.toFixed(2));
      const providerByMethod={TRANSFER:'bank_transfer',HAND_CASH:'cash',TREXTEA_SITE:'trextea_site',COD_CARD:'cash_on_delivery_card',COD_CASH:'cash_on_delivery_cash'} as const;
      const requestedProvider=dto.paymentMethod?providerByMethod[dto.paymentMethod]:undefined;
      const paymentChanged=Boolean(requestedProvider&&requestedProvider!==payments[0].provider);
      const adminFinancialChannel=editableAdminChannels.includes(order.sales_channel);
      if(!adminFinancialChannel&&(financialChanged||paymentChanged)) throw new ConflictException('Bayi siparişlerinde yalnız müşteri ve teslimat bilgileri düzenlenebilir.');
      if(fulfillmentHold&&financialChanged) throw new ConflictException('Onaylı iade sürecinde ürün adetleri ve fiyatları değiştirilemez. Müşteri ve teslimat bilgileri düzeltilebilir.');
      if(priceChanged&&!['SUPER_ADMIN','ADMIN'].includes(actor.role)) throw new ForbiddenException('Sipariş birim fiyatını yalnız yönetici veya Müdür değiştirebilir');
      const financialEditable=adminFinancialChannel&&financialEditStatuses.includes(order.status)&&payments[0].status==='PENDING'&&manualPaymentProviders.includes(payments[0].provider)&&!collected&&!packing&&!hasInvoice&&!returnState.has_shipment&&picks.every(pick=>pick.status==='OPEN');
      if(financialChanged&&!financialEditable) throw new ConflictException('Fatura, tahsilat veya depo işlemi başlamış siparişte yalnız müşteri ve teslimat bilgileri düzeltilebilir');
      if(fulfillmentHold&&paymentChanged) throw new ConflictException('Onaylı iade sürecinde ödeme yöntemi değiştirilemez. Müşteri ve teslimat bilgileri düzeltilebilir.');
      if((financialChanged||paymentChanged)&&moneyCents(order.discount_amount??'0')>0n) throw new ConflictException('Kuponlu siparişte yalnızca müşteri ve teslimat bilgileri düzenlenebilir.');
      if(paymentChanged&&!financialEditable) throw new ConflictException('Fatura, tahsilat veya depo işlemi başlamış siparişte ödeme yöntemi değiştirilemez');
      if(paymentChanged&&requestedProvider?.startsWith('cash_on_delivery')&&order.currency!=='TRY') throw new BadRequestException('Kapıda ödeme yalnız TL olabilir');
      const previousFee=moneyCents(order.cod_service_fee??'0');
      const previousTotal=moneyCents(order.total_amount);
      const previousSubtotal=lines.reduce((sum,line)=>sum+cents(line.unit_amount)*BigInt(line.quantity),0n);
      if(financialChanged && previousTotal!==previousSubtotal+previousFee) throw new ConflictException('Siparişte ürün ve hizmet bedeli dışında tutarlar var. Ürün bilgileri korunur.');
      let nextFee=previousFee;
      if(paymentChanged && requestedProvider){
        if(!requestedProvider.startsWith('cash_on_delivery')) nextFee=0n;
        else if(!payments[0].provider.startsWith('cash_on_delivery')) nextFee=codFee('COD_CASH');
      }
      const amountChanged=financialChanged||nextFee!==previousFee;
      const totalCents=financialChanged
        ? nextFee+changes.reduce((sum,line)=>sum+cents(line.next.unitAmount)*BigInt(line.next.quantity),0n)
        : previousTotal+nextFee-previousFee;
      if((amountChanged&&totalCents<=0n)||totalCents>999999999999n) throw new BadRequestException('Geçersiz sipariş toplamı');
      if(financialChanged) {
      const reservations=(await client.query<{id:string;product_id:string;warehouse_id:string;quantity:number}>("SELECT id,product_id,warehouse_id,quantity FROM stock_reservations WHERE reference_type='checkout' AND reference_id=$1 AND status='ACTIVE' ORDER BY product_id,warehouse_id,id FOR UPDATE",[order.checkout_id])).rows;
      if(reservations.length!==lines.length||lines.some(line=>reservations.filter(r=>r.product_id===line.product_id&&r.quantity===line.quantity).length!==1)) throw new ConflictException('Ayrılan stok doğrulanamadı; sipariş değiştirilmedi');
      for(const line of changes) {
        const reservation=reservations.find(r=>r.product_id===line.product_id)!;
        const delta=line.next.quantity-line.quantity;
        if(delta!==0) {
          const stock=await client.query('UPDATE inventory SET reserved_quantity=reserved_quantity+$1,updated_at=now() WHERE product_id=$2 AND warehouse_id=$3 AND reserved_quantity>=$4 AND physical_quantity-reserved_quantity>=$1 RETURNING product_id',[delta,line.product_id,reservation.warehouse_id,line.quantity]);
          if(!stock.rowCount) throw new ConflictException('Yeni adet için yeterli veya doğrulanabilir stok yok');
          await client.query('UPDATE stock_reservations SET quantity=$1 WHERE id=$2',[line.next.quantity,reservation.id]);
          await client.query('INSERT INTO inventory_movements(product_id,warehouse_id,movement_type,quantity_delta,reference_type,reference_id,created_by) VALUES ($1,$2,$3,0,$4,$5,$6)',[line.product_id,reservation.warehouse_id,delta>0?'RESERVATION':'RELEASE','order_edit',id,actor.id]);
        }
        await client.query('UPDATE order_items SET quantity=$1,unit_amount=$2 WHERE id=$3',[line.next.quantity,line.next.unitAmount.toFixed(2),line.id]);
        await client.query('UPDATE checkout_items SET quantity=$1,unit_amount=$2 WHERE checkout_id=$3 AND product_id=$4',[line.next.quantity,line.next.unitAmount.toFixed(2),order.checkout_id,line.product_id]);
        await client.query('UPDATE picking_items SET expected_quantity=$1 WHERE order_item_id=$2 AND picking_session_id IN (SELECT id FROM picking_sessions WHERE order_id=$3)',[line.next.quantity,line.id,id]);
      }
      }
      const total=amountChanged?formatCents(totalCents):order.total_amount;
      const delivery=[dto.recipientName.trim(),dto.phone.trim(),dto.city.trim(),dto.district.trim(),dto.addressLine.trim(),dto.postalCode.trim()||null];
      await client.query('UPDATE order_addresses SET recipient_name=$1,phone=$2,city=$3,district=$4,address_line=$5,postal_code=$6 WHERE order_id=$7',[...delivery,id]);
      await client.query('UPDATE checkout_addresses SET recipient_name=$1,phone=$2,city=$3,district=$4,address_line=$5,postal_code=$6 WHERE checkout_id=$7',[...delivery,order.checkout_id]);
      await client.query(`UPDATE checkout_sessions SET contact_name=$1,contact_email=$2,total_amount=$3,
        whatsapp_updates_phone=CASE WHEN whatsapp_order_phone($5)=whatsapp_order_phone($6) THEN whatsapp_updates_phone END
        WHERE id=$4`,[dto.recipientName.trim(),dto.contactEmail.trim().toLowerCase(),total,order.checkout_id,delivery[1],address.phone]);
      if(amountChanged) {
        await client.query('UPDATE orders SET total_amount=$1,cod_service_fee=$3 WHERE id=$2',[total,id,formatCents(nextFee)]);
        await client.query('UPDATE payments SET amount=$1 WHERE id=$2',[total,payments[0].id]);
      }
      if(paymentChanged && requestedProvider) {
        const reference = `${requestedProvider}_${randomUUID()}`;
        const paymentId = payments[0].id;
        await client.query('UPDATE payments SET provider=$1,provider_reference=$2 WHERE id=$3',[requestedProvider,reference,paymentId]);
        await client.query("UPDATE payment_attempts SET status='FAILED' WHERE payment_id=$1 AND status='PENDING'",[paymentId]);
        await client.query('INSERT INTO payment_attempts(payment_id,provider_request_id) VALUES ($1,$2)',[paymentId,reference]);
        const nextStatus = requestedProvider.startsWith('cash_on_delivery') ? 'PROCESSING' : 'PENDING_PAYMENT';
        if(nextStatus !== order.status) {
          await client.query('UPDATE orders SET status=$1 WHERE id=$2',[nextStatus,id]);
          await client.query('INSERT INTO order_status_history(order_id,status,actor_user_id) VALUES ($1,$2,$3)',[id,nextStatus,actor.id]);
        }
      }
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,$2,$3,$4,$5)',[actor.id,'order.admin.updated','order',id,JSON.stringify({reason:dto.reason.trim(),currency:order.currency,previous:{contact,address,items:lines,total:order.total_amount,paymentProvider:payments[0].provider},current:{delivery,email:dto.contactEmail.trim().toLowerCase(),items:dto.items,total,paymentProvider:requestedProvider??payments[0].provider}})]);
      return {id,total_amount:total,currency:order.currency};
    });
  }
  async updatePrices(id:string,dto:UpdateAdminOrderPricesDto,actor:RequestUser) {
    if(!['SUPER_ADMIN','ADMIN'].includes(actor.role)) throw new ForbiddenException('Sipariş fiyatını değiştirmek için Yönetici veya Müdür yetkisi gerekir');
    if(!dto.reason.trim()) throw new BadRequestException('Fiyat değişiklik nedeni gerekli');
    if(new Set(dto.items.map(item=>item.itemId)).size!==dto.items.length) throw new BadRequestException('Tekrarlanan sipariş satırı');
    return this.db.transaction(async client=>{
      const order=(await client.query<{checkout_id:string;status:string;sales_status:string;sales_channel:string;total_amount:string;cod_service_fee?:string;discount_amount:string}>(
        `SELECT o.checkout_id,o.status,${reportOrderStatus} AS sales_status,o.sales_channel,o.total_amount,o.cod_service_fee,
        cs.discount_amount FROM orders o JOIN checkout_sessions cs ON cs.id=o.checkout_id
        WHERE o.id=$1 AND o.archived_at IS NULL FOR UPDATE OF o`,[id])).rows[0];
      if(!order) throw new NotFoundException('Sipariş bulunamadı');
      const returnState=(await client.query<{fulfillment_hold:boolean;sales_status:string}>(`SELECT ${reportOrderStatus} AS sales_status,${hasOpenFulfillmentReturn} AS fulfillment_hold FROM orders o WHERE o.id=$1`,[id])).rows[0];
      const fulfillmentHold=returnState.fulfillment_hold;
      order.sales_status=returnState.sales_status;
      if(fulfillmentHold) throw new ConflictException('Onaylı iade süreci tamamlanmadan sipariş fiyatları değiştirilemez.');
      const hasInvoice=(await client.query<{locked:boolean}>(`SELECT ${hasCommittedInvoice} AS locked FROM orders o WHERE o.id=$1`,[id])).rows[0].locked;
      if(order.sales_status==='REFUNDED') throw new ConflictException('Tamamen İade Edilmiş Siparişin Fiyatı Değiştirilemez');
      if(hasInvoice) throw new ConflictException('Paraşüt gönderimi başlayan siparişin fiyatı değiştirilemez');
      if(moneyCents(order.discount_amount??'0')>0n) throw new ConflictException('Kuponlu siparişin fiyatı değiştirilemez.');
      if(!editableAdminChannels.includes(order.sales_channel)||!financialEditStatuses.includes(order.status)) throw new ConflictException('Yalnız gönderilmemiş yönetici siparişinin fiyatı değiştirilebilir');
      const payment=(await client.query<{id:string;status:string;provider:string;provider_reference:string}>(
        'SELECT id,status,provider,provider_reference FROM payments WHERE checkout_id=$1 FOR UPDATE',[order.checkout_id])).rows[0];
      if(!payment||payment.status!=='PENDING'||!manualPaymentProviders.includes(payment.provider)) throw new ConflictException('Tahsil edilmiş siparişin fiyatı değiştirilemez');
      const collection=await client.query('SELECT id FROM finance_transactions WHERE order_id=$1 AND approved_at IS NOT NULL LIMIT 1',[id]);
      if(collection.rowCount) throw new ConflictException('Kısmi tahsilat yapılmış siparişin fiyatı değiştirilemez');
      const packed=await client.query('SELECT pk.id FROM packing_sessions pk JOIN picking_sessions ps ON ps.id=pk.picking_session_id WHERE ps.order_id=$1 AND pk.packed_at IS NOT NULL LIMIT 1',[id]);
      if(packed.rowCount) throw new ConflictException('Paketlenmiş siparişin fiyatı değiştirilemez');
      const picking=(await client.query<{status:string}>('SELECT status FROM picking_sessions WHERE order_id=$1 FOR UPDATE',[id])).rows;
      if(picking.some(session=>session.status!=='OPEN')) throw new ConflictException('Depo hazırlığı başlamış siparişin fiyatı değiştirilemez');
      const packingStarted=await client.query('SELECT pk.id FROM packing_sessions pk JOIN picking_sessions ps ON ps.id=pk.picking_session_id WHERE ps.order_id=$1 LIMIT 1',[id]);
      if(packingStarted.rowCount) throw new ConflictException('Paketleme kaydı açılmış siparişin fiyatı değiştirilemez');
      const shipmentStarted=await client.query('SELECT id FROM shipments WHERE order_id=$1 LIMIT 1',[id]);
      if(shipmentStarted.rowCount) throw new ConflictException('Kargo kaydı olan siparişin fiyatı değiştirilemez');
      const contact=(await client.query<{contact_name:string|null;contact_email:string|null}>('SELECT contact_name,contact_email FROM checkout_sessions WHERE id=$1 FOR UPDATE',[order.checkout_id])).rows[0];
      const address=(await client.query<{recipient_name:string;phone:string;city:string;district:string;address_line:string;postal_code:string|null}>('SELECT recipient_name,phone,city,district,address_line,postal_code FROM order_addresses WHERE order_id=$1 FOR UPDATE',[id])).rows[0];
      const lines=(await client.query<{id:string;product_id:string;quantity:number;unit_amount:string}>('SELECT id,product_id,quantity,unit_amount FROM order_items WHERE order_id=$1 ORDER BY product_id,id FOR UPDATE',[id])).rows;
      if(!contact||!address)throw new ConflictException('Sipariş sürümü doğrulanamadı. Siparişi yeniden yükleyin.');
      if(editVersion(contact,address,lines,payment.provider_reference)!==dto.version)throw new ConflictException('Sipariş başka bir işlemle değişmiş; ekranı yenileyip fiyatları yeniden kontrol edin.');
      if(lines.length!==dto.items.length||lines.some(line=>!dto.items.some(item=>item.itemId===line.id))) throw new BadRequestException('Siparişin bütün ürün satırları gerekli');
      const changes=lines.map(line=>({...line,newAmount:dto.items.find(item=>item.itemId===line.id)!.unitAmount.toFixed(2)}));
      const fee=moneyCents(order.cod_service_fee??'0');
      const previousSubtotal=lines.reduce((sum,line)=>sum+cents(line.unit_amount)*BigInt(line.quantity),0n);
      if(moneyCents(order.total_amount)!==previousSubtotal+fee) throw new ConflictException('Siparişte ürün ve hizmet bedeli dışında tutarlar var. Ürün fiyatları korunur.');
      const totalCents=fee+changes.reduce((sum,line)=>sum+cents(line.newAmount)*BigInt(line.quantity),0n);
      if(totalCents<=0n||totalCents>999999999999n) throw new BadRequestException('Geçersiz sipariş toplamı');
      const total=formatCents(totalCents);
      for(const line of changes) {
        await client.query('UPDATE order_items SET unit_amount=$1 WHERE id=$2',[line.newAmount,line.id]);
        await client.query('UPDATE checkout_items SET unit_amount=$1 WHERE checkout_id=$2 AND product_id=$3',[line.newAmount,order.checkout_id,line.product_id]);
      }
      await client.query('UPDATE orders SET total_amount=$1 WHERE id=$2',[total,id]);
      await client.query('UPDATE checkout_sessions SET total_amount=$1 WHERE id=$2',[total,order.checkout_id]);
      await client.query('UPDATE payments SET amount=$1 WHERE id=$2',[total,payment.id]);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,$2,$3,$4,$5)',[actor.id,'order.admin.prices.updated','order',id,JSON.stringify({reason:dto.reason.trim(),previousTotal:order.total_amount,total,items:changes.map(line=>({itemId:line.id,previous:line.unit_amount,current:line.newAmount}))})]);
      return {id,total_amount:total};
    });
  }
}
