-- Account identity foundation for mandatory email sign-in.
-- Additive only: existing licenses, activations, Paddle orders, trials, and backups remain untouched.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS account_users (
  user_id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email_verified_at INTEGER NOT NULL,
  account_status TEXT NOT NULL DEFAULT 'active'
    CHECK (account_status IN ('active', 'blocked')),
  trial_started_at INTEGER,
  trial_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS account_email_challenges (
  challenge_id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  request_ip_hash TEXT,
  last_sent_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_account_email_challenges_email_created
  ON account_email_challenges(email, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_account_email_challenges_expiry
  ON account_email_challenges(expires_at);

CREATE TABLE IF NOT EXISTS account_sessions (
  session_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER,
  device_hash TEXT,
  user_agent_hash TEXT
);

CREATE INDEX IF NOT EXISTS idx_account_sessions_user_active
  ON account_sessions(user_id, revoked_at, expires_at);

CREATE TABLE IF NOT EXISTS account_devices (
  user_id TEXT NOT NULL,
  device_hash TEXT NOT NULL,
  binding_status TEXT NOT NULL DEFAULT 'bound'
    CHECK (binding_status IN ('bound', 'transferred', 'revoked')),
  device_label TEXT,
  user_agent TEXT,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  transferred_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_hash)
);

CREATE INDEX IF NOT EXISTS idx_account_devices_device
  ON account_devices(device_hash, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_account_devices_user_status
  ON account_devices(user_id, binding_status, last_seen_at DESC);

-- Enforce one currently-bound device per account and one account per bound device.
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_devices_one_bound_per_user
  ON account_devices(user_id) WHERE binding_status = 'bound';
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_devices_one_account_per_device
  ON account_devices(device_hash) WHERE binding_status = 'bound';

-- A license may belong to only one verified account at a time.
-- This table does not create or modify any license entitlement.
CREATE TABLE IF NOT EXISTS account_licenses (
  license_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  link_method TEXT NOT NULL
    CHECK (link_method IN ('paddle_email', 'gift_email', 'admin_assignment', 'migration')),
  linked_at INTEGER NOT NULL,
  linked_by TEXT,
  unlinked_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_account_licenses_user_active
  ON account_licenses(user_id, unlinked_at, linked_at DESC);

CREATE TABLE IF NOT EXISTS account_device_transfers (
  transfer_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  old_device_hash TEXT,
  new_device_hash TEXT NOT NULL,
  transfer_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (transfer_status IN ('pending', 'completed', 'rejected', 'expired')),
  verification_method TEXT NOT NULL DEFAULT 'email_otp',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  completed_at INTEGER,
  details_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_account_device_transfers_user_time
  ON account_device_transfers(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS account_audit_events (
  event_id TEXT PRIMARY KEY,
  user_id TEXT,
  event_type TEXT NOT NULL,
  actor_type TEXT NOT NULL
    CHECK (actor_type IN ('user', 'admin', 'system', 'paddle')),
  actor_id TEXT,
  outcome TEXT NOT NULL DEFAULT 'success'
    CHECK (outcome IN ('success', 'failure', 'pending')),
  details_json TEXT,
  correlation_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_account_audit_events_user_time
  ON account_audit_events(user_id, created_at DESC);
