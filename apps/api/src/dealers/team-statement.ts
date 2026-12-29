import {BadRequestException} from '@nestjs/common';
import type {DatabaseService} from '../database/database.service';
import type {RequestUser} from '../auth/auth.types';
import {ownDealer} from './dealer-network';
import {estimateShares} from './share-calculator';

type Side='own'|'team';
type RecordLine={id:string;product_id:string;quantity:number;unit_amount:number;currency:string;
  stock_purchase?:boolean;complete:boolean;chain:{dealerId:string;cents:number}[]};
type Current={id:string;product_id:string;quantity:number;unit_amount:number;currency:string;returned:number;held:boolean};
type Snapshot={viewer:string;seller_id:string;own:boolean;status:string;lines:RecordLine[];current:Current[]};
function empty(){
  return {orders:0,remaining:0,delivered:0,pending:0,held:0,reversed:0,review:0,stock:0};
}

export function aggregateMonth(rows:Snapshot[]){
  const summary={own:empty(),team:empty()};
  for(const record of rows){
    const side:Side=record.own?'own':'team';
    const result=summary[side];
    if(record.lines.length&&record.lines.every(l=>l.stock_purchase)){result.stock++;continue;}
    const delta=empty();
    const items=new Map(record.current.map(i=>[i.id,i]));
    let valid=items.size===record.lines.length&&record.lines.length>0;
    for(const line of record.lines){
      const item=items.get(line.id);
      if(!item||line.stock_purchase||!line.complete||item.product_id!==line.product_id||item.currency!==line.currency
        ||item.quantity!==line.quantity||item.unit_amount!==line.unit_amount||item.returned>line.quantity){
        valid=false;break;
      }
      items.delete(line.id);
      const cancelled=record.status==='CANCELLED';
      const returned=cancelled?0:record.status==='REFUNDED'?line.quantity:item.returned;
      if(line.currency!=='TRY'||line.chain.at(-1)?.dealerId!==record.seller_id){valid=false;break;}
      let shares:ReturnType<typeof estimateShares>;
      try{shares=estimateShares({chain:line.chain,units:line.quantity,returned,cancelled,purpose:'CUSTOMER',availableCents:0});}
      catch{valid=false;break;}
      const mine=shares.rows.find(r=>r.dealerId===record.viewer);
      if(!mine){valid=false;break;}
      delta.remaining+=shares.remaining;
      delta.reversed+=mine.reversal;
      if(item.held)delta.held+=mine.net;
      else if(record.status==='DELIVERED')delta.delivered+=mine.net;
      else delta.pending+=mine.net;
    }
    if(!valid||items.size){result.review++;continue;}
    result.orders++;
    for(const key of ['remaining','delivered','pending','held','reversed'] as const){
      result[key]+=delta[key];
      if(!Number.isSafeInteger(result[key]))throw new BadRequestException('Aylık toplam kayıt sınırını aşıyor.');
    }
  }
  return summary;
}

export async function monthlyStatement(db:DatabaseService,user:RequestUser,month:string){
  if(!/^(20\d{2})-(0[1-9]|1[0-2])$/.test(month))throw new BadRequestException('Geçerli bir yıl ve ay seçin.');
  return db.transaction(async client=>{
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const {id}=await ownDealer(client,user);
    const {rows}=await client.query<Snapshot>(`SELECT s.seller_id,s.seller_id=$1 AS own,$1::uuid AS viewer,o.status,s.lines,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',i.id,'product_id',i.product_id,'quantity',i.quantity,
        'currency',i.currency,'unit_amount',i.unit_amount,'returned',COALESCE(adjustments.returned,0),
        'held',COALESCE(adjustments.held,false))) FROM order_items i
        LEFT JOIN LATERAL (SELECT SUM(ri.quantity) FILTER(WHERE r.status='REFUNDED') AS returned,
          bool_or(r.status::text IN ('REQUESTED','APPROVED','RECEIVED','INSPECTED')) AS held
          FROM returns r JOIN return_items ri ON ri.return_id=r.id WHERE r.order_id=o.id AND ri.order_item_id=i.id
        ) adjustments ON true WHERE i.order_id=o.id),'[]'::jsonb) AS current
      FROM dealer_share_snapshots s JOIN orders o ON o.id=s.order_id
      WHERE o.archived_at IS NULL
        AND s.recorded_at >= ($2::date::timestamp AT TIME ZONE 'Europe/Istanbul')
        AND s.recorded_at < (($2::date+interval '1 month') AT TIME ZONE 'Europe/Istanbul')
        AND s.lines @> jsonb_build_array(jsonb_build_object('chain',jsonb_build_array(jsonb_build_object('dealerId',$1::uuid))))`,
      [id,month+'-01']);
    return {month,pilot:true,...aggregateMonth(rows)};
  });
}
