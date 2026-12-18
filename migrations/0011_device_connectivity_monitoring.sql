-- Configurable device connectivity monitoring, kept separate from license verification.
CREATE TABLE IF NOT EXISTS admin_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS device_heartbeats (
  license_hash TEXT NOT NULL,
  device_hash TEXT NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (license_hash, device_hash)
);
CREATE INDEX IF NOT EXISTS idx_device_heartbeats_license_seen
  ON device_heartbeats (license_hash, last_seen_at);
