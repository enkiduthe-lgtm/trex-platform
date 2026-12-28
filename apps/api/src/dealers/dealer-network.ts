import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { RequestUser } from '../auth/auth.types';

// Serialize just the rare tree/offer changes. Orders never take this lock.
export async function lockNetwork(client:PoolClient) {
  await client.query('SELECT pg_advisory_xact_lock(7873,107)');
}

export function directorOnly(actor:RequestUser) {
  if (actor.role!=='SUPER_ADMIN') throw new ForbiddenException('Bu işlemi yalnız müdür yapabilir.');
}

export async function ownDealer(client:PoolClient, actor:RequestUser, agreement=false) {
  if (actor.role!=='DEALER') throw new ForbiddenException('Bayi hesabı gerekli.');
  const {rows}=await client.query<{id:string; accepted:boolean}>(`SELECT d.id, EXISTS (
    SELECT 1 FROM legal_acceptances a WHERE a.user_id=u.id AND a.document_id=(
      SELECT id FROM legal_documents WHERE code='bayilik-sozlesmesi' AND is_active
      AND published_at IS NOT NULL ORDER BY published_at DESC,id DESC LIMIT 1)
    ) AS accepted
    FROM dealer_user_accounts du JOIN users u ON u.id=du.user_id
    JOIN dealers d ON du.dealer_id=d.id
    WHERE u.id=$1 AND u.role='DEALER' AND u.is_active AND d.status='ACTIVE' AND d.archived_at IS NULL`,[actor.id]);
  if(rows.length!==1) throw new ForbiddenException('Aktif bayi hesabı bulunamadı.');
  if(agreement && !rows[0].accepted) throw new ForbiddenException('Önce güncel bayilik sözleşmesini onaylayın.');
  return rows[0];
}

export async function requireActiveBranch(client:PoolClient,id:string){
  const {rows:[path]}=await client.query(`WITH RECURSIVE chain AS (
    SELECT id,parent_dealer_id,status,archived_at FROM dealers WHERE id=$1
    UNION SELECT d.id,d.parent_dealer_id,d.status,d.archived_at FROM chain c JOIN dealers d ON d.id=c.parent_dealer_id
  ) SELECT bool_and(status='ACTIVE' AND archived_at IS NULL) AND bool_or(parent_dealer_id IS NULL) AS valid FROM chain`,[id]);
  if(!path.valid)throw new ConflictException('Bağlı bayi zinciri aktif olmalıdır.');
}

export const invitationDigest=(token:string)=>createHash('sha256').update(token.toLowerCase()).digest('hex');

export async function consumeInvitation(client:PoolClient, token:string, applicationId:string) {
  // The application and user are rolled back too if this link has already been used.
  await lockNetwork(client);
  const {rows}=await client.query<{id:string; parent_id:string}>(`UPDATE dealer_team_invitations i
    SET used_at=clock_timestamp(), application_id=$2 FROM dealers d
    WHERE token_hash=$1 AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>clock_timestamp()
      AND d.id=i.parent_id AND d.status='ACTIVE' AND d.archived_at IS NULL
    RETURNING i.id,i.parent_id`,[invitationDigest(token),applicationId]);
  if(!rows[0]) throw new ConflictException('Davet geçersiz, süresi dolmuş veya kullanılmış. Üst bayinizden yeni bir bağlantı isteyin.');
  await requireActiveBranch(client,rows[0].parent_id);
  await client.query('UPDATE dealers SET parent_dealer_id=$1 WHERE id=$2',[rows[0].parent_id,applicationId]);
  await client.query(`INSERT INTO audit_logs(action,entity_type,entity_id,metadata)
    VALUES('dealer.invitation.redeemed','dealer',$1,$2)`,[applicationId,{invitationId:rows[0].id,parentId:rows[0].parent_id}]);
}

export async function changeParent(client:PoolClient, actor:RequestUser, dealerId:string, parentId:string|null) {
  directorOnly(actor);
  await lockNetwork(client);
  const {rows:[dealer]}=await client.query<{parent_dealer_id:string|null}>(`SELECT parent_dealer_id
    FROM dealers WHERE id=$1 AND archived_at IS NULL AND status<>'ARCHIVED' FOR UPDATE`,[dealerId]);
  if(!dealer) throw new NotFoundException('Bayi bulunamadı.');
  if(dealer.parent_dealer_id===parentId) return {id:dealerId};
  if(parentId) {
    const {rows:[path]}=await client.query<{valid:boolean; loop:boolean}>(`WITH RECURSIVE ancestors AS (
      SELECT id,parent_dealer_id,status,archived_at FROM dealers WHERE id=$1
      UNION SELECT d.id,d.parent_dealer_id,d.status,d.archived_at FROM dealers d JOIN ancestors a ON d.id=a.parent_dealer_id
    ) SELECT bool_and(status='ACTIVE' AND archived_at IS NULL) AND bool_or(parent_dealer_id IS NULL) AS valid,
        bool_or(id=$2) AS loop FROM ancestors`,[parentId,dealerId]);
    if(path.loop) throw new ConflictException('Bir bayi kendisine veya kendi ekibine bağlanamaz.');
    if(!path.valid) throw new ConflictException('Üst bayi ve bağlı olduğu ağ aktif olmalıdır.');
  }
  const agreements=await client.query(`SELECT 1 FROM dealer_share_terms WHERE
    (dealer_id=$1 OR parent_id=$1) AND state IN ('OFFERED','ACCEPTED') AND unit_cents>0 LIMIT 1`,[dealerId]);
  if(agreements.rowCount) throw new ConflictException('Taşımadan önce bekleyen teklifleri kapatın ve mevcut payları karşılıklı onayla sıfırlayın.');
  await client.query(`UPDATE dealer_share_terms SET state='WITHDRAWN',decided_at=now(),decided_by=$2
    WHERE dealer_id=$1 AND state='OFFERED'`,[dealerId,actor.id]);
  await client.query(`UPDATE dealer_share_terms SET state='ENDED',ended_at=now()
    WHERE dealer_id=$1 AND state='ACCEPTED'`,[dealerId]);
  await client.query(`UPDATE dealer_team_invitations SET revoked_at=now()
    WHERE parent_id=$1 AND revoked_at IS NULL AND used_at IS NULL`,[dealerId]);
  await client.query('UPDATE dealers SET parent_dealer_id=$1,updated_at=now() WHERE id=$2',[parentId,dealerId]);
  await client.query(`INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata)
    VALUES($1,'dealer.parent_changed','dealer',$2,$3)`,[actor.id,dealerId,{from:dealer.parent_dealer_id,to:parentId}]);
  return {id:dealerId};
}
