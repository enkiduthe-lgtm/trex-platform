CREATE TABLE n11_listing_sync_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_key char(64) NOT NULL,
  external_sku text NOT NULL,
  product_id uuid NOT NULL REFERENCES products(id),
  quantity integer,
  list_price numeric(12,2),
  sale_price numeric(12,2),
  status text NOT NULL CHECK(status IN ('SENDING','QUEUED','SUCCEEDED','FAILED','UNKNOWN','REVIEWED')),
  task_id text,
  detail text,
  requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX n11_listing_sync_active ON n11_listing_sync_runs(account_key,external_sku)
  WHERE status IN ('SENDING','QUEUED','UNKNOWN');
CREATE INDEX n11_listing_sync_history ON n11_listing_sync_runs(account_key,created_at DESC);
