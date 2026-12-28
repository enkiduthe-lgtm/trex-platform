import { arasMailLink, mailTracking, orderMailHtml } from './order-mail-html';
import { reportOrderStatus } from '../orders/report-order-status';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { Job, Worker } from 'bullmq';
import { DatabaseService } from '../database/database.service';
import { normalizeRedisUrl } from '../config/environment';
import { DEFAULT_QUEUE } from '../jobs/jobs.constants';
import { BrevoEmailProvider } from './brevo-email.provider';
import { noEarlierWhatsappPending, NotificationsService } from './notifications.service';
import { NotificationDeliveryError } from './notification-delivery-error';
import { sendWhatsappOrderUpdate, whatsappOrderUpdatesReady } from './whatsapp-order.provider';

type DispatchRecord={email_order_id?:string|null;channel:string;recipient:string;subject:string|null;body:string;delivery_mode:string|null;template_code:string|null;whatsapp_order_id:string|null;whatsapp_tracking_code:string|null};

@Injectable()
export class NotificationOutboxService implements OnModuleInit,OnModuleDestroy {
  private worker?:Worker;
  private timer?:NodeJS.Timeout;
  private closed=false;
  private readonly logger=new Logger(NotificationOutboxService.name);
  constructor(private readonly db:DatabaseService,private readonly config:ConfigService,private readonly brevo:BrevoEmailProvider,@Optional() private readonly notifications?:NotificationsService){}
  onModuleInit(){
    this.closed=false;
    this.worker=new Worker(DEFAULT_QUEUE,async(job:Job<{notificationId:string}>)=>{
      if(job.name!=='notification.dispatch')return;
      return this.dispatch(job.data.notificationId);
    },{
      connection:{url:normalizeRedisUrl(this.config.getOrThrow<string>('REDIS_URL'))},
      // Seconds: BZPOPMIN wakes as soon as a job marker arrives.
      drainDelay:60,
      // Milliseconds: keep stalled job recovery enabled, independent of lock renewal.
      stalledInterval:60_000,
    });
    this.worker.on('error',()=>this.logger.warn('Bildirim işleyicisi bağlantısı kullanılamıyor'));
    if(this.notifications){
      this.timer=setInterval(()=>{void this.pump();},30_000);this.timer.unref();void this.pump();
    }
  }
  private async pump(){
    if(this.closed)return;
    try{await this.notifications?.pumpPending();}catch{this.logger.warn('Bekleyen bildirim kontrolü tamamlanamadı');}
  }
  async dispatch(id:string){
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))return {claimed:false};
    const token=randomUUID();
    let row:DispatchRecord|undefined;
    try{
      row=(await this.db.query<DispatchRecord>(`UPDATE notifications n SET status='RETRYING',attempt_count=attempt_count+1,last_attempt_at=now(),delivery_started_at=now(),delivery_token=$2,failure_reason=NULL
        WHERE id=$1 AND status='PENDING' AND (delivery_mode IS DISTINCT FROM 'WHATSAPP_CLOUD' OR ($3::boolean AND ${noEarlierWhatsappPending}))
        RETURNING email_order_id,channel,recipient,subject,body,delivery_mode,template_code,whatsapp_order_id,whatsapp_tracking_code`,[id,token,whatsappOrderUpdatesReady()])).rows[0];
    }catch{throw new Error('Bildirim kaydı işleme alınamadı');}
    if(!row)return {claimed:false};
    try{
      let reference:string;
      if(row.channel==='IN_APP'&&row.delivery_mode!=='MOCK')reference='internal_notification_'+randomUUID();
      else if(row.delivery_mode==='MOCK'){
        if(process.env.NODE_ENV==='production')throw new NotificationDeliveryError('Test bildirimi canlı iletim olarak gönderilemez.',false);
        reference='mock_notification_'+randomUUID();
      }else if(row.channel==='EMAIL'&&row.delivery_mode==='BREVO'&&process.env.NOTIFICATION_PROVIDER==='brevo'){
        let provider:string|undefined;
        const shipping=row.template_code==='TREX_MAIL_SHIPPED';
        const tracking=shipping?mailTracking(row.body):undefined;
        if(row.email_order_id){
          const valid=await this.db.query<{provider:string}>(`SELECT s.provider FROM orders o LEFT JOIN shipments s ON s.order_id=o.id
            CROSS JOIN order_mail_recipients($1) r
            WHERE o.id=$1 AND o.archived_at IS NULL AND (${reportOrderStatus}) NOT IN ('CANCELLED','REFUNDED')
              AND r.address=$2
              AND (s.order_id IS NULL OR (s.provider<>'mock' AND s.tracking_direction_code IS DISTINCT FROM '3'))
              AND CASE $5::text
                WHEN 'TREX_MAIL_RECEIVED' THEN NOT EXISTS (
                  SELECT 1 FROM picking_sessions pick WHERE pick.order_id=o.id AND pick.status='COMPLETED'
                ) AND coalesce(s.status::text,'PENDING') IN ('PENDING','CREATED')
                WHEN 'TREX_MAIL_PREPARED' THEN EXISTS (
                  SELECT 1 FROM picking_sessions pick WHERE pick.order_id=o.id AND pick.status='COMPLETED'
                ) AND coalesce(s.status::text,'PENDING') IN ('PENDING','CREATED')
                WHEN 'TREX_MAIL_SHIPPED' THEN s.status='IN_TRANSIT'
                WHEN 'TREX_MAIL_DELIVERED' THEN s.status='DELIVERED'
                ELSE false END
              AND ($5::text NOT IN ('TREX_MAIL_DELIVERED','TREX_MAIL_SHIPPED')
                OR s.provider<>'aras' OR s.tracking_direction_code IN ('1','2'))
              AND (NOT $3::boolean OR
                (s.status='IN_TRANSIT' AND s.tracking_direction_code IS DISTINCT FROM '3'
                AND trim(s.tracking_number)=$4 AND trim(s.tracking_number)<>o.order_number
                AND trim(s.tracking_number) IS DISTINCT FROM s.provider_reference))`,[row.email_order_id,row.recipient,shipping,tracking??null,row.template_code]);
          provider=valid.rows[0]?.provider;
          if(!valid.rows.length)throw new NotificationDeliveryError('Sipariş kapalı, adres değişmiş veya kargo kaydı güncel değil.',false);
        }
        const link=arasMailLink(provider,tracking);
        const delivery=await this.brevo.send({recipient:row.recipient,subject:row.subject??'TREX bildirimi',body:link?row.body+'\n\nKargomu takip et: '+link:row.body,htmlContent:row.email_order_id?orderMailHtml(row.template_code,row.body,provider):undefined,idempotencyKey:token});
        if(!delivery?.providerReference)throw new NotificationDeliveryError('Sağlayıcı iletim numarası doğrulanamadı.',true);
        reference=delivery.providerReference;
      }else if(row.channel==='WHATSAPP'&&row.delivery_mode==='WHATSAPP_CLOUD'&&row.whatsapp_order_id&&row.template_code){
        const order=(await this.db.query<{order_number:string}>(`SELECT o.order_number FROM orders o
          JOIN checkout_sessions cs ON cs.id=o.checkout_id JOIN order_addresses a ON a.order_id=o.id
          LEFT JOIN shipments s ON s.order_id=o.id
          WHERE o.id=$1 AND o.archived_at IS NULL AND (${reportOrderStatus}) NOT IN ('CANCELLED','REFUNDED')
            AND (s.order_id IS NULL OR (s.provider<>'mock' AND s.tracking_direction_code IS DISTINCT FROM '3'))
            AND CASE $3::text
              WHEN 'ORDER_PREPARED' THEN coalesce(s.status::text,'PENDING') IN ('PENDING','CREATED')
                AND EXISTS(SELECT 1 FROM picking_sessions p WHERE p.order_id=o.id AND p.status='COMPLETED')
              WHEN 'ORDER_SHIPPED' THEN s.status='IN_TRANSIT' AND trim(s.tracking_number)=$4
                AND trim(s.tracking_number)<>o.order_number AND trim(s.tracking_number) IS DISTINCT FROM s.provider_reference
              WHEN 'ORDER_DELIVERED' THEN s.status='DELIVERED'
              ELSE false END
            AND ($3::text='ORDER_PREPARED' OR s.provider<>'aras' OR s.tracking_direction_code IN ('1','2'))
            AND cs.whatsapp_updates_phone=$2 AND whatsapp_order_phone(a.phone)=$2`,[row.whatsapp_order_id,row.recipient,row.template_code,row.whatsapp_tracking_code??null])).rows[0];
        if(!order)throw new NotificationDeliveryError('Sipariş aşaması, kargo takibi veya WhatsApp izni değişti. Mesaj gönderilmedi.',false);
        reference=await sendWhatsappOrderUpdate({recipient:row.recipient,orderNumber:order.order_number,
          template:row.template_code,tracking:row.whatsapp_tracking_code});
      }else throw new NotificationDeliveryError('Kaydın sağlayıcı bağlantısı doğrulanamadı. İletim başlatılmadı.',row.delivery_mode===null);
      await this.finish(id,token,'SENT',reference,null);
      return {claimed:true,status:'SENT'};
    }catch(error){
      const known=error instanceof NotificationDeliveryError;
      const status=!known||error.uncertain?'UNKNOWN':'FAILED';
      const reason=known?error.message:'İletim sonucu doğrulanamadı. Tekrar göndermeden sağlayıcı kaydını kontrol edin.';
      try{await this.finish(id,token,status,null,reason);}catch{throw new Error('Bildirim sonucu kaydedilemedi');}
      return {claimed:true,status};
    }
  }
  private async finish(id:string,token:string,status:string,reference:string|null,reason:string|null){
    await this.db.query("UPDATE notifications SET status=$3::notification_status,provider_reference=$4,sent_at=CASE WHEN $3::text='SENT' THEN now() ELSE NULL END,failure_reason=$5,next_attempt_at=NULL WHERE id=$1 AND delivery_token=$2 AND status IN ('RETRYING','UNKNOWN')",[id,token,status,reference,reason]);
  }
  async onModuleDestroy(){this.closed=true;if(this.timer)clearInterval(this.timer);await this.worker?.close();}
}
