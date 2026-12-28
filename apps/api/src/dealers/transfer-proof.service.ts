import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { RequestUser } from '../auth/auth.types';
import { DatabaseService } from '../database/database.service';
import { dealerOwnsOrder } from './dealer-ownership';

export const proofLimit = 3 * 1024 * 1024;
export type Evidence = { buffer: Buffer; mimetype: string };
type Order = { payment_id:string; amount:string; currency:string; pending:boolean };
type Proof = {
  id:string; revision:number; mime:string; status:'PENDING'|'REPLACE'|'CHECKED';
  amount:string; currency:string; created_at:string; reviewed_at:string|null;
  reason:string|null; digest:string; current_amount:boolean;
};

export function validateProof(file?:Evidence) {
  const b=file?.buffer;
  if (!file || !Buffer.isBuffer(b) || b.length<32 || b.length>proofLimit)
    throw new BadRequestException('En fazla 3 MB boyutunda geçerli bir dekont seçin.');
  const header=b.subarray(0,8).toString('hex');
  if(file.mimetype==='image/jpeg' && header.startsWith('ffd8ff') && b.readUInt16BE(b.length-2)===0xffd9) return file;
  if(file.mimetype==='image/png' && header==='89504e470d0a1a0a' && b.toString('ascii',12,16)==='IHDR'
      && b.subarray(-12).toString('hex')==='0000000049454e44ae426082') return file;
  if(file.mimetype==='application/pdf'){
    const text=b.toString('latin1');
    if(/^%PDF-(1\.[0-7]|2\.0)\s/.test(text) && /startxref\s+\d+\s+%%EOF\s*$/.test(text)
        && !/\/(?:JavaScript|JS|Launch|EmbeddedFile|OpenAction|RichMedia|Encrypt|XFA|AA)\b/i.test(text)) return file;
  }
  throw new BadRequestException('Okunabilir bir JPG, PNG veya şifresiz PDF seçin. Gerekirse dekontun ekran görüntüsünü yükleyin.');
}

@Injectable()
export class TransferProofService {
  constructor(private readonly db:DatabaseService) {}

  private async staff(client:PoolClient,user:RequestUser,edit=false) {
    if(user.role==='SUPER_ADMIN') return;
    if(user.role!=='ADMIN') throw new ForbiddenException('Dekont kontrol yetkisi gerekli.');
    const {rows}=await client.query<{grants:string[]}>('SELECT grants FROM staff_access_profiles WHERE user_id=$1',[user.id]);
    const grants=rows[0]?.grants??[];
    if(rows.length && (!grants.includes('FINANCE.VIEW') || !grants.includes('ORDERS.VIEW') || (edit&&!grants.includes('ORDERS.EDIT'))))
      throw new ForbiddenException('Dekont için sipariş ve havale yetkilerinizi kontrol edin.');
  }

  private async order(client:PoolClient,user:RequestUser,id:string,lock=false):Promise<Order> {
    const dealer=user.role==='DEALER';
    if(!dealer) await this.staff(client,user,lock);
    const {rows}=await client.query<Order>(`SELECT p.id AS payment_id,p.amount::text AS amount,p.currency,
      (o.status='PENDING_PAYMENT' AND p.status='PENDING' AND p.amount=o.total_amount AND p.currency=o.currency) AS pending
      FROM orders o JOIN payments p ON p.checkout_id=o.checkout_id
      WHERE o.id=$${dealer?2:1} AND o.archived_at IS NULL AND p.provider='bank_transfer'
      ${dealer?'AND '+dealerOwnsOrder:''} ${lock?'FOR UPDATE OF o,p':''}`,dealer?[user.id,id]:[id]);
    if(!rows[0]) throw new NotFoundException('Havale siparişi bulunamadı.');
    if(lock&&!rows[0].pending) throw new ConflictException('Sipariş artık havale beklemiyor veya ödeme bilgileri değişti. Siparişi yenileyin.');
    return rows[0];
  }

  private async latest(client:PoolClient,id:string,order:Order) {
    return (await client.query<Proof>(`SELECT id,revision,mime,status,amount::text AS amount,currency,
      created_at,reviewed_at,reason,digest,(amount=$3 AND currency=$4) AS current_amount
      FROM order_transfer_proofs WHERE order_id=$1 AND payment_id=$2 ORDER BY revision DESC LIMIT 1`,
      [id,order.payment_id,order.amount,order.currency])).rows[0];
  }

  private audit(client:PoolClient,user:RequestUser,action:string,id:string,proofId:string) {
    return client.query(`INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata)
      VALUES($1,$2,'order',$3,$4)`,[user.id,'order.transfer_proof.'+action,id,{proofId}]);
  }

