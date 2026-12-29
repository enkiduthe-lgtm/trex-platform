import {ConflictException,NotFoundException} from '@nestjs/common';
import type {PoolClient} from 'pg';
import type {RequestUser} from '../auth/auth.types';
import {DatabaseService} from '../database/database.service';
import {directorOnly} from './dealer-network';
import {estimateShares,SaleUse,Funding,orderFunding} from './share-calculator';

export async function snapshotShares(client:PoolClient,orderId:string,sellerId:string,stockPurchase=false) {
  // One statement gives every line the same view of the hierarchy and agreements.
  await client.query(`WITH RECURSIVE branch AS (
    SELECT id,parent_dealer_id,company_name,status,archived_at,ARRAY[id] AS path
    FROM dealers WHERE id=$2
    UNION ALL
    SELECT p.id,p.parent_dealer_id,p.company_name,p.status,p.archived_at,b.path||p.id
    FROM branch b JOIN dealers p ON p.id=b.parent_dealer_id WHERE NOT p.id=ANY(b.path)
  ), frozen AS (
    SELECT i.id,i.product_id,i.quantity,i.unit_amount,i.currency,$3::boolean AS stock_purchase,
      bool_and(b.status='ACTIVE' AND b.archived_at IS NULL AND t.id IS NOT NULL)
        AND bool_or(b.parent_dealer_id IS NULL) AS complete,
      jsonb_agg(jsonb_build_object('dealerId',b.id,'name',b.company_name,'termId',t.id,'cents',t.unit_cents)
        ORDER BY cardinality(b.path) DESC) AS chain
    FROM order_items i CROSS JOIN branch b LEFT JOIN dealer_share_terms t ON
      t.dealer_id=b.id AND t.parent_id IS NOT DISTINCT FROM b.parent_dealer_id
      AND t.product_id=i.product_id AND t.state='ACCEPTED'
    WHERE i.order_id=$1 GROUP BY i.id
  ) INSERT INTO dealer_share_snapshots(order_id,seller_id,lines,network_award)
    SELECT $1,$2,jsonb_agg(to_jsonb(frozen) ORDER BY id),
      $4::boolean AND NOT $3::boolean AND bool_and(jsonb_array_length(chain)>1 AND complete)
    FROM frozen HAVING count(*)>0
    ON CONFLICT(order_id) DO NOTHING`,[orderId,sellerId,stockPurchase,process.env.TREX_NETWORK_AWARDS==='enabled']);
}

type Line={stock_purchase?:boolean;id:string;product_id:string;quantity:number;unit_amount:number;currency:string;complete:boolean;
  chain:{dealerId:string;name:string;cents:number}[]};

export async function orderShares(db:Pick<DatabaseService,'query'>,user:RequestUser,number:string,purpose:SaleUse,funding?:Funding) {
  directorOnly(user);
  const {rows}=await db.query(`SELECT s.lines,s.recorded_at,s.seller_id,s.network_award,
    EXISTS(SELECT 1 FROM dealer_network_awards a WHERE a.order_id=o.id) AS posted,
    o.status,i.id,i.product_id,i.product_name,
    EXISTS(SELECT 1 FROM returns r JOIN return_items ri ON ri.return_id=r.id
      WHERE r.order_id=o.id AND ri.order_item_id=i.id AND r.status::text IN ('REQUESTED','APPROVED','RECEIVED','INSPECTED')) AS held,
    i.quantity,i.unit_amount,i.currency,COALESCE((SELECT SUM(ri.quantity) FROM return_items ri
      JOIN returns r ON r.id=ri.return_id WHERE r.order_id=o.id AND ri.order_item_id=i.id AND r.status='REFUNDED'),0)::int AS returned
    FROM dealer_share_snapshots s JOIN orders o ON o.id=s.order_id JOIN order_items i ON i.order_id=o.id
    WHERE o.order_number=$1 AND o.archived_at IS NULL ORDER BY i.id`,[number.trim()]);
  if(!rows.length) throw new NotFoundException('Bu sipariş için sipariş anında kaydedilmiş paylaşım bulunmuyor.');
  const lines=rows[0].lines as Line[];
  if(lines.some(l=>l.stock_purchase))purpose='OWN_STOCK';
  if(lines.length!==rows.length) throw new ConflictException('Sipariş satırları değişmiş. Manuel kontrol gerekli.');
  const items=rows.map(row=>{
    const line=lines.find(l=>l.id===row.id);
    if(!line||line.quantity!==row.quantity||line.product_id!==row.product_id||
      line.currency!==row.currency||line.unit_amount!==Number(row.unit_amount))
      throw new ConflictException('Ürün, miktar veya fiyat değişmiş. Manuel kontrol gerekli.');
    if(line.stock_purchase)return {name:row.product_name,units:line.quantity,remaining:row.status==='CANCELLED'||row.status==='REFUNDED'?0:Math.max(0,line.quantity-row.returned),shares:[],total:0};
    if(!line.complete)throw new ConflictException(row.product_name+' için sipariş anında tüm paylar kabul edilmemiş.');
    if(line.chain.at(-1)?.dealerId!==row.seller_id||row.returned>line.quantity||line.currency!=='TRY')
      throw new ConflictException('Satış sahibi, para birimi veya iade adedi doğrulanamadı.');
    const cancelled=row.status==='CANCELLED';
    const returned=cancelled?0:row.status==='REFUNDED'?line.quantity:row.returned;
    const result=estimateShares({chain:line.chain,units:line.quantity,returned,cancelled,purpose,availableCents:0});
    return {name:row.product_name,units:line.quantity,remaining:result.remaining,
      shares:result.rows.map((r,i)=>({name:line.chain[i].name,net:r.net,reversal:r.reversal})),total:result.budget};
  });
  return {number:number.trim(),purpose,items,recordedAt:rows[0].recorded_at,
    held:rows.some(r=>r.held),funding:orderFunding(items,funding),posted:rows[0].posted,
    eligible:rows[0].network_award&&process.env.TREX_NETWORK_AWARDS==='enabled'&&rows[0].status==='DELIVERED'&&purpose==='CUSTOMER',
    pending:!['DELIVERED','REFUNDED','CANCELLED'].includes(rows[0].status),pilot:true};
}
