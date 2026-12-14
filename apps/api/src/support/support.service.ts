import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, NotFoundException } from "@nestjs/common";
import { createHash } from 'node:crypto';
import { PoolClient } from 'pg';
import { DatabaseService } from "../database/database.service";
import { CreateSupportTicketDto } from "./dto/create-support-ticket.dto";
import {
  AddSupportMessageDto,
  UpdateSupportTicketDto,
} from "./dto/update-support-ticket.dto";
import { CreatePublicSupportConversationDto, CreatePublicSupportMessageDto } from './dto/public-support.dto';

type Ticket = {
  id: string;
  ticket_number: string;
  status: string;
  priority: string;
  live_chat: boolean;
  dealer_id?: string|null;
  contact_name: string;
  contact_email: string | null;
  contact_phone: string | null;
  subject: string;
  order_number: string | null;
  assigned_email: string | null;
  created_at: string;
  updated_at: string;
  due_at: string;
};
type RecordKey = {identity:string;hash:string};

@Injectable()
export class SupportService {
  constructor(private readonly db: DatabaseService) {}
  private publicTokenHash(token:string){
    if(!/^[0-9a-f]{64}$/i.test(token))return null;
    return createHash('sha256').update(token.toLowerCase()).digest('hex');
  }
  private async consumePublicRate(client:PoolClient,scope:string,address:string,limit:number,windowSeconds:number,identity=''){
    const ip=address.trim().slice(0,200)||'unknown';
    const rateKey=createHash('sha256').update(`${scope}:${ip}:${identity}`).digest('hex');
    const result=await client.query<{request_count:number}>(
      `INSERT INTO support_public_rate_limits(rate_key,window_started_at,request_count,updated_at) VALUES($1,now(),1,now())
       ON CONFLICT(rate_key) DO UPDATE SET
       window_started_at=CASE WHEN support_public_rate_limits.window_started_at<=now()-($2::int*interval '1 second') THEN now() ELSE support_public_rate_limits.window_started_at END,
       request_count=CASE WHEN support_public_rate_limits.window_started_at<=now()-($2::int*interval '1 second') THEN 1 ELSE support_public_rate_limits.request_count+1 END,
       updated_at=now() RETURNING request_count`,[rateKey,windowSeconds]);
    if(Number(result.rows[0]?.request_count)>limit)throw new HttpException('Çok sık destek mesajı gönderildi. Birkaç dakika sonra tekrar deneyin.',HttpStatus.TOO_MANY_REQUESTS);
    if(Math.random()<0.01)await client.query("DELETE FROM support_public_rate_limits WHERE updated_at<now()-interval '2 days'");
  }
  private recordKey(key:string|undefined,scope:string,actorId:string,payload:unknown):RecordKey|null {
    if(key===undefined)return null;
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key))throw new BadRequestException('Geçerli destek işlem anahtarı gerekli');
    return {identity:`${scope}:${actorId}:${key.toLowerCase()}`,hash:createHash('sha256').update(JSON.stringify(payload)).digest('hex')};
  }
  private async replay(client:PoolClient,key:RecordKey|null,type:string){
    if(!key)return null;
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[key.identity]);
    const prior=await client.query<{request_hash:string;resource_type:string;resource_id:string|null}>('SELECT request_hash,resource_type,resource_id FROM idempotency_records WHERE key=$1',[key.identity]);
    const row=prior.rows[0];if(!row)return null;
    if(row.request_hash!==key.hash||row.resource_type!==type||!row.resource_id)throw new ConflictException('Bu işlem anahtarı farklı bir destek kaydında kullanılmış');
    return row.resource_id;
  }
  private async remember(client:PoolClient,key:RecordKey|null,type:string,id:string){
    if(key)await client.query("INSERT INTO idempotency_records(key,request_hash,resource_type,resource_id,expires_at) VALUES($1,$2,$3,$4,now()+interval '365 days')",[key.identity,key.hash,type,id]);
  }
  async list(status?: string) {
    return (
      await this.db.query<Ticket>(
        `SELECT t.id,t.ticket_number,t.status,t.priority,t.contact_name,t.contact_email,t.contact_phone,t.subject,t.created_at,t.updated_at,t.due_at,t.dealer_id,(t.public_token_hash IS NOT NULL) AS live_chat,o.order_number,u.email AS assigned_email FROM support_tickets t LEFT JOIN orders o ON o.id=t.order_id LEFT JOIN users u ON u.id=t.assigned_to WHERE ($1::text IS NULL OR t.status=$1) ORDER BY CASE WHEN t.status IN ('OPEN','IN_PROGRESS','WAITING_CUSTOMER') AND t.due_at<now() THEN 0 ELSE 1 END,CASE t.priority WHEN 'URGENT' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'NORMAL' THEN 3 ELSE 4 END,t.due_at ASC`,
        [status ?? null],
      )
    ).rows;
  }
  async summary() {
    const result = await this.db.query<{
      open_count: string;
      new_count: string;
      urgent_count: string;
      overdue_count: string;
    }>(`SELECT
      count(*) FILTER (WHERE t.status IN ('OPEN','IN_PROGRESS','WAITING_CUSTOMER'))::text AS open_count,
      count(*) FILTER (WHERE t.public_token_hash IS NOT NULL AND (SELECT m.created_by IS NULL FROM support_ticket_messages m WHERE m.ticket_id=t.id AND m.is_internal=false ORDER BY m.created_at DESC,m.id DESC LIMIT 1))::text AS new_count,
      count(*) FILTER (WHERE t.status IN ('OPEN','IN_PROGRESS','WAITING_CUSTOMER') AND t.priority IN ('HIGH','URGENT'))::text AS urgent_count,
      count(*) FILTER (WHERE t.status IN ('OPEN','IN_PROGRESS','WAITING_CUSTOMER') AND t.due_at < now())::text AS overdue_count
      FROM support_tickets t`);
    return (
      result.rows[0] ?? {
        open_count: "0",
        new_count: "0",
        urgent_count: "0",
        overdue_count: "0",
      }
    );
  }
  async assignees() {
    return (
      await this.db.query<{ id: string; email: string; role: string }>(
        "SELECT id,email,role FROM users WHERE is_active=true AND archived_at IS NULL AND role IN ('SUPER_ADMIN','ADMIN','WAREHOUSE','FINANCE') ORDER BY email",
      )
    ).rows;
  }
  async workload() {
    return (
      await this.db.query<{
        email: string;
        open_count: number;
        overdue_count: number;
      }>(`SELECT
      COALESCE(u.email,'Atanmamış') AS email,
      count(*) FILTER (WHERE t.status IN ('OPEN','IN_PROGRESS','WAITING_CUSTOMER'))::int AS open_count,
      count(*) FILTER (WHERE t.status IN ('OPEN','IN_PROGRESS','WAITING_CUSTOMER') AND t.due_at<now())::int AS overdue_count
      FROM support_tickets t LEFT JOIN users u ON u.id=t.assigned_to
      WHERE t.status IN ('OPEN','IN_PROGRESS','WAITING_CUSTOMER')
      GROUP BY u.email ORDER BY overdue_count DESC,open_count DESC,email`)
    ).rows;
  }
  async detail(id: string) {
    const ticket = await this.db.query<
      Ticket & {
        assigned_to: string | null;
        customer_id: string | null;
        order_id: string | null;
        resolved_at: string | null;
      }
    >(
      `SELECT t.id,t.ticket_number,t.status,t.priority,t.contact_name,t.contact_email,t.contact_phone,t.subject,t.customer_id,t.order_id,t.assigned_to,t.resolved_at,t.created_at,t.updated_at,t.due_at,t.dealer_id,(t.public_token_hash IS NOT NULL) AS live_chat,o.order_number,u.email AS assigned_email FROM support_tickets t LEFT JOIN orders o ON o.id=t.order_id LEFT JOIN users u ON u.id=t.assigned_to WHERE t.id=$1`,
      [id],
    );
    if (!ticket.rowCount)
      throw new NotFoundException("Destek talebi bulunamadı");
    const messages = await this.db.query<{
      id: string;
      body: string;
      is_internal: boolean;
      created_at: string;
      created_by_email: string | null;
    }>(
      "SELECT m.id,m.body,m.is_internal,m.created_at,u.email AS created_by_email FROM support_ticket_messages m LEFT JOIN users u ON u.id=m.created_by WHERE m.ticket_id=$1 ORDER BY m.created_at",
      [id],
    );
    const activity = await this.db.query<{
      id: string;
      action: string;
      created_at: string;
      actor_email: string | null;
    }>(
      "SELECT a.id,a.action,a.created_at,u.email AS actor_email FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id WHERE a.entity_type=$1 AND a.entity_id=$2 ORDER BY a.created_at DESC LIMIT 100",
      ["support_ticket", id],
    );
    return {
      ...ticket.rows[0],
      messages: messages.rows,
      activity: activity.rows,
    };
  }
  async createPublic(dto:CreatePublicSupportConversationDto,key:string,address:string){
    if(dto.website?.trim())throw new BadRequestException('Destek talebi doğrulanamadı.');
    if(dto.contactName.trim().length<2||dto.subject.trim().length<3||dto.message.trim().length<2)throw new BadRequestException('Ad, konu ve mesaj alanlarını kontrol edin.');
    if(!dto.contactEmail?.trim()&&!dto.contactPhone?.trim())throw new BadRequestException('Yanıt verebilmemiz için e-posta veya telefon girin.');
    const tokenHash=this.publicTokenHash(dto.conversationToken);
    if(!tokenHash)throw new BadRequestException('Güvenli konuşma anahtarı geçersiz.');
    const record=this.recordKey(key,'public-support-ticket',tokenHash,{contactName:dto.contactName.trim(),contactEmail:dto.contactEmail?.trim().toLowerCase()||null,contactPhone:dto.contactPhone?.trim()||null,subject:dto.subject.trim(),message:dto.message.trim(),tokenHash});
    return this.db.transaction(async client=>{
      const contactKey=createHash('sha256').update((dto.contactEmail?.trim().toLowerCase()||dto.contactPhone?.replace(/\D/g,'')||'unknown')).digest('hex');
      await this.consumePublicRate(client,'conversation',address,5,600,contactKey);
      const previous=await this.replay(client,record,'support_ticket');
      if(previous){
        const saved=await client.query<{id:string;ticket_number:string;status:string;subject:string;created_at:string;updated_at:string}>(
          'SELECT id,ticket_number,status,subject,created_at,updated_at FROM support_tickets WHERE id=$1 AND public_token_hash=$2',[previous,tokenHash]);
        if(!saved.rows[0])throw new ConflictException('Önceki canlı destek kaydı doğrulanamadı.');
        const messages=await client.query<{id:string;body:string;created_at:string;sender:'CUSTOMER'|'STAFF'}>(
          "SELECT m.id,m.body,m.created_at,CASE WHEN m.created_by IS NULL THEN 'CUSTOMER' ELSE 'STAFF' END AS sender,u.panel_display_name AS staff_name,u.panel_avatar AS staff_avatar FROM support_ticket_messages m LEFT JOIN users u ON u.id=m.created_by WHERE m.ticket_id=$1 AND m.is_internal=false ORDER BY m.created_at",[previous]);
        return {...saved.rows[0],messages:messages.rows,replayed:true};
      }
      const sequence=await client.query<{value:number}>("SELECT nextval('support_ticket_number_seq')::int AS value");
      const year=new Intl.DateTimeFormat('en',{timeZone:'Europe/Istanbul',year:'numeric'}).format(new Date());
      const ticketNumber=`DST-${year}-${String(sequence.rows[0].value).padStart(6,'0')}`;
      const ticket=await client.query<{id:string;ticket_number:string;status:string;subject:string;created_at:string;updated_at:string}>(
        `INSERT INTO support_tickets(ticket_number,contact_name,contact_email,contact_phone,subject,priority,due_at,public_token_hash)
         VALUES($1,$2,$3,$4,$5,'NORMAL',now()+interval '24 hours',$6) RETURNING id,ticket_number,status,subject,created_at,updated_at`,
        [ticketNumber,dto.contactName.trim(),dto.contactEmail?.trim().toLowerCase()||null,dto.contactPhone?.trim()||null,dto.subject.trim(),tokenHash]);
      const message=await client.query<{id:string;body:string;created_at:string}>(
        "INSERT INTO support_ticket_messages(ticket_id,body,is_internal,created_by) VALUES($1,$2,false,NULL) RETURNING id,body,created_at",
        [ticket.rows[0].id,dto.message.trim()]);
      await client.query("INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES(NULL,$1,$2,$3,$4)",
        ['support_ticket.created','support_ticket',ticket.rows[0].id,JSON.stringify({ticketNumber,priority:'NORMAL',source:'public_live_help'})]);
      await this.remember(client,record,'support_ticket',ticket.rows[0].id);
      return {...ticket.rows[0],messages:[{...message.rows[0],sender:'CUSTOMER' as const}],replayed:false};
    });
  }
  async publicDetail(id:string,token:string){
    const tokenHash=this.publicTokenHash(token);if(!tokenHash)throw new NotFoundException('Canlı destek konuşması bulunamadı.');
    const ticket=await this.db.query<{id:string;ticket_number:string;status:string;subject:string;created_at:string;updated_at:string}>(
      'SELECT id,ticket_number,status,subject,created_at,updated_at FROM support_tickets WHERE id=$1 AND public_token_hash=$2',[id,tokenHash]);
    if(!ticket.rows[0])throw new NotFoundException('Canlı destek konuşması bulunamadı.');
    const messages=await this.db.query<{id:string;body:string;created_at:string;sender:'CUSTOMER'|'STAFF'}>(
      "SELECT m.id,m.body,m.created_at,CASE WHEN m.created_by IS NULL THEN 'CUSTOMER' ELSE 'STAFF' END AS sender,u.panel_display_name AS staff_name,u.panel_avatar AS staff_avatar FROM support_ticket_messages m LEFT JOIN users u ON u.id=m.created_by WHERE m.ticket_id=$1 AND m.is_internal=false ORDER BY m.created_at",[id]);
    return {...ticket.rows[0],messages:messages.rows};
  }
  async publicRecover(token:string){
    const tokenHash=this.publicTokenHash(token);if(!tokenHash)throw new NotFoundException('Canlı destek konuşması bulunamadı.');
    const ticket=await this.db.query<{id:string}>('SELECT id FROM support_tickets WHERE public_token_hash=$1',[tokenHash]);
    if(!ticket.rows[0])throw new NotFoundException('Canlı destek konuşması bulunamadı.');
    return this.publicDetail(ticket.rows[0].id,token);
  }
  async addPublicMessage(id:string,dto:CreatePublicSupportMessageDto,token:string,key:string,address:string){
    if(dto.body.trim().length<2)throw new BadRequestException('Mesaj en az iki karakter olmalı.');
    const tokenHash=this.publicTokenHash(token);if(!tokenHash)throw new NotFoundException('Canlı destek konuşması bulunamadı.');
    const record=this.recordKey(key,'public-support-message',tokenHash,{ticketId:id.toLowerCase(),body:dto.body.trim()});
    return this.db.transaction(async client=>{
      await this.consumePublicRate(client,'message',address,30,600,tokenHash);
      const ticket=await client.query<{id:string}>('SELECT id FROM support_tickets WHERE id=$1 AND public_token_hash=$2 FOR UPDATE',[id,tokenHash]);
      if(!ticket.rowCount)throw new NotFoundException('Canlı destek konuşması bulunamadı.');
      const previous=await this.replay(client,record,'support_message');
      if(previous){
        const saved=await client.query<{id:string;body:string;created_at:string}>('SELECT id,body,created_at FROM support_ticket_messages WHERE id=$1 AND ticket_id=$2 AND is_internal=false',[previous,id]);
        if(!saved.rows[0])throw new ConflictException('Önceki canlı destek mesajı bulunamadı.');
        return {...saved.rows[0],sender:'CUSTOMER' as const,replayed:true};
      }
      const message=await client.query<{id:string;body:string;created_at:string}>(
        "INSERT INTO support_ticket_messages(ticket_id,body,is_internal,created_by) VALUES($1,$2,false,NULL) RETURNING id,body,created_at",[id,dto.body.trim()]);
      await client.query("UPDATE support_tickets SET status=CASE WHEN status IN ('WAITING_CUSTOMER','RESOLVED','CLOSED') THEN 'IN_PROGRESS' ELSE status END,resolved_at=NULL,due_at=now()+interval '24 hours',updated_at=now() WHERE id=$1",[id]);
      await client.query("INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES(NULL,$1,$2,$3,$4)",
        ['support_ticket.message_added','support_ticket',id,JSON.stringify({internal:false,source:'public_live_help'})]);
      await this.remember(client,record,'support_message',message.rows[0].id);
      return {...message.rows[0],sender:'CUSTOMER' as const,replayed:false};
    });
  }
  async create(dto: CreateSupportTicketDto, actorId: string,key?:string,dealerId?:string) {
    if (dto.contactName.trim().length<2 || dto.subject.trim().length<3 || dto.message.trim().length<2) {
      throw new BadRequestException('Ad, konu ve mesaj alanları boş bırakılamaz.');
    }
    const record=this.recordKey(key,dealerId?'dealer-support-ticket:'+dealerId:'support-ticket',actorId,{contactName:dto.contactName.trim(),contactEmail:dto.contactEmail?.trim().toLowerCase()||null,contactPhone:dto.contactPhone?.trim()||null,subject:dto.subject.trim(),message:dto.message.trim(),priority:dto.priority??'NORMAL',customerId:dto.customerId?.toLowerCase()||null,orderId:dto.orderId?.toLowerCase()||null});
    return this.db.transaction(async (client) => {
      if(dealerId){
        const dealer=await client.query("SELECT 1 FROM dealers d JOIN dealer_user_accounts link ON link.dealer_id=d.id WHERE d.id=$1 AND link.user_id=$2 AND d.status='ACTIVE' AND d.archived_at IS NULL FOR SHARE OF d,link",[dealerId,actorId]);
        if(!dealer.rowCount)throw new NotFoundException('Aktif bayi hesabı bulunamadı.');
      }
      const previous=await this.replay(client,record,'support_ticket');
      if(previous){
        const saved=await client.query<{id:string;ticket_number:string;due_at:string}>('SELECT id,ticket_number,due_at FROM support_tickets WHERE id=$1',[previous]);
        if(!saved.rows[0])throw new ConflictException('Önceki destek talebi bulunamadı. Yeni kayıt oluşturmadan geçmişi kontrol edin.');
        return {...saved.rows[0],replayed:true};
      }
      if(dto.customerId&&!dto.orderId){
        const customer=await client.query('SELECT id FROM customers WHERE id=$1 FOR KEY SHARE',[dto.customerId]);
        if(!customer.rowCount)throw new NotFoundException('Müşteri bulunamadı.');
      }
      if (dto.orderId) {
        const order = await client.query<{ customer_id: string | null }>(
          'SELECT customer_id FROM orders WHERE id=$1 AND archived_at IS NULL FOR SHARE', [dto.orderId],
        );
        if (!order.rows[0]) throw new NotFoundException('Aktif sipariş bulunamadı.');
        if (dto.customerId && order.rows[0].customer_id !== dto.customerId) {
          throw new BadRequestException('Seçilen müşteri siparişle eşleşmiyor.');
        }
        dto = { ...dto, customerId: order.rows[0].customer_id ?? undefined };
      }
      const sequence = await client.query<{ value: number }>(
        "SELECT nextval('support_ticket_number_seq')::int AS value",
      );
      const year = new Intl.DateTimeFormat('en',{timeZone:'Europe/Istanbul',year:'numeric'}).format(new Date());
      const ticketNumber = `DST-${year}-${String(sequence.rows[0].value).padStart(6, "0")}`;
      const priority = dto.priority ?? "NORMAL";
      const ticket = await client.query<{
        id: string;
        ticket_number: string;
        due_at: string;
      }>(
        `INSERT INTO support_tickets(ticket_number,customer_id,order_id,contact_name,contact_email,contact_phone,subject,priority,due_at,dealer_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()+CASE $8 WHEN 'URGENT' THEN interval '2 hours' WHEN 'HIGH' THEN interval '8 hours' WHEN 'NORMAL' THEN interval '24 hours' ELSE interval '72 hours' END,$9) RETURNING id,ticket_number,due_at`,
        [
          ticketNumber,
          dto.customerId ?? null,
          dto.orderId ?? null,
          dto.contactName.trim(),
          dto.contactEmail?.trim().toLowerCase() ?? null,
          dto.contactPhone?.trim() ?? null,
          dto.subject.trim(),
          priority,
          dealerId ?? null,
        ],
      );
      await client.query(
        "INSERT INTO support_ticket_messages(ticket_id,body,is_internal,created_by) VALUES($1,$2,false,$3)",
        [ticket.rows[0].id, dto.message.trim(), actorId],
      );
      await client.query(
        "INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)",
        [
          actorId,
          "support_ticket.created",
          "support_ticket",
          ticket.rows[0].id,
          JSON.stringify({
            ticketNumber,
            priority,
            dueAt: ticket.rows[0].due_at,
          }),
        ],
      );
      await this.remember(client,record,'support_ticket',ticket.rows[0].id);
      return ticket.rows[0];
    });
  }
  async update(id: string, dto: UpdateSupportTicketDto, actorId: string) {
    const hasAssigneeChange = Object.prototype.hasOwnProperty.call(
      dto,
      "assignedTo",
    );
    return this.db.transaction(async client => {
      if (dto.assignedTo) {
        const assignee = await client.query(
          "SELECT id FROM users WHERE id=$1 AND is_active=true AND archived_at IS NULL AND role IN ('SUPER_ADMIN','ADMIN','WAREHOUSE','FINANCE') FOR SHARE",
          [dto.assignedTo],
        );
        if (!assignee.rowCount) throw new BadRequestException('Destek talebi için aktif bir personel seçin.');
      }
      const result = await client.query<{
        id: string;
        status: string;
        priority: string;
        assigned_to: string | null;
      }>(
        `UPDATE support_tickets SET status=COALESCE($2,status),priority=COALESCE($3,priority),assigned_to=CASE WHEN $5::boolean THEN $4::uuid ELSE assigned_to END,resolved_at=CASE WHEN COALESCE($2,status) IN ('RESOLVED','CLOSED') THEN COALESCE(resolved_at,now()) ELSE NULL END,updated_at=now() WHERE id=$1 RETURNING id,status,priority,assigned_to`,
        [
          id,
          dto.status ?? null,
          dto.priority ?? null,
          dto.assignedTo ?? null,
          hasAssigneeChange,
        ],
      );
      if (!result.rowCount)
        throw new NotFoundException("Destek talebi bulunamadı");
      await client.query(
        "INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)",
        [
          actorId,
          "support_ticket.updated",
          "support_ticket",
          id,
          JSON.stringify(dto),
        ],
      );
      return result.rows[0];
    });
  }
  async addMessage(id: string, dto: AddSupportMessageDto, actorId: string,key?:string,dealerReply=false) {
    if (dto.body.trim().length<2) throw new BadRequestException('Mesaj en az iki karakter olmalıdır.');
    if(dto.isInternal!==undefined&&typeof dto.isInternal!=='boolean')throw new BadRequestException('İç not seçimi doğru veya yanlış olmalıdır.');
    if(dealerReply&&dto.isInternal)throw new BadRequestException('Bayi yanıtları iç not olamaz.');
    const record=this.recordKey(key,dealerReply?'dealer-support-message':'support-message',actorId,{ticketId:id.toLowerCase(),body:dto.body.trim(),isInternal:dto.isInternal??false});
    return this.db.transaction(async (client) => {
      const dealerTicket=dealerReply ? (await client.query<{status:string}>(`SELECT t.status FROM support_tickets t
        JOIN dealer_user_accounts link ON link.dealer_id=t.dealer_id AND link.user_id=$2
        JOIN dealers d ON d.id=t.dealer_id AND d.status='ACTIVE' AND d.archived_at IS NULL
        WHERE t.id=$1 FOR UPDATE OF t FOR SHARE OF d,link`,[id,actorId])).rows[0] : null;
      if(dealerReply&&!dealerTicket)throw new NotFoundException('Destek talebi bulunamadı');
      const previous=await this.replay(client,record,'support_message');
      if(previous){
        const saved=await client.query<{id:string}>('SELECT id FROM support_ticket_messages WHERE id=$1 AND ticket_id=$2',[previous,id]);
        if(!saved.rows[0])throw new ConflictException('Önceki destek mesajı bulunamadı. Mesaj geçmişini kontrol edin.');
        return {...saved.rows[0],replayed:true};
      }
      if(dealerTicket&&['CLOSED','RESOLVED'].includes(dealerTicket.status)){
        throw new ConflictException('Bu talep kapanmış. Gerekirse yeni bir talep oluşturun.');
      }
      if(!dealerReply){
        const exists=await client.query('SELECT 1 FROM support_tickets WHERE id=$1 FOR UPDATE',[id]);
        if(!exists.rowCount)throw new NotFoundException('Destek talebi bulunamadı');
      }
      const message = await client.query<{ id: string }>(
        "INSERT INTO support_ticket_messages(ticket_id,body,is_internal,created_by) VALUES($1,$2,$3,$4) RETURNING id",
        [id, dto.body.trim(), Boolean(dto.isInternal), actorId],
      );
      if(dealerReply) {
        await client.query("UPDATE support_tickets SET status='IN_PROGRESS',updated_at=now() WHERE id=$1",[id]);
      } else {
        await client.query(
          `UPDATE support_tickets SET status=CASE WHEN NOT $2::boolean THEN 'WAITING_CUSTOMER' ELSE status END,
            resolved_at=CASE WHEN NOT $2::boolean THEN NULL ELSE resolved_at END,updated_at=now() WHERE id=$1`,
          [id, Boolean(dto.isInternal)],
        );
      }
      await client.query(
        "INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)",
        [
          actorId,
          "support_ticket.message_added",
          "support_ticket",
          id,
          JSON.stringify({ internal: Boolean(dto.isInternal) }),
        ],
      );
      await this.remember(client,record,'support_message',message.rows[0].id);
      return message.rows[0];
    });
  }
}