  async queue(user:RequestUser,page:number) {
    if(!Number.isSafeInteger(page)||page<0||page>100000) throw new BadRequestException('Geçersiz sayfa.');
    return this.db.transaction(async client=>{
      await this.staff(client,user);
      return (await client.query(`SELECT r.order_id,o.order_number,r.amount::text,r.currency,r.created_at,r.revision,count(*) OVER()::int AS total
        FROM order_transfer_proofs r JOIN orders o ON o.id=r.order_id
        JOIN payments p ON p.id=r.payment_id AND p.checkout_id=o.checkout_id
        WHERE r.status='PENDING' AND o.archived_at IS NULL AND o.status='PENDING_PAYMENT'
          AND p.provider='bank_transfer' AND p.status='PENDING'
          AND o.currency=r.currency AND p.currency=r.currency AND o.total_amount=r.amount AND p.amount=r.amount
          AND NOT EXISTS(SELECT 1 FROM order_transfer_proofs later WHERE later.order_id=r.order_id AND later.revision>r.revision)
        ORDER BY r.created_at,r.id LIMIT 10 OFFSET $1`,[page*10])).rows;
    });
  }

  async info(user:RequestUser,id:string) {
    return this.db.transaction(async client=>{
      const order=await this.order(client,user,id);
      const proof=await this.latest(client,id,order);
      const canUpload=user.role==='DEALER'&&order.pending&&(!proof||((proof.status==='REPLACE'||!proof.current_amount)&&proof.revision<5));
      const canReview=user.role!=='DEALER'&&order.pending&&proof?.status==='PENDING'&&proof.current_amount;
      if(!proof) return {proof:null,canUpload,canReview:false,pending:order.pending};
      const {digest:_,...safe}=proof;
      return {proof:safe,canUpload,canReview:Boolean(canReview),pending:order.pending};
    });
  }

  async upload(user:RequestUser,id:string,input?:Evidence) {
    if(user.role!=='DEALER') throw new ForbiddenException('Bayi hesabı gerekli.');
    const file=validateProof(input);
    const digest=createHash('sha256').update(file.buffer).digest('hex');
    return this.db.transaction(async client=>{
      const order=await this.order(client,user,id,true);
      const previous=await this.latest(client,id,order);
      if(previous) {
        if(previous.digest===digest && previous.status!=='REPLACE' && previous.current_amount)
          return {id:previous.id,revision:previous.revision};
        if(previous.status!=='REPLACE'&&previous.current_amount)
          throw new ConflictException('Bu siparişin dekontu zaten alındı. Güncel durumu görüntüleyin.');
        if(previous.revision>=5) throw new ConflictException('Belge yenileme sınırına ulaşıldı. Destek ekibine başvurun.');
      }
      const added=await client.query<{id:string;revision:number}>(`INSERT INTO order_transfer_proofs
        (order_id,payment_id,uploaded_by,revision,amount,currency,mime,content,digest)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id,revision`,
        [id,order.payment_id,user.id,(previous?.revision??0)+1,order.amount,order.currency,file.mimetype,file.buffer,digest]);
      if(!added.rows[0]) throw new ConflictException('Bu belge daha önce gönderildi. Yeni ve doğru dekontu yükleyin.');
      await this.audit(client,user,'uploaded',id,added.rows[0].id);
      return added.rows[0];
    });
  }

  async download(user:RequestUser,id:string,proofId:string) {
    return this.db.transaction(async client=>{
      const order=await this.order(client,user,id);
      const result=await client.query<{content:Buffer;mime:string}>(`SELECT content,mime FROM order_transfer_proofs
        WHERE order_id=$1 AND payment_id=$2 AND id=$3`,[id,order.payment_id,proofId]);
      if(!result.rows[0]) throw new NotFoundException('Dekont bulunamadı.');
      await this.audit(client,user,'opened',id,proofId);
      return result.rows[0];
    });
  }

  async review(user:RequestUser,id:string,proofId:string,status:'CHECKED'|'REPLACE',reason?:string) {
    if(user.role!=='SUPER_ADMIN'&&user.role!=='ADMIN') throw new ForbiddenException('Dekont kontrol yetkisi gerekli.');
    const note=reason?.trim();
    if(status==='REPLACE'&&!note) throw new BadRequestException('Yeni dekont isteme nedenini belirtin.');
    return this.db.transaction(async client=>{
      const order=await this.order(client,user,id,true);
      const proof=await this.latest(client,id,order);
      if(!proof || proof.id!==proofId.toLowerCase() || proof.status!=='PENDING'|| !proof.current_amount)
        throw new ConflictException('Belge veya sipariş tutarı değişti. Dekontu yenileyip kontrol edin.');
      const changed=await client.query(`UPDATE order_transfer_proofs SET status=$1,reviewed_by=$2,
        reviewed_at=now(),reason=$3 WHERE id=$4 AND order_id=$5 AND status='PENDING' RETURNING id,status`,
        [status,user.id,status==='REPLACE'?note:null,proof.id,id]);
      if(!changed.rowCount) throw new ConflictException('Bu dekont daha önce incelendi.');
      await this.audit(client,user,status==='REPLACE'?'replacement_requested':'checked',id,proof.id);
      return changed.rows[0];
    });
  }
}
