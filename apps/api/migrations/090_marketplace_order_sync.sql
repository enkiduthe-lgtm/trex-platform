CREATE TABLE marketplace_order_sync_settings (
  provider text NOT NULL REFERENCES marketplace_connections(provider),
  environment text NOT NULL,
  account_key char(64) NOT NULL,
  interval_minutes integer NOT NULL DEFAULT 0 CHECK (interval_minutes IN (0, 5, 15, 30, 60)),
  last_attempt_at timestamptz,
  last_success_at timestamptz,
  PRIMARY KEY (provider, environment, account_key)
);

CREATE TABLE marketplace_order_inbox (
  provider text NOT NULL,
  environment text NOT NULL,
  account_key char(64) NOT NULL,
  external_id text NOT NULL,
  order_number text NOT NULL,
  package_number text,
  remote_status text,
  ordered_at timestamptz,
  sku text,
  product_name text,
  quantity integer NOT NULL CHECK (quantity > 0),
  tracking_code text,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, environment, account_key, external_id),
  FOREIGN KEY (provider, environment, account_key)
    REFERENCES marketplace_order_sync_settings(provider, environment, account_key)
);
CREATE INDEX marketplace_order_inbox_recent ON marketplace_order_inbox(provider, environment, account_key, received_at DESC);

CREATE TABLE marketplace_order_sync_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider text NOT NULL,
  environment text NOT NULL,
  account_key char(64) NOT NULL,
  source text NOT NULL CHECK (source IN ('MANUAL', 'AUTOMATIC')),
  status text NOT NULL CHECK (status IN ('SUCCEEDED', 'PARTIAL', 'FAILED')),
  imported_count integer NOT NULL CHECK (imported_count >= 0),
  message text,
  finished_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (provider, environment, account_key)
    REFERENCES marketplace_order_sync_settings(provider, environment, account_key)
);
CREATE INDEX marketplace_order_sync_runs_recent ON marketplace_order_sync_runs(provider, environment, account_key, id DESC);
