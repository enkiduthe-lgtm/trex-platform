import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RequireRoles } from '../auth/roles.decorator';
import { Roles, Role } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import type { RequestUser } from '../auth/auth.types';
import { DatabaseService } from '../database/database.service';

type StaffRequest = Request & { user: RequestUser };
const oppositeRole = (role: Role) => role === Roles.SUPER_ADMIN ? Roles.ADMIN : Roles.SUPER_ADMIN;

@Controller('admin/staff-chat')
@UseGuards(JwtAuthGuard, RolesGuard)
@RequireRoles(Roles.SUPER_ADMIN, Roles.ADMIN)
export class StaffChatController {
  constructor(private readonly db: DatabaseService) {}

  @Get('people')
  async people(@Req() {user}:StaffRequest) {
    return (await this.db.query(
      "SELECT id,email,role,panel_display_name AS name FROM users WHERE role=$1 AND is_active AND archived_at IS NULL ORDER BY COALESCE(NULLIF(btrim(panel_display_name),''),email::text),email",
      [oppositeRole(user.role)],
    )).rows;
  }

  @Get('team')
  async team(@Req() {user}:StaffRequest) {
    const {rows}=await this.db.query(`SELECT recent.id,recent.body,recent.created_at,recent.own,COALESCE(NULLIF(btrim(u.panel_display_name),''),u.email::text) AS sender
      FROM (SELECT id,body,created_at,sender_id,sender_id=$1::uuid AS own FROM staff_team_messages
        ORDER BY created_at DESC,id DESC LIMIT 100) recent
      JOIN users u ON u.id=recent.sender_id ORDER BY recent.created_at,recent.id`,[user.id]);
    return {id:'team',messages:rows};
  }

  @Post('team')
  async sendTeam(@Req() {user}:StaffRequest,@Body('id') id:unknown,@Body('body') value:unknown) {
    const body=this.messageBody(id,value);
    const result=await this.db.query(`INSERT INTO staff_team_messages(id,sender_id,body)
      VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING RETURNING id`,[id,user.id,body]);
    if(result.rowCount)return {id};
    const existing=await this.db.query('SELECT 1 FROM staff_team_messages WHERE id=$1 AND sender_id=$2 AND body=$3',[id,user.id,body]);
    if(!existing.rowCount)throw new ConflictException('Mesaj kimliği doğrulanamadı.');
    return {id};
  }

  @Get(':peerId')
  async messages(@Param('peerId',ParseUUIDPipe) peerId:string,@Req() {user}:StaffRequest) {
    const result=await this.db.query<{id:string;email:string;messages:unknown[]}>(`
      SELECT peer.id,peer.email,COALESCE((
        SELECT jsonb_agg(to_jsonb(recent) ORDER BY recent.created_at,recent.id)
        FROM (SELECT id,body,created_at,sender_id=$1::uuid AS own FROM staff_direct_messages
          WHERE (sender_id=$1 AND recipient_id=$2) OR (sender_id=$2 AND recipient_id=$1)
          ORDER BY created_at DESC,id DESC LIMIT 100) recent
      ),'[]'::jsonb) AS messages
      FROM users peer WHERE peer.id=$2 AND peer.role=$3 AND peer.is_active AND peer.archived_at IS NULL`,
      [user.id,peerId,oppositeRole(user.role)]);
    if (!result.rows[0]) throw new NotFoundException('Yazışılabilecek aktif hesap bulunamadı.');
    return result.rows[0];
  }

  @Post(':peerId')
  async send(@Param('peerId',ParseUUIDPipe) peerId:string,@Req() {user}:StaffRequest,
    @Body('id') id:unknown,@Body('body') value:unknown) {
    const body=this.messageBody(id,value);
    return this.db.transaction(async client=>{
      const peer=await client.query('SELECT id FROM users WHERE id=$1 AND role=$2 AND is_active AND archived_at IS NULL FOR SHARE',
        [peerId,oppositeRole(user.role)]);
      if(!peer.rowCount) throw new NotFoundException('Yazışılabilecek aktif hesap bulunamadı.');
      const result=await client.query(`INSERT INTO staff_direct_messages(id,sender_id,recipient_id,body) VALUES($1,$2,$3,$4)
        ON CONFLICT(id) DO NOTHING RETURNING id`,[id,user.id,peerId,body]);
      if (result.rowCount) return {id};
      const existing=await client.query('SELECT 1 FROM staff_direct_messages WHERE id=$1 AND sender_id=$2 AND recipient_id=$3 AND body=$4',
        [id,user.id,peerId,body]);
      if (!existing.rowCount) throw new ConflictException('Mesaj kimliği doğrulanamadı.');
      return {id};
    });
  }

  private messageBody(id:unknown,value:unknown) {
    if (typeof id!=='string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
      || typeof value!=='string' || !value.trim() || value.trim().length>2000) {
      throw new BadRequestException('Geçerli bir mesaj yazın. En fazla 2000 karakter kullanılabilir.');
    }
    return value.trim();
  }
}
