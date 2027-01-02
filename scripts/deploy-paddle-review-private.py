"""Create the owner-reviewed information-only Worker, initially private.

Never deploy the actual app, add a DNS record, attach a public route, create a
database, mutate data, or overwrite an existing review Worker. No secret values,
raw API responses, resource IDs or unrelated resource names reach the log.
"""
import os
import pathlib
import runpy
import subprocess
import sys
import tomllib

HERE=pathlib.Path(__file__).resolve().parent
ROOT=HERE.parent
REVIEW="work-hours-review"
CONFIG=ROOT/"paddle-review/wrangler.toml"
PUBLIC=ROOT/"paddle-review/public"
EXPECTED_FILES={"index.html","ar/index.html","privacy/index.html","terms/index.html","refund/index.html","contact/index.html","delete-account/index.html","icon.svg","style.css"}
EXPECTED_CONFIG={
    "name": REVIEW,
    "main": "worker.mjs",
    "compatibility_date": "2026-12-04",
    "workers_dev": False,
    "preview_urls": False,
    "routes": [],
    "assets": {"directory":"./public","binding":"ASSETS","run_worker_first":True},
}
m=runpy.run_path(str(HERE/"configure-production-private-mail.py"))
b=m["b"];p=m["p"];a=b["audit"];E=b["AuditError"]


def check_config():
    if tomllib.loads(CONFIG.read_text()) != EXPECTED_CONFIG:
        raise E("Review config differs from the approved static-only private configuration")
    files=set()
    for f in PUBLIC.rglob("*"):
        if f.is_symlink():
            raise E("Unexpected symlink in review public assets")
        if f.is_file():
            files.add(f.relative_to(PUBLIC).as_posix())
    if files!=EXPECTED_FILES:
        raise E("Unexpected review public asset inventory")
    if not (CONFIG.parent/"worker.mjs").is_file():
        raise E("Review Worker source missing")


def read_call(account,token,read):
    return lambda label,path,params=None,headers=None:a["request_json"](
        p["inventory_token"](account,path,token,read),label,path,params,headers)


def review_count(fetch,account):
    workers=a["list_pages"](fetch,"Review Worker inventory",f"/accounts/{account}/workers/workers")
    if any(not isinstance(x.get("name"),str) for x in workers):
        raise E("Worker inventory format not verified")
    return sum(x["name"]==REVIEW for x in workers)


def ensure_unrouted(fetch,account):
    # The existing helper confirms exact hostname, wildcard DNS, production
    # app routes, active zone and current private app are unobstructed.
    b["verify_no_routes"](fetch,account)
    domains=a["list_pages"](fetch,"Review custom domain inventory",f"/accounts/{account}/workers/domains")
    if any(d.get("service")==REVIEW for d in domains):
        raise E("Review Worker already has a custom domain")
    zones=a["list_pages"](fetch,"Review zone inventory","/zones",{"name":a["ZONE"],"account.id":account})
    owned=[z for z in zones if z.get("name")==a["ZONE"] and (z.get("account") or {}).get("id")==account and z.get("status")=="active"]
    if len(owned)!=1:
        raise E("Review zone not verified")
    routes=a["list_pages"](fetch,"Review routes",f"/zones/{owned[0]['id']}/workers/routes")
    if any(r.get("script")==REVIEW or a["matching_route"](r.get("pattern")) for r in routes):
        raise E("Review Worker already has a route or domain conflict")


def verify_review_bindings(settings,secret_rows,subdomain):
    if not isinstance(subdomain,dict) or subdomain.get("enabled") is not False or subdomain.get("previews_enabled") is not False:
        raise E("Review public endpoints not confirmed disabled")
    bindings=settings.get("bindings") if isinstance(settings,dict) else None
    if not isinstance(bindings,list) or len(bindings)>1:
        raise E("Review binding inventory not confirmed static-only")
    # Some settings versions omit the asset binding. No other binding is permitted;
    # local Wrangler smoke tests verify ASSETS is present and usable.
    if any(not isinstance(row,dict) or row.get("name")!="ASSETS" or row.get("type")!="assets" for row in bindings):
        raise E("Review has unexpected non-asset bindings")
    if not isinstance(secret_rows,list) or secret_rows:
        raise E("Review has unexpected secrets")


def verify_existing_app(account,db,read,write):
    data=m["public_data"]()
    _,expected=m["private_config"](db,data)
    m["verify"](account,db,read,write,True,expected)
    for token in (read,write):
        fetch=read_call(account,token,read)
        root=f"/accounts/{account}/workers/scripts/{b['NAME']}"
        settings=fetch("Existing application payment configuration",root+"/settings").get("result")
        bindings=settings.get("bindings") if isinstance(settings,dict) else None
        if not isinstance(bindings,list):
            raise E("Existing application settings not confirmed")
        if any(row.get("name") in ("PADDLE_CLIENT_TOKEN","PADDLE_API_KEY","PADDLE_WEBHOOK_SECRET") for row in bindings if isinstance(row,dict)):
            raise E("Unexpected active Paddle configuration; do not change the official hostname yet")


def verify_state(account,db,read,write,after):
    verify_existing_app(account,db,read,write)
    for token in (read,write):
        fetch=read_call(account,token,read)
        ensure_unrouted(fetch,account)
        count=review_count(fetch,account)
        if not after:
            if count!=0:
                raise E("Review Worker already exists; refusing overwrite")
            continue
        if count!=1:
            raise E("New review Worker identity not confirmed")
        root=f"/accounts/{account}/workers/scripts/{REVIEW}"
        verify_review_bindings(fetch("Review settings",root+"/settings").get("result"),
            fetch("Review secret inventory",root+"/secrets").get("result"),
            fetch("Review endpoint settings",root+"/subdomain").get("result"))


def main():
    account,db,read,write=b["validate"](os.environ)
    check_config()
    binary=ROOT/"node_modules/.bin/wrangler"
    if not binary.is_file():
        raise E("Pinned Wrangler missing")
    verify_state(account,db,read,write,False)
    print("Verified official hostname is unused, production app and storage are private, and review Worker does not exist.",flush=True)
    env={k:v for k,v in os.environ.items() if k not in ("CLOUDFLARE_AUDIT_TOKEN","CLOUDFLARE_API_KEY","CLOUDFLARE_EMAIL","CF_API_TOKEN","CF_API_KEY","CF_EMAIL")}
    env.update(CLOUDFLARE_ACCOUNT_ID=account,CLOUDFLARE_API_TOKEN=write,WRANGLER_SEND_METRICS="false",CI="true")
    cmd=[str(binary),"deploy","--config",str(CONFIG)]
    def run(args,phase):
        try:
            result=subprocess.run(args,cwd=ROOT,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=600,check=False)
        except (OSError,subprocess.TimeoutExpired):
            raise E(phase+" interrupted; inspect Worker state before continuing") from None
        if result.returncode:
            raise E(phase+" failed; protected output omitted; inspect state before retry")
    run(cmd+["--dry-run"],"Review dry run")
    print("Pinned Wrangler dry run passed; rechecking absence before creation.",flush=True)
    verify_state(account,db,read,write,False)
    run(cmd,"Private review Worker creation")
    verify_state(account,db,read,write,True)
    print("SUCCESS: separate work-hours-review Worker created; no non-asset bindings, secrets, routes, workers.dev or preview URL. Actual production app remains private and payments are disabled. Official hostname can be attached manually only to the review Worker.",flush=True)

if __name__=="__main__":
    try:
        main()
    except E as e:
        print("REVIEW DEPLOY STOPPED: "+str(e))
        sys.exit(1)
