import { checkPaymentReference } from '../commissions/payment-reference';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { netOrderAmount, reportOrderStatus } from '../orders/report-order-status';
import { DatabaseService } from '../database/database.service';
import { payoutReviewWalletSql, dealerWallet, moneyCents, WalletClient } from '../commissions/dealer-wallet';

const balanceReview = `LEFT JOIN LATERAL (
      SELECT r.amount<=LEAST(wallet.available::numeric,wallet.eligible::numeric) AS sufficient
      FROM (${payoutReviewWalletSql}) wallet
      WHERE r.status IN ('REQUESTED','APPROVED')
    ) review ON true`;
const payoutToday = "(now() AT TIME ZONE 'Europe/Istanbul')::date";
const paymentDay = `extract(day FROM ${payoutToday})=5`;
const nextCycle = `(date_trunc('month',${payoutToday}::timestamp) +
  CASE WHEN extract(day FROM ${payoutToday})>5 THEN interval '1 month' ELSE interval '0 month' END + interval '4 days')::date`;
const scheduledDate = `CASE WHEN r.status IN ('REQUESTED','APPROVED')
  THEN GREATEST(r.due_date,${nextCycle}) ELSE r.due_date END::text`;
@Injectable()
export class DealerPayoutsService {
 constructor(private readonly db:DatabaseService) {}
 async offsets(userId?:string){
   const dealer=userId?await this.dealerForUser(userId):null;
   const rows=await this.db.query(`SELECT rev.id,o.order_number,i.product_name,d.code,(-rev.amount)::text amount,
     rev.created_at,ob.reason,ob.decision,ob.decision_note,ob.decided_at
     FROM commission_entries rev JOIN commission_entries src ON src.id=rev.source_entry_id AND src.dealer_id=rev.dealer_id
     JOIN dealers d ON d.id=rev.dealer_id JOIN orders o ON o.id=rev.order_id
     JOIN order_items i ON i.id=rev.order_item_id
     LEFT JOIN dealer_network_objections ob ON ob.reversal_id=rev.id
     WHERE src.calculation_source='DEALER_NETWORK_V1' AND rev.entry_kind='REVERSAL'
       AND rev.amount<0 AND rev.currency='TRY' AND ($1::uuid IS NULL OR rev.dealer_id=$1)
     ORDER BY (ob.reason IS NOT NULL AND ob.decision IS NULL) DESC,rev.created_at DESC,rev.id`,[dealer]);
   const wallet=dealer?await dealerWallet(this.db,dealer):null;
   return {items:rows.rows,available:wallet?.available};
 }
 async objectToOffset(actor:string,id:string,note:string){
   if(note.trim().length<5)throw new ConflictException('İtiraz nedenini yazın.');
   return this.db.transaction(async c=>{
     const owner=await this.dealerForUser(actor,c);
     const added=await c.query(`INSERT INTO dealer_network_objections(reversal_id,dealer_id,submitted_by,reason)
       SELECT rev.id,rev.dealer_id,$3,$4 FROM commission_entries rev
       JOIN commission_entries src ON src.id=rev.source_entry_id AND src.dealer_id=rev.dealer_id
       WHERE rev.id=$1 AND rev.dealer_id=$2 AND rev.entry_kind='REVERSAL' AND rev.amount<0
       AND rev.currency='TRY' AND src.calculation_source='DEALER_NETWORK_V1'
       ON CONFLICT DO NOTHING RETURNING reversal_id`,[id,owner,actor,note.trim()]);
     if(!added.rowCount)throw new ConflictException('Kesinti bulunamadı veya daha önce itiraz edildi.');
     await c.query("INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,'dealer.offset.disputed','commission_entry',$2)",[actor,id]);
     return {ok:true};
   });
 }
 async decideOffset(actor:string,id:string,decision:'ACCEPTED'|'REJECTED',note:string){
   if(note.trim().length<5)throw new ConflictException('Karar gerekçesini yazın.');
   return this.db.transaction(async c=>{
     await c.query('SELECT id FROM dealers WHERE id=(SELECT dealer_id FROM dealer_network_objections WHERE reversal_id=$1) FOR UPDATE',[id]);
     const updated=await c.query(`UPDATE dealer_network_objections SET decision=$2,decision_note=$3,decided_by=$4,decided_at=now()
       WHERE reversal_id=$1 AND decision IS NULL AND submitted_by<>$4 RETURNING dealer_id`,[id,decision,note.trim(),actor]);
     if(!updated.rowCount)throw new ConflictException('Bekleyen itiraz bulunamadı. Listeyi yenileyin.');
     await c.query("INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,'dealer.offset.decided','commission_entry',$2,$3)",[actor,id,{decision}]);
     return {ok:true};
   });
 }
 private async dealerForUser(userId:string,client:WalletClient=this.db) {
  const row=(await client.query<{dealer_id:string}>(`SELECT a.dealer_id FROM dealer_user_accounts a JOIN dealers d ON d.id=a.dealer_id
    WHERE a.user_id=$1 AND d.status='ACTIVE' AND d.archived_at IS NULL`,[userId])).rows[0];
  if(!row)throw new NotFoundException('Bayi Hesabı Bulunamadı');return row.dealer_id;
 }
 async portal(userId:string) {
  const id=await this.dealerForUser(userId);
  const [balance,requests,deductions,earnings,sales,spends]=await Promise.all([
   dealerWallet(this.db,id),
   this.db.query(`SELECT r.id,r.request_key,r.amount,r.currency,r.status,r.due_date,r.created_at,r.paid_at,r.reference_number,r.note,
     ${scheduledDate} AS scheduled_date,review.sufficient AS balance_sufficient FROM dealer_prim_requests r ${balanceReview} WHERE r.dealer_id=$1 ORDER BY r.created_at DESC`,[id]),
   this.db.query('SELECT f.id,f.amount,f.currency,f.note,f.created_at,o.id AS order_id,o.order_number FROM dealer_prim_deductions f JOIN returns r ON r.id=f.return_id JOIN orders o ON o.id=r.order_id WHERE f.dealer_id=$1 ORDER BY f.created_at DESC',[id]),
   this.db.query(`SELECT e.id,e.amount,e.currency,e.status,e.entry_kind,e.created_at,e.available_at,e.note,
     CASE WHEN e.entry_kind='REVERSAL' THEN COALESCE(e.reversed_at,e.created_at)
          ELSE COALESCE(e.available_at,e.created_at) END AS period_at,
     o.id AS order_id,o.order_number,oi.product_name,oi.sku,oi.quantity,oi.unit_amount
     FROM commission_entries e JOIN orders o ON o.id=e.order_id JOIN order_items oi ON oi.id=e.order_item_id
     WHERE e.dealer_id=$1 AND e.recipient_user_id IS NULL ORDER BY period_at DESC,e.id`,[id]),
   this.db.query(`SELECT to_char(o.created_at AT TIME ZONE 'Europe/Istanbul','YYYY-MM') AS month,o.currency,count(*)::int AS order_count,SUM(${netOrderAmount})::text AS amount FROM orders o WHERE o.archived_at IS NULL AND (${reportOrderStatus}) NOT IN ('CANCELLED','REFUNDED') AND EXISTS(SELECT 1 FROM audit_logs a WHERE a.entity_id=o.id::text AND a.entity_type='order' AND a.action='order.dealer.created' AND a.metadata->>'dealerId'=$1::text) GROUP BY month,o.currency ORDER BY month DESC`,[id]),
   this.db.query(`SELECT s.id,s.amount,'TRY' AS currency,s.created_at,o.id AS order_id,o.order_number,'SPEND' AS kind FROM dealer_commission_spends s JOIN orders o ON o.id=s.order_id WHERE s.dealer_id=$1 UNION ALL SELECT f.id,f.amount,'TRY',f.created_at,o.id AS order_id,o.order_number,'REFUND' FROM dealer_prim_refunds f JOIN orders o ON o.id=f.order_id WHERE f.dealer_id=$1 ORDER BY created_at DESC`,[id]),
  ]);
  return {balance,requests:requests.rows,deductions:deductions.rows,earnings:earnings.rows,sales:sales.rows,spends:spends.rows};
 }
 async request(userId:string,requestKey:string,amount:number) {
  return this.db.transaction(async client=>{
   const dealerId=await this.dealerForUser(userId,client);
   const active=await client.query("SELECT id FROM dealers WHERE id=$1 AND status='ACTIVE' AND archived_at IS NULL FOR UPDATE",[dealerId]);
   if(!active.rowCount)throw new NotFoundException('Aktif Bayi Hesabı Bulunamadı');
   const old=await client.query<{id:string;amount:string;dealer_id:string}>('SELECT id,amount,dealer_id FROM dealer_prim_requests WHERE request_key=$1',[requestKey]);
   if(old.rows[0]){if(old.rows[0].dealer_id!==dealerId||moneyCents(old.rows[0].amount)!==moneyCents(amount.toFixed(2)))throw new ConflictException('İşlem Anahtarı Başka Talepte Kullanılmış');return {id:old.rows[0].id};}
   const balance=await dealerWallet(client,dealerId);
   const requested=moneyCents(amount.toFixed(2));
   if(requested>moneyCents(balance.available)||requested>moneyCents(balance.eligible))
     throw new ConflictException('Talep tutarı güncel kullanılabilir primi veya önceki aylardan talep edilebilir primi aşıyor.');
   const bank=(await client.query<{account_holder:string;iban:string}>('SELECT account_holder,iban FROM dealer_bank_accounts WHERE dealer_id=$1 AND is_primary=true',[dealerId])).rows[0];
   if(!bank?.iban?.trim()||!bank.account_holder?.trim())throw new ConflictException('Nakit prim talebi için Bayi Paneli → Primlerim bölümündeki Prim ödeme hesabım alanına IBAN ve hesap sahibi adını kaydedin.');
   const created=(await client.query<{id:string}>(`INSERT INTO dealer_prim_requests(request_key,dealer_id,amount,account_holder,iban,requested_by,due_date)
     VALUES($1,$2,$3,$4,$5,$6,${nextCycle}) RETURNING id`,[requestKey,dealerId,amount,bank.account_holder,bank.iban,userId])).rows[0];
   await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,$2,$3,$4)',
    [userId,'dealer.payout.requested','dealer_payout',created.id]);
   return created;
  });
 }
 async list() {
  return (await this.db.query(`SELECT r.*,d.company_name,d.code AS dealer_code,${scheduledDate} AS scheduled_date,
    review.sufficient AS balance_sufficient,
    (d.status='ACTIVE' AND d.archived_at IS NULL) AS dealer_active,
    (d.status='ACTIVE' AND d.archived_at IS NULL AND r.status='APPROVED' AND r.due_date<=${payoutToday} AND ${paymentDay} AND review.sufficient IS TRUE) AS payment_allowed
    FROM dealer_prim_requests r JOIN dealers d ON d.id=r.dealer_id
    ${balanceReview}
    ORDER BY r.due_date,r.created_at`)).rows;
 }
 async paymentAccounts() {
  return (await this.db.query('SELECT id,name,currency FROM finance_accounts WHERE is_active=true ORDER BY name,id')).rows;
 }
 async decide(id:string,status:'APPROVED'|'REJECTED',actorId:string,note?:string) {
  return this.db.transaction(async client=>{
   const request=(await client.query<{dealer_id:string}>('SELECT dealer_id FROM dealer_prim_requests WHERE id=$1',[id])).rows[0];if(!request)throw new NotFoundException('Talep Bulunamadı');
   const dealer=await client.query("SELECT id FROM dealers WHERE id=$1 AND status='ACTIVE' AND archived_at IS NULL FOR UPDATE",[request.dealer_id]);
   const decisionNote=note?.trim()||null;
   const current=(await client.query<{status:string;amount:string;currency:string;approved_by:string|null;note:string|null}>(`
     SELECT status,amount,currency,approved_by,note FROM dealer_prim_requests WHERE id=$1 AND dealer_id=$2 FOR UPDATE
   `,[id,request.dealer_id])).rows[0];
   if(!current)throw new NotFoundException('Talep Bulunamadı');
   if(current.status===status){
     if(current.approved_by===actorId.toLowerCase()&&(current.note?.trim()||null)===decisionNote)
       return {id,replayed:true};
     throw new ConflictException('Talep hakkında bu karar zaten farklı bilgilerle kaydedilmiş.');
   }
   if(status==='APPROVED'){
     if(!dealer.rows.length)throw new ConflictException('Pasif veya arşivlenmiş bayinin prim talebi onaylanamaz.');
     if(current.status!=='REQUESTED')throw new ConflictException('Talep Bu İşlem İçin Uygun Değil');
     const balance=await dealerWallet(client,request.dealer_id,current.currency,id);
     const amount=moneyCents(current.amount);
     if(amount>moneyCents(balance.available)||amount>moneyCents(balance.eligible))
       throw new ConflictException('İade veya kesinti sonrası prim yetersiz. Talep onaylanmadı.');
   }
   const result=await client.query("UPDATE dealer_prim_requests SET status=$1,approved_by=$2,approved_at=now(),note=$3 WHERE id=$4 AND status=ANY($5::text[]) RETURNING id",[status,actorId,decisionNote,id,status==='APPROVED'?['REQUESTED']:['REQUESTED','APPROVED']]);
   if(!result.rowCount)throw new ConflictException('Talep Bu İşlem İçin Uygun Değil');
   await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,$2,$3,$4)',
    [actorId,status==='APPROVED'?'dealer.payout.approved':'dealer.payout.rejected','dealer_payout',id]);
   return result.rows[0];
  });
 }
 async pay(id:string,accountId:string,reference:string,actorId:string) {
  const normalizedReference=reference.trim();
  if(!normalizedReference)throw new ConflictException('Havale Referansı Gerekli');
  return this.db.transaction(async client=>{
   const target=(await client.query<{dealer_id:string}>('SELECT dealer_id FROM dealer_prim_requests WHERE id=$1',[id])).rows[0];if(!target)throw new NotFoundException('Talep Bulunamadı');
   const dealer=await client.query("SELECT id FROM dealers WHERE id=$1 AND status='ACTIVE' AND archived_at IS NULL FOR UPDATE",[target.dealer_id]);
   const row=(await client.query<{dealer_id:string;status:string;amount:string;currency:string;account_holder:string;due:boolean;payment_day:boolean;finance_transaction_id:string|null}>(`SELECT *,due_date<=${payoutToday} AS due,${paymentDay} AS payment_day FROM dealer_prim_requests WHERE id=$1 FOR UPDATE`,[id])).rows[0];
   if(!row||row.dealer_id!==target.dealer_id)throw new ConflictException('Prim talebi değişti. Listeyi yenileyin.');
   if(row.status==='PAID'){
     const saved=(await client.query<{account_id:string;reference_number:string|null}>(`
       SELECT account_id,reference_number FROM finance_transactions
       WHERE id=$1 AND kind='PRIME_EXPENSE' AND payment_status='PAID'`,[row.finance_transaction_id])).rows[0];
     if(!saved||saved.account_id!==accountId.toLowerCase()||saved.reference_number?.trim()!==normalizedReference)
       throw new ConflictException('Prim ödemesi farklı bilgilerle kaydedilmiş. Kayıtlı hesap ve havale referansını kontrol edin.');
     return {id,financeTransactionId:row.finance_transaction_id,replayed:true};
   }
   if(row.status!=='APPROVED'||!row.due||!row.payment_day)throw new ConflictException('Onaylı Prim Talepleri Yalnız Ayın 5’inde Ödenebilir. Ödenmeyen Tutar Sonraki Aya Devreder.');
   if(!dealer.rows.length)throw new ConflictException('Pasif veya arşivlenmiş bayiye prim ödenemez.');
   const balance=await dealerWallet(client,row.dealer_id,row.currency,id);
   if(moneyCents(row.amount)>moneyCents(balance.available)||moneyCents(row.amount)>moneyCents(balance.eligible))throw new ConflictException('İade Veya Kesinti Sonrası Prim Yetersiz. Talebi Reddedip Uygun Tutarla Yeniden Oluşturun.');
   const account=await client.query('SELECT id FROM finance_accounts WHERE id=$1 AND currency=$2 AND is_active=true FOR UPDATE',[accountId,row.currency]);if(!account.rowCount)throw new ConflictException('Aynı Para Biriminde Aktif Ödeme Hesabı Seçin');
   // The account lock also serializes this check across different dealer requests.
   await checkPaymentReference(client,accountId,normalizedReference);
   const transaction=(await client.query<{id:string}>("INSERT INTO finance_transactions(account_id,kind,amount,payment_status,counterparty_name,reference_number,description,created_by) VALUES($1,'PRIME_EXPENSE',$2,'PAID',$3,$4,$5,$6) RETURNING id",[accountId,row.amount,row.account_holder,normalizedReference,'Bayi Aylık Prim Ödemesi '+id,actorId])).rows[0];
   await client.query("UPDATE dealer_prim_requests SET status='PAID',paid_by=$1,paid_at=now(),finance_transaction_id=$2,reference_number=$3 WHERE id=$4",[actorId,transaction.id,normalizedReference,id]);
   await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',
    [actorId,'dealer.payout.paid','dealer_payout',id,JSON.stringify({financeTransactionId:transaction.id,amount:row.amount,currency:row.currency})]);
   return {id,financeTransactionId:transaction.id};
  });
 }
}
