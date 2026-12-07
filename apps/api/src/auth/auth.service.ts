import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { createHash, randomBytes } from 'crypto';
import { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';
import { JwtClaims } from './auth.types';
import { Role, Roles } from './roles';
import { MfaService } from './mfa.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationChannel } from '../notifications/dto/create-notification.dto';

// Public placeholder hash to keep unavailable accounts on the same password-verification path.
const unavailableAccountHash = '$argon2id$v=19$m=65536,t=3,p=4$ltto4GerG8zp0pjy5Lnjsw$wZjLXMT3xB4IbWWHG3Z9pksgwP1WxHULND6BxOI6M8E';

interface UserRow { id: string; email: string; password_hash: string; role: Role; is_active: boolean; mfa_secret_ciphertext: string | null; mfa_enabled_at: Date | null; }
interface SessionRow { id: string; user_id: string; family_id: string; email: string; role: Role; expires_at: Date; }

@Injectable()
export class AuthService {
  async profile(id:string){
    return (await this.db.query('SELECT panel_avatar AS avatar,panel_display_name AS name,email,role,is_active,created_at,mfa_enabled_at IS NOT NULL AS mfa_enabled,panel_photo_jpeg AS photo FROM users WHERE id=$1',[id])).rows[0];
  }
  async saveProfile(id:string,avatar:number,name:string,photo?:string|null){
    if (photo !== undefined && photo !== null) {
      if (photo.length>95000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(photo)) throw new BadRequestException('Profil fotoğrafı geçersiz.');
      const jpg=Buffer.from(photo,'base64');
      if (jpg.length<4 || jpg[0]!==255 || jpg[1]!==216 || jpg.at(-2)!==255 || jpg.at(-1)!==217 || jpg.toString('base64')!==photo) {
        throw new BadRequestException('Geçerli bir JPEG profil fotoğrafı yükleyin.');
      }
    }
    await this.db.query(`UPDATE users SET panel_avatar=$2,panel_display_name=NULLIF(trim($3),''),
      panel_photo_jpeg=CASE WHEN $4::boolean THEN $5 ELSE panel_photo_jpeg END WHERE id=$1`,
      [id,avatar,name,photo!==undefined,photo??null]);
    return this.profile(id);
  }
  constructor(private readonly db: DatabaseService, private readonly jwt: JwtService, private readonly mfa: MfaService, @Optional() private readonly notifications?: NotificationsService) {}
  private hashToken(token: string) { return createHash('sha256').update(token).digest('hex'); }
  private async accessToken(user: Pick<UserRow, 'id' | 'email' | 'role'>, sessionId: string) { return this.jwt.signAsync({ sub: user.id, email: user.email, role: user.role, sid: sessionId } satisfies JwtClaims); }
  private expiry() { return new Date(Date.now() + 2 * 60 * 60 * 1000); }
  async login(email: string, password: string, metadata: { ip?: string; userAgent?: string }, mfaCode?: string, audience?: 'MASTER' | 'ADMIN' | 'DEALER') {
    const user = (await this.db.query<UserRow>('SELECT id,email,password_hash,role,is_active,mfa_secret_ciphertext,mfa_enabled_at FROM users WHERE email=$1', [email.toLowerCase()])).rows[0];
    const passwordMatches = await argon2.verify(user?.is_active ? user.password_hash : unavailableAccountHash, password).catch(() => false);
    if (!user || !user.is_active || !passwordMatches) throw new UnauthorizedException('Invalid credentials');
    if (audience) {
      const allowed = audience === 'MASTER' ? [Roles.SUPER_ADMIN] : audience === 'DEALER' ? [Roles.DEALER] : [Roles.ADMIN, Roles.FINANCE, Roles.WAREHOUSE];
      if (!(allowed as Role[]).includes(user.role)) throw new UnauthorizedException('Hesabınıza Uygun Giriş Bölümünü Seçin.');
    }
    this.mfa.verifyLogin(user, mfaCode); return this.createSession(user, metadata);
  }
  async requestPasswordReset(email: string, metadata: { ip?: string; userAgent?: string }) {
    const generic = { message: 'E-posta adresi sistemde kayıtlıysa şifre sıfırlama bağlantısının gönderimi başlatıldı.' };
    const allowed: Role[] = [Roles.SUPER_ADMIN, Roles.ADMIN, Roles.WAREHOUSE, Roles.FINANCE, Roles.DEALER];
    const user = (await this.db.query<Pick<UserRow, 'id' | 'email' | 'role'>>('SELECT id,email,role FROM users WHERE email=$1 AND is_active=true AND role=ANY($2::user_role[])', [email.trim().toLowerCase(), allowed])).rows[0];
    if (!user) return generic;
    const token = randomBytes(32).toString('base64url');
    const created=await this.db.transaction(async client => {
      await this.lockSessionChanges(client,user.id);
      const active=await client.query<{id:string;role:Role}>('SELECT id,role FROM users WHERE id=$1 AND email=$2 AND is_active=true AND role=ANY($3::user_role[]) FOR UPDATE',[user.id,email.trim().toLowerCase(),allowed]);
      if(!active.rows[0])return false;
      await client.query('UPDATE password_reset_tokens SET used_at=now() WHERE user_id=$1 AND used_at IS NULL', [user.id]);
      await client.query('INSERT INTO password_reset_tokens(user_id,token_hash,expires_at,requested_ip,requested_user_agent) VALUES($1,$2,$3,$4,$5)', [user.id, this.hashToken(token), new Date(Date.now() + 900000), metadata.ip ?? null, metadata.userAgent ?? null]);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES(NULL,$1,$2,$3,$4)', ['auth.password_reset.requested', 'user', user.id, JSON.stringify({ role: active.rows[0].role })]);
      return true;
    });
    if(!created)return generic;
    const base = (process.env.ADMIN_APP_URL ?? 'http://localhost:3001').replace(/\/$/, '');
    const url = base + '/sifre-sifirla?token=' + encodeURIComponent(token);
    try { await this.notifications?.send({ channel: NotificationChannel.EMAIL, recipient: user.email, subject: 'TREX Tea Şifre Sıfırlama', body: 'TREX Tea Paneliniz İçin Şifre Sıfırlama Bağlantınız:\n\n' + url + '\n\nBu Bağlantı 15 Dakika Geçerlidir Ve Yalnızca Bir Kez Kullanılabilir.' }, user.id); } catch { /* Notification queue records delivery failures. */ }
    return generic;
  }
  async confirmPasswordReset(token: string, password: string) {
    return this.db.transaction(async client => {
      const owner=(await client.query<{user_id:string}>('SELECT user_id FROM password_reset_tokens WHERE token_hash=$1',[this.hashToken(token)])).rows[0];
      if(!owner)throw new BadRequestException('Bağlantı Geçersiz Veya Süresi Dolmuş. Lütfen Yeniden Şifre Sıfırlama İsteği Oluşturun.');
      await this.lockSessionChanges(client,owner.user_id);
      const reset = await client.query<{ id: string; user_id: string }>('SELECT prt.id,prt.user_id FROM password_reset_tokens prt JOIN users u ON u.id=prt.user_id WHERE prt.token_hash=$1 AND prt.used_at IS NULL AND prt.expires_at>clock_timestamp() AND u.is_active=true FOR UPDATE', [this.hashToken(token)]);
      const record = reset.rows[0]; if (!record) throw new BadRequestException('Bağlantı Geçersiz Veya Süresi Dolmuş. Lütfen Yeniden Şifre Sıfırlama İsteği Oluşturun.');
      const hash = await argon2.hash(password, { type: argon2.argon2id });
      await client.query('UPDATE users SET password_hash=$1,updated_at=now() WHERE id=$2', [hash, record.user_id]);
      await client.query('UPDATE password_reset_tokens SET used_at=now() WHERE user_id=$1 AND used_at IS NULL', [record.user_id]);
      await client.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [record.user_id]);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id) VALUES(NULL,$1,$2,$3)', ['auth.password_reset.completed', 'user', record.user_id]);
      return { message: 'Yeni Şifreniz Oluşturuldu. Yeni Şifrenizle Giriş Yapabilirsiniz.' };
    });
  }
  private async createSession(user: UserRow, metadata: { ip?: string; userAgent?: string }) {
    const refreshToken = randomBytes(48).toString('base64url');
    const expiresAt = this.expiry();
    const session = await this.db.query<{ id: string }>(`WITH account AS (
      SELECT id FROM users WHERE id=$1 AND is_active AND role=$6 AND password_hash=$7
        AND mfa_secret_ciphertext IS NOT DISTINCT FROM $8 AND (mfa_enabled_at IS NOT NULL)=$9 FOR UPDATE
    ) INSERT INTO sessions (user_id,token_hash,expires_at,ip,user_agent)
      SELECT id,$2,$3,$4,$5 FROM account RETURNING id`, [user.id, this.hashToken(refreshToken), expiresAt,
      metadata.ip ?? null, metadata.userAgent ?? null, user.role, user.password_hash, user.mfa_secret_ciphertext, Boolean(user.mfa_enabled_at)]);
    if (!session.rows[0]) throw new UnauthorizedException('Invalid credentials');
    return { accessToken: await this.accessToken(user, session.rows[0].id), refreshToken, expiresAt };
  }
  async rotate(refreshToken: string, metadata: { ip?: string; userAgent?: string }) {
    const hash = this.hashToken(refreshToken);
    return this.db.transaction(async (client: PoolClient) => {
      const owner = (await client.query<{user_id:string}>('SELECT user_id FROM sessions WHERE token_hash=$1',[hash])).rows[0];
      if(!owner)throw new UnauthorizedException('Session is invalid or expired');
      await this.lockSessionChanges(client,owner.user_id);
      const result = await client.query<SessionRow>(`SELECT s.id,s.user_id,s.family_id,
        LEAST(s.expires_at,s.created_at + interval '2 hours') AS expires_at,u.email,u.role
        FROM sessions s JOIN users u ON u.id=s.user_id
        WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now()
        AND s.created_at>now()-interval '2 hours' AND u.is_active FOR UPDATE`, [hash]);
      const session = result.rows[0];
      if (!session) throw new UnauthorizedException('Session is invalid or expired');
      await client.query('UPDATE sessions SET revoked_at=now() WHERE id=$1', [session.id]);
      const newToken = randomBytes(48).toString('base64url');
      const expiresAt = new Date(Math.min(new Date(session.expires_at).getTime(), this.expiry().getTime()));
      const inserted = await client.query<{ id: string }>(
        'INSERT INTO sessions(user_id,token_hash,expires_at,ip,user_agent,family_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
        [session.user_id, this.hashToken(newToken), expiresAt, metadata.ip ?? null, metadata.userAgent ?? null,session.family_id],
      );
      return {
        accessToken: await this.accessToken({ id: session.user_id, email: session.email, role: session.role }, inserted.rows[0].id),
        refreshToken: newToken,
        expiresAt,
      };
    });
  }
  private lockSessionChanges(client:PoolClient,userId:string){
    return client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`trex.auth.sessions:${userId}`]);
  }
  async logout(refreshToken: string, accessToken?: string) {
    let claims: JwtClaims | undefined;
    if(accessToken){try{const verified=await this.jwt.verifyAsync<JwtClaims>(accessToken,{ignoreExpiration:true});if(typeof verified.sub==='string'&&typeof verified.sid==='string')claims=verified;}catch{}}
    if(!refreshToken&&!claims)return;
    const credentials=[refreshToken?this.hashToken(refreshToken):null,claims?.sid??null,claims?.sub??null];
    await this.db.transaction(async client=>{
      const owners=await client.query<{user_id:string}>('SELECT DISTINCT user_id FROM sessions WHERE token_hash=$1 OR (id=$2 AND user_id=$3) ORDER BY user_id',credentials);
      for(const owner of owners.rows)await this.lockSessionChanges(client,owner.user_id);
      await client.query(`UPDATE sessions SET revoked_at=now() WHERE revoked_at IS NULL AND (user_id,family_id) IN (
        SELECT user_id,family_id FROM sessions WHERE token_hash=$1 OR (id=$2 AND user_id=$3)
      )`,credentials);
    });
  }
  async listSessions(user: JwtClaims) { const result=await this.db.query<{id:string;created_at:string;expires_at:string;ip:string|null;user_agent:string|null}>(`SELECT id,created_at,LEAST(expires_at,created_at + interval '2 hours') AS expires_at,ip::text,user_agent FROM sessions WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>now() AND created_at>now()-interval '2 hours' ORDER BY created_at DESC`,[user.sub]); return result.rows.map(session=>({...session,current:session.id===user.sid})); }
  async revokeSession(user: JwtClaims, sessionId: string) {
    if(sessionId===user.sid)throw new ConflictException('Bu Cihazdaki Oturumu Çıkış Düğmesinden Kapatın');
    return this.db.transaction(async client=>{
      await this.lockSessionChanges(client,user.sub);
      const target=(await client.query<{family_id:string;current:boolean}>(`SELECT family_id,family_id=(SELECT family_id FROM sessions WHERE id=$3 AND user_id=$2) AS current
        FROM sessions WHERE id=$1 AND user_id=$2`,[sessionId,user.sub,user.sid])).rows[0];
      if(!target)throw new NotFoundException('Açık Oturum Bulunamadı');
      if(target.current)throw new ConflictException('Bu Cihazdaki Oturumu Çıkış Düğmesinden Kapatın');
      const revoked=await client.query<{id:string}>('UPDATE sessions SET revoked_at=now() WHERE family_id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>now() RETURNING id',[target.family_id,user.sub]);
      if(!revoked.rowCount)throw new NotFoundException('Açık Oturum Bulunamadı');
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,$2,$3,$4)',[user.sub,'session.revoked','session',sessionId]);
      return {id:sessionId,revoked:true};
    });
  }
  async revokeOtherSessions(user: JwtClaims) {
    return this.db.transaction(async client=>{
      await this.lockSessionChanges(client,user.sub);
      const current=(await client.query<{family_id:string}>('SELECT family_id FROM sessions WHERE id=$1 AND user_id=$2',[user.sid,user.sub])).rows[0];
      if(!current)throw new UnauthorizedException('Session is invalid or expired');
      const revoked=await client.query<{id:string}>('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND family_id<>$2 AND revoked_at IS NULL AND expires_at>now() RETURNING id',[user.sub,current.family_id]);
      await client.query('INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,$3,$4,$5)',[user.sub,'session.others_revoked','session',user.sid,JSON.stringify({revokedCount:revoked.rowCount??0})]);
      return {revokedCount:revoked.rowCount??0};
    });
  }
}
