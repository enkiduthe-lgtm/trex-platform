// SQL context: orders o, authenticated user in $1.
export const dealerOwnsOrder = `EXISTS (
  SELECT 1 FROM dealer_user_accounts portal
  JOIN dealers dealer ON dealer.id=portal.dealer_id
  LEFT JOIN LATERAL (
    SELECT NULLIF(lower(metadata->>'dealerId'),'') AS dealer_id FROM audit_logs
    WHERE entity_id=o.id::text AND entity_type='order' AND action='order.dealer.created'
    ORDER BY created_at,id LIMIT 1
  ) origin ON true
  WHERE portal.user_id=$1 AND dealer.archived_at IS NULL AND dealer.status='ACTIVE'
    AND (
      origin.dealer_id=portal.dealer_id::text
      OR (origin.dealer_id IS NULL AND o.sales_channel='DEALER_PORTAL' AND EXISTS (
        SELECT 1 FROM audit_logs al WHERE al.entity_id=o.id::text AND al.entity_type='order' AND al.actor_user_id=$1
          AND al.action IN ('order.dealer.created','order.admin.created') AND NULLIF(al.metadata->>'dealerId','') IS NULL
      ))
    )
)`;
