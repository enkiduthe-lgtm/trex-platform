CREATE TABLE dealer_bulk_prices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 dealer_id uuid NOT NULL REFERENCES dealers(id),
 product_id uuid NOT NULL REFERENCES products(id),
 kind text NOT NULL CHECK(kind IN ('QUOTE','TIER')),
 quantity int NOT NULL CHECK(quantity BETWEEN 2 AND 100000),
 amount numeric(10,2) NOT NULL CHECK(amount>0),
 created_by uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL CHECK(expires_at>created_at),
 withdrawn_at timestamptz,
 withdrawn_by uuid REFERENCES users(id),
 used_order_id uuid REFERENCES orders(id),
 CHECK(used_order_id IS NULL OR (kind='QUOTE' AND withdrawn_at IS NULL))
);
CREATE INDEX dealer_bulk_open ON dealer_bulk_prices(dealer_id,product_id,expires_at)
 WHERE withdrawn_at IS NULL AND used_order_id IS NULL;
