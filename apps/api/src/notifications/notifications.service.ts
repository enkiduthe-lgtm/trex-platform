import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { isEmail } from 'class-validator';
import { DatabaseService } from '../database/database.service';
import { CreateNotificationDto, NotificationChannel } from './dto/create-notification.dto';
import { NotificationHistoryQueryDto } from './dto/notification-history-query.dto';
import { assertMockIntegrationAllowed } from '../config/mock-integration-policy';
import { JobsService } from '../jobs/jobs.service';
import { whatsappOrderUpdatesReady } from './whatsapp-order.provider';
type DeliveryMode='IN_APP'|'MOCK'|'BREVO'|'WHATSAPP_CLOUD';
type NotificationRow={receipt?:string|null;id:string;channel:NotificationChannel;status:string;delivery_mode:DeliveryMode|null;provider_reference?:string|null;is_simulated?:boolean;is_sensitive?:boolean;attempt_count?:number};
type RequestInfo={actorId:string;key?:string};
type HistoryCounts={
  total:number;sent:number;pending:number;failed:number;unknown:number;
  whatsapp_pending:number;whatsapp_failed:number;whatsapp_unknown:number;whatsapp_oldest_pending:Date|null;
};
const sensitiveRecord="COALESCE(template_code='PASSWORD_RESET' OR concat_ws(' ',subject,body) ILIKE '%/sifre-sifirla?token=%',false)";
const publicSubject=`CASE WHEN ${sensitiveRecord} THEN 'Hesap güvenliği bildirimi' ELSE subject END`;
const publicBody=`CASE WHEN ${sensitiveRecord} THEN 'Hesap güvenliği bildiriminin içeriği gizlidir.' ELSE body END`;
const deliveryStatus=`CASE WHEN delivery_mode='WHATSAPP_CLOUD' AND status='SENT' AND EXISTS(SELECT 1 FROM whatsapp_receipts WHERE wamid=notifications.provider_reference AND delivery_state='failed') THEN 'FAILED'::notification_status ELSE status END`;
const columns=`id,channel,CASE WHEN delivery_mode='WHATSAPP_CLOUD' THEN (SELECT delivery_state FROM whatsapp_receipts WHERE wamid=notifications.provider_reference) END AS receipt,recipient,${publicSubject} AS subject,${publicBody} AS body,status,sent_at,created_at,attempt_count,last_attempt_at,next_attempt_at,CASE WHEN ${sensitiveRecord} THEN NULL ELSE failure_reason END AS failure_reason,delivery_mode,${sensitiveRecord} AS is_sensitive,COALESCE(delivery_mode='MOCK' OR starts_with(provider_reference,'mock_notification_'),false) AS is_simulated`;
export const noEarlierWhatsappPending=`NOT EXISTS (
  SELECT 1 FROM notifications earlier
  WHERE earlier.whatsapp_order_id=n.whatsapp_order_id AND earlier.status IN ('PENDING','RETRYING')
    AND (CASE earlier.template_code WHEN 'ORDER_PREPARED' THEN 1 WHEN 'ORDER_SHIPPED' THEN 2 ELSE 3 END)
      < CASE n.template_code WHEN 'ORDER_PREPARED' THEN 1 WHEN 'ORDER_SHIPPED' THEN 2 ELSE 3 END
)`;
@Injectable()
export class NotificationsService {
  private pumping=false;
  async whatsappSummary(){
    const result=await this.db.transaction(client=>client.query(
      "SELECT count(*) FILTER (WHERE status IN ('PENDING','RETRYING'))::int AS pending, count(*) FILTER (WHERE status='FAILED' OR EXISTS(SELECT 1 FROM whatsapp_receipts WHERE wamid=notifications.provider_reference AND delivery_state='failed'))::int AS failed, count(*) FILTER (WHERE status='UNKNOWN')::int AS unknown FROM notifications WHERE delivery_mode='WHATSAPP_CLOUD'"
    ));
    const {pending,failed,unknown}=result.rows[0];
    return {pending,failed,unknown};
  }
  constructor(private readonly db: DatabaseService, private readonly jobs?: JobsService) {}
  configuration(){
    const provider=process.env.NOTIFICATION_PROVIDER??'mock';
    const simulated=provider==='mock'&&process.env.NODE_ENV!=='production';
    const emailReady=provider==='brevo'&&Boolean(process.env.BREVO_API_KEY&&process.env.BREVO_FROM_EMAIL);
    return {provider:['mock','brevo'].includes(provider)?provider:'unconfigured',simulated,queueConfigured:Boolean(this.jobs),whatsappOrderUpdates:whatsappOrderUpdatesReady(),whatsappReceiptsConfigured:Boolean(process.env.YCLOUD_WEBHOOK_SECRET?.trim() && process.env.YCLOUD_WHATSAPP_FROM?.trim()),channels:[
      {channel:NotificationChannel.IN_APP,available:true,reason:'Uygulama içinde kayıt oluşturur.'},
      {channel:NotificationChannel.EMAIL,available:simulated||emailReady,reason:simulated?'Test kaydı; gerçek e-posta gönderilmez.':emailReady?'Canlı e-posta bağlantı bilgileri kayıtlı.':'E-posta bağlantı bilgileri hazır değil.'},
      {channel:NotificationChannel.SMS,available:simulated,reason:simulated?'Test kaydı; gerçek SMS gönderilmez.':'SMS sağlayıcısı bağlı değil.'},
      {channel:NotificationChannel.PUSH,available:simulated,reason:simulated?'Test kaydı; gerçek push bildirimi gönderilmez.':'Push sağlayıcısı bağlı değil.'},
    ]};
  }
  private mode(channel:NotificationChannel):DeliveryMode {
    if(channel===NotificationChannel.IN_APP)return 'IN_APP';
    const config=this.configuration();
    if(!config.channels.find(item=>item.channel===channel)?.available)throw new ServiceUnavailableException('Seçilen bildirim kanalının bağlantısı hazır değil.');
    return config.simulated?'MOCK':'BREVO';
  }
  private decorate<T extends NotificationRow>(row:T){
    const mode=row.delivery_mode??(row.channel===NotificationChannel.IN_APP?'IN_APP':null),config=this.configuration();
    const canRetry=!row.is_sensitive&&['FAILED','UNKNOWN'].includes(row.status)&&(
      mode==='IN_APP'&&row.channel===NotificationChannel.IN_APP||
      mode==='MOCK'&&config.simulated||
      mode==='WHATSAPP_CLOUD'&&row.status==='FAILED'&&whatsappOrderUpdatesReady()||
      mode==='BREVO'&&row.status==='FAILED'&&row.channel===NotificationChannel.EMAIL&&config.provider==='brevo'&&Boolean(config.channels.find(item=>item.channel===NotificationChannel.EMAIL)?.available)
    );
    return {...row,status:row.receipt==='failed'?'FAILED':row.status,delivery_mode:mode,is_simulated:mode==='MOCK'||Boolean(row.is_simulated),can_retry:canRetry,needs_review:row.receipt==='failed'||row.status==='UNKNOWN'||mode===null};
  }
  private async enqueue(id:string):Promise<boolean>{
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      const row=(await this.db.query<NotificationRow>('SELECT id,channel,status,delivery_mode,attempt_count FROM notifications WHERE id=$1',[id])).rows[0];
      if(!row||row.status!=='PENDING')return false;
      if(row.channel===NotificationChannel.IN_APP&&row.delivery_mode!=='MOCK'){
        await this.db.query("UPDATE notifications SET status='SENT',delivery_mode='IN_APP',sent_at=now(),failure_reason=NULL,next_attempt_at=NULL WHERE id=$1 AND status='PENDING'",[id]);return true;
      }
      const whatsapp=row.delivery_mode==='WHATSAPP_CLOUD'&&row.channel===NotificationChannel.WHATSAPP;
      if(whatsapp&&!whatsappOrderUpdatesReady())return false;
      if(!whatsapp&&(row.delivery_mode!=='BREVO'||row.channel!==NotificationChannel.EMAIL)){
        await this.db.query("UPDATE notifications SET status='UNKNOWN',failure_reason='Kaydın iletim türü doğrulanamadı; tekrar göndermeden önce kontrol edin.',next_attempt_at=NULL WHERE id=$1 AND status='PENDING'",[id]);return false;
      }
      if(!this.jobs||!whatsapp&&(!this.configuration().channels.find(item=>item.channel===NotificationChannel.EMAIL)?.available||this.configuration().provider!=='brevo'))throw new Error('Queue unavailable');
      await Promise.race([
        this.jobs.enqueue('notification.dispatch',{notificationId:id},`notification-${id}-${(row.attempt_count??0)+1}`),
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Queue timeout')),4000);}),
      ]);
      await this.db.query("UPDATE notifications SET failure_reason=NULL,next_attempt_at=now()+interval '30 seconds' WHERE id=$1 AND status='PENDING'",[id]);return true;
    }catch{
      await this.db.query("UPDATE notifications SET failure_reason='İletim kuyruğuna henüz ulaşılamadı; kayıt korunuyor ve yeniden kontrol edilecek.',next_attempt_at=now()+interval '30 seconds' WHERE id=$1 AND status='PENDING'",[id]).catch(()=>{});return false;
    }finally{if(timer)clearTimeout(timer);}
  }
  async sendMock(dto:CreateNotificationDto,userId?:string){assertMockIntegrationAllowed('NOTIFICATION_PROVIDER');return this.createRecord(dto,userId,undefined,true);}
  async send(dto:CreateNotificationDto,userId?:string,request?:RequestInfo){return this.createRecord(dto,userId,request);}
  private async createRecord(dto:CreateNotificationDto,userId?:string,request?:RequestInfo,forceMock=false){
    if(dto.channel===NotificationChannel.WHATSAPP)throw new BadRequestException('WhatsApp bildirimleri sipariş akışından otomatik gönderilir.');
    const recipient=dto.recipient.trim(),body=dto.body.trim(),subject=dto.subject?.trim()||null;
    if(!Object.values(NotificationChannel).includes(dto.channel)||!recipient||!body)throw new BadRequestException('Kanal, alıcı ve mesaj alanlarını kontrol edin.');
    if(dto.channel===NotificationChannel.EMAIL&&!isEmail(recipient))throw new BadRequestException('Geçerli bir e-posta alıcısı girin.');
    if(request?.key!==undefined&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request.key))throw new BadRequestException('Geçerli bildirim işlem anahtarı gerekli');
    const identity=request?.key?`notification-create:${request.actorId}:${request.key.toLowerCase()}`:null;
    const hash=identity?createHash('sha256').update(JSON.stringify({channel:dto.channel,recipient,subject,body,userId:userId??null})).digest('hex'):null;
    const saved=await this.db.transaction(async client=>{
      if(identity){
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[identity]);
        const prior=(await client.query<{request_hash:string;resource_type:string;resource_id:string|null}>('SELECT request_hash,resource_type,resource_id FROM idempotency_records WHERE key=$1',[identity])).rows[0];
        if(prior){
          if(prior.request_hash!==hash||prior.resource_type!=='notification'||!prior.resource_id)throw new ConflictException('Bu işlem anahtarı farklı bir bildirimde kullanılmış');
          const old=(await client.query<NotificationRow>('SELECT id,channel,status,delivery_mode,provider_reference FROM notifications WHERE id=$1',[prior.resource_id])).rows[0];
          if(!old)throw new ConflictException('Önceki bildirim bulunamadı. Yeni kayıt oluşturmadan geçmişi kontrol edin.');
          return {...old,replayed:true};
        }
      }
      const mode=forceMock?'MOCK':this.mode(dto.channel),status=mode==='BREVO'?'PENDING':'SENT';
      const reference=mode==='MOCK'?`mock_notification_${randomUUID()}`:mode==='IN_APP'?`internal_notification_${randomUUID()}`:null;
      const templateCode=/\/sifre-sifirla\?token=/i.test(`${subject??''} ${body}`)?'PASSWORD_RESET':null;
      const row=(await client.query<NotificationRow>(`INSERT INTO notifications(user_id,created_by,channel,recipient,subject,body,status,delivery_mode,provider_reference,sent_at,next_attempt_at,template_code)
        VALUES($1,$2,$3,$4,$5,$6,$7::notification_status,$8,$9,CASE WHEN $7::text='SENT' THEN now() ELSE NULL END,CASE WHEN $7::text='PENDING' THEN now() ELSE NULL END,$10)
        RETURNING id,channel,status,delivery_mode,provider_reference`,[userId??null,request?.actorId??null,dto.channel,recipient,subject,body,status,mode,reference,templateCode])).rows[0];
      if(request?.actorId)await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[request.actorId,'notification.created','notification',row.id,JSON.stringify({channel:dto.channel,mode})]);
      if(identity)await client.query("INSERT INTO idempotency_records(key,request_hash,resource_type,resource_id,expires_at) VALUES($1,$2,'notification',$3,now()+interval '365 days')",[identity,hash,row.id]);
      return {...row,replayed:false};
    });
    const queued=saved.status==='PENDING'?await this.enqueue(saved.id):false;
    return {id:saved.id,status:saved.status,mode:saved.delivery_mode,simulated:saved.delivery_mode==='MOCK',queueState:saved.status==='PENDING'?(queued?'QUEUED':'WAITING'):'NOT_NEEDED',replayed:saved.replayed};
  }
  async list(){return (await this.db.query<NotificationRow>(`SELECT ${columns} FROM notifications ORDER BY created_at DESC,id DESC LIMIT 100`)).rows.map(row=>this.decorate(row));}
  async history(query:NotificationHistoryQueryDto){
    const channel=query.channel??null,status=query.status??null,text=query.q?.trim()||null;
    if(channel&&!Object.values(NotificationChannel).includes(channel)||status&&!['PENDING','RETRYING','SENT','FAILED','UNKNOWN'].includes(status)||text&&text.length>200||query.before&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(query.before))throw new BadRequestException('Geçerli bildirim filtreleri seçin.');
    const term=text?`%${text.replace(/[\\%_]/g,'\\$&')}%`:null;
    return this.db.transaction(async client=>{
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      if(query.before&&!(await client.query('SELECT id FROM notifications WHERE id=$1',[query.before])).rowCount)throw new BadRequestException('Bildirim sayfası başlangıcı bulunamadı. Listeyi yenileyin.');
      const filter=`($1::notification_channel IS NULL OR channel=$1) AND ($2::notification_status IS NULL OR ${deliveryStatus}=$2) AND ($3::text IS NULL OR concat_ws(' ',recipient,${publicSubject},${publicBody}) ILIKE $3)`;
      const {whatsapp_pending,whatsapp_failed,whatsapp_unknown,whatsapp_oldest_pending,...counts}=(await client.query<HistoryCounts>(`
        SELECT count(*)::int AS total,
          count(*) FILTER (WHERE ${deliveryStatus}='SENT')::int AS sent,
          count(*) FILTER (WHERE status IN ('PENDING','RETRYING'))::int AS pending,
          count(*) FILTER (WHERE ${deliveryStatus}='FAILED')::int AS failed,
          count(*) FILTER (WHERE status='UNKNOWN')::int AS unknown,
          count(*) FILTER (WHERE delivery_mode='WHATSAPP_CLOUD' AND status='PENDING')::int AS whatsapp_pending,
          count(*) FILTER (WHERE delivery_mode='WHATSAPP_CLOUD' AND ${deliveryStatus}='FAILED')::int AS whatsapp_failed,
          count(*) FILTER (WHERE delivery_mode='WHATSAPP_CLOUD' AND status='UNKNOWN')::int AS whatsapp_unknown,
          min(created_at) FILTER (WHERE delivery_mode='WHATSAPP_CLOUD' AND status='PENDING') AS whatsapp_oldest_pending
        FROM notifications`)).rows[0];
      const whatsappQueue={pending:whatsapp_pending,failed:whatsapp_failed,unknown:whatsapp_unknown,oldestPendingAt:whatsapp_oldest_pending};
      const matched=(await client.query<{count:number}>(`SELECT count(*)::int count FROM notifications WHERE ${filter}`,[channel,status,term])).rows[0].count;
      const result=await client.query<NotificationRow>(`SELECT ${columns} FROM notifications WHERE ${filter} AND ($4::uuid IS NULL OR (created_at,id)<(SELECT created_at,id FROM notifications WHERE id=$4)) ORDER BY created_at DESC,id DESC LIMIT 101`,[channel,status,term,query.before??null]);
      const rows=result.rows.slice(0,100);return {rows:rows.map(row=>this.decorate(row)),next:result.rows.length>100?rows.at(-1)?.id??null:null,counts,whatsappQueue,matchedCount:matched,filters:{channel:channel??'',status:status??'',q:text??''}};
    });
  }
  async retry(id:string,actorId?:string){
    const result=await this.db.transaction(async client=>{
      const row=(await client.query<NotificationRow>(`SELECT id,channel,status,delivery_mode,${sensitiveRecord} AS is_sensitive FROM notifications WHERE id=$1 FOR UPDATE`,[id])).rows[0];
      if(!row||!['FAILED','UNKNOWN'].includes(row.status))return null;
      const record=this.decorate(row);if(!record.can_retry)throw new BadRequestException('Bu kaydın iletim sonucu veya kanalı doğrulanmadan tekrar gönderilemez.');
      const immediate=record.delivery_mode==='IN_APP'||record.delivery_mode==='MOCK',status=immediate?'SENT':'PENDING';
      const reference=record.delivery_mode==='MOCK'?`mock_notification_${randomUUID()}`:record.delivery_mode==='IN_APP'?`internal_notification_${randomUUID()}`:null;
      await client.query(`UPDATE notifications SET status=$2::notification_status,failure_reason=NULL,next_attempt_at=CASE WHEN $2::text='PENDING' THEN now() ELSE NULL END,sent_at=CASE WHEN $2::text='SENT' THEN now() ELSE NULL END,provider_reference=$3,delivery_token=NULL,delivery_started_at=NULL,attempt_count=attempt_count+CASE WHEN $2::text='SENT' THEN 1 ELSE 0 END WHERE id=$1`,[id,status,reference]);
      if(actorId)await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[actorId,'notification.retried','notification',id,JSON.stringify({channel:row.channel})]);
      return {id,status};
    });
    if(!result)return null;
    const queued=result.status==='PENDING'?await this.enqueue(id):false;return {...result,queued};
  }
  async pumpPending(){
    if(this.pumping)return {busy:true,checked:0};this.pumping=true;
    try{
      await this.db.query("UPDATE notifications SET status='UNKNOWN',failure_reason='İletim sonucu doğrulanamadı. Tekrar göndermeden önce sağlayıcı kaydını kontrol edin.',next_attempt_at=NULL WHERE status='RETRYING' AND COALESCE(delivery_started_at,last_attempt_at,created_at)<now()-interval '5 minutes'");
      const rows=(await this.db.query<{id:string}>(`SELECT n.id FROM notifications n
        WHERE n.status='PENDING' AND COALESCE(n.next_attempt_at,n.created_at)<=now()
          AND (n.email_order_id IS NULL OR $2::boolean)
          AND (n.delivery_mode IS DISTINCT FROM 'WHATSAPP_CLOUD' OR ($1::boolean AND ${noEarlierWhatsappPending}))
        ORDER BY n.created_at,n.id LIMIT 20`,[whatsappOrderUpdatesReady(),process.env.NOTIFICATION_PROVIDER==='brevo' && Boolean(process.env.BREVO_API_KEY && process.env.BREVO_FROM_EMAIL)])).rows;
      for(let index=0;index<rows.length;index+=5)await Promise.all(rows.slice(index,index+5).map(row=>this.enqueue(row.id)));
      return {checked:rows.length};
    }finally{this.pumping=false;}
  }
  async recordOrderStatus(recipient: string | null, orderNumber: string, status: 'SHIPPED' | 'DELIVERED' | 'DELIVERY_EXCEPTION', client: { query: (sql: string, values: string[]) => Promise<unknown> } = this.db) {
    if (!recipient) return;
    const copy = status === 'SHIPPED'
      ? { subject: 'Siparişiniz kargoya verildi', body: `Siparişiniz kargoya verildi. Sipariş no: ${orderNumber}.` }
      : status === 'DELIVERED'
        ? { subject: 'Siparişiniz teslim edildi', body: `Siparişiniz teslim edildi. Sipariş no: ${orderNumber}.` }
        : { subject: 'Siparişinizin teslimatında sorun var', body: `Siparişinizin teslimatında bir sorun bildirildi. Sipariş no: ${orderNumber}. Lütfen destek ekibiyle iletişime geçin.` };
    await client.query(
      "INSERT INTO notifications (channel,recipient,template_code,subject,body,status,provider_reference,sent_at) VALUES ('IN_APP',$1,'ORDER_STATUS',$2,$3,'SENT',$4,now())",
      [recipient, copy.subject, copy.body, `system_order_${status.toLowerCase()}_${orderNumber}`],
    );
  }
}
