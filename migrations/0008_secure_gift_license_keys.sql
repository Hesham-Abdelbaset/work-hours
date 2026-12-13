-- Secure, recoverable storage for developer-issued license keys.
-- The plaintext key is never stored; AES-GCM ciphertext is protected by a Worker secret.
CREATE TABLE IF NOT EXISTS admin_gift_issue_requests (
  request_id TEXT PRIMARY KEY,
  license_hash TEXT NOT NULL UNIQUE,
  encrypted_key TEXT NOT NULL,
  key_iv TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (license_hash) REFERENCES licenses(license_hash) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_admin_gift_issue_created
  ON admin_gift_issue_requests(created_at DESC);
