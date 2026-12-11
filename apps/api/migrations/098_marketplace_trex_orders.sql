CREATE TABLE marketplace_trex_orders (
  provider text NOT NULL,
  account_key text NOT NULL,
  external_order_number text NOT NULL,
  order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  PRIMARY KEY (provider, account_key, external_order_number),
  UNIQUE (provider, external_order_number),
  UNIQUE (order_id)
);
