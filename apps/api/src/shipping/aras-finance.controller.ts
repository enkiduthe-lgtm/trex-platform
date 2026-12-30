import {BadRequestException,Body,ConflictException,Controller,Get,Logger,OnModuleDestroy,OnModuleInit,Post,Req,ServiceUnavailableException,UseGuards} from '@nestjs/common';
import {ArrayMaxSize,ArrayNotEmpty,ArrayUnique,IsArray,IsUUID} from 'class-validator';
import {randomUUID} from 'node:crypto';
import {JwtAuthGuard} from '../auth/jwt-auth.guard';
import {RequireRoles} from '../auth/roles.decorator';
import {Roles} from '../auth/roles';
import {RolesGuard} from '../auth/roles.guard';
import {DatabaseService} from '../database/database.service';
import {ArasQueryProvider} from './aras-query.provider';

class Selection {
 @IsArray() @ArrayNotEmpty() @ArrayUnique() @ArrayMaxSize(500) @IsUUID('4',{each:true}) ids!:string[];
}
class Match extends Selection { @IsUUID() settlement!:string; }
type Target={id:string;provider_reference:string;tracking_number:string|null};
const scope=`s.provider='aras' AND o.currency='TRY' AND s.provider_reference IS NOT NULL
 AND btrim(s.provider_reference)<>'' AND s.status IN ('CREATED','IN_TRANSIT','DELIVERED','FAILED')`;
const bank=`FROM carrier_settlements b JOIN finance_accounts a ON a.id=b.account_id
 JOIN finance_transactions t ON t.id=b.finance_transaction_id AND t.account_id=a.id
 WHERE b.status='PAID' AND a.currency='TRY' AND a.account_type='BANK'
 AND lower(trim(b.carrier_name)) ~ '^aras( |$)' AND t.kind='COLLECTION' AND t.payment_status='PAID'
 AND t.amount=b.net_payout_amount AND b.net_payout_amount>0
 AND NOT EXISTS(SELECT 1 FROM aras_finance x WHERE x.settlement_id=b.id)`;
