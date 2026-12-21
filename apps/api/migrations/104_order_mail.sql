-- Only new events are enqueued. No historical backfill.
ALTER TABLE notifications ADD COLUMN email_order_id uuid REFERENCES orders(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX order_mail_once ON notifications(email_order_id,template_code,lower(recipient))
 WHERE email_order_id IS NOT NULL;

CREATE FUNCTION order_mail_recipients(oid uuid) RETURNS TABLE(address text) LANGUAGE sql STABLE AS $$
 WITH addresses AS (
   SELECT cs.contact_email::text AS email FROM orders o JOIN checkout_sessions cs ON cs.id=o.checkout_id WHERE o.id=oid
   UNION ALL
   SELECT coalesce(u.email::text,d.contact_email::text) FROM audit_logs l
   JOIN dealers d ON d.id::text=lower(l.metadata->>'dealerId') AND d.archived_at IS NULL AND d.status='ACTIVE'
   LEFT JOIN dealer_user_accounts a ON a.dealer_id=d.id AND a.user_id=l.actor_user_id
   LEFT JOIN users u ON u.id=a.user_id AND u.role='DEALER' AND u.is_active
   WHERE l.entity_type='order' AND l.action='order.dealer.created' AND l.entity_id=oid::text
     AND (u.id IS NOT NULL OR a.user_id IS NULL)
 )
 SELECT DISTINCT lower(trim(email)) FROM addresses
 WHERE length(trim(email))<=254 AND trim(email) ~ '^[^@[:space:],;<>]+@[^@[:space:],;<>]+[.][a-zA-Z]{2,}$'
 AND lower(trim(email)) !~ '(@|[.])(invalid|test|localhost|example|example[.](com|net|org))$'
$$;

CREATE FUNCTION queue_order_mail(oid uuid, event text, track text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE title text;
BEGIN
 title:=CASE event WHEN 'RECEIVED' THEN 'Siparişiniz alındı' WHEN 'PREPARED' THEN 'Siparişiniz hazırlandı'
   WHEN 'SHIPPED' THEN 'Siparişiniz kargoya verildi' WHEN 'DELIVERED' THEN 'Siparişiniz teslim edildi' END;
 INSERT INTO notifications(channel,recipient,template_code,subject,body,status,delivery_mode,next_attempt_at,email_order_id)
 SELECT 'EMAIL',r.address,'TREX_MAIL_'||event,'TREX Tea | '||title||' · '||o.order_number,
   concat_ws(chr(10),'Merhaba,','',title||'.','Sipariş numarası: '||o.order_number,
     CASE WHEN event='SHIPPED' THEN 'Takip numarası: '||track END,
     CASE WHEN event='DELIVERED' THEN 'Bizi tercih ettiğiniz için teşekkür ederiz.' END,
     '','Sorularınız için iletisim@trextea.tr','TREX Tea Müşteri Hizmetleri'),
   'PENDING','BREVO',now(),o.id
 FROM orders o CROSS JOIN order_mail_recipients(oid) r
 WHERE o.id=oid AND o.archived_at IS NULL AND o.status<>'CANCELLED'
 -- Keep the original queue ID and never reopen claimed or delivered messages.
 ON CONFLICT (email_order_id,template_code,lower(recipient)) WHERE email_order_id IS NOT NULL
 DO UPDATE SET body=EXCLUDED.body
 WHERE notifications.status='PENDING' AND notifications.channel='EMAIL'
   AND notifications.delivery_mode='BREVO' AND notifications.template_code='TREX_MAIL_SHIPPED'
   AND notifications.body IS DISTINCT FROM EXCLUDED.body;
END;
$$;
CREATE FUNCTION order_mail_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='orders' THEN
   PERFORM queue_order_mail(NEW.id,'RECEIVED');
 ELSIF TG_TABLE_NAME='picking_sessions' THEN
   IF NEW.status='COMPLETED' AND OLD.status IS DISTINCT FROM NEW.status THEN
     PERFORM queue_order_mail(NEW.order_id,'PREPARED');
   END IF;
 ELSIF NEW.provider<>'mock' AND NEW.tracking_direction_code IS DISTINCT FROM '3'
   AND (NEW.provider<>'aras' OR NEW.tracking_direction_code IN ('1','2')) THEN
   IF NEW.status='DELIVERED' THEN
     PERFORM queue_order_mail(NEW.order_id,'DELIVERED');
   ELSIF NEW.status='IN_TRANSIT' AND trim(NEW.tracking_number) ~ '^[A-Za-z0-9-]{1,64}$'
     AND trim(NEW.tracking_number) IS DISTINCT FROM NEW.provider_reference
     AND NOT EXISTS(SELECT FROM orders WHERE id=NEW.order_id AND order_number=trim(NEW.tracking_number)) THEN
     PERFORM queue_order_mail(NEW.order_id,'SHIPPED',trim(NEW.tracking_number));
   END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER order_mail_received AFTER INSERT ON orders DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION order_mail_event();
CREATE TRIGGER order_mail_prepared AFTER UPDATE OF status ON picking_sessions FOR EACH ROW EXECUTE FUNCTION order_mail_event();
CREATE TRIGGER order_mail_shipping AFTER INSERT OR UPDATE OF status,tracking_number,tracking_direction_code ON shipments
 FOR EACH ROW EXECUTE FUNCTION order_mail_event();
