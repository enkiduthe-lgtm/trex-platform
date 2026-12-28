-- Keep private payment evidence outside the public product image store.
-- The bank ledger remains the only source of payment confirmation.
CREATE TABLE order_transfer_proofs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id),
  payment_id uuid NOT NULL REFERENCES payments(id),
  uploaded_by uuid NOT NULL REFERENCES users(id),
  revision smallint NOT NULL CHECK (revision BETWEEN 1 AND 5),
  amount numeric(12,2) NOT NULL CHECK (amount >= 0),
  currency char(3) NOT NULL,
  mime text NOT NULL CHECK (mime IN ('application/pdf','image/png','image/jpeg')),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 3145728),
  digest text NOT NULL CHECK (length(digest)=64),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','CHECKED','REPLACE')),
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  reason varchar(300),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id,revision),
  UNIQUE (order_id,digest),
  CHECK ((status='PENDING' AND reviewed_by IS NULL AND reviewed_at IS NULL) OR
         (status<>'PENDING' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)),
  CHECK ((status='REPLACE' AND reason IS NOT NULL AND length(trim(reason))>0)
          OR (status<>'REPLACE' AND reason IS NULL))
);
CREATE INDEX order_transfer_proofs_review ON order_transfer_proofs(created_at,order_id) WHERE status='PENDING';
