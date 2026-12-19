-- New licensing control-center foundation.
-- Additive only: legacy license, activation, Paddle, reminder, and backup tables remain intact.
PRAGMA foreign_keys = ON;

-- One row per license/device relationship. This becomes the normalized device registry.
CREATE TABLE IF NOT EXISTS license_devices (
  license_hash TEXT NOT NULL,
  device_hash TEXT NOT NULL,
  binding_status TEXT NOT NULL DEFAULT 'bound'
    CHECK (binding_status IN ('bound', 'removed', 'transferred')),
  activated_at INTEGER NOT NULL,
  last_verified_at INTEGER,
  last_verified_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (last_verified_status IN ('pending', 'licensed', 'revoked', 'not_bound')),
  last_heartbeat_at INTEGER,
  device_label TEXT,
  user_agent TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (license_hash, device_hash),
  FOREIGN KEY (license_hash) REFERENCES licenses(license_hash) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_license_devices_device
  ON license_devices(device_hash, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_license_devices_license_status
  ON license_devices(license_hash, binding_status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_license_devices_heartbeat
  ON license_devices(last_heartbeat_at DESC);

-- Immutable operational journal. State snapshots make every admin/client/payment action reviewable.
CREATE TABLE IF NOT EXISTS license_control_events (
  event_id TEXT PRIMARY KEY,
  license_hash TEXT,
  device_hash TEXT,
  event_type TEXT NOT NULL,
  actor_type TEXT NOT NULL
    CHECK (actor_type IN ('admin', 'client', 'paddle', 'system')),
  actor_id TEXT,
  outcome TEXT NOT NULL DEFAULT 'success'
    CHECK (outcome IN ('success', 'failure', 'pending')),
  previous_state_json TEXT,
  new_state_json TEXT,
  details_json TEXT,
  correlation_id TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (license_hash) REFERENCES licenses(license_hash) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_license_control_events_license_time
  ON license_control_events(license_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_license_control_events_device_time
  ON license_control_events(device_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_license_control_events_type_time
  ON license_control_events(event_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_license_control_events_correlation
  ON license_control_events(correlation_id);

-- Commands are persisted before live delivery. WebSocket delivery will be an optimization;
-- clients can always reconcile pending commands against the authoritative server state.
CREATE TABLE IF NOT EXISTS license_device_commands (
  command_id TEXT PRIMARY KEY,
  license_hash TEXT NOT NULL,
  device_hash TEXT,
  command_type TEXT NOT NULL
    CHECK (command_type IN ('revoke', 'reactivate', 'remove_device', 'transfer')),
  delivery_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (delivery_status IN ('pending', 'sent', 'acknowledged', 'failed', 'expired')),
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  acknowledged_at INTEGER,
  result_json TEXT,
  FOREIGN KEY (license_hash) REFERENCES licenses(license_hash) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_license_device_commands_pending
  ON license_device_commands(delivery_status, created_at);
CREATE INDEX IF NOT EXISTS idx_license_device_commands_device
  ON license_device_commands(device_hash, created_at DESC);

-- Paddle adjustments are kept separately from the immutable original order amount.
CREATE TABLE IF NOT EXISTS license_payment_adjustments (
  adjustment_id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  adjustment_type TEXT NOT NULL,
  status TEXT NOT NULL,
  amount TEXT,
  currency_code TEXT,
  occurred_at TEXT,
  paddle_event_id TEXT,
  recorded_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_license_payment_adjustments_transaction
  ON license_payment_adjustments(transaction_id, recorded_at DESC);

-- Preserve current device mappings when introducing the normalized registry.
INSERT OR IGNORE INTO license_devices (
  license_hash, device_hash, binding_status, activated_at,
  last_verified_at, last_verified_status, last_heartbeat_at,
  created_at, updated_at
)
SELECT
  a.license_hash,
  a.device_hash,
  'bound',
  a.activated_at,
  CASE WHEN a.last_seen_at > 0 THEN a.last_seen_at ELSE NULL END,
  CASE WHEN a.last_status IN ('licensed', 'revoked') THEN a.last_status ELSE 'pending' END,
  (SELECT MAX(h.last_seen_at)
   FROM device_heartbeats h
   WHERE h.license_hash = a.license_hash AND h.device_hash = a.device_hash),
  a.activated_at,
  CASE WHEN a.last_seen_at > 0 THEN a.last_seen_at ELSE a.activated_at END
FROM activations a;
