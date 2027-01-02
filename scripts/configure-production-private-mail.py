"""Configure the existing private production Worker; never activate a route.
Only the new production Resend secret is added; all cryptographic keys preserved.
"""
import json
import os
import pathlib
import re
import runpy
import subprocess
import sys
import tempfile
import tomllib
import urllib.error
import urllib.request

HERE=pathlib.Path(__file__).resolve().parent
ROOT=HERE.parent
p=runpy.run_path(str(HERE/'check-production-private-keys.py'))
b=p['b']; a=b['audit']; AuditError=b['AuditError']
NAME=b['NAME']
OWNER='itsheco3@gmail.com'
ORIGIN='https://workhours.itsheco.com'
SENDER='Work Hours <licenses@itsheco.com>'

def public_data():
    data=json.loads((ROOT/'config/production-public-keys.json').read_text())
    if set(data) != {'sourceRun','licenseSpki','vapid'} or data['sourceRun'] != 53274575784 or not re.fullmatch(r'MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=',data['licenseSpki']) or not re.fullmatch(r'B[A-Za-z0-9_-]{86}',data['vapid']):
        raise AuditError('Public keys must be the verified production key ceremony output')
    expected=f'const PUBLIC_KEY_SPKI_BASE64 = "{data["licenseSpki"]}";'
    if expected not in (ROOT/'license-client.js').read_text():
        raise AuditError('Release client public key mismatch')
    return data

def private_config(db,data):
    base=b['config_text'](db)
    config=base.replace('[assets]',f'VAPID_PUBLIC_KEY = "{data["vapid"]}"\nVAPID_SUBJECT = "mailto:{OWNER}"\nADMIN_EMAIL = "{OWNER}"\n\n[assets]',1)
    c=tomllib.loads(config); original=tomllib.loads(base)
    add={'VAPID_PUBLIC_KEY':data['vapid'],'VAPID_SUBJECT':'mailto:'+OWNER,'ADMIN_EMAIL':OWNER}
    original['vars'].update(add)
    if c != original or c['routes'] != [] or c['workers_dev'] is not False or c['preview_urls'] is not False or 'triggers' in c:
        raise AuditError('Unsafe private-only configuration')
    return config,c['vars']

def classify_mail_failure(raw,content_type):
    # Only fixed diagnostic labels may reach logs, never raw API response text.
    if b'error code: 1010' in raw.lower():
        return 'gateway client identification rejected (1010)'
    try:
        payload=json.loads(raw)
    except (ValueError,UnicodeError):
        return 'non-JSON gateway response' if 'json' not in content_type.lower() else 'invalid JSON response'
    if not isinstance(payload,dict):
        return 'unexpected response format'
    name=payload.get('name')
    safe_names={'invalid_api_key':'invalid API key','missing_api_key':'missing API key',
        'restricted_api_key':'restricted API key','validation_error':'request or sender validation failed',
        'domain_not_verified':'sender domain not verified','rate_limit_exceeded':'rate limit exceeded',
        'daily_quota_exceeded':'daily quota exceeded','monthly_quota_exceeded':'monthly quota exceeded',
        'not_found':'resource not found','not_authorized':'not authorized','invalid_access':'invalid access'}
    return safe_names.get(name,'unclassified API rejection') if isinstance(name,str) else 'unclassified API rejection'

def mail_test(key,run_id):
    # Only an owner-approved single test message to the project's existing owner.
    if not re.fullmatch(r'\d+',run_id):raise AuditError('Missing reviewed workflow run ID')
    message={'from':SENDER,'to':[OWNER],
        'subject':'Work Hours - Production email verification',
        'text':'The Work Hours production email service has passed its sending test. The production domain is not yet public.'}
    req=urllib.request.Request('https://api.resend.com/emails',data=json.dumps(message).encode(),method='POST',headers={
        'Authorization':'Bearer '+key,'Content-Type':'application/json',\n        'Accept':'application/json','User-Agent':'WorkHours-Production-MailCheck/1.0',
        'Idempotency-Key':'work-hours-production-mail-check-'+run_id})
    try:
        with urllib.request.build_opener(a['NoRedirect']).open(req,timeout=45) as response:
            result=json.load(response)
    except urllib.error.HTTPError as exc:
        try:
            detail=classify_mail_failure(exc.read(8192),exc.headers.get('Content-Type',''))
        except (OSError,ValueError,AttributeError):
            detail='diagnostic unavailable'
        raise AuditError(f'Resend sending test failed: HTTP {exc.code}; {detail}. Response body withheld.') from None
    except (urllib.error.URLError,ValueError,TimeoutError,OSError):
        raise AuditError('Resend sending test interrupted; response withheld') from None
    if not isinstance(result,dict) or not result.get('id'):
        raise AuditError('Resend did not confirm accepting the test message')
    print('Resend accepted one test email to the registered owner; delivery must be confirmed by owner.',flush=True)

