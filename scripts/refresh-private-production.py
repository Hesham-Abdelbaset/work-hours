"""Refresh the already verified private production code; never activate the domain."""
import json
import os
import pathlib
import re
import runpy
import subprocess
import sys
import tempfile
import tomllib

HERE=pathlib.Path(__file__).resolve().parent
ROOT=HERE.parent
m=runpy.run_path(str(HERE/'configure-production-private-mail.py'))
b=m['b']; p=m['p']; E=b['AuditError']
REQUIRED=sorted(p['EXPECTED']|{'RESEND_API_KEY'})

def config_text(db,data):
    old,expected=m['private_config'](db,data)
    config=old+'\n[secrets]\nrequired = '+json.dumps(REQUIRED)+'\n'
    parsed=tomllib.loads(config)
    original=tomllib.loads(old)
    original['secrets']={'required':REQUIRED}
    if parsed!=original or parsed['name']!='work-hours-production' or parsed['workers_dev'] is not False or parsed['preview_urls'] is not False or parsed['routes']!=[] or 'triggers' in parsed:
        raise E('Unsafe private refresh configuration')
    return config,expected

def main():
    account,db,read,write=b['validate'](os.environ)
    data=m['public_data']()
    config,expected=config_text(db,data)
    m['verify'](account,db,read,write,True,expected)
    for asset in ('license-client.js','account-client.js','sw.js'):
        if (ROOT/'production-dist'/asset).read_bytes()!=(ROOT/asset).read_bytes():
            raise E('Prepared static assets do not match exact reviewed release')
    binary=ROOT/'node_modules/.bin/wrangler'
    if not binary.is_file():raise E('Repository-pinned Wrangler missing')
    env={k:v for k,v in os.environ.items() if k not in ('CLOUDFLARE_AUDIT_TOKEN','CLOUDFLARE_API_KEY','CLOUDFLARE_EMAIL','CF_API_TOKEN','CF_API_KEY','CF_EMAIL')}
    env.update(CLOUDFLARE_ACCOUNT_ID=account,CLOUDFLARE_API_TOKEN=write,WRANGLER_SEND_METRICS='false',CI='true')
    with tempfile.NamedTemporaryFile(mode='w',prefix='.production-private-refresh-',suffix='.toml',dir=ROOT) as tmp:
        tmp.write(config);tmp.flush()
        cmd=[str(binary),'deploy','--config',tmp.name]
        def run(args,label):
            try:
                result=subprocess.run(args,cwd=ROOT,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=600,check=False)
            except (OSError,subprocess.TimeoutExpired):raise E(label+' interrupted; inspect before retry') from None
            if result.returncode:raise E(label+' failed; output withheld to protect bindings; inspect before retry')
        run(cmd+['--dry-run'],'Private refresh dry run')
        print('Private refresh dry run succeeded; all nine secrets required, no route.',flush=True)
        m['verify'](account,db,read,write,True,expected)
        run(cmd,'Private production refresh')
    m['verify'](account,db,read,write,True,expected)
    print('SUCCESS: exact release code refreshed on private production; all security and email bindings retained; public route and payments remain disabled.')
if __name__=='__main__':
    try:main()
    except E as e:print('PRIVATE REFRESH STOPPED: '+str(e));sys.exit(1)
