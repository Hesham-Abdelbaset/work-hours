"""Unauthenticated, GET-only check of the existing Preview API. No records, OTPs or secrets."""
import json
import urllib.request
import urllib.error

BASE = "https://work-hours-preview.itsheco3.workers.dev"

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

opener = urllib.request.build_opener(NoRedirect())
for path in ("/api/account/me", "/api/account/sync", "/api/license/status?deviceId=android-qa-readonly-smoke-check"):
    req = urllib.request.Request(BASE + path, headers={"Accept": "application/json", "User-Agent": "WorkHours-Android-QA-readonly"})
    try:
        with opener.open(req, timeout=20) as response:
            raise AssertionError("Unauthenticated API unexpectedly returned " + str(response.status))
    except urllib.error.HTTPError as error:
        assert error.code == 401, f"{path}: expected 401, received {error.code}"
        assert error.headers.get_content_type() == "application/json", f"{path}: not the JSON API"
        body = json.loads(error.read(65536))
        assert isinstance(body, dict) and (body.get("authenticated") is False or body.get("error")), path
        print(path.split("?")[0], "401 JSON (correct unauthenticated response)")
print("Preview API read-only connectivity passed. No account, save, OTP or payment was created.")