def verify(account,db,read,write,after,expected=None):
    for token in (read,write):
        def fetch(label,path,params=None,headers=None):
            return a['request_json'](p['inventory_token'](account,path,token,read),label,path,params,headers)
        b['verify_storage'](fetch,account,db);b['verify_private_worker'](fetch,account,db)
        root=f'/accounts/{account}/workers/scripts/{NAME}'
        rows=fetch('Secret names',root+'/secrets').get('result')
        if not isinstance(rows,list) or any(not isinstance(row,dict) or not isinstance(row.get('name'),str) for row in rows):
            raise AuditError('Secret metadata not confirmed')
        names={row['name'] for row in rows if row.get('type')=='secret_text'}
        if not p['EXPECTED'].issubset(names):
            raise AuditError('All eight existing core encryption keys must be preserved')
        if after:
            if 'RESEND_API_KEY' not in names:
                raise AuditError('Mail secret binding missing after deploy; inspect before retry')
            data=fetch('Public production variables',root+'/settings').get('result')
            bindings=data.get('bindings') if isinstance(data,dict) else None
            if not isinstance(bindings,list):raise AuditError('Public variable bindings not confirmed')
            for name,value in expected.items():
                matched=[row for row in bindings if isinstance(row,dict) and row.get('name')==name and row.get('type')=='plain_text']
                if len(matched)!=1 or matched[0].get('text')!=value:
                    raise AuditError('Public variable not confirmed: '+name)
        elif any(row['name']=='RESEND_API_KEY' for row in rows):
            raise AuditError('Email secret already present; refusing replacement before manual review')

def main():
    account,db,read,write=b['validate'](os.environ)
    key=os.environ.get('PRODUCTION_RESEND_API_KEY','').strip()
    if not re.fullmatch(r're_[A-Za-z0-9_-]{10,200}',key):
        raise AuditError('Missing/invalid dedicated production Resend secret')
    data=public_data();config,expected=private_config(db,data)
    verify(account,db,read,write,False)
    executable=ROOT/'node_modules/.bin/wrangler'
    if not executable.is_file() or not (ROOT/'production-dist/index.html').is_file():
        raise AuditError('Pinned Wrangler or prepared assets missing')
    if (ROOT/'production-dist/license-client.js').read_bytes()!=(ROOT/'license-client.js').read_bytes():
        raise AuditError('Prepared production client key mismatch')
    env={k:v for k,v in os.environ.items() if k not in ('PRODUCTION_RESEND_API_KEY','CLOUDFLARE_AUDIT_TOKEN','CLOUDFLARE_API_KEY','CLOUDFLARE_EMAIL','CF_API_TOKEN','CF_API_KEY','CF_EMAIL')}
    env.update(CLOUDFLARE_ACCOUNT_ID=account,CLOUDFLARE_API_TOKEN=write,WRANGLER_SEND_METRICS='false',CI='true')
    with tempfile.NamedTemporaryFile(mode='w',prefix='.production-mail-private-',suffix='.toml',dir=ROOT) as cfg, tempfile.NamedTemporaryFile(mode='w',prefix='workhours-private-mail-',suffix='.json') as secret:
        cfg.write(config);cfg.flush()
        json.dump({'RESEND_API_KEY':key},secret);secret.flush()
        cmd=[str(executable),'deploy','--config',cfg.name,'--secrets-file',secret.name]
        def run(args,label):
            try:
                out=subprocess.run(args,cwd=ROOT,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=600,check=False)
            except (OSError,subprocess.TimeoutExpired):
                raise AuditError(label+' interrupted; inspect Worker before any retry') from None
            if out.returncode:raise AuditError(label+' failed; output withheld to avoid exposing configuration; inspect Worker before any retry')
        run(cmd+['--dry-run'],'Private deployment dry run')
        print('Private deployment dry run passed.',flush=True)
        mail_test(key,os.environ.get('GITHUB_RUN_ID',''))
        verify(account,db,read,write,False)
        run(cmd,'Private production code and mail configuration')
    verify(account,db,read,write,True,expected)
    print('SUCCESS: production signing client, VAPID public key and mail configured. Eight original security key bindings preserved; Worker remains private and billing disabled.')
if __name__=='__main__':
    try:main()
    except AuditError as exc:
        print('PRIVATE MAIL STOPPED: '+str(exc));sys.exit(1)
