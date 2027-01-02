"""Fail-closed validation for the separate production Cloudflare config."""
import os
import pathlib
import tomllib
import uuid
from urllib.parse import urlparse

PREVIEW_D1_ID = "f8fbb851-7f12-4e56-a6f2-ae76af8594b8"
LEGACY_D1_ID = "5c6d2120-8e94-439c-ac0c-6d2d61763f03"


def verify(config, origin, approved_bucket, approved_database):
    # Never accept a placeholder template as a deployable config.
    assert "REPLACE_WITH_" not in repr(config), "Resolve all production configuration placeholders"
    parsed = urlparse(origin)
    assert parsed.scheme == "https" and parsed.hostname and not parsed.path.strip("/") and not parsed.query and not parsed.fragment and not parsed.username and not parsed.password and parsed.port is None, "A verified HTTPS production domain is required"
    assert parsed.hostname == "workhours.itsheco.com", "Only the approved official domain is permitted"
    assert config.get("name") == "work-hours-production" and config.get("main") == "worker.js", "Wrong production Worker"
    assert config.get("workers_dev") is False and config.get("preview_urls") is False, "Production must not expose preview URLs"
    assert not config.get("env") and not config.get("route"), "Unexpected environment override"
    assert config.get("routes") == [{"pattern": parsed.hostname, "custom_domain": True}], "Unexpected production routes"
    assets = config.get("assets", {})
    assert assets.get("directory") in ("./production-dist", "production-dist") and assets.get("binding") == "ASSETS", "Use only the prepared asset allowlist"
    assert assets.get("run_worker_first") == ["/api/*"], "API routes must use the Worker"
    assert approved_database and str(uuid.UUID(approved_database)) == approved_database, "Set the approved production D1 ID"
    assert approved_database not in (PREVIEW_D1_ID, LEGACY_D1_ID), "Preview or legacy D1 cannot be approved for the new production Worker"
    dbs = config.get("d1_databases", [])
    assert len(dbs) == 1 and dbs[0].get("binding") == "DB" and dbs[0].get("database_name") == "work-hours-production" and dbs[0].get("database_id") == approved_database, "Wrong production database"
    buckets = config.get("r2_buckets", [])
    assert approved_bucket == "work-hours-backups-production", "Use the dedicated, verified production R2 bucket only"
    assert len(buckets) == 1 and buckets[0].get("binding") == "BACKUPS" and buckets[0].get("bucket_name") == approved_bucket, "Wrong backup bucket"
    durable = config.get("durable_objects", {}).get("bindings", [])
    assert len(durable) == 1 and durable[0].get("name") == "LICENSE_EVENTS" and durable[0].get("class_name") == "LicenseEventsHub" and not durable[0].get("script_name"), "Unexpected Durable Object target"
    variables = config.get("vars", {})
    assert variables.get("PADDLE_ENVIRONMENT") in ("production", "live"), "Production cannot use sandbox payment settings"
    assert variables.get("PADDLE_API_BASE_URL") == "https://api.paddle.com", "Only the production Paddle API is permitted"
    assert str(variables.get("PADDLE_CLIENT_TOKEN", "")).startswith("live_"), "A live Paddle client token is required"
    assert str(variables.get("PADDLE_PRICE_ID", "")).startswith("pri_"), "A production Paddle price ID is required"
    assert variables.get("PLAY_BILLING_ALLOW_TEST_PURCHASES", "false") == "false", "Never allow Google Play test purchases in public production"

if __name__ == "__main__":
    path = pathlib.Path("wrangler.production.toml")
    assert os.environ.get("WEB_PRODUCTION_READY") == "true", "Production Worker, accounts, database, R2 and payment setup are not approved"
    assert path.is_file(), "Separate production configuration must be provisioned and reviewed first"
    verify(tomllib.loads(path.read_text()), os.environ.get("PRODUCTION_ORIGIN", ""), os.environ.get("PRODUCTION_R2_BUCKET", ""), os.environ.get("PRODUCTION_D1_DATABASE_ID", ""))
    print("Verified separate production Worker target")
