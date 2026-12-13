-- One-time email login codes for the developer dashboard.
CREATE TABLE IF NOT EXISTS admin_email_codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
