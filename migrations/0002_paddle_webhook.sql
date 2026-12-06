CREATE TABLE IF NOT EXISTS paddle_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  transaction_id TEXT,
  received_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_paddle_events_transaction
  ON paddle_events(transaction_id);

CREATE TABLE IF NOT EXISTS paddle_orders (
  transaction_id TEXT PRIMARY KEY,
  paddle_customer_id TEXT,
  price_id TEXT NOT NULL,
  currency_code TEXT NOT NULL,
  total_amount TEXT NOT NULL,
  payment_status TEXT NOT NULL CHECK (payment_status = 'completed'),
  purchased_at TEXT,
  license_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (license_status IN ('pending', 'issued', 'revoked')),
  email_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (email_status IN ('pending', 'sent', 'failed')),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_paddle_orders_delivery
  ON paddle_orders(license_status, email_status);
