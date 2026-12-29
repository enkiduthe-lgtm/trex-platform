import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { monthlyStatement } from './team-statement';
import { orderShares } from './order-shares';
import {approveNetworkAward} from './network-award';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { RequestUser } from '../auth/auth.types';
import { DatabaseService } from '../database/database.service';
import { directorOnly, invitationDigest, lockNetwork, ownDealer, requireActiveBranch } from './dealer-network';
import { estimateShares, SaleUse, unitCents } from './share-calculator';

type TermInput={dealerId:string; productId:string; amount:string; previousId?:string};
type Decision='ACCEPTED'|'DECLINED'|'WITHDRAWN';
type TermRow={id:string; parent_id:string|null; dealer_id:string; product_id:string; unit_cents:string; state:string};

async function actorScope(client:PoolClient,user:RequestUser,admin:boolean,agreement=true) {
  if(admin) { directorOnly(user);return null; }
  return (await ownDealer(client,user,agreement)).id;
}

async function audit(client:PoolClient,user:RequestUser,action:string,id:string,metadata:Record<string,unknown>={}) {
  await client.query(`INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata)
    VALUES($1,$2,'dealer',$3,$4)`,[user.id,'dealer.network.'+action,id,metadata]);
}

export const ancestrySql=`WITH RECURSIVE family AS (
  SELECT id,parent_dealer_id,company_name,code,status,archived_at,ARRAY[id] AS path FROM dealers WHERE id=$1
  UNION ALL
  SELECT p.id,p.parent_dealer_id,p.company_name,p.code,p.status,p.archived_at,child.path||p.id
    FROM family child JOIN dealers p ON p.id=child.parent_dealer_id WHERE NOT p.id=ANY(child.path)
)`;

@Injectable()
export class DealerNetworkService {
  constructor(private readonly db:DatabaseService) {}
  async awardQueue(user:RequestUser){
    if(user.role!=='SUPER_ADMIN')throw new ForbiddenException('Bu işlemi yalnız müdür yapabilir.');
    const {rows}=await this.db.query(`SELECT o.order_number FROM dealer_share_snapshots s JOIN orders o ON o.id=s.order_id
      WHERE s.network_award AND o.status='DELIVERED' AND o.archived_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM dealer_network_awards a WHERE a.order_id=o.id)
      ORDER BY s.recorded_at,o.id LIMIT 100`);
    return {enabled:process.env.TREX_NETWORK_AWARDS==='enabled',numbers:rows.map(r=>r.order_number)};
  }
  award(user:RequestUser,body:Parameters<typeof approveNetworkAward>[2]){
    return approveNetworkAward(this.db,user,body);
  }

  statement(user:RequestUser,month:string){return monthlyStatement(this.db,user,month);}

