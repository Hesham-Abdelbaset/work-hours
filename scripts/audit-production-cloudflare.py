"""Read-only Cloudflare discovery for Work Hours production.

Never prints credentials, resource IDs, response bodies, Worker source, DNS values,
database rows, R2 objects, or unrelated resource names. GET requests only.
"""
import fnmatch
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = "https://api.cloudflare.com/client/v4"
HOST = "workhours.itsheco.com"
ZONE = "itsheco.com"
PROD_WORKER = "work-hours"
PREVIEW_WORKER = "work-hours-preview"
DB_NAMES = ("work-hours-production", "work-hours-licenses", "work-hours-licenses-preview")
R2_NAMES = ("work-hours-backups-production", "work-hours-backups", "work-hours-backups-preview")
PREVIEW_DB = "f8fbb851-7f12-4e56-a6f2-ae76af8594b8"
LEGACY_DB = "5c6d2120-8e94-439c-ac0c-6d2d61763f03"

class AuditError(Exception):
    pass

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

def request_json(token, label, path, params=None, headers=None):
    # Paths are derived only from trusted constants and validated resource IDs.
    if not path.startswith("/") or path.startswith("//") or "?" in path or "#" in path:
        raise AuditError(label + ": invalid request path")
    url = BASE + path + ("?" + urllib.parse.urlencode(params) if params else "")
    request = urllib.request.Request(url, method="GET", headers={
        "Authorization": "Bearer " + token, "Accept": "application/json", **(headers or {})
    })
    try:
        with urllib.request.build_opener(NoRedirect).open(request, timeout=30) as response:
            payload = json.load(response)
    except urllib.error.HTTPError as exc:
        raise AuditError(f"{label}: HTTP {exc.code} (no response body logged)") from None
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        raise AuditError(label + ": request failed or invalid JSON (no response body logged)") from None
    if not isinstance(payload, dict) or payload.get("success") is not True:
        raise AuditError(label + ": Cloudflare did not confirm success")
    return payload

def list_pages(fetch, label, path, params=None):
    result = []
    for page in range(1, 101):
        payload = fetch(label, path, {**(params or {}), "page": page, "per_page": 50})
        rows = payload.get("result")
        if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
            raise AuditError(label + ": unexpected list format")
        result.extend(rows)
        info = payload.get("result_info") or {}
        total_pages = info.get("total_pages")
        total_count = info.get("total_count")
        if isinstance(total_pages, int) and total_pages >= 0:
            if page >= total_pages:
                return result
        elif isinstance(total_count, int) and total_count >= 0:
            if len(result) >= total_count:
                return result
        elif len(rows) < 50:
            return result
        if not rows:
            raise AuditError(label + ": inconsistent pagination")
    raise AuditError(label + ": pagination limit reached; absence not confirmed")

def r2_buckets(fetch, account):
    result = []
    cursor = None
    seen = set()
    for _ in range(100):
        params = {"name_contains": "work-hours", "per_page": 100}
        if cursor:
            params["cursor"] = cursor
        payload = fetch("R2 default jurisdiction", f"/accounts/{account}/r2/buckets", params)
        rows = (payload.get("result") or {}).get("buckets")
        if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
            raise AuditError("R2: unexpected list format")
        result.extend(rows)
        cursor = (payload.get("result_info") or {}).get("cursor")
        if not cursor:
            return result
        if not isinstance(cursor, str) or cursor in seen:
            raise AuditError("R2: inconsistent cursor; absence not confirmed")
        seen.add(cursor)
    raise AuditError("R2: page limit reached")

def matching_route(pattern):
    if not isinstance(pattern, str):
        return False
    host = pattern.lower().split("://")[-1].split("/")[0]
    return fnmatch.fnmatchcase(HOST, host)

def classify_worker(name):
    if name == PROD_WORKER:
        return "planned Work Hours production Worker"
    if name == PREVIEW_WORKER:
        return "Preview Worker"
    if not name:
        return "no script"
    return "another Worker"

def present(rows, name, field="name"):
    return any(row.get(field) == name for row in rows)

def display_presence(name, found):
    print(f"{name}: {'EXISTS' if found else 'NOT FOUND'}")

