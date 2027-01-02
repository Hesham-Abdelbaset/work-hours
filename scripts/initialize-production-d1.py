"""Initialize a NEW, verified production D1. Only schema migrations, never deployment.

Requires the protected release job and user-reviewed resource ID. Refuses legacy,
Preview, mismatched, or nonempty databases. No credentials or row data logged.
"""
import json
import os
import pathlib
import re
import runpy
import shutil
import subprocess
import tempfile
import uuid

ROOT = pathlib.Path(__file__).resolve().parent.parent
PROD_DB = "work-hours-production"
PROTECTED_IDS = {"f8fbb851-7f12-4e56-a6f2-ae76af8594b8", "5c6d2120-8e94-439c-ac0c-6d2d61763f03"}
REQUIRED_TABLES = {"account_users", "account_sessions", "account_devices", "account_licenses",
                   "licenses", "reminder_subscriptions", "google_play_purchases", "google_play_voided"}
audit = runpy.run_path(str(ROOT / "scripts/audit-production-cloudflare.py"))

def reject(message):
    raise SystemExit("STOP: " + message)

def get_verified_target():
    if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("GITHUB_REF") != "refs/heads/release":
        reject("Run only in the approved GitHub release workflow")
    if os.environ.get("PRODUCTION_ORIGIN") != "https://workhours.itsheco.com":
        reject("Approved production origin differs")
    if os.environ.get("PRODUCTION_R2_BUCKET") != "work-hours-backups-production":
        reject("Approved production backup bucket differs")
    account = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "")
    dbid = os.environ.get("PRODUCTION_D1_DATABASE_ID", "")
    token = os.environ.get("CLOUDFLARE_AUDIT_TOKEN", "")
    migration = os.environ.get("CLOUDFLARE_API_TOKEN", "")
    if not re.fullmatch(r"[a-fA-F0-9]{32}", account) or not (token and migration):
        reject("Missing Cloudflare account, read-only audit token or D1 migration token")
    if token == migration:
        reject("Audit and migration credentials must be separate")
    try:
        valid = str(uuid.UUID(dbid)) == dbid
    except ValueError:
        valid = False
    if not valid or dbid in PROTECTED_IDS:
        reject("Invalid D1 ID or known legacy/Preview D1 ID")
    try:
        detail = audit["request_json"](token, "Verify selected production D1",
                                        f"/accounts/{account}/d1/database/{dbid}").get("result")
    except audit["AuditError"] as exc:
        reject(str(exc))
    if not isinstance(detail, dict) or detail.get("uuid") != dbid or detail.get("name") != PROD_DB:
        reject("Cloudflare did not confirm exact ID and production D1 name")
    # Also check the write credential itself resolves the same authorized account and ID.
    try:
        under_write_token = audit["request_json"](migration, "Verify migration credential",
                                                     f"/accounts/{account}/d1/database/{dbid}").get("result")
    except audit["AuditError"] as exc:
        reject(str(exc))
    if not isinstance(under_write_token, dict) or under_write_token.get("uuid") != dbid or under_write_token.get("name") != PROD_DB:
        reject("Migration credential did not resolve the same production D1")
    print("Verified exact D1 target using both credentials; Preview and legacy are excluded.", flush=True)
    return dbid

def command(config, subcommand, *extra, as_json=False):
    binary = ROOT / "node_modules/.bin/wrangler"
    if not binary.is_file():
        reject("Repository-pinned Wrangler missing")
    args = [str(binary), "d1", *subcommand, "DB", "--remote", "--config", str(config), *extra]
    if as_json:
        args.append("--json")
    env = dict(os.environ)
    # Wrangler needs only the D1 migration credential, not the separate read token.
    env.pop("CLOUDFLARE_AUDIT_TOKEN", None)
    env["WRANGLER_SEND_METRICS"] = "false"
    proc = subprocess.run(args, cwd=ROOT, env=env, capture_output=True, text=True, timeout=240)
    if proc.returncode:
        # Never log raw response bodies or environment values.
        reject(f"Wrangler {' '.join(subcommand)} failed (exit {proc.returncode}); review before retrying.")
    if as_json:
        try:
            result = json.loads(proc.stdout)
            if not isinstance(result, list) or len(result) != 1 or result[0].get("success") is not True:
                reject("D1 did not confirm a successful schema query")
            return result[0]["results"]
        except (ValueError, KeyError, TypeError):
            reject("Unexpected D1 JSON response; do not continue")

def list_tables(config):
    rows = command(config, ["execute"], "--command",
                   "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY name;",
                   as_json=True)
    if not isinstance(rows, list) or any(not isinstance(row, dict) or not isinstance(row.get("name"), str) for row in rows):
        reject("Unexpected schema response; do not migrate")
    return {row["name"] for row in rows}

def main():
    dbid = get_verified_target()
    migrations = sorted((ROOT / "migrations").glob("*.sql"))
    if not migrations:
        reject("No checked-in migrations found")
    with tempfile.TemporaryDirectory(prefix="work-hours-production-db-") as scratch:
        scratch = pathlib.Path(scratch)
        shutil.copytree(ROOT / "migrations", scratch / "migrations")
        config = scratch / "wrangler.toml"
        # This is a migration-only config: no Worker main/assets, R2 binding, or routes.
        config.write_text(
            'name = "work-hours-production-migration-only"\n'
            'compatibility_date = "2026-12-04"\n'
            'workers_dev = false\npreview_urls = false\n'
            '[[d1_databases]]\nbinding = "DB"\n'
            'database_name = "work-hours-production"\n'
            f'database_id = "{dbid}"\n'
            'migrations_dir = "migrations"\n', encoding="utf-8")
        before = list_tables(config)
        if before:
            reject("Production D1 contains schema already (including migration bookkeeping). No write attempted. Review first.")
        print("Verified production D1 has no application tables. Beginning approved schema initialization.", flush=True)
        command(config, ["migrations", "apply"])
        counts = command(config, ["execute"], "--command", "SELECT count(*) AS applied FROM d1_migrations;", as_json=True)
        if not isinstance(counts, list) or len(counts) != 1 or counts[0].get("applied") != len(migrations):
            reject("Migration count differs. Database may be partially initialized; do not retry automatically.")
        after = list_tables(config)
        if not REQUIRED_TABLES <= after:
            reject("Expected schema is incomplete. Do not deploy or retry automatically.")
        print(f"SUCCESS: {len(migrations)} migrations recorded, required production tables verified. No Worker or domain deployed.", flush=True)

if __name__ == "__main__":
    try:
        main()
    except subprocess.TimeoutExpired:
        reject("Wrangler timed out; database may be partially initialized. Inspect before retrying.")
