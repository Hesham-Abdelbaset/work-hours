PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS trials (
  device_hash TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS licenses (
  license_hash TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  max_devices INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  note TEXT
);

CREATE TABLE IF NOT EXISTS activations (
  license_hash TEXT NOT NULL,
  device_hash TEXT NOT NULL,
  activated_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  recovery_hash TEXT NOT NULL,
  PRIMARY KEY (license_hash, device_hash),
  FOREIGN KEY (license_hash) REFERENCES licenses(license_hash) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_activations_device ON activations(device_hash);
