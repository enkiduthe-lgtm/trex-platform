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

/** Strict billing check. Legacy orders without an explicit originating dealer need manual review. */
export const dealerInvoiceSource = `FROM order_invoices inv
 JOIN dealer_user_accounts ua ON ua.user_id=$1
 JOIN dealers billed ON billed.id=ua.dealer_id
 WHERE inv.order_id=o.id AND o.archived_at IS NULL AND o.sales_channel='DEALER_PORTAL'
 AND inv.provider_status='ISSUED' AND NULLIF(trim(inv.provider_invoice_id),'') IS NOT NULL
 AND billed.status='ACTIVE' AND billed.archived_at IS NULL
 AND ((inv.customer_type='INDIVIDUAL' AND trim(billed.tax_number) ~ '^[0-9]{11}$' AND trim(billed.tax_number)=trim(inv.identity_number))
   OR (inv.customer_type='CORPORATE' AND trim(billed.tax_number) ~ '^[0-9]{10}$' AND trim(billed.tax_number)=trim(inv.tax_number)))
 AND (SELECT lower(al.metadata->>'dealerId') FROM audit_logs al
      WHERE al.entity_id=o.id::text AND al.entity_type='order' AND al.action='order.dealer.created'
      ORDER BY al.created_at,al.id LIMIT 1)=ua.dealer_id::text
 AND NOT EXISTS (SELECT 1 FROM audit_logs al WHERE al.entity_id=o.id::text AND al.entity_type='order'
      AND al.action='order.dealer.created' AND lower(al.metadata->>'dealerId') IS DISTINCT FROM ua.dealer_id::text)`;
