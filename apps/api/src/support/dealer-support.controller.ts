import { Body, Controller, ForbiddenException, Get, Headers, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { IsString, MaxLength, MinLength } from 'class-validator';
import type { Request } from 'express';
import type { RequestUser } from '../auth/auth.types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RequireRoles } from '../auth/roles.decorator';
import { Roles } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { DatabaseService } from '../database/database.service';
import { SupportService } from './support.service';

class DealerReplyInput {
  @IsString() @MinLength(2) @MaxLength(5000) body!:string;
}

class DealerTicketInput {
  @IsString() @MinLength(3) @MaxLength(200) subject!:string;
  @IsString() @MinLength(2) @MaxLength(5000) message!:string;
}
type DealerRequest = Request & { user:RequestUser };

@Controller('dealer/support-tickets')
@UseGuards(JwtAuthGuard,RolesGuard)
@RequireRoles(Roles.DEALER)
export class DealerSupportController {
  constructor(private readonly db:DatabaseService,private readonly support:SupportService) {}

  @Get()
  async list(@Req() {user}:DealerRequest) {
    return (await this.db.query(`SELECT t.id,t.ticket_number,t.subject,t.status,t.updated_at FROM support_tickets t
      JOIN dealer_user_accounts link ON link.dealer_id=t.dealer_id AND link.user_id=$1
      JOIN dealers d ON d.id=t.dealer_id AND d.status='ACTIVE' AND d.archived_at IS NULL
      ORDER BY t.updated_at DESC,t.id LIMIT 100`,[user.id])).rows;
  }

  @Get(':id')
  async detail(@Param('id',ParseUUIDPipe) id:string,@Req() {user}:DealerRequest) {
    const {rows:[ticket]}=await this.db.query(`SELECT t.id,t.ticket_number,t.subject,t.status,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',m.id,'body',m.body,'created_at',m.created_at,
        'staff',NOT EXISTS(SELECT 1 FROM dealer_user_accounts author WHERE author.dealer_id=t.dealer_id AND author.user_id=m.created_by))
        ORDER BY m.created_at,m.id) FROM support_ticket_messages m WHERE m.ticket_id=t.id AND NOT m.is_internal),'[]'::jsonb) AS messages
      FROM support_tickets t JOIN dealer_user_accounts link ON link.dealer_id=t.dealer_id AND link.user_id=$1
      JOIN dealers d ON d.id=t.dealer_id AND d.status='ACTIVE' AND d.archived_at IS NULL WHERE t.id=$2`,[user.id,id]);
    if(!ticket)throw new NotFoundException('Talep bulunamadı.');
    return ticket;
  }

  @Post(':id/messages')
  reply(@Param('id',ParseUUIDPipe) id:string,@Body() dto:DealerReplyInput,
    @Req() {user}:DealerRequest,@Headers('idempotency-key') key?:string) {
    return this.support.addMessage(id,{body:dto.body},user.id,key??'',true);
  }

  @Post()
  async create(@Body() dto:DealerTicketInput,@Req() {user}:DealerRequest,@Headers('idempotency-key') key?:string) {
    const {rows:[dealer]}=await this.db.query<{id:string;name:string}>(`SELECT d.id,COALESCE(NULLIF(d.company_name,''),d.code) AS name
      FROM dealers d JOIN dealer_user_accounts link ON link.dealer_id=d.id AND link.user_id=$1
      WHERE d.status='ACTIVE' AND d.archived_at IS NULL`,[user.id]);
    if(!dealer)throw new ForbiddenException('Aktif bayi hesabı bulunamadı.');
    return this.support.create({contactName:dealer.name,contactEmail:user.email,subject:dto.subject,message:dto.message},user.id,key??'',dealer.id);
  }
}
