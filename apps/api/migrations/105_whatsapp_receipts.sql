CREATE TABLE whatsapp_receipts (
  wamid text PRIMARY KEY,
  delivery_state text NOT NULL CHECK (delivery_state IN ('sent','delivered','read','failed')),
  received_at timestamptz NOT NULL DEFAULT now()
);
