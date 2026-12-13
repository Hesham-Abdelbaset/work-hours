-- Store only a hash of the buyer's one-time recovery code.
CREATE TABLE IF NOT EXISTS license_recovery_codes (
  license_hash TEXT PRIMARY KEY,
  recovery_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (license_hash) REFERENCES licenses(license_hash) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_license_recovery_hash ON license_recovery_codes(recovery_hash);
INSERT OR IGNORE INTO license_recovery_codes (license_hash, recovery_hash, created_at)
SELECT license_hash, recovery_hash, activated_at FROM activations;
