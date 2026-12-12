ALTER TABLE reminder_subscriptions ADD COLUMN weekly_review_enabled INTEGER NOT NULL DEFAULT 0 CHECK (weekly_review_enabled IN (0, 1));
ALTER TABLE reminder_subscriptions ADD COLUMN weekly_review_time TEXT NOT NULL DEFAULT '10:00';
ALTER TABLE reminder_subscriptions ADD COLUMN weekly_rest_days_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE reminder_subscriptions ADD COLUMN last_weekly_review_sent_date TEXT;

-- The previous reminder configuration was actually the weekly day-off review schedule.
-- Preserve it under the correct schedule and disable normal reminders until the user selects their own days.
UPDATE reminder_subscriptions
SET weekly_review_enabled = CASE WHEN enabled = 1 AND days_json != '[]' THEN 1 ELSE 0 END,
    weekly_review_time = CASE WHEN reminder_time >= '09:00' THEN reminder_time ELSE '10:00' END,
    weekly_rest_days_json = days_json,
    enabled = 0,
    days_json = '[]',
    last_weekly_review_sent_date = last_sent_date,
    last_sent_date = NULL;

DROP INDEX IF EXISTS idx_reminder_due;
CREATE INDEX IF NOT EXISTS idx_reminder_due
  ON reminder_subscriptions(enabled, reminder_time, last_sent_date);
CREATE INDEX IF NOT EXISTS idx_weekly_review_due
  ON reminder_subscriptions(weekly_review_enabled, weekly_review_time, last_weekly_review_sent_date);
