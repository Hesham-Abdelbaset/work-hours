"""Verify all checked-in migrations on a brand-new, disposable SQLite database.

No application accounts, cloud credentials, network requests or remote DBs.
The accompanying GitHub Action also exercises Wrangler's local D1 runtime.
"""
import pathlib
import sqlite3

REQUIRED_COLUMNS = {
    "account_users": {"user_id", "email", "trial_expires_at", "account_status"},
    "account_sessions": {"session_hash", "user_id", "expires_at", "revoked_at"},
    "account_devices": {"user_id", "device_hash", "binding_status"},
    "account_licenses": {"license_hash", "user_id", "unlinked_at"},
    "licenses": {"license_hash", "source", "status"},
    "reminder_subscriptions": {"token_hash", "timezone", "language"},
    "google_play_purchases": {"purchase_hash", "license_hash", "account_key", "product_id", "status", "acknowledged_at"},
    "google_play_voided": {"purchase_hash", "voided_at"},
}

def main():
    root = pathlib.Path(__file__).resolve().parent.parent
    migrations = sorted((root / "migrations").glob("*.sql"))
    assert migrations, "No migrations were found"
    with sqlite3.connect(":memory:") as db:
        db.execute("PRAGMA foreign_keys = ON")
        for path in migrations:
            try:
                db.executescript(path.read_text(encoding="utf-8"))
            except sqlite3.Error as exc:
                raise RuntimeError(f"Migration failed: {path.name}") from exc
            print(f"PASS {path.name}")
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",), "Database integrity failure"
        assert not db.execute("PRAGMA foreign_key_check").fetchall(), "Foreign-key violations"
        for table, expected in REQUIRED_COLUMNS.items():
            columns = {r[1] for r in db.execute(f'PRAGMA table_info("{table}")')}
            assert expected <= columns, f"Missing required columns in {table}"
        for table in ("account_users", "account_sessions", "account_devices", "licenses", "google_play_purchases", "google_play_voided"):
            assert db.execute(f'SELECT count(*) FROM "{table}"').fetchone() == (0,), f"New database contains unexpected records: {table}"
        print(f"Verified {len(migrations)} migrations, schema, referential integrity and no account or purchase data.")
if __name__ == "__main__":
    main()
