-- A link is shown only at creation. A pending application consumes it in the same transaction.
CREATE TABLE dealer_team_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id uuid NOT NULL REFERENCES dealers(id),
  token_hash text NOT NULL UNIQUE CHECK (length(token_hash)=64),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days',
  revoked_at timestamptz,
  used_at timestamptz,
  application_id uuid UNIQUE REFERENCES dealers(id),
  CHECK (expires_at>created_at),
  CHECK ((used_at IS NULL)=(application_id IS NULL)),
  CHECK (used_at IS NULL OR revoked_at IS NULL),
  CHECK (application_id<>parent_id)
);
CREATE INDEX dealer_team_invitations_open ON dealer_team_invitations(parent_id,expires_at)
  WHERE revoked_at IS NULL AND used_at IS NULL;

-- Pilot terms are deliberately separate from accounts, financial entries and payment requests.
-- A change replaces the old amount only when accepted, it never edits an old term.
CREATE TABLE dealer_share_terms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id uuid REFERENCES dealers(id),
  dealer_id uuid NOT NULL REFERENCES dealers(id),
  product_id uuid NOT NULL REFERENCES products(id),
  unit_cents bigint NOT NULL CHECK (unit_cents BETWEEN 0 AND 9999999999),
  proposed_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL DEFAULT 'OFFERED' CHECK (state IN ('OFFERED','DECLINED','WITHDRAWN','ACCEPTED','ENDED')),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  ended_at timestamptz,
  CHECK (parent_id<>dealer_id),
  CHECK ((state='OFFERED')=(decided_at IS NULL)),
  CHECK ((decided_by IS NULL)=(decided_at IS NULL)),
  CHECK ((state='ENDED')=(ended_at IS NOT NULL))
);
CREATE UNIQUE INDEX dealer_share_terms_current ON dealer_share_terms(dealer_id, product_id, state)
  WHERE state IN ('ACCEPTED','OFFERED');
CREATE INDEX dealer_share_terms_direct ON dealer_share_terms(parent_id,product_id,dealer_id)
  WHERE state IN ('ACCEPTED','OFFERED');
CREATE INDEX dealer_share_terms_history ON dealer_share_terms(dealer_id,created_at DESC);
