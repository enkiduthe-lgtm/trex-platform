CREATE TABLE campaign_dealer_products (
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  PRIMARY KEY (campaign_id, product_id)
);

CREATE INDEX campaign_dealer_products_by_product
  ON campaign_dealer_products (product_id, campaign_id);
