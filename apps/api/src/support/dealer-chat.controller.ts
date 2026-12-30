import {createHash} from 'node:crypto';
import {ForbiddenException,BadRequestException,Body,ConflictException,Controller,Get,Header,NotFoundException,Param,ParseUUIDPipe,Post,Query,Req,Res,StreamableFile,UploadedFile,UseGuards,UseInterceptors} from '@nestjs/common';
import {FileInterceptor} from '@nestjs/platform-express';
import {ArrayMaxSize,ArrayNotEmpty,ArrayUnique,IsArray,IsString,IsUUID,MaxLength} from 'class-validator';
import type {Response} from 'express';
import type {PoolClient} from 'pg';
import {DatabaseService} from '../database/database.service';
import {JwtAuthGuard} from '../auth/jwt-auth.guard';
import {RolesGuard} from '../auth/roles.guard';
import {RequireRoles} from '../auth/roles.decorator';
import {Roles} from '../auth/roles';
import type {RequestUser} from '../auth/auth.types';
import {ownDealer,requireActiveBranch} from '../dealers/dealer-network';
import {proofLimit,validateProof,type Evidence} from '../dealers/transfer-proof.service';

type ReqUser={user:RequestUser};
type Person={id:string;dealer:string|null;name:string;avatar:number;above:boolean;below:boolean};
type Room={key:string;name:string;write:boolean;members?:string[]};
// Conditional polling only after authorization, including read receipt updates.
function snapshot<T>(value:T,known?:string){
  const version=createHash('sha256').update(JSON.stringify(value)).digest('hex');
  return known===version?{version}:{version,value};
}
class GroupInput {
 @IsUUID() id!:string;
 @IsString() @MaxLength(60) name!:string;
 @IsArray() @ArrayNotEmpty() @ArrayUnique() @ArrayMaxSize(50) @IsUUID('4',{each:true}) members!:string[];
}
class MessageInput {
 @IsUUID() id!:string;
 @IsString() @MaxLength(2000) text!:string;
}
class SeenInput {
 @IsArray() @ArrayNotEmpty() @ArrayMaxSize(50) @IsUUID('4',{each:true}) ids!:string[];
}

