-- Customer and manual-sale details for developer-issued licenses.
ALTER TABLE licenses ADD COLUMN recipient_phone TEXT;
ALTER TABLE licenses ADD COLUMN recipient_email TEXT;
ALTER TABLE licenses ADD COLUMN issue_type TEXT NOT NULL DEFAULT 'gift';
ALTER TABLE licenses ADD COLUMN amount REAL;
ALTER TABLE licenses ADD COLUMN currency TEXT NOT NULL DEFAULT 'AED';
ALTER TABLE licenses ADD COLUMN order_reference TEXT;
ALTER TABLE licenses ADD COLUMN customer_notes TEXT;

CREATE INDEX IF NOT EXISTS idx_gift_phone ON licenses(source, recipient_phone);
CREATE INDEX IF NOT EXISTS idx_gift_email ON licenses(source, recipient_email);
CREATE INDEX IF NOT EXISTS idx_gift_order ON licenses(source, order_reference);
