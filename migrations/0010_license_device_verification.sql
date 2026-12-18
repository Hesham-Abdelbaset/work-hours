-- Track the last license state actually confirmed by each client device.
-- Existing activation rows and device mappings are intentionally preserved.
ALTER TABLE activations ADD COLUMN last_status TEXT NOT NULL DEFAULT 'pending';
