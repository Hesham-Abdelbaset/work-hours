"""The temporary Worker token is never used for zone/DNS/route reads."""
import pathlib
import runpy
import unittest
p=runpy.run_path(str(pathlib.Path(__file__).with_name('check-production-private-keys.py')))
choose=p['inventory_token']
class LeastPrivilege(unittest.TestCase):
    def test_audit_for_domains_and_zones(self):
        for path in ('/zones','/zones/z/workers/routes','/zones/z/dns_records','/accounts/a/workers/domains'):
            self.assertEqual(choose('a',path,'write','audit'),'audit')
    def test_direct_worker_and_storage_checks_keep_each_identity(self):
        for path in ('/accounts/a/workers/workers','/accounts/a/workers/scripts/work-hours-production/settings','/accounts/a/workers/scripts/work-hours-production/secrets','/accounts/a/d1/database/id','/accounts/a/r2/buckets'):
            self.assertEqual(choose('a',path,'write','audit'),'write')
            self.assertEqual(choose('a',path,'audit','audit'),'audit')
if __name__=='__main__':unittest.main()
