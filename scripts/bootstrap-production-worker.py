"""One-time, owner-approved bootstrap of a private production Worker only.

Never attach a route or hostname, enable a preview URL, change data, or deploy
an existing Worker. No raw credentials, resource IDs or API bodies are logged.
"""
import os
import pathlib
import re
import runpy
import subprocess
import sys
import tempfile
import tomllib
import uuid

HERE = pathlib.Path(__file__).resolve().parent
audit = runpy.run_path(str(HERE / 'audit-production-cloudflare.py'))
AuditError = audit['AuditError']
ROOT = HERE.parent
NAME = 'work-hours-production'
BUCKET = 'work-hours-backups-production'
ORIGIN = 'https://workhours.itsheco.com'


def validate(env):
    account = env.get('CLOUDFLARE_ACCOUNT_ID', '').strip()
    db = env.get('PRODUCTION_D1_DATABASE_ID', '').strip()
    read = env.get('CLOUDFLARE_AUDIT_TOKEN', '').strip()
    write = env.get('CLOUDFLARE_API_TOKEN', '').strip()
    if env.get('GITHUB_ACTIONS') != 'true' or env.get('GITHUB_REF') != 'refs/heads/release':
        raise AuditError('Only the protected release workflow is permitted')
    if env.get('PRODUCTION_RELEASE_ENABLED', '').lower() == 'true' or env.get('WEB_PRODUCTION_READY', '').lower() == 'true':
        raise AuditError('Bootstrap requires public release flags to remain disabled')
    if not re.fullmatch(r'[0-9a-fA-F]{32}', account) or not read or not write or read == write:
        raise AuditError('Missing/invalid separate production credentials')
    if env.get('PRODUCTION_ORIGIN') != ORIGIN or env.get('PRODUCTION_R2_BUCKET') != BUCKET:
        raise AuditError('Unexpected production origin or bucket')
    try:
        if str(uuid.UUID(db)) != db or db in (audit['PREVIEW_DB'], audit['LEGACY_DB']):
            raise ValueError()
    except ValueError:
        raise AuditError('Invalid or protected database ID') from None
    return account, db, read, write


def config_text(db):
    return f'''name = "{NAME}"
main = "worker.js"
compatibility_date = "2026-12-04"
workers_dev = false
preview_urls = false
routes = []
[vars]
PLAY_BILLING_ENABLED = "false"
PLAY_BILLING_ALLOW_TEST_PURCHASES = "false"
PADDLE_ENVIRONMENT = "production"
PADDLE_API_BASE_URL = "https://api.paddle.com"
[assets]
directory = "./production-dist"
binding = "ASSETS"
run_worker_first = ["/api/*"]
[[d1_databases]]
binding = "DB"
database_name = "{NAME}"
database_id = "{db}"
migrations_dir = "migrations"
[[r2_buckets]]
binding = "BACKUPS"
bucket_name = "{BUCKET}"
[[durable_objects.bindings]]
name = "LICENSE_EVENTS"
class_name = "LicenseEventsHub"
[[migrations]]
tag = "v1-license-events"
new_sqlite_classes = ["LicenseEventsHub"]
'''


def require_private_config(config, db):
    c = tomllib.loads(config)
    if c != tomllib.loads(config_text(db)) or c['name'] != NAME or c['workers_dev'] is not False or c['preview_urls'] is not False or c['routes'] != [] or 'triggers' in c:
        raise AuditError('Unsafe bootstrap configuration')
    if len(c['d1_databases']) != 1 or c['d1_databases'][0]['database_id'] != db or c['r2_buckets'] != [{'binding': 'BACKUPS', 'bucket_name': BUCKET}]:
        raise AuditError('Unexpected resource bindings')


def match_worker(fetch, account):
    workers = audit['list_pages'](fetch, 'Worker inventory', f'/accounts/{account}/workers/workers')
    if any(not isinstance(w.get('name'), str) for w in workers):
        raise AuditError('Unknown Worker inventory format')
    return [w for w in workers if w['name'] == NAME]


def verify_storage(fetch, account, db):
    detail = fetch('Production D1 identity', f'/accounts/{account}/d1/database/{db}').get('result')
    if not isinstance(detail, dict) or detail.get('uuid') != db or detail.get('name') != NAME:
        raise AuditError('Dedicated D1 identity not confirmed')
    buckets = audit['r2_buckets'](fetch, account)
    if len([b for b in buckets if b.get('name') == BUCKET]) != 1:
        raise AuditError('Dedicated R2 bucket not confirmed')
    root = f'/accounts/{account}/r2/buckets/{BUCKET}/domains'
    managed = fetch('R2 managed endpoint', root + '/managed').get('result')
    custom = fetch('R2 custom domains', root + '/custom').get('result')
    if not isinstance(managed, dict) or managed.get('enabled') is not False or not isinstance(custom, dict) or custom.get('domains') != []:
        raise AuditError('Private R2 endpoint state not confirmed')


