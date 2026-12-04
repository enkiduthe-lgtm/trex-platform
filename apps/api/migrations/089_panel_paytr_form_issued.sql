-- NULL preserves the unknown issuance state of existing orders and external checkout payments.
ALTER TABLE payments ADD COLUMN panel_form_issued boolean;
