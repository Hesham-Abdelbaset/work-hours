-- Purpose-bound account deletion OTP.
ALTER TABLE account_email_challenges ADD COLUMN purpose TEXT NOT NULL DEFAULT 'login' CHECK (purpose IN ('login','account_deletion'));
CREATE INDEX IF NOT EXISTS idx_account_email_challenges_purpose_expiry ON account_email_challenges(purpose,email,expires_at);
