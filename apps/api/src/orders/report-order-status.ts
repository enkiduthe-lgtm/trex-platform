// Report status is derived without changing the order or warehouse workflow.
// Inspected units still await financial settlement. Keep them separate from finalized returns.
export function pendingRefundQuantity(scope:'order'|'line') {
  return `(SELECT COALESCE(SUM(pending_item.quantity),0)::int
    FROM returns pending_return JOIN return_items pending_item ON pending_item.return_id=pending_return.id
    WHERE pending_return.order_id=o.id AND pending_return.status='INSPECTED'
    ${scope==='line'?'AND pending_item.order_item_id=oi.id':''})`;
}
export const netItemQuantity = `GREATEST(oi.quantity-COALESCE((
  SELECT SUM(ri.quantity) FROM return_items ri JOIN returns r ON r.id=ri.return_id
  WHERE ri.order_item_id=oi.id AND r.order_id=oi.order_id AND r.status='REFUNDED'
),0),0)`;

// A full return requires completed returns for every ordered unit.
export const reportOrderStatus = `CASE
  WHEN o.status::text IN ('CANCELLED', 'REFUNDED') THEN o.status::text
  WHEN EXISTS (SELECT 1 FROM returns r WHERE r.order_id=o.id AND r.status='REFUNDED')
    AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id=o.id)
    AND NOT EXISTS (
      SELECT 1 FROM order_items oi WHERE oi.order_id=o.id AND ${netItemQuantity}>0
    ) THEN 'REFUNDED'
  ELSE o.status::text
END`;

export const completedRefundAmount = `COALESCE((
  SELECT SUM(rr.amount) FROM return_refunds rr JOIN returns r ON r.id=rr.return_id
  WHERE r.order_id=o.id AND r.status='REFUNDED' AND rr.currency=o.currency
),0)`;

export const netOrderAmount = `GREATEST(o.total_amount-${completedRefundAmount},0)`;

export const orderQueueStages = ['PENDING_PAYMENT','PAID','PROCESSING','REGISTERED','SHIPPED','DELIVERED','CARRIER_RETURN','REFUNDED','CANCELLED'];
export const hasOpenFulfillmentReturn = `EXISTS (SELECT 1 FROM returns active_return WHERE active_return.order_id=o.id AND active_return.status IN ('APPROVED','RECEIVED','INSPECTED'))`;

export const orderQueueStatusSql = `CASE
  WHEN (${reportOrderStatus})='REFUNDED' THEN 'REFUNDED'
  WHEN o.status='CANCELLED' THEN 'CANCELLED'
  WHEN s.tracking_direction_code='3' THEN 'CARRIER_RETURN'
  WHEN o.status IN ('PROCESSING','SHIPPED') AND s.status='DELIVERED' THEN 'DELIVERED'
  WHEN o.status='PROCESSING' AND s.status='CREATED' THEN 'REGISTERED'
  WHEN o.status='PROCESSING' AND s.status='IN_TRANSIT' THEN 'SHIPPED'
  ELSE o.status::text
END`;

export const manualCancellationChannels = ['ADMIN_ORDER','RETAIL','WHOLESALE','INSTAGRAM','DEALER_PORTAL'];
export const manualCancellationStatuses = ['PENDING_PAYMENT','PAID','PROCESSING'];
export const manualPaymentProviders = ['bank_transfer','cash','cash_on_delivery_card','cash_on_delivery_cash','trextea_site'];
export const editableAdminChannels = ['ADMIN_ORDER','RETAIL','WHOLESALE','PUBLIC_WEB','INSTAGRAM','MARKETPLACE'];
export const deliveryEditChannels = [...editableAdminChannels,'DEALER_PORTAL'];
export const financialEditStatuses = ['PENDING_PAYMENT','PROCESSING'];

