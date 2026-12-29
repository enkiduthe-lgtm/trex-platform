import { checkPaymentReference } from './payment-reference';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { RequestUser } from '../auth/auth.types';
import { DatabaseService } from '../database/database.service';
import { CreateCommissionRuleDto } from './dto/create-commission-rule.dto';
import { CreateCommissionRuleV5Dto, PayCommissionDto, ReverseCommissionDto } from './dto/commission-operation.dto';
import { dealerMarginAmount } from './dealer-margin';
import { moneyCents, WalletClient } from './dealer-wallet';
import { StaffChannelService } from './staff-channel.service';
@Injectable()
export class CommissionsService {
  constructor(private readonly db: DatabaseService) {}
  private salesChannelGroup(channel:string) {
    if (channel === 'WHOLESALE') return 'WHOLESALE';
    if (channel === 'DEALER_PORTAL') return 'DEALER';
    // Perakende, site, pazaryeri, Instagram ve yönetimden girilen perakende
    // siparişleri aynı prim grubunda değerlendirilir.
    return 'RETAIL';
  }
  async createRule(dto: CreateCommissionRuleDto, actor:RequestUser) { if(actor.role!=='SUPER_ADMIN')throw new ForbiddenException('Bu Prim İşlemini Yalnız Müdür Yapabilir'); return (await this.db.query<{ id: string }>('INSERT INTO commission_rules (dealer_level_id,product_id,amount_per_unit) VALUES ($1,$2,$3) RETURNING id', [dto.dealerLevelId ?? null, dto.productId ?? null, dto.amountPerUnit])).rows[0]; }
  async createStaffRule(dto: CreateCommissionRuleV5Dto, actor: RequestUser) { if(actor.role!=='SUPER_ADMIN')throw new ForbiddenException('Bu Prim İşlemini Yalnız Müdür Yapabilir');
    if (!['STAFF','MANAGER'].includes(dto.recipientKind)) throw new BadRequestException('Prim tipi personel veya yönetici olmalıdır');
    return this.db.transaction(async client => {
      const [product,user]=await Promise.all([client.query("SELECT id FROM products WHERE id=$1 AND status='ACTIVE'",[dto.productId]),client.query("SELECT id FROM users WHERE id=$1 AND is_active=true AND role IN ('SUPER_ADMIN','ADMIN','WAREHOUSE','FINANCE')",[dto.recipientUserId])]);
      if(!product.rowCount) throw new NotFoundException('Aktif ürün bulunamadı'); if(!user.rowCount) throw new NotFoundException('Aktif personel bulunamadı');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[JSON.stringify(['staff-commission-rule',dto.productId.toLowerCase(),dto.recipientUserId.toLowerCase(),dto.recipientKind,dto.salesChannelGroup])]);
      const old=await client.query<{id:string;amount_per_unit:string}>(`SELECT id,amount_per_unit FROM commission_rules WHERE product_id=$1 AND recipient_user_id=$2 AND recipient_kind=$3 AND sales_channel_group=$4 AND is_active=true ORDER BY id FOR UPDATE`,[dto.productId,dto.recipientUserId,dto.recipientKind,dto.salesChannelGroup]);
      if(old.rows.length>1)throw new ConflictException('Bu Ürün, Alıcı Ve Kanal İçin Birden Fazla Aktif Kural Var. Fazla Kuralları Kapatıp Tekrar Deneyin.');
      if(old.rowCount){
        if(moneyCents(old.rows[0].amount_per_unit)===moneyCents(String(dto.amountPerUnit)))return {id:old.rows[0].id,updated:true,unchanged:true};
        await client.query('UPDATE commission_rules SET amount_per_unit=$1,created_by=$2 WHERE id=$3',[dto.amountPerUnit,actor.id,old.rows[0].id]);
        await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[actor.id,'commission.rule.updated','commission_rule',old.rows[0].id,JSON.stringify({...dto,previousAmount:old.rows[0].amount_per_unit})]);
        return {id:old.rows[0].id,updated:true};
      }
      const created=await client.query<{id:string}>(`INSERT INTO commission_rules(product_id,recipient_user_id,recipient_kind,sales_channel_group,amount_per_unit,currency,created_by) VALUES($1,$2,$3,$4,$5,'TRY',$6) RETURNING id`,[dto.productId,dto.recipientUserId,dto.recipientKind,dto.salesChannelGroup,dto.amountPerUnit,actor.id]);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[actor.id,'commission.rule.created','commission_rule',created.rows[0].id,JSON.stringify(dto)]); return {...created.rows[0],updated:false};
    });
  }
  async list(actor?:RequestUser){const canSeeAll=actor?(await new StaffChannelService(this.db).access(actor)).canSeeAll:true;const scope=[canSeeAll,actor?.id??null];const [rules,entries,staff,products,accounts]=await Promise.all([
    this.db.query(`SELECT r.id,r.product_id,r.recipient_user_id,r.recipient_kind,r.sales_channel_group,r.amount_per_unit,r.currency,r.is_active,r.created_at,p.name AS product_name,p.sku,u.email AS recipient_email FROM commission_rules r JOIN products p ON p.id=r.product_id LEFT JOIN users u ON u.id=r.recipient_user_id WHERE r.recipient_kind IN ('STAFF','MANAGER') AND ($1::boolean OR r.recipient_user_id=$2::uuid) ORDER BY r.is_active DESC,p.name,u.email`,scope),
    this.db.query(`SELECT e.id,e.order_id,e.order_item_id,e.amount,e.currency,e.status,e.entry_kind,e.created_at,e.finalized_at,e.paid_at,e.reversed_at,e.note,e.source_entry_id,o.order_number,oi.product_name,oi.quantity,u.email AS recipient_email,e.recipient_kind,fu.email AS paid_by_email FROM commission_entries e JOIN orders o ON o.id=e.order_id JOIN order_items oi ON oi.id=e.order_item_id LEFT JOIN users u ON u.id=e.recipient_user_id LEFT JOIN users fu ON fu.id=e.paid_by WHERE e.recipient_user_id IS NOT NULL AND e.calculation_source IS DISTINCT FROM 'STAFF_CHANNEL_POOL_V1' AND ($1::boolean OR e.recipient_user_id=$2::uuid) ORDER BY e.created_at DESC,e.id DESC`,scope),
    this.db.query(`SELECT id,email,role FROM users WHERE is_active=true AND role IN ('SUPER_ADMIN','ADMIN','WAREHOUSE','FINANCE') ORDER BY email`),this.db.query(`SELECT id,name,sku FROM products WHERE status='ACTIVE' ORDER BY name`),this.db.query(`SELECT id,name,currency,account_type FROM finance_accounts WHERE is_active=true ORDER BY name`)]);return {canManage:actor?.role==='SUPER_ADMIN',rules:rules.rows,entries:entries.rows,staff:actor?.role==='SUPER_ADMIN'?staff.rows:[],products:actor?.role==='SUPER_ADMIN'?products.rows:[],accounts:actor?.role==='SUPER_ADMIN'?accounts.rows:[]};}
  async confirmForOrderItem(input: { dealerId: string; orderId: string; orderItemId: string; productId: string; quantity: number },existingClient?:import('pg').PoolClient) {
    const store:WalletClient=existingClient??this.db;
    const snapshot = await store.query<{network_award?:boolean;metadata: {commissionModel?:string;dealerId?:string;prices?:{productId:string;originalAmount:string;orderItemId?:string}[]}}>("SELECT metadata, EXISTS(SELECT 1 FROM dealer_share_snapshots WHERE order_id=$1 AND network_award) AS network_award FROM audit_logs WHERE entity_type='order' AND entity_id=$1 AND action='order.dealer.created' ORDER BY created_at ASC LIMIT 1", [input.orderId]);
    if(snapshot.rows[0]?.network_award)return null;
    const metadata = snapshot.rows[0]?.metadata;
    if (metadata?.commissionModel === 'DEALER_MARGIN_V1') {
      if (metadata.dealerId !== input.dealerId) throw new ConflictException('Bayi Prim Sahibi Doğrulanamadı');
      const run=async(client:import('pg').PoolClient)=>{
        const item = await client.query<{unit_amount:string;quantity:number;currency:string;status:string}>('SELECT oi.unit_amount,oi.quantity,oi.currency,o.status FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.id=$1 AND oi.order_id=$2 AND oi.product_id=$3 FOR UPDATE OF oi', [input.orderItemId,input.orderId,input.productId]);
        const row = item.rows[0];
        if (!row || row.status !== 'DELIVERED') throw new ConflictException('Prim İçin Teslim Edilmiş Sipariş Gerekli');
        // Prefer the recorded order line; legacy snapshots may only identify the product.
        const prices=metadata.prices??[];
        const exact=prices.filter(price=>price.orderItemId===input.orderItemId);
        const candidates=exact.length?exact:prices.filter(price=>!price.orderItemId&&price.productId===input.productId);
        if(candidates.length>1||candidates.some(price=>price.productId!=null&&price.productId!==input.productId))
          throw new ConflictException('Bayi alış fiyatı sipariş satırıyla eşleştirilemedi. Prim kaydedilmedi.');
        const base=candidates[0]?.originalAmount;
        if (base === undefined) throw new ConflictException('Sipariş Anındaki Seviye Fiyatı Bulunamadı');
        const amount = dealerMarginAmount(base,row.unit_amount,Number(row.quantity));
        if (amount === '0.00') return null;
        const entry = await client.query<{id:string;amount:string}>("INSERT INTO commission_entries(dealer_id,order_id,order_item_id,amount,currency,status,entry_kind,available_at,calculation_source,note) VALUES($1,$2,$3,$4,$5,'CONFIRMED','EARN',now(),'DEALER_MARGIN_V1','Bayi Satış Farkı Primi') ON CONFLICT DO NOTHING RETURNING id,amount", [input.dealerId,input.orderId,input.orderItemId,amount,row.currency]);
        const earned = entry.rows[0];
        if (!earned) return null;
        await this.reversePriorDealerRefunds(client,input.orderId,input.orderItemId,earned.id);
        return earned;
      };
      return existingClient?run(existingClient):this.db.transaction(run);
    }
    const run=async(client:import('pg').PoolClient)=>{
      const rule=await client.query<{id:string;amount_per_unit:string}>(`
        SELECT r.id,r.amount_per_unit
        FROM commission_rules r JOIN dealers d ON d.id=$2
        WHERE r.recipient_kind='DEALER' AND r.recipient_user_id IS NULL AND r.is_active
          AND (r.product_id=$1 OR r.product_id IS NULL)
          AND (r.dealer_level_id=d.dealer_level_id OR r.dealer_level_id IS NULL)
          AND r.starts_at<=now() AND (r.ends_at IS NULL OR r.ends_at>now())
        ORDER BY r.product_id NULLS LAST,r.dealer_level_id NULLS LAST,r.starts_at DESC,r.id LIMIT 1
      `,[input.productId,input.dealerId]);
      if(!rule.rows[0])return null;
      const entry=await client.query<{id:string;amount:string}>("INSERT INTO commission_entries (dealer_id,order_id,order_item_id,rule_id,amount,status,available_at) VALUES ($1,$2,$3,$4,$5,'CONFIRMED',now()) ON CONFLICT (dealer_id,order_item_id,rule_id) DO NOTHING RETURNING id,amount",[input.dealerId,input.orderId,input.orderItemId,rule.rows[0].id,Number(rule.rows[0].amount_per_unit)*input.quantity]);
      const earned=entry.rows[0];
      if(!earned)return null;
      await this.reversePriorDealerRefunds(client,input.orderId,input.orderItemId,earned.id);
      return earned;
    };
    return existingClient?run(existingClient):this.db.transaction(run);
  }
  private async reversePriorDealerRefunds(client:import('pg').PoolClient,orderId:string,orderItemId:string,entryId:string){
    const priorRefunds = await client.query<{id:string}>(
      `SELECT r.id FROM returns r JOIN return_items ri ON ri.return_id=r.id
       WHERE r.order_id=$1 AND ri.order_item_id=$2 AND r.status='REFUNDED'
       ORDER BY r.completed_at NULLS FIRST,r.id`, [orderId,orderItemId],
    );
    for (const refund of priorRefunds.rows) {
      await this.reverseForOrder(orderId,null,'Teslimattan önce tamamlanan iade',client,refund.id,entryId);
    }
  }
  async awardForDeliveredOrder(orderId:string,actorId:string|null,existingClient?:import('pg').PoolClient){const run=async(client:import('pg').PoolClient)=>{const order=await client.query<{sales_channel:string}>('SELECT sales_channel FROM orders WHERE id=$1 FOR UPDATE',[orderId]);if(!order.rowCount)throw new NotFoundException('Sipariş bulunamadı');const group=this.salesChannelGroup(order.rows[0].sales_channel);const pooled=await new StaffChannelService(this.db).award(client,orderId,group);if(pooled.handled){
      // A pre-shipment refund may have completed before the staff earnings existed.
      const refunds = await client.query<{return_id:string;entry_id:string}>(`
        SELECT r.id AS return_id, e.id AS entry_id
        FROM returns r JOIN return_items ri ON ri.return_id=r.id
        JOIN commission_entries e ON e.order_id=r.order_id AND e.order_item_id=ri.order_item_id
        WHERE r.order_id=$1 AND r.status='REFUNDED'
          AND e.entry_kind='EARN' AND e.calculation_source='STAFF_CHANNEL_POOL_V1'
        ORDER BY r.completed_at NULLS FIRST,r.id,e.id`,[orderId]);
      for(const row of refunds.rows){
        await this.reverseForOrder(orderId,actorId,'Teslimattan önce tamamlanan iade',client,row.return_id,row.entry_id);
      }
      return {created:pooled.created};
    }
    const items=await client.query<{id:string;product_id:string;quantity:number;currency:string}>('SELECT id,product_id,quantity,currency FROM order_items WHERE order_id=$1 ORDER BY id FOR UPDATE',[orderId]);let created=0;for(const item of items.rows){const rules=await client.query<{id:string;recipient_user_id:string;recipient_kind:string;amount_per_unit:string}>(`SELECT r.id,r.recipient_user_id,r.recipient_kind,r.amount_per_unit FROM commission_rules r JOIN users u ON u.id=r.recipient_user_id WHERE r.product_id=$1 AND r.is_active=true AND r.recipient_kind IN ('STAFF','MANAGER') AND u.is_active=true AND (r.sales_channel_group IS NULL OR r.sales_channel_group=$2)`,[item.product_id,group]);for(const rule of rules.rows){const amount=Number((Number(rule.amount_per_unit)*item.quantity).toFixed(2));const entry=await client.query(`INSERT INTO commission_entries(recipient_user_id,recipient_kind,order_id,order_item_id,rule_id,amount,currency,status,entry_kind,note) VALUES($1,$2,$3,$4,$5,$6,$7,'PENDING','EARN','Teslim edilen sipariş primi') ON CONFLICT DO NOTHING RETURNING id`,[rule.recipient_user_id,rule.recipient_kind,orderId,item.id,rule.id,amount,item.currency]);created+=entry.rowCount??0;}}if(created)await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[actorId,'commission.entries.pending','order',orderId,JSON.stringify({count:created,group})]);return {created};};return existingClient?run(existingClient):this.db.transaction(run);}
  async finalize(entryId:string,actor:RequestUser){if(actor.role!=='SUPER_ADMIN')throw new ForbiddenException('Bu Prim İşlemini Yalnız Müdür Yapabilir');await new StaffChannelService(this.db).authorizeEntry(entryId,actor);return this.db.transaction(async client=>{const entry=await client.query<{id:string}>(`UPDATE commission_entries SET status='CONFIRMED',finalized_at=now() WHERE id=$1 AND entry_kind='EARN' AND status='PENDING' RETURNING id`,[entryId]);if(!entry.rowCount)throw new ConflictException('Yalnızca bekleyen prim kesinleştirilebilir');await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,$2,$3,$4)',[actor.id,'commission.finalized','commission_entry',entryId]);return {id:entryId,status:'CONFIRMED'};});}
  async pay(entryId:string,dto:PayCommissionDto,actor:RequestUser){if(actor.role!=='SUPER_ADMIN')throw new ForbiddenException('Bu Prim İşlemini Yalnız Müdür Yapabilir');const pooled=await new StaffChannelService(this.db).payIfPooled(entryId,dto,actor);if(pooled)return pooled;await new StaffChannelService(this.db).authorizeEntry(entryId,actor);return this.db.transaction(async client=>{const entry=await client.query<{id:string;amount:string;currency:string;recipient_email:string;order_number:string}>(`SELECT e.id,e.amount,e.currency,u.email AS recipient_email,o.order_number FROM commission_entries e JOIN users u ON u.id=e.recipient_user_id JOIN orders o ON o.id=e.order_id WHERE e.id=$1 AND e.entry_kind='EARN' AND e.status='CONFIRMED' FOR UPDATE`,[entryId]);if(!entry.rowCount)throw new ConflictException('Yalnızca kesinleşmiş ve ödenmemiş prim ödenebilir');const account=await client.query<{id:string}>('SELECT id FROM finance_accounts WHERE id=$1 AND is_active=true AND currency=$2 FOR UPDATE',[dto.accountId,entry.rows[0].currency]);if(!account.rowCount)throw new ConflictException('Prim için aynı para biriminde aktif bir finans hesabı seçin');const reference=await checkPaymentReference(client,dto.accountId,dto.referenceNumber);
   const transaction=await client.query<{id:string}>(`INSERT INTO finance_transactions(account_id,order_id,kind,amount,payment_status,counterparty_name,reference_number,description,created_by) VALUES($1,(SELECT order_id FROM commission_entries WHERE id=$2),'PRIME_EXPENSE',$3,'PAID',$4,$5,$6,$7) RETURNING id`,[dto.accountId,entryId,entry.rows[0].amount,entry.rows[0].recipient_email,reference,`${entry.rows[0].order_number} prim ödemesi`,actor.id]);await client.query(`UPDATE commission_entries SET status='PAID',paid_at=now(),paid_by=$1,finance_transaction_id=$2 WHERE id=$3`,[actor.id,transaction.rows[0].id,entryId]);return {id:entryId,status:'PAID',financeTransactionId:transaction.rows[0].id};});}
  async reverseForOrder(orderId:string,actorId:string|null,reason:string,existingClient?:import('pg').PoolClient,returnId?:string,onlyEntryId?:string) {
    const run=async(client:import('pg').PoolClient)=>{
      const entries=await client.query<{id:string;dealer_id:string|null;recipient_user_id:string;recipient_kind:string;order_item_id:string;rule_id:string|null;amount:string;currency:string;calculation_source:string|null}>(`SELECT id,dealer_id,recipient_user_id,recipient_kind,order_item_id,rule_id,amount,currency,calculation_source FROM commission_entries WHERE order_id=$1 AND entry_kind='EARN' AND status IN ('PENDING','CONFIRMED','AVAILABLE','PAID')${onlyEntryId?' AND id=$2::uuid':''} ORDER BY id FOR UPDATE`,onlyEntryId?[orderId,onlyEntryId]:[orderId]);
      let reversed=0;
      for(const e of entries.rows) {
        const isDealerMargin = Boolean(e.dealer_id && e.calculation_source==='DEALER_MARGIN_V1');
        if(e.dealer_id||e.calculation_source==='STAFF_CHANNEL_POOL_V1') {
          const duplicate=await client.query("SELECT id FROM commission_entries WHERE source_entry_id=$1 AND entry_kind='REVERSAL' AND return_id IS NOT DISTINCT FROM $2::uuid",[e.id,returnId??null]);
          if(duplicate.rowCount)continue;
          const previous=await client.query<{amount:string}>("SELECT COALESCE(SUM(amount),0)::text AS amount FROM commission_entries WHERE source_entry_id=$1 AND entry_kind='REVERSAL'",[e.id]);
          const originalCents=moneyCents(e.amount);
          const alreadyReversed=-moneyCents(previous.rows[0].amount);
          const remaining=originalCents-alreadyReversed;
          if(remaining<=0n)continue;
          let cents=remaining;
          if(returnId) {
            const quantity=(await client.query<{returned:number;original:number;previously_returned:number}>(`
              SELECT ri.quantity AS returned,oi.quantity AS original,
                COALESCE((SELECT SUM(items.quantity)::int FROM return_items items
                  JOIN returns r ON r.id=items.return_id
                  WHERE items.order_item_id=oi.id AND r.order_id=oi.order_id AND r.id<>$1 AND r.status='REFUNDED'),0) AS previously_returned
              FROM return_items ri JOIN order_items oi ON oi.id=ri.order_item_id
              WHERE ri.return_id=$1 AND oi.id=$2`,[returnId,e.order_item_id])).rows[0];
            if(!quantity)continue;
            // Dealer rules and margins are per unit. Staff pools need cumulative rounding.
            const refundedUnits=Math.min(quantity.original,quantity.returned + (e.dealer_id ? 0 : quantity.previously_returned));
            cents=originalCents*BigInt(refundedUnits)/BigInt(quantity.original);
            if(!e.dealer_id)cents-=alreadyReversed;
            if(cents>remaining)cents=remaining;
          }
          if(cents<=0n)continue;
          const amount='-'+(cents/100n)+'.'+String(cents%100n).padStart(2,'0');
          if(e.calculation_source==='STAFF_CHANNEL_POOL_V1'){
            const inserted=await client.query("INSERT INTO commission_entries(recipient_user_id,recipient_kind,order_id,order_item_id,amount,currency,status,entry_kind,source_entry_id,return_id,calculation_source,note,reversed_at,staff_settings_id,staff_rate_id,staff_role,staff_channel_group,staff_unit_amount,staff_pool_amount,staff_share_count) SELECT recipient_user_id,recipient_kind,order_id,order_item_id,$1,currency,'REVERSED','REVERSAL',id,$2,calculation_source,$3,now(),staff_settings_id,staff_rate_id,staff_role,staff_channel_group,staff_unit_amount,staff_pool_amount,staff_share_count FROM commission_entries WHERE id=$4 ON CONFLICT DO NOTHING RETURNING id",[amount,returnId??null,reason,e.id]);
            reversed+=inserted.rowCount??0;continue;
          }
          // The legacy dealer rule is retained on the source entry. Reusing its rule_id
          // here would collide with the original earning's unique key.
          const inserted=await client.query(`
            INSERT INTO commission_entries(dealer_id,recipient_kind,order_id,order_item_id,amount,currency,status,entry_kind,source_entry_id,return_id,calculation_source,note,reversed_at)
            VALUES($1,'DEALER',$2,$3,$4,$5,'REVERSED','REVERSAL',$6,$7,
              $9,$8,now())
            ON CONFLICT DO NOTHING RETURNING id`,
            [e.dealer_id,orderId,e.order_item_id,amount,e.currency,e.id,returnId??null,reason,isDealerMargin?'DEALER_MARGIN_V1':'DEALER_RULE_REVERSAL_V1']);
          reversed+=inserted.rowCount??0;continue;
        }
        const result=await client.query("INSERT INTO commission_entries(recipient_user_id,recipient_kind,order_id,order_item_id,rule_id,amount,currency,status,entry_kind,source_entry_id,note,reversed_at) VALUES($1,$2,$3,$4,$5,$6,$7,'REVERSED','REVERSAL',$8,$9,now()) ON CONFLICT DO NOTHING RETURNING id",[e.recipient_user_id,e.recipient_kind,orderId,e.order_item_id,e.rule_id,-Number(e.amount),e.currency,e.id,reason]);
        if(result.rowCount){await client.query("UPDATE commission_entries SET status=CASE WHEN status='PAID' THEN status ELSE 'REVERSED' END,reversed_at=now(),note=$1 WHERE id=$2",[reason,e.id]);reversed++;}
      }
      if(reversed)await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[actorId,'commission.reversed','order',orderId,JSON.stringify({count:reversed,reason,returnId,entryId:onlyEntryId??null})]);
      return {reversed};
    };
    return existingClient?run(existingClient):this.db.transaction(run);
  }
  async reverse(entryId:string,dto:ReverseCommissionDto,actor:RequestUser){if(actor.role!=='SUPER_ADMIN')throw new ForbiddenException('Bu Prim İşlemini Yalnız Müdür Yapabilir');await new StaffChannelService(this.db).authorizeEntry(entryId,actor);const entry=await this.db.query<{order_id:string}>(`SELECT order_id FROM commission_entries WHERE id=$1 AND entry_kind='EARN'`,[entryId]);if(!entry.rowCount)throw new NotFoundException('Prim kaydı bulunamadı');return this.reverseForOrder(entry.rows[0].order_id,actor.id,dto.note?.trim()||'Yönetici ters kaydı',undefined,undefined,entryId);}
  async deactivateRule(id:string,actor:RequestUser){
    if(actor.role!=='SUPER_ADMIN')throw new ForbiddenException('Bu Prim İşlemini Yalnız Müdür Yapabilir');
    return this.db.transaction(async client=>{
      const result=await client.query(`UPDATE commission_rules SET is_active=false,ends_at=now(),ended_by=$1 WHERE id=$2 AND is_active=true RETURNING id`,[actor.id,id]);
      if(!result.rowCount)throw new NotFoundException('Aktif prim kuralı bulunamadı');
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,$2,$3,$4)',[actor.id,'commission.rule.deactivated','commission_rule',id]);
      return result.rows[0];
    });
  }
}
