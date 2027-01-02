-- A purchase token is never stored in plaintext. The HMAC account key is pseudonymous.
CREATE TABLE IF NOT EXISTS google_play_purchases (
  purchase_hash TEXT PRIMARY KEY,
  license_hash TEXT NOT NULL UNIQUE,
  account_key TEXT NOT NULL,
  product_id TEXT NOT NULL,
  order_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('active','revoked')),
  acknowledged_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS google_play_voided (
  purchase_hash TEXT PRIMARY KEY,
  voided_at INTEGER NOT NULL
);
