ALTER TABLE marketplace_connections
  ADD COLUMN IF NOT EXISTS connection_status text NOT NULL DEFAULT 'NOT_TESTED'
    CHECK (connection_status IN ('NOT_TESTED', 'CONNECTED', 'INVALID_CREDENTIALS', 'RATE_LIMITED', 'PROVIDER_ERROR', 'REQUEST_REJECTED', 'TIMEOUT')),
  ADD COLUMN IF NOT EXISTS connection_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS connection_http_status integer CHECK (connection_http_status BETWEEN 100 AND 599);
