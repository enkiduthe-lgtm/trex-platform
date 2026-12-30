CREATE TABLE aras_finance (
 shipment_id uuid PRIMARY KEY REFERENCES shipments(id),
 reference text NOT NULL,
 details jsonb,
 checked_at timestamptz NOT NULL DEFAULT now(),
 received_at timestamptz,
 issue text,
 settlement_id uuid REFERENCES carrier_settlements(id),
 matched_details jsonb,
 matched_by uuid REFERENCES users(id),
 matched_at timestamptz,
 CHECK ((settlement_id IS NULL)=(matched_at IS NULL)),
 CHECK ((settlement_id IS NULL)=(matched_details IS NULL))
);
CREATE INDEX aras_finance_settlement ON aras_finance(settlement_id) WHERE settlement_id IS NOT NULL;
