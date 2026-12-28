-- Keeps order-time pilot terms separate from financial entitlements.
CREATE TABLE dealer_share_snapshots (
  order_id uuid PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  seller_id uuid NOT NULL REFERENCES dealers(id),
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  lines jsonb NOT NULL CHECK(jsonb_typeof(lines)='array')
);
