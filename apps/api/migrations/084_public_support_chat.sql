ALTER TABLE support_tickets
  ADD COLUMN public_token_hash text;

CREATE UNIQUE INDEX support_tickets_public_token_hash_idx
  ON support_tickets(public_token_hash)
  WHERE public_token_hash IS NOT NULL;

CREATE TABLE support_public_rate_limits (
  rate_key text PRIMARY KEY,
  window_started_at timestamptz NOT NULL,
  request_count integer NOT NULL CHECK (request_count > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX support_public_rate_limits_updated_idx
  ON support_public_rate_limits(updated_at);
