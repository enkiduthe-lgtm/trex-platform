// Outer e is the earning. Apply the same cumulative cent rounding as reverseForOrder.
export const refundExcessSql = `CASE WHEN e.entry_kind='EARN'
 AND e.status IN ('CONFIRMED','AVAILABLE','PAID','PENDING')
 AND (e.dealer_id IS NOT NULL OR e.calculation_source='STAFF_CHANNEL_POOL_V1')
 THEN (SELECT GREATEST(0,
   trunc(e.amount*100*LEAST(oi.quantity,returned.units)/NULLIF(oi.quantity,0))/100
   + COALESCE((SELECT SUM(adj.amount) FROM commission_entries adj
       WHERE adj.source_entry_id=e.id AND adj.entry_kind='REVERSAL' AND adj.currency=e.currency),0)
 )::numeric(18,2)::text
 FROM order_items oi CROSS JOIN LATERAL (
   SELECT SUM(ri.quantity) AS units FROM return_items ri JOIN returns r ON r.id=ri.return_id
   WHERE r.order_id=e.order_id AND ri.order_item_id=oi.id AND r.status='REFUNDED'
 ) returned
 WHERE oi.id=e.order_item_id AND oi.order_id=e.order_id AND returned.units>0 AND oi.quantity>0)
 END`;

// One row per returned line and recipient, even if the order has been archived.
// Pending returns are shown separately, never charged against an earning.
export const refundAuditReportSql = `
WITH refunds AS (
 SELECT r.order_id,ri.order_item_id,
   COALESCE(SUM(ri.quantity) FILTER (WHERE r.status='REFUNDED'),0)::int AS settled,
   COALESCE(SUM(ri.quantity) FILTER (WHERE r.status IN ('REQUESTED','APPROVED','RECEIVED','INSPECTED')),0)::int AS pending
 FROM returns r JOIN return_items ri ON ri.return_id=r.id
 WHERE r.status IN ('REQUESTED','APPROVED','RECEIVED','INSPECTED','REFUNDED')
 GROUP BY r.order_id,ri.order_item_id
), affected AS (
 SELECT f.*,false AS cancelled FROM refunds f JOIN orders ord ON ord.id=f.order_id WHERE ord.status<>'CANCELLED'
 UNION ALL
 SELECT DISTINCT ce.order_id,ce.order_item_id,i.quantity,0,true
 FROM commission_entries ce JOIN orders ord ON ord.id=ce.order_id
 JOIN order_items i ON i.order_id=ord.id AND i.id=ce.order_item_id
 WHERE ord.status='CANCELLED' AND ce.entry_kind='EARN'
)
SELECT o.order_number,o.archived_at IS NOT NULL AS archived,oi.sku,a.settled,a.pending,a.cancelled,
 CASE WHEN e.dealer_id IS NOT NULL THEN 'DEALER'
      WHEN e.calculation_source='STAFF_CHANNEL_POOL_V1' THEN e.staff_role::text
      WHEN e.id IS NOT NULL THEN 'LEGACY' END AS role,
 COALESCE(d.code,u.email) AS recipient,e.currency,e.amount::text AS earned,e.status::text AS status,
 CASE WHEN delta.cents IS NOT NULL THEN (GREATEST(0,delta.cents)/100)::numeric(18,2)::text END AS excess,
 CASE WHEN delta.cents IS NOT NULL THEN (GREATEST(0,-delta.cents)/100)::numeric(18,2)::text END AS over_deducted,
 (a.settled+a.pending>oi.quantity) AS invalid_quantity,
 CASE WHEN e.status='PAID' AND e.calculation_source='STAFF_CHANNEL_POOL_V1'
      THEN e.staff_paid_amount::text END AS paid,
 CASE WHEN e.status='PAID' AND e.calculation_source='STAFF_CHANNEL_POOL_V1'
        AND e.staff_paid_amount IS NOT NULL AND a.settled BETWEEN 1 AND oi.quantity
      THEN GREATEST(0,e.staff_paid_amount-e.amount+
        trunc(e.amount*100*a.settled/NULLIF(oi.quantity,0))/100)::numeric(18,2)::text
 END AS paid_excess
FROM affected a JOIN orders o ON o.id=a.order_id
JOIN order_items oi ON oi.order_id=o.id AND oi.id=a.order_item_id
LEFT JOIN commission_entries e ON e.order_id=o.id AND e.order_item_id=oi.id AND e.entry_kind='EARN'
LEFT JOIN LATERAL (
 SELECT trunc(e.amount*100*a.settled/NULLIF(oi.quantity,0))
   + 100*COALESCE((SELECT SUM(adj.amount) FROM commission_entries adj
       WHERE adj.source_entry_id=e.id AND adj.entry_kind='REVERSAL' AND adj.currency=e.currency),0) AS cents
 WHERE a.settled BETWEEN 1 AND oi.quantity
   AND e.status IN ('CONFIRMED','AVAILABLE','PAID','PENDING')
   AND (e.dealer_id IS NOT NULL OR e.calculation_source='STAFF_CHANNEL_POOL_V1')
) delta ON TRUE
LEFT JOIN users u ON u.id=e.recipient_user_id
LEFT JOIN dealers d ON d.id=e.dealer_id
ORDER BY o.order_number DESC,oi.id,e.id`;

// Validate and calculate the payable amount from the same snapshot.
// A pending return cannot be treated as a settled deduction.
export const staffPaymentAuditSql = `SELECT (e.amount + adj.total)::text AS payable,
       (e.currency='TRY' AND oi.quantity>0 AND NOT adj.mixed
        AND ord.status<>'CANCELLED'
        AND returned.pending=0 AND returned.units BETWEEN 0 AND oi.quantity
        AND trunc(e.amount*100*returned.units/NULLIF(oi.quantity,0)) + adj.total*100=0
       ) AS balanced
FROM commission_entries e
JOIN orders ord ON ord.id=e.order_id
JOIN order_items oi ON oi.id=e.order_item_id AND oi.order_id=e.order_id
CROSS JOIN LATERAL (
  SELECT COALESCE(SUM(ri.quantity) FILTER (WHERE r.status='REFUNDED'),0) AS units,
         COUNT(*) FILTER (WHERE r.status IN ('REQUESTED','APPROVED','RECEIVED','INSPECTED')) AS pending
  FROM return_items ri JOIN returns r ON r.id=ri.return_id
  WHERE r.order_id=e.order_id AND ri.order_item_id=oi.id
) returned
CROSS JOIN LATERAL (
  SELECT COALESCE(SUM(a.amount),0) AS total,
         COUNT(*) FILTER (WHERE a.currency IS DISTINCT FROM e.currency)>0 AS mixed
  FROM commission_entries a WHERE a.source_entry_id=e.id AND a.entry_kind='REVERSAL'
) adj
WHERE e.id=$1 AND e.entry_kind='EARN' AND e.status='CONFIRMED'
  AND e.calculation_source='STAFF_CHANNEL_POOL_V1'`;