@Controller('admin/finance/aras')
@UseGuards(JwtAuthGuard,RolesGuard)
@RequireRoles(Roles.SUPER_ADMIN)
export class ArasFinanceController implements OnModuleInit,OnModuleDestroy{
 private timer?:NodeJS.Timeout;
 constructor(private db:DatabaseService,private carrier:ArasQueryProvider){}
 onModuleInit(){
   if(process.env.ARAS_FINANCE_ENABLED!=='true'||!this.carrier.configured())return;
   const tick=()=>void this.pull().catch(()=>Logger.warn('Aras finans sorgusu tamamlanamadı','ArasFinance'));
   this.timer=setInterval(tick,300000);this.timer.unref();tick();
 }
 onModuleDestroy(){if(this.timer)clearInterval(this.timer);}
 @Get()
 async report(){
   const rows=await this.db.query(`SELECT s.id,o.id order_id,o.order_number,s.provider_reference,s.tracking_number,s.status,
     (s.created_at AT TIME ZONE 'Europe/Istanbul')::date::text created,
     (s.delivered_at AT TIME ZONE 'Europe/Istanbul')::date::text delivered,
     CASE WHEN f.reference=s.provider_reference THEN f.details END details,f.checked_at,f.received_at,
     CASE WHEN f.reference<>s.provider_reference THEN 'Gönderi kodu değişti' ELSE f.issue END issue,
     f.settlement_id, b.reference_number bank_ref,(b.paid_at AT TIME ZONE 'Europe/Istanbul')::date::text bank_day,
     f.matched_details IS DISTINCT FROM f.details AND f.settlement_id IS NOT NULL changed,
     s.tracking_direction_code='3' AS returned, o.status='CANCELLED' AS cancelled,
     o.archived_at IS NOT NULL archived
     FROM shipments s JOIN orders o ON o.id=s.order_id LEFT JOIN aras_finance f ON f.shipment_id=s.id
     LEFT JOIN carrier_settlements b ON b.id=f.settlement_id WHERE ${scope} ORDER BY s.created_at DESC,s.id`);
   const payments=await this.db.query(`SELECT b.id,b.reference_number,a.name,b.paid_at,
     b.gross_collection_amount gross,b.shipping_deduction_amount shipping,b.other_deduction_amount other,b.net_payout_amount net ${bank} ORDER BY b.paid_at DESC`);
   return {rows:rows.rows,payments:payments.rows,configured:this.carrier.configured(),automatic:!!this.timer};
 }
 @Post('refresh')
 refresh(@Body() dto:Selection){
   if(!dto.ids?.length||dto.ids.length>20)throw new BadRequestException('1–20 gönderi seçin.');
   return this.pull(dto.ids);
 }
 async pull(ids?:string[]){
   if(!this.carrier.configured())throw new ServiceUnavailableException('Aras sorgu ayarları eksik.');
   const token=randomUUID();
   const lease=await this.db.query(`INSERT INTO background_job_leases(name,owner_token,lease_until)
     VALUES ('trex.aras.finance',$1,now()+interval '90 seconds') ON CONFLICT(name) DO UPDATE
     SET owner_token=EXCLUDED.owner_token,lease_until=EXCLUDED.lease_until WHERE background_job_leases.lease_until<now() RETURNING name`,[token]);
   if(!lease.rowCount)throw new ConflictException('Aras finans sorgusu devam ediyor.');
   try{
     const {rows}=await this.db.query<Target>(`SELECT s.id,s.provider_reference,s.tracking_number FROM shipments s
       JOIN orders o ON o.id=s.order_id LEFT JOIN aras_finance f ON f.shipment_id=s.id WHERE ${scope}
       AND CASE WHEN $1::uuid[] IS NOT NULL THEN s.id=ANY($1) ELSE
         o.status<>'CANCELLED' AND o.archived_at IS NULL AND f.settlement_id IS NULL
         AND (f.checked_at IS NULL OR f.checked_at<now()-interval '6 hours')
         AND (f.details->>'paidOn' IS NULL OR f.issue IS NOT NULL OR f.reference<>s.provider_reference)
       END ORDER BY f.checked_at NULLS FIRST,s.created_at DESC LIMIT 20`,[ids??null]);
     if(!rows.length)return {updated:0,failed:0};
     const data=await this.carrier.finance(rows.map(r=>r.provider_reference));
     return await this.db.transaction(async c=>{
       const lock=await c.query("SELECT name FROM background_job_leases WHERE name='trex.aras.finance' AND owner_token=$1 AND lease_until>clock_timestamp() FOR UPDATE",[token]);
       if(!lock.rowCount)throw new ConflictException('Sorgu süresi doldu.');
       let updated=0;
       for(const r of rows){
         const item=data.get(r.provider_reference);
         const issue=!item?'Aras kaydı bulunamadı':item.tracking&&r.tracking_number&&r.tracking_number!==r.provider_reference&&item.tracking!==r.tracking_number?'Takip numarası uyuşmuyor':null;
         const saved=await c.query(`INSERT INTO aras_finance(shipment_id,reference,details,issue,received_at)
          SELECT id,provider_reference,$3::jsonb,$4::text,CASE WHEN $4::text IS NULL THEN now() END FROM shipments
          WHERE id=$1 AND provider_reference=$2 AND provider='aras' AND tracking_number IS NOT DISTINCT FROM $5
          ON CONFLICT(shipment_id) DO UPDATE SET reference=excluded.reference,checked_at=now(),issue=excluded.issue,
          received_at=COALESCE(excluded.received_at,aras_finance.received_at),
          details=CASE WHEN excluded.issue IS NOT NULL AND aras_finance.reference=excluded.reference THEN aras_finance.details ELSE excluded.details END
          RETURNING shipment_id`,[r.id,r.provider_reference,issue?null:item,issue,r.tracking_number]);
         if(saved.rowCount&&!issue)updated++;
       }
       return {updated,failed:rows.length-updated};
     });
   }finally{await this.db.query("DELETE FROM background_job_leases WHERE name='trex.aras.finance' AND owner_token=$1",[token]);}
 }
 @Post('match')
 async match(@Body() dto:Match,@Req() req:{user:{id:string}}){
   return this.db.transaction(async c=>{
     await c.query('SELECT id FROM carrier_settlements WHERE id=$1 FOR UPDATE',[dto.settlement]);
     const payment=await c.query(`SELECT b.id ${bank} AND b.id=$1 FOR SHARE OF t,a`,[dto.settlement]);
     if(!payment.rowCount)throw new ConflictException('Kullanılmamış Aras banka tahsilatı seçin.');
     const marked=await c.query(`UPDATE aras_finance f SET settlement_id=$2,matched_at=now(),matched_by=$3,matched_details=f.details
       FROM shipments s JOIN orders o ON o.id=s.order_id WHERE ${scope} AND s.id=f.shipment_id AND s.id=ANY($1::uuid[])
       AND f.reference=s.provider_reference AND f.issue IS NULL AND f.settlement_id IS NULL
       AND s.status='DELIVERED' AND s.tracking_direction_code IS DISTINCT FROM '3' AND o.status<>'CANCELLED'
       AND f.details->>'cancelled'='false' AND f.details->>'paidOn' IS NOT NULL AND (f.details->>'paid')::bigint>0
       AND (f.details->>'gross')::bigint>=(f.details->>'paid')::bigint RETURNING f.shipment_id`,[dto.ids,dto.settlement,req.user.id]);
     if(marked.rowCount!==dto.ids.length)throw new ConflictException('Seçim değişti veya uygun olmayan gönderi var.');
     const ok=await c.query(`SELECT b.id FROM carrier_settlements b JOIN aras_finance f ON b.id=f.settlement_id
       WHERE b.id=$1 GROUP BY b.id HAVING sum((f.details->>'paid')::bigint)=100*b.net_payout_amount
       AND sum((f.details->>'gross')::bigint)=100*b.gross_collection_amount`,[dto.settlement]);
     if(!ok.rowCount)throw new ConflictException('Aras brüt ve net toplamları banka kaydıyla uyuşmuyor.');
     await c.query("INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,'aras.finance.matched','carrier_settlement',$2,$3)",[req.user.id,dto.settlement,{shipments:dto.ids}]);
     return {matched:marked.rowCount};
   });
 }
}