  async overview(user:RequestUser,admin=false) {
    return this.db.transaction(async client=>{
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const manager=admin&&user.role==='ADMIN';
      let viewShares=true;
      if(manager){
        const {rows:[profile]}=await client.query<{grants:string[]}>('SELECT grants FROM staff_access_profiles WHERE user_id=$1',[user.id]);
        if(profile&&!profile.grants.includes('DEALERS.VIEW'))throw new ForbiddenException('Bayi görüntüleme yetkisi gerekli.');
        viewShares=!profile||profile.grants.includes('COMMISSIONS.VIEW');
      }else if(admin)directorOnly(user);
      const owner=admin?null:await ownDealer(client,user);
      const scope=owner?.id??null;
      const members=await client.query(`WITH RECURSIVE network AS (
        SELECT d.id,d.parent_dealer_id,d.code,d.company_name,d.status,0 AS depth,ARRAY[d.id] AS path
          FROM dealers d WHERE d.archived_at IS NULL AND d.status<>'ARCHIVED'
          AND (CASE WHEN $1::uuid IS NULL THEN d.parent_dealer_id IS NULL OR NOT EXISTS(
            SELECT 1 FROM dealers p WHERE p.id=d.parent_dealer_id AND p.archived_at IS NULL AND p.status<>'ARCHIVED')
            ELSE d.id=$1 END)
        UNION ALL
        SELECT d.id,d.parent_dealer_id,d.code,d.company_name,d.status,n.depth+1,n.path||d.id
          FROM dealers d JOIN network n ON n.id=d.parent_dealer_id
          WHERE d.archived_at IS NULL AND d.status<>'ARCHIVED' AND NOT d.id=ANY(n.path)
          AND ($1::uuid IS NULL OR (d.status<>'REJECTED' AND (n.depth=0 OR d.status IN ('ACTIVE','SUSPENDED'))))
      ) SELECT n.id, CASE WHEN n.id=$1 THEN NULL ELSE n.parent_dealer_id END AS parent_id,
        n.company_name,n.code,n.status,n.depth, n.parent_dealer_id IS NULL AS root,
        (n.parent_dealer_id IS NOT DISTINCT FROM $1::uuid AND n.id IS DISTINCT FROM $1::uuid) AS direct
        FROM network n ORDER BY n.path`,[scope]);
      const invites=scope?(await client.query(`SELECT id,expires_at,created_at FROM dealer_team_invitations
        WHERE parent_id=$1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at>now() ORDER BY created_at DESC`,[scope])).rows:[];
      const terms=await client.query(`SELECT t.id,t.dealer_id,t.product_id,p.name AS product_name,t.unit_cents::text,
        t.state,t.created_at,t.decided_at,t.ended_at,t.dealer_id=$1 AS incoming,
        CASE WHEN t.dealer_id=$1 THEN COALESCE(parent.company_name,'TREX Tea') ELSE child.company_name END AS partner,
        t.parent_id IS NOT DISTINCT FROM $1::uuid AS outgoing
        FROM dealer_share_terms t JOIN products p ON p.id=t.product_id JOIN dealers child ON child.id=t.dealer_id
        LEFT JOIN dealers parent ON parent.id=t.parent_id
        WHERE ($1::uuid IS NULL OR t.dealer_id=$1 OR t.parent_id=$1)
        AND t.state IN ('ACCEPTED','OFFERED') ORDER BY t.created_at DESC,t.id`,[scope]);
      const history=await client.query(`SELECT p.name AS product_name,t.unit_cents::text,t.state,t.created_at,t.decided_at,t.ended_at,
        CASE WHEN $1::uuid IS NOT NULL AND t.parent_id IS NOT NULL AND child.parent_dealer_id IS DISTINCT FROM t.parent_id
               THEN CASE WHEN t.dealer_id=$1 THEN 'Önceki üst bayi' ELSE 'Önceki alt bayi' END
             WHEN t.dealer_id=$1 THEN COALESCE(parent.company_name,'TREX Tea') ELSE child.company_name END AS partner,
        t.dealer_id=$1 AS incoming FROM dealer_share_terms t JOIN products p ON p.id=t.product_id
        JOIN dealers child ON child.id=t.dealer_id LEFT JOIN dealers parent ON parent.id=t.parent_id
        WHERE ($1::uuid IS NULL OR t.dealer_id=$1 OR t.parent_id=$1)
        AND t.state NOT IN ('ACCEPTED','OFFERED') ORDER BY COALESCE(t.ended_at,t.decided_at) DESC,t.id LIMIT 25`,[scope]);
      const products=await client.query(`SELECT p.id,p.name,p.sku FROM products p WHERE p.status='ACTIVE'
        AND ($1::uuid IS NULL OR EXISTS (SELECT 1 FROM dealer_share_terms t
          WHERE t.dealer_id=$1 AND t.product_id=p.id AND t.state='ACCEPTED'))
        ORDER BY p.name,p.sku`,[scope]);
      return {pilot:true,ownerId:scope,canAct:!manager&&(owner?.accepted??true),members:members.rows,invites,terms:viewShares?terms.rows:[],products:manager?[]:products.rows,history:viewShares?history.rows:[]};
    });
  }

