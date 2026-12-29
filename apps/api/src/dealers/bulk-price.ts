import {ownDealer,requireActiveBranch} from './dealer-network';
import type {RequestUser} from '../auth/auth.types';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { PoolClient } from 'pg';

export async function lockBulkPrice(client:PoolClient,dealer:string,product:string,quantity:number,expectedId:string,expectedAmount:number|undefined,regular:string){
  const {rows:[best]}=await client.query(`SELECT id,kind,amount::text FROM dealer_bulk_prices
    WHERE dealer_id=$1 AND product_id=$2 AND used_order_id IS NULL AND withdrawn_at IS NULL
    AND expires_at>clock_timestamp() AND amount<$4::numeric
    AND ((kind='QUOTE' AND decision='ACCEPTED' AND quantity=$3) OR (kind='TIER' AND quantity<=$3))
    ORDER BY amount::numeric,kind DESC,id LIMIT 1 FOR UPDATE`,[dealer,product,quantity,regular]);
  if(!best||best.id!==expectedId||Number(best.amount)!==expectedAmount)
    throw new ConflictException('Toplu fiyat, adet veya teklif değişti. Fiyatları yenileyip sepeti kontrol edin.');
  return best as {id:string;kind:string;amount:string};
}

export async function markQuote(client:PoolClient,id:string,orderId:string){
  const result=await client.query(`UPDATE dealer_bulk_prices SET used_order_id=$2
    WHERE id=$1 AND kind='QUOTE' AND decision='ACCEPTED' AND used_order_id IS NULL AND withdrawn_at IS NULL AND expires_at>clock_timestamp()`,[id,orderId]);
  if(!result.rowCount)throw new ConflictException('Teklif artık geçerli değil.');
}

export async function checkPriceAccess(client:PoolClient,user:{id:string;role:string},action:'VIEW'|'CREATE'|'EDIT'){
  if(user.role==='SUPER_ADMIN')return;
  if(user.role==='ADMIN'){
    const {rows:[profile]}=await client.query<{grants:string[]}>('SELECT grants FROM staff_access_profiles WHERE user_id=$1',[user.id]);
    if(!profile||['DEALERS.VIEW','PRICES.VIEW','PRICES.'+action].every(g=>profile.grants.includes(g)))return;
  }
  throw new ForbiddenException('Bayi ve fiyat yetkisi gerekli.');
}

export async function decideQuote(client:PoolClient,user:RequestUser,id:string,decision:'ACCEPTED'|'DECLINED'){
  const dealer=await ownDealer(client,user,true);
  await requireActiveBranch(client,dealer.id);
  const {rows:[saved]}=await client.query(`UPDATE dealer_bulk_prices b
    SET decision=$3,decided_at=clock_timestamp(),decided_by=$4
    WHERE b.id=$1 AND b.dealer_id=$2 AND b.kind='QUOTE' AND b.decision IS NULL
      AND b.withdrawn_at IS NULL AND b.used_order_id IS NULL AND b.expires_at>clock_timestamp()
      AND ($3='DECLINED' OR b.amount < (SELECT pp.amount FROM dealers d
        JOIN product_prices pp ON pp.dealer_level_id=d.dealer_level_id
        JOIN products p ON p.id=pp.product_id AND p.status='ACTIVE'
        WHERE d.id=b.dealer_id AND pp.product_id=b.product_id AND pp.pack_size=1
          AND pp.scope='DEALER_LEVEL' AND pp.currency='TRY' AND pp.starts_at<=now()
          AND (pp.ends_at IS NULL OR pp.ends_at>now()) ORDER BY pp.starts_at DESC,pp.id DESC LIMIT 1))
    RETURNING id,decision`,[id,dealer.id,decision,user.id]);
  if(!saved)throw new ConflictException('Teklif artık açık değil. Fiyatları yenileyin.');
  return saved;
}
