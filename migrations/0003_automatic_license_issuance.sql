-- Link each completed Paddle order to its automatically issued license.
-- The raw license key is never stored in D1.
ALTER TABLE paddle_orders ADD COLUMN license_hash TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_paddle_orders_license_hash
  ON paddle_orders(license_hash)
  WHERE license_hash IS NOT NULL;