def verify_no_routes(fetch, account):
    domains = audit['list_pages'](fetch, 'Custom domains', f'/accounts/{account}/workers/domains')
    if any(d.get('service') == NAME or str(d.get('hostname', '')).lower() == audit['HOST'] for d in domains):
        raise AuditError('Production Worker or hostname already has custom-domain binding')
    zones = audit['list_pages'](fetch, 'Zone', '/zones', {'name': audit['ZONE'], 'account.id': account})
    zones = [z for z in zones if z.get('name') == audit['ZONE'] and (z.get('account') or {}).get('id') == account]
    if len(zones) != 1 or not re.fullmatch(r'[a-fA-F0-9]{32}', str(zones[0].get('id'))) or zones[0].get('status') != 'active':
        raise AuditError('Active intended zone not confirmed')
    zid = zones[0]['id']
    routes = audit['list_pages'](fetch, 'Worker routes', f'/zones/{zid}/workers/routes')
    if any(r.get('script') == NAME or audit['matching_route'](r.get('pattern')) for r in routes):
        raise AuditError('Production Worker or hostname already routed')
    for name in (audit['HOST'], '*.' + audit['ZONE']):
        if any(d.get('name') == name for d in audit['list_pages'](fetch, 'DNS records', f'/zones/{zid}/dns_records', {'name': name})):
            raise AuditError('Hostname or wildcard DNS record already exists')


def verify_private_worker(fetch, account, db):
    if len(match_worker(fetch, account)) != 1:
        raise AuditError('New Worker could not be verified')
    root = f'/accounts/{account}/workers/scripts/{NAME}'
    sub = fetch('Production public endpoints', root + '/subdomain').get('result')
    if not isinstance(sub, dict) or sub.get('enabled') is not False or sub.get('previews_enabled') is not False:
        raise AuditError('Public endpoints not confirmed disabled; halt for manual review')
    settings = fetch('Production bindings', root + '/settings').get('result')
    bindings = settings.get('bindings') if isinstance(settings, dict) else None
    if not isinstance(bindings, list):
        raise AuditError('Worker resource bindings not confirmed')
    def only_binding(name):
        found = [b for b in bindings if isinstance(b, dict) and b.get('name') == name]
        if len(found) != 1:
            raise AuditError('Missing or ambiguous binding: ' + name)
        return found[0]
    d = only_binding('DB')
    r = only_binding('BACKUPS')
    do = only_binding('LICENSE_EVENTS')
    if d.get('type') != 'd1' or (d.get('id') or d.get('database_id')) != db:
        raise AuditError('Worker D1 binding does not match dedicated database')
    if r.get('type') != 'r2_bucket' or r.get('bucket_name') != BUCKET:
        raise AuditError('Worker R2 binding does not match dedicated bucket')
    if do.get('type') != 'durable_object_namespace' or do.get('class_name') != 'LicenseEventsHub' or do.get('script_name') not in (None, '', NAME):
        raise AuditError('Durable Object binding not confirmed local to production')
    verify_no_routes(fetch, account)


def main():
    account, db, read, write = validate(os.environ)
    # No credentials or API response contents passed into logs.
    def fetch(label, path, params=None, headers=None):
        return audit['request_json'](read, label, path, params, headers)
    def fetch_write(label, path, params=None, headers=None):
        return audit['request_json'](write, label, path, params, headers)
    verify_storage(fetch, account, db)
    verify_no_routes(fetch, account)
    if match_worker(fetch, account) or match_worker(fetch_write, account):
        raise AuditError('Existing Worker: refusing to overwrite, no deployment attempted')
    # Both credentials must see the intended resources before any deployment.
    verify_storage(fetch_write, account, db)
    config = config_text(db)
    require_private_config(config, db)
    binary = ROOT / 'node_modules/.bin/wrangler'
    if not binary.is_file() or not (ROOT / 'worker.js').is_file() or not (ROOT / 'production-dist/index.html').is_file():
        raise AuditError('Pinned Wrangler or production asset build missing')
    print('Verified distinct Worker, D1, R2 and absent public domain; bootstrap only.', flush=True)
    # Local transient config, never written to repo or artifact. The config uses no
    # credentials and is deleted even on error. Explicit name and private flags.
    with tempfile.NamedTemporaryFile(mode='w', prefix='.production-private-', suffix='.toml', dir=ROOT, delete=True) as tmp:
        tmp.write(config)
        tmp.flush()
        child_env = {k: v for k, v in os.environ.items() if k not in ('CLOUDFLARE_AUDIT_TOKEN', 'CLOUDFLARE_API_KEY', 'CLOUDFLARE_EMAIL', 'CF_API_TOKEN', 'CF_API_KEY', 'CF_EMAIL')}
        child_env.update(CLOUDFLARE_ACCOUNT_ID=account, CLOUDFLARE_API_TOKEN=write, WRANGLER_SEND_METRICS='false', CI='true')
        cmd = [str(binary), 'deploy', '--config', tmp.name]
        def run(args, phase):
            try:
                result = subprocess.run(args, cwd=ROOT, env=child_env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=600, check=False)
            except (OSError, subprocess.TimeoutExpired):
                raise AuditError(phase + ' interrupted; inspect Worker state before continuing') from None
            if result.returncode != 0:
                raise AuditError(phase + ' failed; output withheld to protect configuration; inspect state before retry')
        run(cmd + ['--dry-run'], 'Dry run')
        print('Wrangler dry run passed; rechecking absence before creation.', flush=True)
        if match_worker(fetch, account) or match_worker(fetch_write, account):
            raise AuditError('Worker exists now, refusing to overwrite')
        verify_no_routes(fetch, account)
        run(cmd, 'Private Worker upload')
    verify_private_worker(fetch, account, db)
    print('SUCCESS: isolated production Worker created; verified D1, R2, and Durable Object bindings. workers.dev and preview URLs disabled; no domain attached, no public launch.')


if __name__ == '__main__':
    try:
        main()
    except AuditError as e:
        print('BOOTSTRAP STOPPED: ' + str(e))
        sys.exit(1)
