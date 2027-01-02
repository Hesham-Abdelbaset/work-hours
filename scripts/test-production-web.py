import copy
import pathlib
import runpy
import unittest

verify = runpy.run_path(str(pathlib.Path(__file__).with_name("check-production-web.py")))["verify"]
baseline = {
    "name": "work-hours", "main": "worker.js", "workers_dev": False, "preview_urls": False,
    "routes": [{"pattern": "workhours.itsheco.com", "custom_domain": True}],
    "assets": {"directory": "production-dist", "binding": "ASSETS", "run_worker_first": ["/api/*"]},
    "d1_databases": [{"binding": "DB", "database_name": "work-hours-production", "database_id": "5c6d2120-8e94-439c-ac0c-6d2d61763f03"}],
    "r2_buckets": [{"binding": "BACKUPS", "bucket_name": "official-backups"}],
    "durable_objects": {"bindings": [{"name": "LICENSE_EVENTS", "class_name": "LicenseEventsHub"}]},
    "vars": {"PADDLE_ENVIRONMENT": "production"},
}
class GuardTests(unittest.TestCase):
    def test_expected_production_is_accepted(self):
        verify(baseline, "https://workhours.itsheco.com", "official-backups", "5c6d2120-8e94-439c-ac0c-6d2d61763f03")
    def test_preview_and_wrong_assets_cannot_be_released(self):
        for key, value in [
            ("name", "work-hours-preview"),
            ("preview_urls", True),
            ("assets", {"directory": ".", "binding": "ASSETS"}),
            ("routes", [{"pattern": "unapproved.example.com", "custom_domain": True}]),
            ("d1_databases", [{"binding": "DB", "database_name": "work-hours-licenses-preview", "database_id": "other"}]),
            ("r2_buckets", [{"binding": "BACKUPS", "bucket_name": "preview-backups"}]),
            ("vars", {"PADDLE_ENVIRONMENT": "sandbox"}),
        ]:
            with self.subTest(key=key):
                config = copy.deepcopy(baseline)
                config[key] = value
                with self.assertRaises(AssertionError):
                    verify(config, "https://workhours.itsheco.com", "official-backups", "5c6d2120-8e94-439c-ac0c-6d2d61763f03")
    def test_unapproved_domains_are_rejected(self):
        for origin in ["http://workhours.itsheco.com", "https://preview.example.com", "https://work-hours-preview.itsheco3.workers.dev"]:
            with self.subTest(origin=origin), self.assertRaises(AssertionError):
                verify(baseline, origin, "official-backups", "5c6d2120-8e94-439c-ac0c-6d2d61763f03")
if __name__ == "__main__":
    unittest.main()
