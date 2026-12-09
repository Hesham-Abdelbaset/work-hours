CREATE TABLE IF NOT EXISTS reminder_subscriptions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  reminder_time TEXT NOT NULL DEFAULT '18:00',
  days_json TEXT NOT NULL DEFAULT '[0,1,2,3,4,5,6]',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  last_sent_date TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reminder_due
  ON reminder_subscriptions(enabled, reminder_time, last_sent_date);

CREATE TABLE IF NOT EXISTS reminder_completions (
  subscription_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  completed_at INTEGER NOT NULL,
  PRIMARY KEY (subscription_id, work_date),
  FOREIGN KEY (subscription_id) REFERENCES reminder_subscriptions(id) ON DELETE CASCADE
);