  async invite(user:RequestUser) {
    return this.db.transaction(async client=>{
      await lockNetwork(client);
      const {id}=await ownDealer(client,user,true);
      await requireActiveBranch(client,id);
      const token=randomUUID();
      const {rows}=await client.query(`INSERT INTO dealer_team_invitations(parent_id,token_hash,created_by)
        SELECT $1,$2,$3 WHERE (SELECT count(*) FROM dealer_team_invitations WHERE parent_id=$1
          AND used_at IS NULL AND revoked_at IS NULL AND expires_at>now())<20 RETURNING id,expires_at`,[id,invitationDigest(token),user.id]);
      if(!rows[0]) throw new ConflictException('20 açık davetiniz var. Kullanılmayacak bir bağlantıyı iptal edin.');
      await audit(client,user,'invited',id,{invitationId:rows[0].id});
      return {...rows[0],token};
    });
  }

  async revoke(user:RequestUser,invitation:string) {
    return this.db.transaction(async client=>{
      await lockNetwork(client);
      const {id}=await ownDealer(client,user);
      const revoked=await client.query(`UPDATE dealer_team_invitations SET revoked_at=now()
        WHERE parent_id=$1 AND id=$2 AND used_at IS NULL AND revoked_at IS NULL RETURNING id`,[id,invitation]);
      if(!revoked.rowCount) throw new NotFoundException('Açık davet bulunamadı.');
      await audit(client,user,'invitation_revoked',id,{invitationId:invitation});
      return {id:invitation};
    });
  }

  private async checkTerms(client:PoolClient,parent:string|null,dealer:string,product:string,amount:number) {
    const {rows:[chain]}=await client.query(ancestrySql+`
      SELECT bool_and(status='ACTIVE' AND archived_at IS NULL) AND bool_or(parent_dealer_id IS NULL) AS valid,
        bool_or(id=$1 AND parent_dealer_id IS NOT DISTINCT FROM $2::uuid) AS direct,
        EXISTS(SELECT 1 FROM products WHERE id=$3 AND status='ACTIVE') AS available
        FROM family`,[dealer,parent,product]);
    if(!chain.direct) throw new ForbiddenException('Yalnız doğrudan bağlı bayiniz için teklif oluşturabilirsiniz.');
    if(!chain.valid || !chain.available) throw new ConflictException('Bayi zinciri ve ürün aktif olmalı.');
    if(parent) {
      const {rows:[own]}=await client.query(`SELECT min(unit_cents)::text AS cap,bool_or(state='ACCEPTED') AS agreed
        FROM dealer_share_terms WHERE dealer_id=$1 AND product_id=$2 AND state IN ('ACCEPTED','OFFERED')`,[parent,product]);
      if(!own.agreed || amount>Number(own.cap))
        throw new ConflictException('Kabul edilmiş ürün payınız veya bekleyen daha düşük teklifiniz bu tutarı karşılamıyor.');
    }
    const {rows:[children]}=await client.query(`SELECT max(unit_cents)::text AS floor FROM dealer_share_terms
      WHERE parent_id=$1 AND product_id=$2 AND state IN ('ACCEPTED','OFFERED')`,[dealer,product]);
    if(Number(children.floor)>amount)
      throw new ConflictException('Bu tutar alt ekibe verilmiş veya teklif edilmiş bir payın altında. Önce ilgili teklifleri düzenleyin.');
  }

