import copy
import pathlib
import runpy
import unittest

verify = runpy.run_path(str(pathlib.Path(__file__).with_name("check-production-web.py")))["verify"]
baseline = {
    "name": "work-hours-production", "main": "worker.js", "workers_dev": False, "preview_urls": False,
    "routes": [{"pattern": "workhours.itsheco.com", "custom_domain": True}],
    "assets": {"directory": "production-dist", "binding": "ASSETS", "run_worker_first": ["/api/*"]},
    "d1_databases": [{"binding": "DB", "database_name": "work-hours-production", "database_id": "11111111-1111-4111-8111-111111111111"}],
    "r2_buckets": [{"binding": "BACKUPS", "bucket_name": "work-hours-backups-production"}],
    "durable_objects": {"bindings": [{"name": "LICENSE_EVENTS", "class_name": "LicenseEventsHub"}]},
    "vars": {"PADDLE_ENVIRONMENT": "production", "PADDLE_API_BASE_URL": "https://api.paddle.com", "PADDLE_CLIENT_TOKEN": "live_example_for_test", "PADDLE_PRICE_ID": "pri_example_for_test", "PLAY_BILLING_ALLOW_TEST_PURCHASES": "false"},
}
class GuardTests(unittest.TestCase):
    def test_expected_production_is_accepted(self):
        verify(baseline, "https://workhours.itsheco.com", "work-hours-backups-production", "11111111-1111-4111-8111-111111111111")
    def test_preview_and_wrong_assets_cannot_be_released(self):
        for key, value in [
            ("name", "work-hours-preview"),
            ("name", "work-hours"),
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
                    verify(config, "https://workhours.itsheco.com", "work-hours-backups-production", "11111111-1111-4111-8111-111111111111")
    def test_preview_database_id_cannot_be_renamed_into_production(self):
        config = copy.deepcopy(baseline)
        preview = "f8fbb851-7f12-4e56-a6f2-ae76af8594b8"
        config["d1_databases"][0]["database_id"] = preview
        with self.assertRaises(AssertionError):
            verify(config, "https://workhours.itsheco.com", "work-hours-backups-production", preview)

    def test_legacy_database_cannot_be_renamed_into_production(self):
        config = copy.deepcopy(baseline)
        legacy = "5c6d2120-8e94-439c-ac0c-6d2d61763f03"
        config["d1_databases"][0]["database_id"] = legacy
        with self.assertRaises(AssertionError):
            verify(config, "https://workhours.itsheco.com", "work-hours-backups-production", legacy)

    def test_legacy_r2_bucket_cannot_be_approved(self):
        config = copy.deepcopy(baseline)
        config["r2_buckets"][0]["bucket_name"] = "work-hours-backups"
        with self.assertRaises(AssertionError):
            verify(config, "https://workhours.itsheco.com", "work-hours-backups", "11111111-1111-4111-8111-111111111111")

    def test_placeholders_and_test_billing_are_rejected(self):
        for key, value in [
            ("PADDLE_CLIENT_TOKEN", "test_example"),
            ("PADDLE_PRICE_ID", "REPLACE_WITH_LIVE_PRICE_ID"),
            ("PADDLE_API_BASE_URL", "https://sandbox-api.paddle.com"),
            ("VAPID_PUBLIC_KEY", "REPLACE_WITH_PRODUCTION_PUBLIC_VAPID_KEY"),
            ("PLAY_BILLING_ALLOW_TEST_PURCHASES", "true"),
        ]:
            with self.subTest(key=key):
                config = copy.deepcopy(baseline)
                config["vars"][key] = value
                with self.assertRaises(AssertionError):
                    verify(config, "https://workhours.itsheco.com", "work-hours-backups-production", "11111111-1111-4111-8111-111111111111")

    def test_unapproved_domains_are_rejected(self):
        for origin in ["http://workhours.itsheco.com", "https://preview.example.com", "https://work-hours-preview.itsheco3.workers.dev"]:
            with self.subTest(origin=origin), self.assertRaises(AssertionError):
                verify(baseline, origin, "work-hours-backups-production", "11111111-1111-4111-8111-111111111111")
if __name__ == "__main__":
    unittest.main()
