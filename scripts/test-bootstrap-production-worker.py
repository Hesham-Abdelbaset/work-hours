"""Offline safeguards; no Cloudflare connections or credentials needed."""
import pathlib
import runpy
import unittest
from unittest.mock import patch

M = runpy.run_path(str(pathlib.Path(__file__).with_name('bootstrap-production-worker.py')))
E = M['AuditError']
DB = '12345678-abcd-4abc-8abc-123456789abc'
NAME = M['NAME']
ACCOUNT = 'a'*32
ENV = {'GITHUB_ACTIONS': 'true', 'GITHUB_REF': 'refs/heads/release',
       'CLOUDFLARE_ACCOUNT_ID': ACCOUNT, 'CLOUDFLARE_AUDIT_TOKEN': 'dummy-read',
       'CLOUDFLARE_API_TOKEN': 'dummy-write', 'PRODUCTION_D1_DATABASE_ID': DB,
       'PRODUCTION_ORIGIN': M['ORIGIN'], 'PRODUCTION_R2_BUCKET': M['BUCKET']}

class Safeguards(unittest.TestCase):
    def test_exact_config(self):
        M['require_private_config'](M['config_text'](DB), DB)
        for old,new in [('workers_dev = false','workers_dev = true'),
                        ('preview_urls = false','preview_urls = true'),
                        ('routes = []','routes = ["workhours.itsheco.com/*"]'),
                        (NAME,'work-hours-preview'), (DB,M['audit']['PREVIEW_DB'])]:
            with self.subTest(old=old), self.assertRaises(E):
                M['require_private_config'](M['config_text'](DB).replace(old,new), DB)

    def test_env_ref_and_resources(self):
        self.assertEqual(M['validate'](ENV)[:2], (ACCOUNT, DB))
        for name,value in [('GITHUB_REF','refs/heads/preview'),
                           ('GITHUB_ACTIONS','false'),('WEB_PRODUCTION_READY','true'),
                           ('PRODUCTION_RELEASE_ENABLED','true'),
                           ('PRODUCTION_ORIGIN','https://example.com'),
                           ('PRODUCTION_R2_BUCKET','work-hours-backups-preview'),
                           ('PRODUCTION_D1_DATABASE_ID',M['audit']['PREVIEW_DB']),
                           ('PRODUCTION_D1_DATABASE_ID',M['audit']['LEGACY_DB']),
                           ('CLOUDFLARE_API_TOKEN','dummy-read')]:
            with self.subTest(name=name), self.assertRaises(E):
                M['validate']({**ENV,name:value})

    def test_match_worker(self):
        def fetch(label,path,params=None,headers=None):
            return {'result': [{'name':'work-hours-preview'},{'name':'work-hours'},{'name': NAME}]}
        self.assertEqual(M['match_worker'](fetch,ACCOUNT), [{'name': NAME}])

    def test_existing_worker_refused(self):
        g = M['main'].__globals__
        with patch.dict('os.environ', ENV, clear=True), patch.dict(g, {'verify_storage': lambda *a:None, 'verify_no_routes':lambda *a:None, 'match_worker':lambda *a:[{'name':NAME}]}):
            with self.assertRaisesRegex(E,'Existing Worker'):
                M['main']()

    def test_public_endpoints_refused(self):
        g = M['verify_private_worker'].__globals__
        with patch.dict(g, {'match_worker':lambda *a:[{'name':NAME}], 'verify_no_routes':lambda *a:None}):
            for sub in ({'enabled':True,'previews_enabled':False},{'enabled':False,'previews_enabled':True},{'enabled':False}):
                with self.subTest(sub=sub), self.assertRaisesRegex(E,'Public endpoints'):
                    M['verify_private_worker'](lambda *a:{'result':sub},ACCOUNT,DB)

    def test_private_verified_only_with_exact_bindings(self):
        g = M['verify_private_worker'].__globals__
        bindings = [{'name':'DB','type':'d1','id':DB}, {'name':'BACKUPS','type':'r2_bucket','bucket_name':M['BUCKET']}, {'name':'LICENSE_EVENTS','type':'durable_object_namespace','class_name':'LicenseEventsHub'}]
        def fetch(label,path,params=None):
            return {'result': {'enabled':False,'previews_enabled':False} if path.endswith('/subdomain') else {'bindings': bindings}}
        with patch.dict(g, {'match_worker':lambda *a:[{'name':NAME}], 'verify_no_routes':lambda *a:None}):
            M['verify_private_worker'](fetch,ACCOUNT,DB)
            bindings[0]['id'] = M['audit']['PREVIEW_DB']
            with self.assertRaisesRegex(E,'D1 binding'):
                M['verify_private_worker'](fetch,ACCOUNT,DB)

if __name__ == '__main__':
    unittest.main()