  async propose(user:RequestUser,admin:boolean,entries:TermInput[]) {
    const keys=entries.map(row=>[row.dealerId,row.productId].join('/').toLowerCase());
    if(!keys.length||keys.length>50||new Set(keys).size!==keys.length)
      throw new BadRequestException('Her bayi ve ürün çifti için tek tutar girin. Bir seferde en fazla 50 teklif gönderilebilir.');
    return this.db.transaction(async client=>{
      await lockNetwork(client);
      const parent=await actorScope(client,user,admin);
      const ids:string[]=[];
      for(const entry of entries) {
        const {dealerId,productId}=entry;
        const amount=unitCents(entry.amount);
        await this.checkTerms(client,parent,dealerId,productId,amount);
        const {rows}=await client.query<TermRow>(`SELECT id,state,unit_cents::text FROM dealer_share_terms WHERE dealer_id=$1
          AND product_id=$2 AND state IN ('ACCEPTED','OFFERED')`,[dealerId,productId]);
        const current=rows.find(r=>r.state==='ACCEPTED');
        const pending=rows.find(r=>r.state==='OFFERED');
        if(current?.id!==(entry.previousId??undefined)) throw new ConflictException('Ürün payı değişmiş. Listeyi yenileyin.');
        if(pending) {
          if(Number(pending.unit_cents)===amount) { ids.push(pending.id);continue; }
          throw new ConflictException('Bu üründe bir teklif bekliyor. Yeni teklif için önce bekleyen teklifi geri çekin.');
        }
        if(Number(current?.unit_cents??0)===amount) throw new ConflictException('Teklif mevcut pay ile aynı.');
        const {rows:[term]}=await client.query(`INSERT INTO dealer_share_terms(parent_id,dealer_id,product_id,unit_cents,proposed_by)
          VALUES($1,$2,$3,$4,$5) RETURNING id`,[parent,dealerId,productId,amount,user.id]);
        ids.push(term.id);
        await audit(client,user,'offered',dealerId,{termId:term.id,productId,amount,previousId:current?.id});
      }
      return {ids};
    });
  }

  async decide(user:RequestUser,admin:boolean,id:string,decision:Decision) {
    if(!['ACCEPTED','DECLINED','WITHDRAWN'].includes(decision)) throw new BadRequestException('Geçersiz karar.');
    return this.db.transaction(async client=>{
      await lockNetwork(client);
      const own=await actorScope(client,user,admin,decision==='ACCEPTED');
      const {rows:[term]}=await client.query<TermRow>('SELECT * FROM dealer_share_terms WHERE id=$1 FOR UPDATE',[id]);
      if(!term || (decision==='WITHDRAWN'?term.parent_id!==own:term.dealer_id!==own))
        throw new NotFoundException('Teklif bulunamadı.');
      if(term.state===decision) return {id,state:decision};
      if(term.state!=='OFFERED') throw new ConflictException('Bu teklif daha önce sonuçlandırıldı. Listeyi yenileyin.');
      if(decision==='ACCEPTED') {
        await this.checkTerms(client,term.parent_id,term.dealer_id,term.product_id,Number(term.unit_cents));
        await client.query(`UPDATE dealer_share_terms SET state='ENDED',ended_at=statement_timestamp()
          WHERE dealer_id=$1 AND product_id=$2 AND state='ACCEPTED'`,[term.dealer_id,term.product_id]);
      }
      await client.query('UPDATE dealer_share_terms SET state=$2,decided_at=statement_timestamp(),decided_by=$3 WHERE id=$1',[id,decision,user.id]);
      await audit(client,user,decision.toLowerCase(),term.dealer_id,{termId:id});
      return {id,state:decision};
    });
  }

  orderPreview(user:RequestUser,number:string,purpose:SaleUse,funding?:import('./share-calculator').Funding) {
    return orderShares(this.db,user,number,purpose,funding);
  }

  async simulate(user:RequestUser,input:{dealerId:string;productId:string;purpose:SaleUse;units:number;returned:number;cancelled:boolean;available:string}) {
    directorOnly(user);
    const {rows}=await this.db.query(ancestrySql+`
      SELECT f.id,f.company_name,f.status,f.archived_at,f.parent_dealer_id,t.unit_cents::text FROM family f
        LEFT JOIN dealer_share_terms t ON t.dealer_id=f.id AND t.parent_id IS NOT DISTINCT FROM f.parent_dealer_id
          AND t.product_id=$2 AND t.state='ACCEPTED'
      ORDER BY cardinality(f.path) DESC`,[input.dealerId,input.productId]);
    if(!rows.length || rows[0].parent_dealer_id || rows.some(row=>row.status!=='ACTIVE'||row.archived_at||row.unit_cents==null))
      throw new ConflictException('Zincirin her basamağında bu ürün için aktif, kabul edilmiş pay gerekli.');
    const result=estimateShares({...input,availableCents:unitCents(input.available),
      chain:rows.map(row=>({dealerId:row.id,cents:Number(row.unit_cents)}))});
    return {...result,rows:result.rows.map((row,i)=>({...row,name:rows[i].company_name}))};
  }
}
