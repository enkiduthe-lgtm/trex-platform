import { pendingRefundQuantity, completedRefundAmount, netItemQuantity, netOrderAmount, orderQueueStages, orderQueueStatusSql, reportOrderStatus } from '../orders/report-order-status';
import { changeParent, consumeInvitation, directorOnly, lockNetwork, ownDealer, requireActiveBranch } from './dealer-network';
import { reportPeriod } from '../orders/report-period';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { RequestUser } from '../auth/auth.types';
import { CreateDealerDto } from './dto/create-dealer.dto';
import { CreateDealerLevelDto } from './dto/create-dealer-level.dto';
import { DealerStatus } from './dto/update-dealer-status.dto';
import { PublicDealerApplicationDto } from './dto/public-dealer-application.dto';
import { CreateDealerBankAccountDto, CreateDealerLedgerEntryDto, CreateDealerPriceGroupDto } from './dto/dealer-commercial.dto';
import { randomUUID } from 'crypto';
import * as argon2 from 'argon2';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationChannel } from '../notifications/dto/create-notification.dto';
@Injectable()
export class DealersService {
  constructor(private readonly db: DatabaseService, private readonly notifications: NotificationsService) {}
  private async email(recipient: string, subject: string, body: string) { await this.notifications.send({ channel: NotificationChannel.EMAIL, recipient, subject, body }).catch(() => undefined); }
  private async audit(actor: RequestUser, action: string, entityId: string) {
    await this.db.query('INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id) VALUES ($1,$2,$3,$4)', [actor.id, action, 'dealer', entityId]);
  }
  async create(dto: CreateDealerDto, actor: RequestUser) {
    if (dto.parentDealerId) { directorOnly(actor); await this.assertActiveParent(dto.parentDealerId); }
    try {
      const dealer = await this.db.query<{ id: string }>("INSERT INTO dealers (code,company_name,tax_number,parent_dealer_id,dealer_level_id,status) VALUES ($1,$2,$3,$4,$5,'RECEIVED') RETURNING id", [dto.code, dto.companyName, dto.taxNumber ?? null, dto.parentDealerId ?? null, dto.dealerLevelId ?? null]);
      await this.db.query('INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id) VALUES ($1,$2,$3,$4)', [actor.id, 'dealer.created', 'dealer', dealer.rows[0].id]); return dealer.rows[0];
    } catch (error: unknown) { if ((error as { code?: string }).code === '23505') throw new ConflictException('Dealer code already exists'); throw error; }
  }
  async createPublicApplication(dto: PublicDealerApplicationDto) {
    if (dto.password.length < 12) throw new ConflictException('Şifre en az 12 karakter olmalıdır');
    const code = `APP-${randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
    const email = dto.email.trim().toLowerCase();
    const iban = dto.iban?.replace(/\s/g, '').toUpperCase() || null;    const accountHolder = dto.accountHolder?.trim() || null;    const companyName = dto.companyName?.trim() || `Bireysel bayi · ${dto.contactName.trim()}`;
    const passwordHash = await argon2.hash(dto.password, { type: argon2.argon2id });
    try {
      const application = await this.db.transaction(async client => {
        const result = await client.query<{ id: string }>(`INSERT INTO dealers(code,company_name,tax_number,status,contact_name,authorized_full_name,contact_email,contact_phone,city,region,company_address,tax_office,monthly_sales_target,sales_channels,social_media) VALUES ($1,$2,$3,'RECEIVED',$4,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`, [code, companyName, dto.taxNumber?.trim() || null, dto.contactName.trim(), email, dto.phone.trim(), dto.city.trim(), dto.district.trim() || dto.region?.trim() || null, dto.address.trim(), dto.taxOffice?.trim() || null, dto.monthlySalesTarget, dto.salesChannels?.trim() || null, dto.socialMedia?.trim() || null]);
        const dealerId = result.rows[0].id;
        if(dto.invitation) await consumeInvitation(client,dto.invitation,dealerId);
        if (iban && accountHolder) await client.query('INSERT INTO dealer_bank_accounts(dealer_id,account_holder,iban,is_primary) VALUES($1,$2,$3,true)', [dealerId, accountHolder, iban]);
        const user = await client.query<{ id: string }>("INSERT INTO users(email,password_hash,role,is_active) VALUES($1,$2,'DEALER',false) RETURNING id", [email, passwordHash]);
        await client.query('INSERT INTO dealer_user_accounts(dealer_id,user_id) VALUES($1,$2)', [dealerId, user.rows[0].id]);
        return { applicationId: dealerId, status: 'RECEIVED' };
      });
      await this.email(email, 'TREX Tea bayi başvurunuz alındı', 'Başvurunuz alındı. Yönetici onayı sonrasında seçtiğiniz e-posta ve şifreyle giriş yapabilirsiniz.');
      const admins = await this.db.query<{ email: string }>("SELECT email FROM users WHERE role='SUPER_ADMIN' AND is_active=true");
      await Promise.all(admins.rows.map(admin => this.email(admin.email, 'Yeni bayi başvurusu', `${companyName} adlı firmadan bayi başvurusu geldi.`)));
      return application;
    } catch (error: unknown) { if ((error as { code?: string }).code === '23505') throw new ConflictException('Bu e-posta, IBAN veya bayi kaydı zaten kullanılıyor'); throw error; }
  }
  async list() { return (await this.db.query('SELECT d.id,d.code,d.company_name,d.tax_number,d.status,d.dealer_level_id,d.parent_dealer_id,d.price_group_id,d.created_at,d.contact_name,d.contact_email,d.contact_phone,d.city,d.region,d.company_address,d.monthly_sales_target,l.name AS dealer_level_name,p.company_name AS parent_dealer_name,g.name AS price_group_name FROM dealers d LEFT JOIN dealer_levels l ON l.id=d.dealer_level_id LEFT JOIN dealers p ON p.id=d.parent_dealer_id LEFT JOIN dealer_price_groups g ON g.id=d.price_group_id WHERE d.archived_at IS NULL ORDER BY d.created_at DESC')).rows; }
  async detail(id:string) {
    const dealer=await this.db.query(`SELECT d.id,d.code,d.company_name,d.status,d.contact_name,d.contact_email,d.contact_phone,d.city,d.region,d.company_address,d.tax_number,d.tax_office,d.monthly_sales_target,d.sales_channels,d.social_media,d.created_at,l.name AS dealer_level_name, profile.name AS profile_name, profile.avatar AS profile_avatar, profile.photo AS profile_photo
      FROM dealers d LEFT JOIN dealer_levels l ON l.id=d.dealer_level_id
      LEFT JOIN LATERAL (SELECT u.panel_display_name AS name,u.panel_avatar::text AS avatar,u.panel_photo_jpeg AS photo
        FROM dealer_user_accounts account JOIN users u ON u.id=account.user_id
        WHERE account.dealer_id=d.id AND u.role='DEALER'
        ORDER BY u.is_active DESC,u.created_at,u.id LIMIT 1) profile ON true
      WHERE d.id=$1`,[id]);
    if(!dealer.rowCount)throw new NotFoundException('Bayi Bulunamadı');
    const source=this.dealerOrderSource();
    const [orders,returns,commissions,requests,deductions,spends,commercial]=await Promise.all([
      this.db.query(`${source} SELECT o.id,o.order_number,${orderQueueStatusSql} AS status,o.total_amount,
        ${completedRefundAmount}::text AS refunded_amount,${netOrderAmount}::text AS net_amount,o.currency,o.created_at
        FROM dealer_orders d JOIN orders o ON o.id::text=d.entity_id LEFT JOIN shipments s ON s.order_id=o.id
        WHERE d.dealer_id=$1 AND o.archived_at IS NULL ORDER BY o.created_at DESC,o.id`,[id]),
      this.db.query(`${source} SELECT r.id,r.status,r.reason,r.requested_at,r.completed_at,o.id AS order_id,o.order_number FROM dealer_orders d JOIN orders o ON o.id::text=d.entity_id JOIN returns r ON r.order_id=o.id WHERE d.dealer_id=$1 ORDER BY r.requested_at DESC,r.id`,[id]),
      this.db.query(`SELECT e.id,e.amount,e.currency,e.status,e.entry_kind,e.created_at,e.paid_at,e.reversed_at,e.note,o.id AS order_id,o.order_number,oi.product_name,oi.quantity FROM commission_entries e JOIN orders o ON o.id=e.order_id JOIN order_items oi ON oi.id=e.order_item_id WHERE e.dealer_id=$1 AND e.recipient_user_id IS NULL ORDER BY e.created_at DESC,e.id`,[id]),
      this.db.query('SELECT id,amount,currency,status,due_date,created_at,paid_at,reference_number,note FROM dealer_prim_requests WHERE dealer_id=$1 ORDER BY created_at DESC,id',[id]),
      this.db.query('SELECT f.id,f.amount,f.currency,f.note,f.created_at,o.id AS order_id,o.order_number FROM dealer_prim_deductions f JOIN returns r ON r.id=f.return_id JOIN orders o ON o.id=r.order_id WHERE f.dealer_id=$1 ORDER BY f.created_at DESC,f.id',[id]),
      this.db.query(`SELECT s.id,s.amount,'TRY' AS currency,s.created_at,o.id AS order_id,o.order_number,'SPEND' AS kind FROM dealer_commission_spends s JOIN orders o ON o.id=s.order_id WHERE s.dealer_id=$1 UNION ALL SELECT f.id,f.amount,'TRY',f.created_at,o.id,o.order_number,'REFUND' FROM dealer_prim_refunds f JOIN orders o ON o.id=f.order_id WHERE f.dealer_id=$1 ORDER BY created_at DESC,id`,[id]),
      this.commercialSummary(id),
    ]);
    return {dealer:dealer.rows[0],orders:orders.rows,returns:returns.rows,commissions:commissions.rows,requests:requests.rows,deductions:deductions.rows,spends:spends.rows,commercial};
  }
  private dealerOrderSource() {
    const uuid='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
    return `WITH dealer_orders AS(
      SELECT DISTINCT ON(entity_id) entity_id,
        CASE WHEN metadata->>'dealerId' ~* '${uuid}' THEN (metadata->>'dealerId')::uuid END dealer_id,
        CASE WHEN metadata->>'dealerLevelId' ~* '${uuid}' THEN (metadata->>'dealerLevelId')::uuid END level_id,
        NULLIF(trim(metadata->>'dealerLevelName'),'') AS level_name
      FROM audit_logs WHERE entity_type='order' AND action='order.dealer.created'
      ORDER BY entity_id,created_at,id
    )`;
  }
  async ranking(actor:RequestUser){
    if(actor?.role!=='SUPER_ADMIN')throw new ForbiddenException();
    const result=await this.db.query(`${this.dealerOrderSource()}, sales AS (
      SELECT d.id,d.company_name,d.code,count(*)::int AS orders,sum(${netOrderAmount}) AS revenue
      FROM orders o JOIN dealer_orders a ON a.entity_id=o.id::text JOIN dealers d ON d.id=a.dealer_id
      WHERE o.archived_at IS NULL AND d.archived_at IS NULL AND d.status='ACTIVE'
        AND o.status='DELIVERED' AND o.currency='TRY' AND (${reportOrderStatus})='DELIVERED'
        AND o.created_at>=date_trunc('month',now() AT TIME ZONE 'Europe/Istanbul') AT TIME ZONE 'Europe/Istanbul'
        AND o.created_at<=now()
      GROUP BY d.id,d.company_name,d.code
    ) SELECT id,company_name,code,orders,revenue::text AS amount,rank() OVER(ORDER BY revenue DESC)::int AS place
      FROM sales ORDER BY revenue DESC,orders DESC,id LIMIT 10`);
    return result.rows;
  }
  async salesReport(days=30) {
    const period=reportPeriod(days),args=[period.dateFrom,period.dateTo],where="o.archived_at IS NULL AND o.created_at>=($1::date::timestamp AT TIME ZONE 'Europe/Istanbul') AND o.created_at<(($2::date+1)::timestamp AT TIME ZONE 'Europe/Istanbul')";
    const [totals,rows]=await Promise.all([
      this.db.query<{currency:string;order_count:number;revenue:string}>(`${this.dealerOrderSource()} SELECT o.currency,count(*)::int order_count,COALESCE(SUM(${netOrderAmount}) FILTER(WHERE report.status NOT IN ('CANCELLED','REFUNDED')),0)::text revenue FROM orders o JOIN dealer_orders a ON a.entity_id=o.id::text JOIN dealers d ON d.id=a.dealer_id CROSS JOIN LATERAL (SELECT ${reportOrderStatus} AS status) report WHERE ${where} GROUP BY o.currency ORDER BY o.currency`,args),
      this.db.query(`${this.dealerOrderSource()} SELECT d.id,d.code,d.company_name,a.level_id AS dealer_level_id,l.name AS dealer_level_name,o.currency,count(*)::int order_count,COALESCE(SUM(${netOrderAmount}) FILTER(WHERE report.status NOT IN ('CANCELLED','REFUNDED')),0)::text revenue,COALESCE(AVG(${netOrderAmount}) FILTER(WHERE report.status NOT IN ('CANCELLED','REFUNDED')),0)::text average_order,COALESCE(SUM(oi.quantity) FILTER(WHERE report.status NOT IN ('CANCELLED','REFUNDED')),0)::int item_count FROM dealer_orders a JOIN orders o ON o.id::text=a.entity_id JOIN dealers d ON d.id=a.dealer_id LEFT JOIN dealer_levels l ON l.id=a.level_id LEFT JOIN LATERAL(SELECT SUM(${netItemQuantity}) AS quantity FROM order_items oi WHERE oi.order_id=o.id) oi ON true CROSS JOIN LATERAL (SELECT ${reportOrderStatus} AS status) report WHERE ${where} GROUP BY d.id,a.level_id,l.name,o.currency ORDER BY COALESCE(SUM(${netOrderAmount}) FILTER(WHERE report.status NOT IN ('CANCELLED','REFUNDED')),0) DESC,d.company_name`,args)
    ]);
    return {...period,totals:totals.rows.find(row=>row.currency.trim()==='TRY')??{currency:'TRY',order_count:0,revenue:'0'},totalsByCurrency:totals.rows,dealers:rows.rows};
  }
  async salesReportDetail(dateFrom?:string,dateTo?:string,dealerId?:string,product?:string,status?:string) {
    const period=reportPeriod(30,dateFrom,dateTo);
    if(dealerId&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(dealerId))throw new BadRequestException('Geçerli Bir Bayi Seçin.');
    if(status&&!orderQueueStages.includes(status))throw new BadRequestException('Geçerli Bir Sipariş Durumu Seçin.');
    const search=product?.trim().replace(/[\\%_]/g,'\\$&')||null;
    return (await this.db.query(`${this.dealerOrderSource()} SELECT d.id AS dealer_id,d.code AS dealer_code,d.company_name,a.level_id AS dealer_level_id,COALESCE(a.level_name,l.name) AS dealer_level_name,o.id AS order_id,o.order_number,o.created_at,report.status,o.total_amount,o.currency,
      oi.id AS item_id,oi.product_name,oi.sku,oi.quantity,oi.unit_amount,(oi.quantity*oi.unit_amount)::text AS line_total,
      ${pendingRefundQuantity('line')} AS pending_refund_quantity,units.net_quantity::int,(units.net_quantity*oi.unit_amount)::text AS net_line_total,COALESCE(payment.status::text,'') AS payment_status
      FROM dealer_orders a JOIN orders o ON o.id::text=a.entity_id JOIN dealers d ON d.id=a.dealer_id JOIN order_items oi ON oi.order_id=o.id LEFT JOIN dealer_levels l ON l.id=a.level_id
      LEFT JOIN shipments s ON s.order_id=o.id
      CROSS JOIN LATERAL (SELECT ${orderQueueStatusSql} AS status) report
      CROSS JOIN LATERAL (SELECT CASE WHEN report.status IN ('CANCELLED','REFUNDED') THEN 0 ELSE ${netItemQuantity} END AS net_quantity) units
      LEFT JOIN LATERAL(SELECT status FROM payments WHERE checkout_id=o.checkout_id ORDER BY created_at DESC,id DESC LIMIT 1) payment ON true
      WHERE o.archived_at IS NULL AND o.created_at>=($1::date::timestamp AT TIME ZONE 'Europe/Istanbul') AND o.created_at<(($2::date+1)::timestamp AT TIME ZONE 'Europe/Istanbul')
        AND ($3::uuid IS NULL OR d.id=$3::uuid) AND ($4::text IS NULL OR oi.product_name ILIKE '%'||$4||'%' OR oi.sku ILIKE '%'||$4||'%') AND ($5::text IS NULL OR report.status=$5)
      ORDER BY o.created_at DESC,o.id,oi.id`,[period.dateFrom,period.dateTo,dealerId||null,search,status||null])).rows;
  }
  async listLevels() { return (await this.db.query('SELECT id,code,name,sort_order,is_active FROM dealer_levels WHERE is_active=true ORDER BY sort_order')).rows; }
  async createLevel(dto: CreateDealerLevelDto, actor: RequestUser) {
    try { return await this.db.transaction(async client=>{await client.query("SELECT pg_advisory_xact_lock(hashtext('dealer-level-count'))");const count=await client.query<{count:string}>('SELECT count(*)::text AS count FROM dealer_levels WHERE is_active=true');if(Number(count.rows[0].count)>=3)throw new ConflictException('En Fazla Üç Aktif Bayi Seviyesi Tanımlanabilir');const created=await client.query<{id:string}>('INSERT INTO dealer_levels(code,name,sort_order) VALUES($1,$2,$3) RETURNING id',[dto.code.trim(),dto.name.trim(),dto.sortOrder]);await client.query("INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,'dealer_level.created','dealer',$2)",[actor.id,created.rows[0].id]);return created.rows[0];}); }
    catch (error: unknown) { if ((error as { code?: string }).code === '23505') throw new ConflictException('Dealer level code and order must be unique'); throw error; }
  }
  async updateLevel(levelId:string,name:string,actor:RequestUser) { const result=await this.db.query<{id:string}>('UPDATE dealer_levels SET name=$1 WHERE id=$2 RETURNING id',[name.trim(),levelId]); if(!result.rowCount) throw new NotFoundException('Bayi seviyesi bulunamadı'); await this.audit(actor,'dealer_level.updated',levelId); return result.rows[0]; }
  async makeRoot(id:string,parent:string,level:string,actor:RequestUser){
    directorOnly(actor);
    return this.db.transaction(async client=>{
      await lockNetwork(client);
      const {rows:[d]}=await client.query(`SELECT dealer_level_id,price_group_id FROM dealers
        WHERE id=$1 AND parent_dealer_id=$2 AND status='ACTIVE' AND archived_at IS NULL FOR UPDATE`,[id,parent]);
      if(!d)throw new ConflictException('Aktif alt bayi veya üst bayi değişti. Listeyi yenileyin.');
      const valid=await client.query('SELECT id FROM dealer_levels WHERE id=$1 AND is_active FOR SHARE',[level]);
      if(!valid.rowCount)throw new ConflictException('Aktif bir seviye seçin.');
      const invalid=await client.query(`SELECT 1 FROM dealer_share_terms t WHERE
        (t.dealer_id=$1 AND t.state IN ('ACCEPTED','OFFERED') AND t.parent_id IS DISTINCT FROM $2)
        OR (t.parent_id=$1 AND t.state IN ('ACCEPTED','OFFERED') AND NOT EXISTS (
          SELECT 1 FROM dealer_share_terms a WHERE a.dealer_id=$1 AND a.parent_id=$2
          AND a.product_id=t.product_id AND a.state='ACCEPTED' AND a.unit_cents>=t.unit_cents)) LIMIT 1`,[id,parent]);
      if(invalid.rowCount)throw new ConflictException('Mevcut ürün paylarını kontrol edin.');
      await client.query(`UPDATE dealer_share_terms SET state='WITHDRAWN',decided_at=now(),decided_by=$2
        WHERE dealer_id=$1 AND state='OFFERED'`,[id,actor.id]);
      const ended=await client.query(`UPDATE dealer_share_terms SET state='ENDED',ended_at=now()
        WHERE dealer_id=$1 AND state='ACCEPTED' RETURNING id,product_id,unit_cents`,[id]);
      await client.query(`UPDATE dealers SET parent_dealer_id=NULL,dealer_level_id=$2,price_group_id=NULL,updated_at=now() WHERE id=$1`,[id,level]);
      for(const term of ended.rows){
        await client.query(`INSERT INTO dealer_share_terms(dealer_id,product_id,unit_cents,proposed_by,state,decided_by,decided_at)
          VALUES($1,$2,$3,$4,'ACCEPTED',$4,now())`,[id,term.product_id,term.unit_cents,actor.id]);
      }
      await client.query(`INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata)
        VALUES($1,'dealer.promoted_to_root','dealer',$2,$3)`,[actor.id,id,{parent,level,previous:d,carried:ended.rows}]);
      return {id,levelId:level};
    });
  }
  async promote(dealerId:string,currentId:string,nextId:string,actor:RequestUser){
    directorOnly(actor);
    return this.db.transaction(async client=>{
      const {rows:[dealer]}=await client.query(`SELECT d.dealer_level_id,d.price_group_id,l.sort_order
        FROM dealers d JOIN dealer_levels l ON l.id=d.dealer_level_id
        WHERE d.id=$1 AND d.archived_at IS NULL AND d.parent_dealer_id IS NULL AND d.status='ACTIVE' AND l.is_active FOR UPDATE OF d FOR SHARE OF l`,[dealerId]);
      if(!dealer||dealer.dealer_level_id!==currentId) throw new ConflictException('Bayi veya seviye değişti. Listeyi yenileyin.');
      const {rows:[next]}=await client.query('SELECT id FROM dealer_levels WHERE is_active AND sort_order>$1 ORDER BY sort_order LIMIT 1 FOR SHARE',[dealer.sort_order]);
      if(!next||next.id!==nextId) throw new ConflictException('Yalnız bir sonraki aktif seviyeye geçilebilir.');
      await client.query('UPDATE dealers SET dealer_level_id=$2,price_group_id=NULL,updated_at=now() WHERE id=$1',[dealerId,nextId]);
      await client.query(`INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata)
        VALUES($1,'dealer.level_changed','dealer',$2,$3)`,[actor.id,dealerId,{from:currentId,to:nextId,previousGroup:dealer.price_group_id}]);
      return {id:dealerId,levelId:nextId};
    });
  }
  async setLevel(dealerId:string,levelId:string|null|undefined,actor:RequestUser) { if(levelId) { const level=await this.db.query('SELECT 1 FROM dealer_levels WHERE id=$1 AND is_active=true',[levelId]); if(!level.rowCount) throw new NotFoundException('Aktif bayi seviyesi bulunamadı'); } const result=await this.db.query<{id:string}>('UPDATE dealers SET dealer_level_id=$1,price_group_id=NULL,updated_at=now() WHERE id=$2 AND parent_dealer_id IS NULL RETURNING id',[levelId??null,dealerId]); if(!result.rowCount) throw new NotFoundException('Bayi bulunamadı'); await this.audit(actor,'dealer.level_changed',dealerId); return result.rows[0]; }
  async updateStatus(dealerId: string, status: DealerStatus, actor: RequestUser) {
    const changed = await this.db.transaction(async client => {
      await lockNetwork(client);
      if(actor.role==='DEALER'){
        if(status!==DealerStatus.ACTIVE && status!==DealerStatus.REJECTED) throw new ForbiddenException();
        const parent=await ownDealer(client,actor,true);
        await requireActiveBranch(client,parent.id);
        const child=await client.query(`SELECT id FROM dealers WHERE id=$1 AND parent_dealer_id=$2
          AND status IN ('PENDING','RECEIVED','REVIEWING','DOCUMENTS_REQUESTED') AND archived_at IS NULL FOR UPDATE`,[dealerId,parent.id]);
        if(!child.rowCount) throw new ForbiddenException('Yalnız doğrudan bağlı bekleyen başvuruları sonuçlandırabilirsiniz.');
        if(status===DealerStatus.ACTIVE){
          const root=await client.query(`WITH RECURSIVE chain AS (
            SELECT id,parent_dealer_id,dealer_level_id FROM dealers WHERE id=$1
            UNION SELECT d.id,d.parent_dealer_id,d.dealer_level_id FROM dealers d JOIN chain c ON d.id=c.parent_dealer_id
          ) SELECT l.id FROM chain c JOIN dealer_levels l ON l.id=c.dealer_level_id AND l.is_active WHERE c.parent_dealer_id IS NULL`,[parent.id]);
          if(!root.rows[0])throw new ConflictException('Ana bayinin aktif alış fiyatı seviyesi bulunamadı.');
          await client.query('UPDATE dealers SET dealer_level_id=$1,price_group_id=NULL WHERE id=$2',[root.rows[0].id,dealerId]);
        }
      } else if (status === DealerStatus.ACTIVE) {
        const { rows: [dealer] } = await client.query<{ status: DealerStatus; parent_dealer_id:string|null; has_active_level: boolean; active_parent:boolean }>(`
          SELECT d.status,d.parent_dealer_id, EXISTS (
            SELECT 1 FROM dealers p WHERE p.id=d.parent_dealer_id AND p.status='ACTIVE' AND p.archived_at IS NULL
          ) AS active_parent, EXISTS (
            SELECT 1 FROM dealer_levels l WHERE l.id=d.dealer_level_id AND l.is_active
          ) AS has_active_level
          FROM dealers d WHERE d.id=$1 AND d.archived_at IS NULL FOR UPDATE OF d`, [dealerId]);
        if (!dealer) throw new NotFoundException('Bayi bulunamadı');
        if(dealer.parent_dealer_id) {
          if(dealer.status!==DealerStatus.SUSPENDED) throw new ForbiddenException('Alt bayi başvurusunu doğrudan üst bayisi onaylar.');
          directorOnly(actor);
          await requireActiveBranch(client,dealer.parent_dealer_id);
          if(!dealer.active_parent) throw new ConflictException('Önce bağlı olduğu üst bayiyi kontrol edin.');
        }
        if (dealer.status !== DealerStatus.ACTIVE && dealer.status !== DealerStatus.SUSPENDED && !dealer.has_active_level) {
          throw new ConflictException('Başvuruyu onaylamadan önce aktif bir bayi seviyesi seçip kaydedin.');
        }
      }
      if(actor.role!=='DEALER' && status!==DealerStatus.ACTIVE){
        const pending=await client.query("SELECT 1 FROM dealers WHERE id=$1 AND parent_dealer_id IS NOT NULL AND status NOT IN ('ACTIVE','SUSPENDED')",[dealerId]);
        if(pending.rowCount)throw new ForbiddenException('Alt bayi başvurusunu doğrudan üst bayisi sonuçlandırır.');
      }
      const updated = await client.query<{ id: string; status: string }>('UPDATE dealers SET status=$1,updated_at=now() WHERE id=$2 AND archived_at IS NULL RETURNING id,status', [status, dealerId]);
      if (!updated.rowCount) throw new NotFoundException('Bayi bulunamadı');
      await client.query("UPDATE users SET is_active=$2,updated_at=now() WHERE role='DEALER' AND id IN (SELECT user_id FROM dealer_user_accounts WHERE dealer_id=$1)", [dealerId, status === 'ACTIVE']);
      if (status !== 'ACTIVE') {
        await client.query("UPDATE dealer_team_invitations SET revoked_at=now() WHERE parent_id=$1 AND revoked_at IS NULL AND used_at IS NULL",[dealerId]);
        await client.query("UPDATE sessions SET revoked_at=now() WHERE revoked_at IS NULL AND user_id IN (SELECT u.id FROM users u JOIN dealer_user_accounts a ON a.user_id=u.id WHERE a.dealer_id=$1 AND u.role='DEALER')", [dealerId]);
      }
      await client.query('INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id) VALUES ($1,$2,$3,$4)', [actor.id, `dealer.status.${status.toLowerCase()}`, 'dealer', dealerId]);
      return updated.rows[0];
    });
    if (status === 'ACTIVE' || status === 'REJECTED') {
      const recipient = await this.db.query<{ contact_email: string | null }>('SELECT contact_email FROM dealers WHERE id=$1', [dealerId]);
      if (recipient.rows[0]?.contact_email) await this.email(recipient.rows[0].contact_email, status === 'ACTIVE' ? 'TREX Tea bayi başvurunuz onaylandı' : 'TREX Tea bayi başvurunuz sonuçlandı', status === 'ACTIVE' ? 'Başvurunuz onaylandı. Seçtiğiniz e-posta ve şifreyle giriş yapabilir, sözleşmeyi onayladıktan sonra sipariş verebilirsiniz.' : 'Bayi başvurunuz şu an için onaylanmadı. Bilgi için TREX Tea ekibiyle iletişime geçebilirsiniz.');
    }
    return changed;
  }
  private async assertActiveParent(id: string) { const parent = await this.db.query("SELECT 1 FROM dealers WHERE id=$1 AND status='ACTIVE' AND archived_at IS NULL", [id]); if (!parent.rowCount) throw new NotFoundException('Active parent dealer not found'); }
  async setParent(dealerId: string, parentDealerId: string|null, actor: RequestUser) {
    if (dealerId === parentDealerId) throw new ConflictException('Bir bayi kendisine bağlanamaz.');
    if (parentDealerId===undefined) throw new BadRequestException('Yeni üst bayiyi seçin.');
    directorOnly(actor);
    return this.db.transaction(client=>changeParent(client,actor,dealerId,parentDealerId));
  }
  async listPriceGroups() { return (await this.db.query('SELECT id,code,name,description,is_active,created_at FROM dealer_price_groups ORDER BY name')).rows; }
  async createPriceGroup(dto: CreateDealerPriceGroupDto, actor: RequestUser) {
    try { const result=await this.db.query<{id:string}>('INSERT INTO dealer_price_groups(code,name,description) VALUES ($1,$2,$3) RETURNING id',[dto.code.trim(),dto.name.trim(),dto.description?.trim()||null]); await this.audit(actor,'dealer_price_group.created',result.rows[0].id); return result.rows[0]; }
    catch(error:unknown) { if((error as {code?:string}).code==='23505') throw new ConflictException('Bu fiyat grubu kodu zaten kullanılıyor'); throw error; }
  }
  async setPriceGroup(dealerId:string, priceGroupId:string|null|undefined, actor:RequestUser) {
    if(priceGroupId) { const group=await this.db.query('SELECT 1 FROM dealer_price_groups WHERE id=$1 AND is_active=true',[priceGroupId]); if(!group.rowCount) throw new NotFoundException('Aktif fiyat grubu bulunamadı'); }
    const updated=await this.db.query<{id:string}>('UPDATE dealers SET price_group_id=$1,updated_at=now() WHERE id=$2 RETURNING id',[priceGroupId??null,dealerId]); if(!updated.rowCount) throw new NotFoundException('Dealer not found'); await this.audit(actor,'dealer.price_group_changed',dealerId); return updated.rows[0];
  }
  async commercialSummary(dealerId:string) {
    const dealer=await this.db.query('SELECT d.id,d.code,d.company_name,d.status,d.price_group_id,g.name AS price_group_name FROM dealers d LEFT JOIN dealer_price_groups g ON g.id=d.price_group_id WHERE d.id=$1',[dealerId]); if(!dealer.rowCount) throw new NotFoundException('Dealer not found');
    const [banks,ledger]=await Promise.all([this.db.query('SELECT id,account_holder,iban,is_verified,is_primary,created_at FROM dealer_bank_accounts WHERE dealer_id=$1 ORDER BY is_primary DESC,created_at DESC',[dealerId]),this.db.query(`SELECT currency,COALESCE(SUM(CASE WHEN direction='DEBIT' THEN amount ELSE -amount END),0)::text balance FROM dealer_ledger_entries WHERE dealer_id=$1 GROUP BY currency ORDER BY currency`,[dealerId])]);
    return {...dealer.rows[0],bankAccounts:banks.rows,balances:ledger.rows};
  }
  async addBankAccount(dealerId:string,dto:CreateDealerBankAccountDto,actor:RequestUser) { return this.db.transaction(async client=>{ const dealer=await client.query('SELECT 1 FROM dealers WHERE id=$1 FOR UPDATE',[dealerId]); if(!dealer.rowCount) throw new NotFoundException('Dealer not found'); const iban=dto.iban.replace(/\s/g,'').toUpperCase(); if(dto.isPrimary) await client.query('UPDATE dealer_bank_accounts SET is_primary=false WHERE dealer_id=$1',[dealerId]); const row=await client.query<{id:string}>('INSERT INTO dealer_bank_accounts(dealer_id,account_holder,iban,is_primary) VALUES ($1,$2,$3,$4) RETURNING id',[dealerId,dto.accountHolder.trim(),iban,Boolean(dto.isPrimary)]); await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,$2,$3,$4)',[actor.id,'dealer.bank_account.added','dealer_bank_account',row.rows[0].id]); return row.rows[0]; }); }
  async addLedgerEntry(dealerId:string,dto:CreateDealerLedgerEntryDto,actor:RequestUser) { const dealer=await this.db.query('SELECT 1 FROM dealers WHERE id=$1',[dealerId]); if(!dealer.rowCount) throw new NotFoundException('Dealer not found'); const row=await this.db.query<{id:string}>('INSERT INTO dealer_ledger_entries(dealer_id,direction,amount,currency,reference_type,description,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',[dealerId,dto.direction,dto.amount,dto.currency??'TRY',dto.referenceType.trim(),dto.description.trim(),actor.id]); await this.audit(actor,'dealer.ledger.created',dealerId); return row.rows[0]; }
}
