-- Store the preferred language for scheduled push notifications.
-- Existing subscriptions default to Arabic to preserve their current notification language.
ALTER TABLE reminder_subscriptions
  ADD COLUMN language TEXT NOT NULL DEFAULT 'ar'
  CHECK (language IN ('ar', 'en', 'ur'));
