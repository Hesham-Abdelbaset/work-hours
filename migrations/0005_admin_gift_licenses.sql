-- Developer-issued gift licenses and protected dashboard security records.
ALTER TABLE licenses ADD COLUMN source TEXT NOT NULL DEFAULT 'paddle';
ALTER TABLE licenses ADD COLUMN recipient_label TEXT;

CREATE TABLE IF NOT EXISTS admin_login_attempts (
  ip_hash TEXT PRIMARY KEY,
  window_started_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER
);

CREATE TABLE IF NOT EXISTS admin_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  subject TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_licenses_source_created
  ON licenses(source, created_at DESC);
