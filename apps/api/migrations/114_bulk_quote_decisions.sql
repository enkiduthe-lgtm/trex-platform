ALTER TABLE dealer_bulk_prices
 ADD COLUMN decision text CHECK(decision IN ('ACCEPTED','DECLINED')),
 ADD COLUMN decided_at timestamptz,
 ADD COLUMN decided_by uuid REFERENCES users(id),
 ADD CONSTRAINT bulk_reply_consistent CHECK (
   (decision IS NULL AND decided_at IS NULL AND decided_by IS NULL)
   OR (kind='QUOTE' AND decision IS NOT NULL AND decided_at IS NOT NULL AND decided_by IS NOT NULL
       AND (decision='ACCEPTED' OR used_order_id IS NULL)));
