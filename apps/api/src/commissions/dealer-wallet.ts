import { DatabaseService } from '../database/database.service';
export type WalletClient = { query: DatabaseService['query'] };
export const walletSql = `WITH earned AS (
 SELECT COALESCE(SUM(e.amount),0) AS total,COALESCE(SUM(e.amount) FILTER(WHERE COALESCE(source.available_at,e.available_at,source.created_at,e.created_at)<(date_trunc('month',now() AT TIME ZONE 'Europe/Istanbul') AT TIME ZONE 'Europe/Istanbul')),0) AS eligible
 FROM commission_entries e LEFT JOIN commission_entries source ON source.id=e.source_entry_id
 WHERE e.dealer_id=$1 AND e.recipient_user_id IS NULL AND e.currency=$2 AND (e.status IN ('CONFIRMED','AVAILABLE') OR (e.entry_kind='REVERSAL' AND e.calculation_source IN ('DEALER_MARGIN_V1','DEALER_RULE_REVERSAL_V1')))
), held AS (
 SELECT COALESCE(SUM(h.amount),0) total,
   COALESCE(SUM(h.amount) FILTER(WHERE h.period_at<(date_trunc('month',now() AT TIME ZONE 'Europe/Istanbul') AT TIME ZONE 'Europe/Istanbul')),0) eligible
 FROM (
   SELECT COALESCE(e.available_at,e.created_at) period_at,
     GREATEST(0,CASE WHEN o.status='CANCELLED' THEN e.amount
       ELSE trunc(e.amount*100*LEAST(oi.quantity,ret.units)/NULLIF(oi.quantity,0))/100 END
       + COALESCE((SELECT SUM(rev.amount) FROM commission_entries rev
          WHERE rev.source_entry_id=e.id AND rev.entry_kind='REVERSAL' AND rev.currency=e.currency
          AND rev.dealer_id=e.dealer_id AND rev.calculation_source IN ('DEALER_MARGIN_V1','DEALER_RULE_REVERSAL_V1')),0)) amount
   FROM commission_entries e JOIN orders o ON o.id=e.order_id
   JOIN order_items oi ON oi.id=e.order_item_id AND oi.order_id=e.order_id
   CROSS JOIN LATERAL (
     SELECT COALESCE(SUM(ri.quantity),0) units FROM return_items ri JOIN returns rr ON rr.id=ri.return_id
     WHERE ri.order_item_id=oi.id AND rr.order_id=o.id
       AND rr.status IN ('REQUESTED','APPROVED','RECEIVED','INSPECTED','REFUNDED')
   ) ret
   WHERE e.dealer_id=$1 AND e.recipient_user_id IS NULL AND e.currency=$2 AND e.entry_kind='EARN'
     AND e.status IN ('CONFIRMED','AVAILABLE') AND (o.status='CANCELLED' OR ret.units>0)
 ) h
), credited AS (
 SELECT COALESCE(SUM(-rev.amount),0) total,
   COALESCE(SUM(-rev.amount) FILTER(WHERE COALESCE(src.available_at,rev.available_at,src.created_at,rev.created_at)
     <(date_trunc('month',now() AT TIME ZONE 'Europe/Istanbul') AT TIME ZONE 'Europe/Istanbul')),0) eligible
 FROM dealer_network_objections ob JOIN commission_entries rev ON rev.id=ob.reversal_id AND rev.dealer_id=ob.dealer_id
 JOIN commission_entries src ON src.id=rev.source_entry_id AND src.dealer_id=rev.dealer_id
 WHERE ob.dealer_id=$1 AND ob.decision='ACCEPTED' AND src.calculation_source='DEALER_NETWORK_V1'
 AND rev.entry_kind='REVERSAL' AND rev.amount<0 AND rev.currency=$2 AND rev.currency=src.currency
), debit AS (
 SELECT COALESCE((SELECT SUM(amount) FROM dealer_prim_requests WHERE dealer_id=$1 AND currency=$2 AND status IN ('REQUESTED','APPROVED','PAID') AND ($3::uuid IS NULL OR id<>$3)),0)
 + COALESCE((SELECT SUM(amount) FROM dealer_prim_deductions WHERE dealer_id=$1 AND currency=$2),0)
 + CASE WHEN $2='TRY' THEN COALESCE((SELECT SUM(amount) FROM dealer_commission_spends WHERE dealer_id=$1),0)-COALESCE((SELECT SUM(amount) FROM dealer_prim_refunds WHERE dealer_id=$1),0) ELSE 0 END AS amount
)
SELECT (earned.total+credited.total-debit.amount-held.total)::text AS available,
 (earned.eligible+credited.eligible-debit.amount-held.eligible)::text AS eligible,
 held.total::text AS held FROM earned,credited,debit,held`;
// Use only fixed SQL identifiers here. Exclude the current request just as decide/pay do.
export const payoutReviewWalletSql = walletSql
  .replace(/\$1\b/g,'r.dealer_id')
  .replace(/\$2\b/g,'r.currency')
  .replace(/\$3\b/g,'r.id');

export async function dealerWallet(db: WalletClient, dealerId: string, currency='TRY', excludeRequest?: string) {
  return (await db.query<{available:string;eligible:string;held:string}>(walletSql,[dealerId,currency,excludeRequest??null])).rows[0];
}
export function moneyCents(value:string) {
 if(!/^-?\d+(?:\.\d{1,2})?$/.test(value)) throw new Error('Geçersiz Tutar');
 const negative=value.startsWith('-');const [whole,fraction='']=value.replace(/^-/,'').split('.');return (BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0')))*(negative?-1n:1n);
}
