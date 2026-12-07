ALTER TABLE marketplace_order_inbox ADD COLUMN carrier_barcode text;
ALTER TABLE marketplace_order_sync_runs ADD COLUMN operation text NOT NULL DEFAULT 'PULL'
  CHECK (operation IN ('PULL','PREPARE'));