@Controller('dealer-portal/chat')
@UseGuards(JwtAuthGuard,RolesGuard)
@RequireRoles(Roles.DEALER,Roles.ADMIN,Roles.SUPER_ADMIN)
export class DealerChatController {
 constructor(private readonly db:DatabaseService){}
 private async access(c:PoolClient,user:RequestUser){
   const staff=user.role==='ADMIN'||user.role==='SUPER_ADMIN';
   const rooms=new Map<string,Room>();
   const add=(room:Room)=>rooms.set(room.key,room);
   function room(key:string){
     const r=rooms.get(key);
     if(!r)throw new NotFoundException('Sohbet erişilebilir değil.');
     return r;
   }
   if(staff){
     const allowed=await c.query(`SELECT 1 FROM users u LEFT JOIN staff_access_profiles p ON p.user_id=u.id
       WHERE u.id=$1 AND u.role=$2 AND u.is_active AND u.archived_at IS NULL AND
       (u.role='SUPER_ADMIN' OR p.user_id IS NULL OR p.grants @> ARRAY['DEALERS.VIEW','DEALERS.EDIT']::text[])`,[user.id,user.role]);
     if(!allowed.rows.length)throw new ForbiddenException();
     const {rows}=await c.query(`WITH RECURSIVE valid AS (
       SELECT id FROM dealers WHERE parent_dealer_id IS NULL AND status='ACTIVE' AND archived_at IS NULL
       UNION SELECT d.id FROM dealers d JOIN valid v ON v.id=d.parent_dealer_id WHERE d.status='ACTIVE' AND d.archived_at IS NULL)
       SELECT u.id,COALESCE(NULLIF(u.panel_display_name,''),d.company_name,d.code) AS name,d.code
       FROM valid v JOIN dealers d ON d.id=v.id JOIN dealer_user_accounts a ON a.dealer_id=d.id
       JOIN users u ON u.id=a.user_id WHERE u.role='DEALER' AND u.is_active AND u.archived_at IS NULL ORDER BY name,u.id`);
     add({key:'company',name:'Tüm aktif bayilere duyuru',write:true,members:[user.id,...rows.map(r=>r.id)]});
     for(const p of rows)add({key:'staff-'+user.id+'-'+p.id,name:p.name+' · '+p.code,write:true,members:[user.id,p.id]});
     return {room,rooms,people:[{id:user.id,dealer:null,name:'Şirket',avatar:0,above:false,below:false}] as Person[]};
   }
   const {id}=await ownDealer(c,user);
   await requireActiveBranch(c,id);
   // No lateral branches in the address book. Every room is checked again on each request.
   const {rows:people}=await c.query<Person>(`WITH RECURSIVE
    up AS (SELECT id,parent_dealer_id FROM dealers WHERE id=$1
      UNION SELECT d.id,d.parent_dealer_id FROM dealers d JOIN up ON d.id=up.parent_dealer_id),
    down AS (SELECT id FROM dealers WHERE id=$1
      UNION SELECT d.id FROM dealers d JOIN down ON d.parent_dealer_id=down.id WHERE d.archived_at IS NULL AND d.status='ACTIVE')
    SELECT u.id,d.id dealer,COALESCE(NULLIF(u.panel_display_name,''),d.company_name,d.code) AS name,
      u.panel_avatar avatar,d.id IN (SELECT id FROM up) AS above,d.id IN (SELECT id FROM down) AS below
    FROM dealers d JOIN dealer_user_accounts du ON du.dealer_id=d.id JOIN users u ON u.id=du.user_id
    WHERE u.role='DEALER' AND u.is_active AND u.archived_at IS NULL AND (d.id IN (SELECT id FROM up) OR d.id IN (SELECT id FROM down))
    ORDER BY name,u.id`,[id]);
   add({key:'company',name:'Şirket duyuruları',write:false});
   const contacts=await c.query(`SELECT u.id,COALESCE(NULLIF(u.panel_display_name,''),CASE WHEN u.role='SUPER_ADMIN' THEN 'Müdür' ELSE 'Yönetici' END) AS name
     FROM users u LEFT JOIN staff_access_profiles p ON p.user_id=u.id
     WHERE u.role IN ('ADMIN','SUPER_ADMIN') AND u.is_active AND u.archived_at IS NULL
     AND (u.role='SUPER_ADMIN' OR p.user_id IS NULL OR p.grants @> ARRAY['DEALERS.VIEW','DEALERS.EDIT']::text[])
     AND EXISTS(SELECT 1 FROM dealer_chat_receipts r WHERE r.recipient=$1 AND r.room='staff-'||u.id::text||'-'||$1::uuid::text)`,[user.id]);
   for(const p of contacts.rows)add({key:'staff-'+p.id+'-'+user.id,name:'Şirket · '+p.name,write:true,members:[user.id,p.id]});
   for(const p of people){
     if(p.above&&!rooms.has('team-'+p.dealer)){
       const title=p.dealer===id?'Ekibim':p.name;
       add({key:'team-'+p.dealer,name:title+' · Sohbet',write:true});
       add({key:'news-'+p.dealer,name:title+' · Duyurular',write:p.dealer===id});
     }
     if(p.id!==user.id)add({key:'dm-'+[user.id,p.id].sort().join('-'),name:p.name,write:true,members:[user.id,p.id]});
   }
   const ancestors=people.filter(p=>p.above).map(p=>p.id);
   const groups=await c.query(`SELECT id,name,members FROM dealer_chat_groups WHERE owner_id=ANY($1::uuid[]) AND $2=ANY(members)`,[ancestors,user.id]);
   for(const g of groups.rows)add({key:'group-'+g.id,name:g.name,write:true,members:g.members});
   return {people,rooms,room};
 }
 @Get()
 @Header('Cache-Control','private, no-store')
 inbox(@Req() {user}:ReqUser,@Query('known') known?:string){
   return this.db.transaction(async c=>{
     const {rooms,people}=await this.access(c,user);
     const counts=await c.query(`SELECT room,count(*)::int n FROM dealer_chat_receipts WHERE recipient=$1 AND seen_at IS NULL GROUP BY room`,[user.id]);
     const unread=new Map(counts.rows.map(x=>[x.room,x.n]));
     return snapshot({me:user.id,people:people.filter(p=>p.below&&p.id!==user.id).map(({id,name})=>({id,name})),
       rooms:[...rooms.values()].map(({key,name,write})=>({key,name,write,unread:unread.get(key)??0}))},known);
   });
 }
 @Post('groups')
 group(@Req() {user}:ReqUser,@Body() dto:GroupInput){
   return this.db.transaction(async c=>{
     const {people}=await this.access(c,user);
     if(user.role!=='DEALER')throw new ForbiddenException();
     if(!dto.name.trim()||!dto.members.every(id=>id!==user.id&&people.some(p=>p.id===id&&p.below)))throw new BadRequestException('Kendi ekibinizden üye ve grup adı seçin.');
     const ids=[user.id,...dto.members].sort();
     const result=await c.query(`INSERT INTO dealer_chat_groups(id,owner_id,name,members) VALUES($1,$2,$3,$4)
       ON CONFLICT(id) DO UPDATE SET name=excluded.name WHERE dealer_chat_groups.owner_id=$2 AND dealer_chat_groups.members=$4 AND dealer_chat_groups.name=$3 RETURNING id`,[dto.id,user.id,dto.name.trim(),ids]);
     if(!result.rows.length)throw new ConflictException();
     return {key:'group-'+dto.id};
   });
 }
 @Get(':room')
 @Header('Cache-Control','private, no-store')
 history(@Req() {user}:ReqUser,@Param('room') key:string,@Query('before') before?:string,@Query('known') known?:string){
   return this.db.transaction(async c=>{
     (await this.access(c,user)).room(key);
     if(before&&!/^[0-9]{1,18}$/.test(before))throw new BadRequestException();
     const {rows}=await c.query(`SELECT m.id,m.seq::text AS cursor,m.sender,m.sender_role,m.body,m.mime,m.created_at,
       COALESCE(NULLIF(u.panel_display_name,''),d.company_name,d.code,'Şirket') AS name,u.panel_avatar avatar, u.panel_photo_jpeg IS NOT NULL AS photo,
       (SELECT count(*)::int FROM dealer_chat_receipts x WHERE x.message=m.id AND x.recipient<>m.sender) AS sent,
       (SELECT count(*)::int FROM dealer_chat_receipts x WHERE x.message=m.id AND x.recipient<>m.sender AND x.seen_at IS NOT NULL) AS seen,
       r.seen_at IS NULL AS unread
       FROM dealer_chat_receipts r JOIN dealer_chat_messages m ON m.id=r.message
       JOIN users u ON u.id=m.sender LEFT JOIN dealers d ON d.id=m.dealer
       WHERE r.recipient=$1 AND r.room=$2 AND ($3::bigint IS NULL OR m.seq<$3)
       ORDER BY m.seq DESC LIMIT 50`,[user.id,key,before||null]);
     return snapshot(rows.reverse(),known);
   });
 }
 @Post(':room/seen')
 seen(@Req() {user}:ReqUser,@Param('room') key:string,@Body() dto:SeenInput){
   return this.db.transaction(async c=>{
     (await this.access(c,user)).room(key);
     await c.query('UPDATE dealer_chat_receipts SET seen_at=now() WHERE recipient=$1 AND room=$2 AND message=ANY($3::uuid[]) AND seen_at IS NULL',[user.id,key,dto.ids]);
     return {ok:true};
   });
 }
 @Post(':room/send')
 @UseInterceptors(FileInterceptor('file',{limits:{fileSize:proofLimit,files:1,fields:2,parts:4}}))
 send(@Req() {user}:ReqUser,@Param('room') key:string,@Body() dto:MessageInput,@UploadedFile() file?:Evidence){
   const text=dto.text.trim();
   if(!text&&!file)throw new BadRequestException('Mesaj veya dosya ekleyin.');
   if(file)validateProof(file);
   return this.db.transaction(async c=>{
     await c.query('SELECT pg_advisory_xact_lock_shared(7873,107)');
     const {room,people}=await this.access(c,user);
     const target=room(key);
     const self=people.find(p=>p.id===user.id);
     if(!self||!target.write)throw new BadRequestException('Bu odada mesaj gönderemezsiniz.');
     let ids=target.members;
     if(/^(team|news|group)-/.test(key)){
       const owner=ids?(await c.query('SELECT dealer_id FROM dealer_user_accounts WHERE user_id=(SELECT owner_id FROM dealer_chat_groups WHERE id=$1)',[key.slice(6)])).rows[0]?.dealer_id:key.slice(5);
       const result=await c.query(`WITH RECURSIVE team AS (
         SELECT id FROM dealers WHERE id=$1 AND status='ACTIVE' AND archived_at IS NULL
         UNION SELECT d.id FROM dealers d JOIN team t ON d.parent_dealer_id=t.id WHERE d.status='ACTIVE' AND d.archived_at IS NULL
       ) SELECT u.id FROM team t JOIN dealer_user_accounts a ON a.dealer_id=t.id JOIN users u ON u.id=a.user_id
         WHERE u.is_active AND u.archived_at IS NULL AND u.role='DEALER' AND ($2::uuid[] IS NULL OR u.id=ANY($2))`,[owner,ids??null]);
       ids=result.rows.map(r=>r.id as string);
     }
     if(!ids?.includes(user.id)||ids.length<2)throw new BadRequestException('Mesaj alabilecek aktif ekip üyesi yok.');
     const args=[dto.id,key,user.id,self.dealer,text,file?.mimetype??null,file?.buffer??null,user.role];
     const insert=await c.query(`INSERT INTO dealer_chat_messages(id,room,sender,dealer,body,mime,content,sender_role)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO NOTHING RETURNING id`,args);
     if(!insert.rows.length){
       const prior=await c.query(`SELECT id FROM dealer_chat_messages WHERE id=$1 AND room=$2 AND sender=$3 AND dealer IS NOT DISTINCT FROM $4 AND body=$5 AND sender_role=$8
          AND mime IS NOT DISTINCT FROM $6 AND content IS NOT DISTINCT FROM $7`,args);
       if(!prior.rows.length)throw new ConflictException('Mesaj değişti. Yeniden kontrol edin.');
     }else await c.query(`INSERT INTO dealer_chat_receipts(message,room,recipient,seen_at)
       SELECT $1,$2,id,CASE WHEN id=$3 THEN now() END FROM unnest($4::uuid[]) AS members(id)`,[dto.id,key,user.id,ids]);
     return {id:dto.id};
   });
 }
 @Get(':room/:id/:kind')
 async file(@Req() {user}:ReqUser,@Param('room') key:string,@Param('id',ParseUUIDPipe) id:string,@Param('kind') kind:string,@Res({passthrough:true}) res:Response){
   const row=await this.db.transaction(async c=>{
     (await this.access(c,user)).room(key);
     if(kind!=='file'&&kind!=='photo')throw new NotFoundException();
     return (await c.query(kind==='file'?
       'SELECT m.mime,m.content FROM dealer_chat_messages m JOIN dealer_chat_receipts r ON m.id=r.message WHERE r.recipient=$1 AND r.room=$2 AND m.id=$3':
       `SELECT 'image/jpeg' mime,decode(u.panel_photo_jpeg,'base64') content FROM users u JOIN dealer_chat_messages m ON m.sender=u.id JOIN dealer_chat_receipts r ON r.message=m.id WHERE r.recipient=$1 AND r.room=$2 AND m.id=$3`,
       [user.id,key,id])).rows[0];
   });
   if(!row?.content)throw new NotFoundException();
   res.setHeader('Cache-Control','private, no-store');
   res.setHeader('X-Content-Type-Options','nosniff');
   res.setHeader('Content-Security-Policy',"default-src 'none'; sandbox");
   const ext=row.mime==='application/pdf'?'pdf':row.mime==='image/png'?'png':'jpg';
   return new StreamableFile(row.content as Buffer,{type:row.mime,disposition:'attachment; filename="trex-'+id+'.'+ext+'"'});
 }
}
