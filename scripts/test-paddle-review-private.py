import pathlib
import runpy
import unittest

m=runpy.run_path(str(pathlib.Path(__file__).with_name("deploy-paddle-review-private.py")))
verify=m["verify_review_bindings"]; E=m["E"]
private={"enabled":False,"previews_enabled":False}

class PrivateReviewTests(unittest.TestCase):
    def test_exact_config_and_assets(self):
        m["check_config"]()
    def test_accept_only_asset_or_omitted_asset_binding(self):
        for b in ([],[{"name":"ASSETS","type":"assets"}]):
            verify({"bindings":b},[],private)
    def test_reject_sensitive_and_unknown_bindings(self):
        for b in ([{"name":"DB","type":"d1"}],[{"name":"BACKUPS","type":"r2_bucket"}],
                  [{"name":"ASSETS","type":"service"}],[{"name":"API_KEY","type":"secret_text"}],
                  [{"name":"ASSETS","type":"assets"},{"name":"X","type":"plain_text"}],None):
            with self.subTest(b=b),self.assertRaises(E):verify({"bindings":b},[],private)
    def test_reject_public_and_unknown_endpoint_or_secret(self):
        for s in ({"enabled":True,"previews_enabled":False},{"enabled":False,"previews_enabled":True},{},None):
            with self.subTest(s=s),self.assertRaises(E):verify({"bindings":[]},[],s)
        with self.assertRaises(E):verify({"bindings":[]},[{"name":"X","type":"secret_text"}],private)
        with self.assertRaises(E):verify({},[],private)

if __name__=="__main__":unittest.main()
