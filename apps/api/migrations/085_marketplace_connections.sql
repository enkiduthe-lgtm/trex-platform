CREATE TABLE marketplace_connections (
  provider text PRIMARY KEY CHECK (provider IN ('HEPSIBURADA', 'N11')),
  environment text CHECK (environment IN ('sandbox', 'production')),
  credentials_ciphertext text,
  credential_fields text[] NOT NULL DEFAULT '{}',
  configured_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX marketplace_connections_updated_idx
  ON marketplace_connections(updated_at DESC);
