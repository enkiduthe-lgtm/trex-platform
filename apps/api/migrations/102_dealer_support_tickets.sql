ALTER TABLE support_tickets ADD COLUMN dealer_id uuid REFERENCES dealers(id);
CREATE INDEX support_tickets_dealer_idx ON support_tickets(dealer_id,updated_at DESC) WHERE dealer_id IS NOT NULL;
