ALTER TABLE checkout_sessions ADD COLUMN whatsapp_updates_phone text;
ALTER TABLE notifications
  DROP CONSTRAINT IF EXISTS notifications_delivery_mode_check,
  ADD CONSTRAINT notifications_delivery_mode_check
    CHECK (delivery_mode IN ('IN_APP','MOCK','BREVO','WHATSAPP_CLOUD')),
  ADD COLUMN whatsapp_order_id uuid REFERENCES orders(id) ON DELETE CASCADE,
  ADD COLUMN whatsapp_tracking_code text;
CREATE UNIQUE INDEX notifications_whatsapp_order_event
  ON notifications(whatsapp_order_id, template_code) WHERE whatsapp_order_id IS NOT NULL;

CREATE FUNCTION whatsapp_order_phone(raw text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE
    WHEN digits ~ '^905[0-9]{9}$' THEN digits
    WHEN digits ~ '^00905[0-9]{9}$' THEN substring(digits FROM 3)
    WHEN digits ~ '^05[0-9]{9}$' THEN '9' || digits
    WHEN digits ~ '^5[0-9]{9}$' THEN '90' || digits
    WHEN raw ~ '^\+' AND digits ~ '^[1-9][0-9]{7,14}$' THEN digits
  END
  FROM (SELECT regexp_replace(raw,'[^0-9]','','g') AS digits) normalized
  WHERE raw ~ '^[+]?[0-9().[:space:]-]+$'
$$;

CREATE FUNCTION enqueue_order_whatsapp(order_uuid uuid,event_code text,tracking_code text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO notifications(channel, recipient, template_code, subject, body, status, delivery_mode,
    next_attempt_at, whatsapp_order_id, whatsapp_tracking_code)
  SELECT 'WHATSAPP',cs.whatsapp_updates_phone,event_code,
    CASE event_code
      WHEN 'ORDER_PREPARED' THEN 'Siparişiniz hazırlandı'
      WHEN 'ORDER_SHIPPED' THEN 'Siparişiniz kargoya verildi'
      WHEN 'ORDER_DELIVERED' THEN 'Siparişiniz teslim edildi'
    END,
    CASE event_code
      WHEN 'ORDER_PREPARED' THEN 'TREX Tea ' || o.order_number || ' numaralı siparişiniz hazırlandı.'
      WHEN 'ORDER_SHIPPED' THEN 'TREX Tea ' || o.order_number || ' numaralı siparişiniz kargoya verildi. Takip numarası ' || tracking_code || '.'
      WHEN 'ORDER_DELIVERED' THEN 'TREX Tea ' || o.order_number || ' numaralı siparişiniz teslim edildi. Bizi tercih ettiğiniz için teşekkürler.'
    END,
    'PENDING','WHATSAPP_CLOUD',now(),o.id,tracking_code
  FROM orders o JOIN checkout_sessions cs ON cs.id=o.checkout_id
    JOIN order_addresses a ON a.order_id=o.id
  WHERE o.id=order_uuid AND o.archived_at IS NULL AND o.status<>'CANCELLED'
    AND cs.whatsapp_updates_phone=whatsapp_order_phone(a.phone)
  ON CONFLICT (whatsapp_order_id,template_code) WHERE whatsapp_order_id IS NOT NULL DO NOTHING
$$;

CREATE FUNCTION whatsapp_when_prepared() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status AND NEW.status='COMPLETED' THEN
    PERFORM enqueue_order_whatsapp(NEW.order_id,'ORDER_PREPARED');
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER order_whatsapp_prepared AFTER UPDATE OF status ON picking_sessions
  FOR EACH ROW EXECUTE FUNCTION whatsapp_when_prepared();

CREATE FUNCTION whatsapp_when_shipment_changes() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  real_tracking text;
BEGIN
  IF NEW.status NOT IN ('IN_TRANSIT','DELIVERED') OR NEW.tracking_direction_code='3' OR NEW.provider='mock' THEN
    RETURN NEW;
  END IF;
  -- A provider reference or the order number is not a carrier tracking number.
  real_tracking := NULLIF(btrim(NEW.tracking_number),'');
  IF real_tracking IS NOT NULL
     AND real_tracking ~ '^[A-Za-z0-9-]{1,64}$'
     AND real_tracking IS DISTINCT FROM NEW.provider_reference
     AND NOT EXISTS (SELECT 1 FROM orders WHERE id=NEW.order_id AND order_number=real_tracking)
     AND (NEW.provider<>'aras' OR NEW.tracking_direction_code IN ('1','2')) THEN
    PERFORM enqueue_order_whatsapp(NEW.order_id,'ORDER_SHIPPED',real_tracking);
  END IF;
  IF NEW.status='DELIVERED'
     AND (NEW.provider<>'aras' OR NEW.tracking_direction_code IN ('1','2')) THEN
    PERFORM enqueue_order_whatsapp(NEW.order_id,'ORDER_DELIVERED');
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER order_whatsapp_shipment AFTER UPDATE OF status,tracking_number,tracking_direction_code ON shipments
  FOR EACH ROW EXECUTE FUNCTION whatsapp_when_shipment_changes();
