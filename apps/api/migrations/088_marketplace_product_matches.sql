CREATE TABLE marketplace_product_matches (
  provider text NOT NULL REFERENCES marketplace_connections(provider),
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  account_key char(64) NOT NULL,
  external_sku varchar(200) NOT NULL,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, environment, account_key, external_sku)
);
CREATE INDEX marketplace_product_matches_product_idx ON marketplace_product_matches(product_id);