def main():
    account = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip()
    token = os.environ.get("CLOUDFLARE_AUDIT_TOKEN", "").strip()
    if not re.fullmatch(r"[0-9a-fA-F]{32}", account) or not token:
        raise AuditError("Missing or invalid production environment secrets; no requests made")
    def fetch(label, path, params=None, headers=None):
        return request_json(token, label, path, params, headers)

    print("Cloudflare inventory | GET only | no deploy, mutations, row queries, or object access")
    errors = []
    def check(label, callback):
        try:
            return callback()
        except AuditError as exc:
            errors.append(label)
            print(f"INCOMPLETE {exc}")
            return None

    workers = check("Workers", lambda: list_pages(fetch, "Workers", f"/accounts/{account}/workers/workers"))
    if workers is not None:
        print("WORKERS")
        for name in (PROD_WORKER, PREVIEW_WORKER):
            display_presence(name, present(workers, name))

    dbs = check("D1", lambda: list_pages(fetch, "D1", f"/accounts/{account}/d1/database"))
    if dbs is not None:
        print("D1 DATABASES (metadata only)")
        for name in DB_NAMES:
            display_presence(name, present(dbs, name))
        for row in dbs:
            if row.get("name") == DB_NAMES[0]:
                db_id = row.get("uuid")
                if db_id == PREVIEW_DB:
                    print("STOP: production name matches known Preview database")
                elif db_id == LEGACY_DB:
                    print("STOP: production name matches known legacy database")
                else:
                    print("Production-named database requires ownership and emptiness review before use")
        print("Known Preview database ID visible: " + ("YES" if any(r.get("uuid") == PREVIEW_DB for r in dbs) else "NO"))
        print("Known legacy database ID visible: " + ("YES" if any(r.get("uuid") == LEGACY_DB for r in dbs) else "NO"))

    buckets = check("R2", lambda: r2_buckets(fetch, account))
    if buckets is not None:
        print("R2 BUCKETS (default jurisdiction; metadata only)")
        for name in R2_NAMES:
            display_presence(name, present(buckets, name))

    domains = check("Worker custom domains", lambda: list_pages(fetch, "Worker custom domains", f"/accounts/{account}/workers/domains", {"hostname": HOST}))
    if domains is not None:
        target_domains = [d for d in domains if str(d.get("hostname", "")).lower() == HOST]
        print(f"CUSTOM DOMAIN {HOST}: {len(target_domains)} matching binding(s)")
        for d in target_domains:
            print("Target: " + classify_worker(d.get("service")) + "; enabled: " + ("YES" if d.get("enabled") is True else "NO/UNCONFIRMED"))

    zones = check("Zone", lambda: list_pages(fetch, "Zone", "/zones", {"name": ZONE, "account.id": account}))
    if zones is not None:
        matches = [z for z in zones if z.get("name") == ZONE and (z.get("account") or {}).get("id") == account]
        if len(matches) != 1 or not re.fullmatch(r"[a-fA-F0-9]{32}", str(matches[0].get("id"))):
            errors.append("zone")
            print("INCOMPLETE: exactly one owned zone could not be confirmed")
        else:
            zone = matches[0]
            zid = zone["id"]
            print(f"ZONE {ZONE}: " + ("ACTIVE" if zone.get("status") == "active" else "NON-ACTIVE/UNCONFIRMED"))
            for name, label in ((HOST, "exact hostname"), ("*." + ZONE, "wildcard hostname")):
                dns = check("DNS " + label, lambda: list_pages(fetch, "DNS " + label, f"/zones/{zid}/dns_records", {"name": name}))
                if dns is not None:
                    matches = [d for d in dns if d.get("name") == name]
                    print("DNS " + label + f": {len(matches)} record(s); types: " + (", ".join(sorted({d["type"] for d in matches if d.get("type") in {"A", "AAAA", "CNAME", "TXT", "MX", "CAA", "HTTPS", "NS", "SRV", "SVCB", "PTR", "TLSA"}})) or "none/other"))
            routes = check("Worker routes", lambda: list_pages(fetch, "Worker routes", f"/zones/{zid}/workers/routes"))
            if routes is not None:
                route_matches = [r for r in routes if matching_route(r.get("pattern"))]
                print(f"Worker routes potentially covering {HOST}: {len(route_matches)}")
                for r in route_matches:
                    print("Route target: " + classify_worker(r.get("script")))

    if errors:
        print("AUDIT INCOMPLETE: " + ", ".join(errors) + ". Do not assume missing resources are available.")
        return 1
    print("AUDIT COMPLETE: read-only inventory recorded; manual review required before provisioning or deploying.")
    return 0

if __name__ == "__main__":
    try:
        sys.exit(main())
    except AuditError as exc:
        print("AUDIT STOPPED: " + str(exc))
        sys.exit(1)
