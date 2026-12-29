ALTER TABLE dealer_share_snapshots ADD COLUMN network_award boolean NOT NULL DEFAULT false;
CREATE TABLE dealer_network_awards (
 order_id uuid PRIMARY KEY REFERENCES dealer_share_snapshots(order_id),
 approved_by uuid NOT NULL REFERENCES users(id),
 approved_at timestamptz NOT NULL DEFAULT now(),
 required_cents bigint NOT NULL CHECK(required_cents>0),
 available_cents bigint NOT NULL CHECK(available_cents>=0),
 company_cents bigint NOT NULL CHECK(company_cents=greatest(0,required_cents-available_cents))
);
CREATE UNIQUE INDEX network_award_per_line ON commission_entries(order_item_id,dealer_id)
 WHERE entry_kind='EARN' AND calculation_source='DEALER_NETWORK_V1';
CREATE FUNCTION guard_network_award() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.entry_kind='EARN' AND NEW.dealer_id IS NOT NULL THEN
   IF EXISTS(SELECT 1 FROM dealer_share_snapshots WHERE order_id=NEW.order_id AND network_award) THEN
     IF NEW.calculation_source IS DISTINCT FROM 'DEALER_NETWORK_V1'
       OR NOT EXISTS(SELECT 1 FROM dealer_network_awards WHERE order_id=NEW.order_id)
       THEN RAISE EXCEPTION 'Network commission not approved or incompatible model'; END IF;
   ELSIF NEW.calculation_source='DEALER_NETWORK_V1' THEN RAISE EXCEPTION 'Not a network order';
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER check_network_award BEFORE INSERT ON commission_entries FOR EACH ROW EXECUTE FUNCTION guard_network_award();
