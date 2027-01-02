"""Check dedicated private Worker before and after core key provisioning."""
import os
import pathlib
import runpy
import sys

b=runpy.run_path(str(pathlib.Path(__file__).with_name('bootstrap-production-worker.py')))
a=b['audit']
EXPECTED={'ACCOUNT_SESSION_SECRET','ADMIN_SESSION_SECRET','BACKUP_ENCRYPTION_KEY','LICENSE_KEY_ENCRYPTION_SECRET','LICENSE_ISSUANCE_SECRET','LICENSE_PRIVATE_KEY_PKCS8','VAPID_PRIVATE_KEY','PLAY_BILLING_ACCOUNT_KEY'}
def inventory_token(account,path,token,read):
    # The temporary Workers token intentionally has no zone/DNS permissions.
    # Both identities check Worker, D1, R2 and secret names; domain and route
    # checks use the dedicated read-only audit token, never a write permission.
    if path == '/zones' or path.startswith('/zones/') or path == f'/accounts/{account}/workers/domains':
        return read
    return token

def main():
    if sys.argv[1:] not in (['before'],['after']):
        raise b['AuditError']('Invalid check stage')
    account,db,read,write=b['validate'](os.environ)
    for token in (read,write):
        def fetch(label,path,params=None,headers=None):
            return a['request_json'](inventory_token(account,path,token,read),label,path,params,headers)
        b['verify_storage'](fetch,account,db)
        b['verify_private_worker'](fetch,account,db)
        rows=fetch('Secret names',f"/accounts/{account}/workers/scripts/{b['NAME']}/secrets").get('result')
        if not isinstance(rows,list) or any(not isinstance(r,dict) or not isinstance(r.get('name'),str) for r in rows):
            raise b['AuditError']('Secret inventory unverified')
        names={r['name'] for r in rows if r.get('type')=='secret_text'}
        if sys.argv[1]=='before' and any(r['name'] in EXPECTED for r in rows):
            raise b['AuditError']('Core secrets already exist; refusing to replace or rotate them')
        if sys.argv[1]=='after' and not EXPECTED.issubset(names):
            raise b['AuditError']('Not all core secrets confirmed')
    print('Production identity, dedicated bindings, private endpoints and core secret inventory verified: '+sys.argv[1])
if __name__=='__main__':
    try:main()
    except b['AuditError'] as e:
        print('KEY PREFLIGHT STOPPED: '+str(e));sys.exit(1)
