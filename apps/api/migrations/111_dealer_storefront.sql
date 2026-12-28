CREATE TABLE dealer_storefronts (
  dealer_id uuid PRIMARY KEY REFERENCES dealers(id),
  token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE dealer_store_visits (
  dealer_id uuid NOT NULL REFERENCES dealer_storefronts(dealer_id),
  day date NOT NULL DEFAULT (now() AT TIME ZONE 'Europe/Istanbul')::date,
  visits bigint NOT NULL DEFAULT 1,
  PRIMARY KEY(dealer_id,day)
);
ALTER TABLE checkout_sessions ADD COLUMN referral_dealer_id uuid REFERENCES dealers(id);
CREATE UNIQUE INDEX dealer_store_single_checkout ON checkout_sessions(cart_id) WHERE referral_dealer_id IS NOT NULL;
CREATE INDEX dealer_store_attribution ON checkout_sessions(referral_dealer_id) WHERE referral_dealer_id IS NOT NULL;