const sqlValues = (values: string[]) => values.map(value => `'${value}'`).join(',');
export const hasShipmentRecord = 'EXISTS (SELECT 1 FROM shipments s WHERE s.order_id=o.id)';
export const hasShipmentWithFixedDelivery = `EXISTS (
  SELECT 1 FROM shipments s WHERE s.order_id=o.id
  AND NOT (s.provider='aras' AND s.status='FAILED'
    AND s.provider_reference IS NULL AND s.provider_payload IS NULL
    AND s.tracking_number IS NULL AND s.label_url IS NULL
    AND s.dispatched_at IS NULL AND s.delivered_at IS NULL)
)`;
export const orderDeliveryEditable = `(
  o.archived_at IS NULL
  AND o.sales_channel IN (${sqlValues(deliveryEditChannels)})
  AND o.status IN (${sqlValues(manualCancellationStatuses)})
  AND (${reportOrderStatus}) <> 'REFUNDED'
  AND NOT ${hasShipmentWithFixedDelivery}
)`;
export const hasApprovedCollection = `EXISTS (
  SELECT 1 FROM finance_transactions t WHERE t.order_id=o.id AND t.approved_at IS NOT NULL
)`;
export const hasPackedOrder = `EXISTS (
  SELECT 1 FROM packing_sessions pk JOIN picking_sessions ps ON ps.id=pk.picking_session_id
  WHERE ps.order_id=o.id AND pk.packed_at IS NOT NULL
)`;
export const hasCommittedInvoice = `EXISTS (
  SELECT 1 FROM order_invoices i WHERE i.order_id=o.id AND i.provider_status IN ('PENDING_PROVIDER','ISSUED')
)`;
export const orderPriceEditable = `(
  o.archived_at IS NULL
  AND o.sales_channel IN (${sqlValues(editableAdminChannels)})
  AND o.status IN (${sqlValues(financialEditStatuses)})
  AND (${reportOrderStatus}) <> 'REFUNDED'
  AND NOT ${hasOpenFulfillmentReturn}
  AND EXISTS (SELECT 1 FROM payments p WHERE p.checkout_id=o.checkout_id
    AND p.status='PENDING' AND p.provider IN (${sqlValues(manualPaymentProviders)}))
  AND NOT ${hasApprovedCollection}
  AND NOT ${hasPackedOrder}
  AND NOT EXISTS (SELECT 1 FROM picking_sessions ps WHERE ps.order_id=o.id AND ps.status<>'OPEN')
  AND NOT EXISTS (SELECT 1 FROM packing_sessions pk JOIN picking_sessions ps ON ps.id=pk.picking_session_id WHERE ps.order_id=o.id)
  AND NOT ${hasShipmentRecord}
  AND NOT ${hasCommittedInvoice}
)`;
export const confirmedPaytrFailure = `p.provider='paytr' AND p.status='FAILED' AND EXISTS (
  SELECT 1 FROM payment_callbacks cb WHERE cb.provider='paytr' AND cb.event_id=p.provider_reference AND cb.payload->>'status'='failed'
)`;

export const unstartedPanelPaytr = `p.provider='paytr' AND p.status='PENDING' AND p.panel_form_issued IS FALSE`;

const hasConsumedOrderReservation = `EXISTS (
  SELECT 1 FROM stock_reservations sr
  WHERE sr.reference_type='checkout' AND sr.reference_id=o.checkout_id AND sr.status='CONSUMED'
)`;

export const canCancelOrder = `(
  o.archived_at IS NULL
  AND o.sales_channel IN (${sqlValues(manualCancellationChannels)})
  AND o.status IN (${sqlValues(manualCancellationStatuses)})
  AND (${reportOrderStatus}) <> 'REFUNDED'
  AND NOT ${hasOpenFulfillmentReturn}
  AND EXISTS (SELECT 1 FROM payments p WHERE p.checkout_id=o.checkout_id AND (
    (p.provider='dealer_commission' AND p.status='SUCCEEDED') OR
    (o.status='PENDING_PAYMENT' AND ((${confirmedPaytrFailure}) OR (${unstartedPanelPaytr}))) OR
    (p.provider IN (${sqlValues(manualPaymentProviders)}) AND p.status='PENDING')
  ))
  AND NOT ${hasApprovedCollection}
  AND NOT ${hasPackedOrder}
  AND NOT ${hasCommittedInvoice}
  AND NOT ${hasShipmentWithFixedDelivery}
  AND NOT ${hasConsumedOrderReservation}
)`;
