-- Run only in an isolated migrated test database.
BEGIN;
DO $$
DECLARE cart uuid; cs uuid; oid uuid; uid uuid; did uuid; wh uuid;
BEGIN
 INSERT INTO carts(session_key_hash,expires_at) VALUES(gen_random_uuid()::text,now()+interval '1 day') RETURNING id INTO cart;
 INSERT INTO checkout_sessions(cart_id,total_amount,expires_at,contact_email) VALUES(cart,100,now()+interval '1 day','customer@demo.trextea.tr') RETURNING id INTO cs;
 INSERT INTO orders(order_number,checkout_id,total_amount,currency,status) VALUES('20261221-909090',cs,100,'TRY','PROCESSING') RETURNING id INTO oid;
 INSERT INTO users(email,password_hash,role) VALUES('dealer@demo.trextea.tr','test','DEALER') RETURNING id INTO uid;
 INSERT INTO dealers(code,company_name,status) VALUES('TEST-MAIL','Mail','ACTIVE') RETURNING id INTO did;
 INSERT INTO dealer_user_accounts(user_id,dealer_id) VALUES(uid,did);
 INSERT INTO audit_logs(actor_user_id,entity_type,entity_id,action,metadata) VALUES(uid,'order',oid::text,'order.dealer.created',jsonb_build_object('dealerId',did));
 SET CONSTRAINTS order_mail_received IMMEDIATE;
 IF (SELECT count(*) FROM notifications WHERE email_order_id=oid)<>2 THEN RAISE EXCEPTION 'recipient count'; END IF;
 INSERT INTO warehouses(name,code) VALUES('test','MAILTEST') RETURNING id INTO wh;
 INSERT INTO picking_sessions(order_id,warehouse_id) VALUES(oid,wh);
 UPDATE picking_sessions SET status='COMPLETED' WHERE order_id=oid;
 INSERT INTO shipments(order_id,status,provider,tracking_number,tracking_direction_code) VALUES(oid,'IN_TRANSIT','aras','1234567890123','1');
 UPDATE shipments SET status='IN_TRANSIT' WHERE order_id=oid;
 UPDATE notifications SET status='SENT',sent_at=now()
 WHERE email_order_id=oid AND template_code='TREX_MAIL_SHIPPED' AND recipient='dealer@demo.trextea.tr';
 UPDATE shipments SET tracking_number='9876543210123' WHERE order_id=oid;
 IF (SELECT count(*) FROM notifications WHERE email_order_id=oid AND template_code='TREX_MAIL_SHIPPED')<>2
    OR NOT EXISTS(SELECT FROM notifications WHERE email_order_id=oid AND template_code='TREX_MAIL_SHIPPED'
       AND status='PENDING' AND recipient='customer@demo.trextea.tr'
       AND body LIKE '%9876543210123%' AND body NOT LIKE '%1234567890123%')
    OR NOT EXISTS(SELECT FROM notifications WHERE email_order_id=oid AND template_code='TREX_MAIL_SHIPPED'
       AND status='SENT' AND recipient='dealer@demo.trextea.tr' AND body LIKE '%1234567890123%')
 THEN RAISE EXCEPTION 'tracking correction changed delivered mail or missed pending mail'; END IF;
 UPDATE notifications SET status='RETRYING' WHERE email_order_id=oid AND template_code='TREX_MAIL_SHIPPED' AND status='PENDING';
 UPDATE shipments SET tracking_number='1112223334445' WHERE order_id=oid;
 IF NOT EXISTS(SELECT FROM notifications WHERE email_order_id=oid AND template_code='TREX_MAIL_SHIPPED'
       AND status='RETRYING' AND body LIKE '%9876543210123%')
 THEN RAISE EXCEPTION 'tracking correction modified claimed mail'; END IF;
 UPDATE shipments SET status='DELIVERED' WHERE order_id=oid;
 IF (SELECT count(*) FROM notifications WHERE email_order_id=oid)<>8 OR
    (SELECT count(DISTINCT template_code) FROM notifications WHERE email_order_id=oid)<>4 THEN RAISE EXCEPTION 'event count'; END IF;
 UPDATE checkout_sessions SET contact_email='DEALER@demo.trextea.tr' WHERE id=cs;
 IF (SELECT count(*) FROM order_mail_recipients(oid))<>1 THEN RAISE EXCEPTION 'dedupe'; END IF;
 UPDATE users SET is_active=false WHERE id=uid;
 UPDATE checkout_sessions SET contact_email='invalid' WHERE id=cs;
 IF EXISTS(SELECT FROM order_mail_recipients(oid)) THEN RAISE EXCEPTION 'invalid recipient'; END IF;
END $$;
ROLLBACK;
