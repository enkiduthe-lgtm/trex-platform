import {ConflictException} from '@nestjs/common';
import type {DatabaseService} from '../database/database.service';
import type {RequestUser} from '../auth/auth.types';
import {CommissionsService} from '../commissions/commissions.service';
import {directorOnly} from './dealer-network';
import {orderShares} from './order-shares';
import {estimateShares,ShareRight} from './share-calculator';

type Approval={number:string;required:number;available:string;company:string};
type Line={id:string;quantity:number;chain:ShareRight[]};
export async function approveNetworkAward(db:DatabaseService,user:RequestUser,input:Approval){
  directorOnly(user);
  if(process.env.TREX_NETWORK_AWARDS!=='enabled')throw new ConflictException('Pay onayı kapalı.');
  return db.transaction(async client=>{
    const {rows:[order]}=await client.query<{id:string;lines:Line[]}>(
      `SELECT o.id,s.lines FROM orders o JOIN dealer_share_snapshots s ON s.order_id=o.id
       WHERE o.order_number=$1 AND s.network_award AND o.status='DELIVERED' AND o.currency='TRY'
       AND o.archived_at IS NULL FOR UPDATE OF o,s`,[input.number]);
    if(!order)throw new ConflictException('Sipariş pay onayına uygun değil.');
    const prior=await client.query('SELECT required_cents FROM dealer_network_awards WHERE order_id=$1',[order.id]);
    if(prior.rowCount)return {posted:true,replayed:true};
    const eligible=await client.query(`SELECT p.id FROM payments p JOIN orders o ON p.checkout_id=o.checkout_id
      JOIN checkout_sessions cs ON cs.id=o.checkout_id JOIN dealer_share_snapshots s ON s.order_id=o.id
      LEFT JOIN LATERAL (SELECT count(*) AS records,min(metadata->>'dealerId') AS owner
        FROM audit_logs WHERE entity_type='order' AND entity_id=o.id::text AND action='order.dealer.created') a ON true
      WHERE o.id=$1 AND p.status='SUCCEEDED' AND p.currency=o.currency AND p.amount=o.total_amount
      AND ((cs.referral_dealer_id=s.seller_id AND a.records=0)
        OR (cs.referral_dealer_id IS NULL AND a.records=1 AND a.owner=s.seller_id::text))
      AND NOT EXISTS(SELECT 1 FROM commission_entries WHERE order_id=o.id AND dealer_id IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM returns WHERE order_id=o.id AND status::text IN ('REQUESTED','APPROVED','RECEIVED','INSPECTED'))
      FOR UPDATE OF p`,[order.id]);
    if(eligible.rowCount!==1)throw new ConflictException('Tahsilat, satış sahibi, iade veya önceki bayi primi kontrol edilmeli.');
    const preview=await orderShares(client,user,input.number,'CUSTOMER',input);
    const {required,available,used,shortage}=preview.funding;
    if(!preview.eligible||preview.held||!required||required!==input.required||shortage!==0||available===null)
      throw new ConflictException('Paylar değişti veya bütçe yetersiz. Tekrar kontrol edin.');
    // A dealer passing its entire entitlement still belongs to the approved chain.
    const members=new Set(order.lines.flatMap(line=>line.chain.map(part=>part.dealerId)));
    for(const dealerId of [...members].sort()){
        const active=await client.query("SELECT id FROM dealers WHERE id=$1 AND status='ACTIVE' AND archived_at IS NULL FOR SHARE",[dealerId]);
        if(!active.rowCount)throw new ConflictException('Pasif bayi var. Paylar inceleme bekliyor.');
    }
    await client.query(`INSERT INTO dealer_network_awards(order_id,approved_by,required_cents,available_cents,company_cents)
       VALUES($1,$2,$3,$4,$5)`,[order.id,user.id,required,available,used]);
    const commissions=new CommissionsService(db);
    for(const line of order.lines){
      const distribution=estimateShares({units:line.quantity,chain:line.chain,returned:0,cancelled:false,purpose:'CUSTOMER',availableCents:0});
      for(const part of distribution.rows){
        if(!part.gross)continue;
        const {rows:[entry]}=await client.query(`INSERT INTO commission_entries
          (dealer_id,recipient_kind,order_id,order_item_id,amount,currency,status,entry_kind,available_at,calculation_source,note)
          VALUES($1,'DEALER',$2,$3,$4::numeric/100,'TRY','CONFIRMED','EARN',now(),'DEALER_NETWORK_V1','Ürün bazlı ekip payı') RETURNING id`,
          [part.dealerId,order.id,line.id,part.gross]);
        const refunds=await client.query(`SELECT DISTINCT r.id FROM returns r JOIN return_items ri ON ri.return_id=r.id
          WHERE r.order_id=$1 AND ri.order_item_id=$2 AND r.status='REFUNDED' ORDER BY r.id`,[order.id,line.id]);
        for(const refund of refunds.rows)await commissions.reverseForOrder(order.id,user.id,'Pay onayı öncesi iade',client,refund.id,entry.id);
      }
    }
    const balance=await client.query(`SELECT SUM(amount)*100 AS cents FROM commission_entries WHERE order_id=$1 AND dealer_id IS NOT NULL`,[order.id]);
    if(Number(balance.rows[0].cents)!==required)throw new ConflictException('Net paylar bütçeyle uyuşmadı.');
    await client.query(`INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,metadata)
      VALUES($1,'dealer.network.approved','order',$2,$3)`,[user.id,order.id,{required,available,used}]);
    return {posted:true,replayed:false};
  });
}
