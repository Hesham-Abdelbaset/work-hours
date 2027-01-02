"""Offline tests for the legitimate Resend client identity and redacted diagnostics."""
import io
import json
import pathlib
import runpy
import unittest
from unittest.mock import patch
m=runpy.run_path(str(pathlib.Path(__file__).with_name('configure-production-private-mail.py')))
class MailCheck(unittest.TestCase):
    def test_no_raw_response_in_labels(self):
        classify=m['classify_mail_failure']
        self.assertEqual(classify(b'error code: 1010','text/plain'),'gateway client identification rejected (1010)')
        self.assertEqual(classify(b'{"name":"invalid_api_key","message":"SECRET SHOULD NOT APPEAR"}','application/json'),'invalid API key')
        self.assertEqual(classify(b'{"name":"re_SUPERSECRET","message":"SECRET SHOULD NOT APPEAR"}','application/json'),'unclassified API rejection')
        self.assertEqual(classify(b'<html>SENSITIVE</html>','text/html'),'non-JSON gateway response')
    def test_expected_client_and_owner_only(self):
        class Opener:
            def open(self,request,timeout):
                self_headers={k.lower():v for k,v in request.header_items()}
                self.assert_headers(self_headers,request)
                return io.BytesIO(b'{"id":"mock-email-id"}')
            @staticmethod
            def assert_headers(headers,request):
                assert request.full_url=='https://api.resend.com/emails'
                assert headers['user-agent']=='WorkHours-Production-MailCheck/1.0'
                assert headers['accept']=='application/json'
                assert headers['idempotency-key']=='work-hours-production-mail-check-111'
                assert json.loads(request.data)['to']==[m['OWNER']]
        with patch('urllib.request.build_opener',return_value=Opener()):
            m['mail_test']('dummy-credentials','111')
if __name__=='__main__':unittest.main()
