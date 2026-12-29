CREATE TABLE dealer_network_objections (
 reversal_id uuid PRIMARY KEY REFERENCES commission_entries(id),
 dealer_id uuid NOT NULL REFERENCES dealers(id),
 submitted_by uuid NOT NULL REFERENCES users(id),
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 5 AND 500),
 submitted_at timestamptz NOT NULL DEFAULT now(),
 decision text CHECK(decision IN ('ACCEPTED','REJECTED')),
 decided_by uuid REFERENCES users(id),
 decision_note text,
 decided_at timestamptz,
 CHECK ((decision IS NULL AND decided_at IS NULL AND decided_by IS NULL AND decision_note IS NULL)
 OR (decision IS NOT NULL AND decided_at IS NOT NULL AND decided_by IS NOT NULL AND decided_by<>submitted_by
 AND decision_note IS NOT NULL AND length(trim(decision_note)) BETWEEN 5 AND 500))
);
CREATE INDEX network_objection_dealer ON dealer_network_objections(dealer_id,decision);
CREATE INDEX network_objection_queue ON dealer_network_objections(submitted_at) WHERE decision IS NULL;
