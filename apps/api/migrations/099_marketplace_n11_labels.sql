CREATE TABLE marketplace_n11_labels (
  account_key char(64) NOT NULL,
  package_number text NOT NULL CHECK (package_number ~ '^[0-9]{15}$'),
  pdf bytea NOT NULL CHECK (octet_length(pdf) BETWEEN 6 AND 2097152),
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_key, package_number)
);
