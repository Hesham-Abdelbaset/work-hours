const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const account = read("functions/api/account/[[path]].js");
const reminders = read("functions/api/reminders.js");
const license = read("functions/api/license/[[path]].js");
const admin = read("functions/api/admin/[[path]].js");
const backup = read("functions/api/backup/[[path]].js");
const claim = read("functions/api/paddle/claim.js");
const webhook = read("functions/api/paddle/webhook.js");

function loadBodyReader(source, name) {
  const match = source.match(new RegExp("async function " + name + "\\(request, maxBytes\\) \\{[\\s\\S]*?\\n\\}"));
  assert.ok(match, name + " must exist");
  return vm.runInNewContext("(" + match[0].replace("async function " + name, "async function") + ")", {
    TextDecoder, Uint8Array, Number, Error, JSON
  });
}

function streamedRequest(chunks, headers = {}) {
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    }
  });
  return new Request("https://preview.example.test/api/test", {
    method: "POST", headers, body, duplex: "half"
  });
}

test("streaming JSON reader accepts valid JSON within the limit", async () => {
  const parse = loadBodyReader(account, "readJsonLimited");
  const value = await parse(streamedRequest(['{"ok":', "true}"]), 32);
  assert.deepEqual(JSON.parse(JSON.stringify(value)), { ok: true });
});

test("streaming JSON reader rejects oversized streamed bodies without Content-Length", async () => {
  const parse = loadBodyReader(account, "readJsonLimited");
  await assert.rejects(
    parse(streamedRequest(["1234", "5678"]), 5),
    error => error.status === 413
  );
});

test("streaming JSON reader rejects malformed JSON", async () => {
  const parse = loadBodyReader(account, "readJsonLimited");
  await assert.rejects(
    parse(streamedRequest(["{broken"]), 32),
    error => error.status === 400
  );
});

test("all state-changing API families enforce streaming request limits", () => {
  assert.match(account, /readJsonLimited\(request, 2 \* 1024 \* 1024\)/);
  assert.match(account, /readJsonLimited\(request, 8192\)/);
  assert.match(reminders, /readJsonLimited\(request, 16 \* 1024\)/);
  assert.match(license, /readJsonLimited\(request, 64 \* 1024\)/);
  assert.match(admin, /readJsonLimited\(request, 128 \* 1024\)/);
  assert.match(backup, /readJsonLimited\(request, 3 \* 1024 \* 1024\)/);
  assert.match(claim, /readJsonLimited\(request, 16 \* 1024\)/);
  assert.match(webhook, /readTextLimited\(request, 1024 \* 1024\)/);
});

test("account and developer OTP consumption is atomic and single-use", () => {
  assert.match(account, /UPDATE account_email_challenges SET consumed_at = \? WHERE challenge_id = \? AND email = \? AND consumed_at IS NULL AND expires_at > \?/);
  assert.match(account, /Number\(consumed\.meta\?\.changes \|\| 0\) !== 1/);
  assert.match(account, /SELECT \?,\?,\?,\?,0,5,\?,\?,\?,\? WHERE/);
  assert.match(account, /attempts < max_attempts/);
  assert.match(admin, /DELETE FROM admin_email_codes WHERE email = \? AND code_hash = \? AND expires_at > \?/);
  assert.match(admin, /Number\(consumed\.meta\?\.changes \|\| 0\) !== 1/);
});

test("device binding uniqueness and cloud backup writes use compare-and-swap", () => {
  const migration = read("migrations/0014_account_device_uniqueness.sql");
  assert.match(migration, /UNIQUE INDEX IF NOT EXISTS idx_account_devices_one_bound_per_user/);
  assert.match(migration, /UNIQUE INDEX IF NOT EXISTS idx_account_devices_one_account_per_device/);
  assert.match(account, /onlyIf:\{etagMatches:existing\.etag\}/);
  assert.match(account, /etagDoesNotMatch:"\*"/);
  assert.match(backup, /onlyIf = \{ etagMatches: existingObject\.etag \}/);
  assert.match(backup, /etagDoesNotMatch: "\*"/);
});

test("session expiry, device binding, and cross-origin checks remain enforced", () => {
  assert.match(account, /s\.expires_at > \?/);
  assert.match(account, /row\.device_binding_status !== "bound"/);
  assert.match(account, /origin !== new URL\(request\.url\)\.origin/);
  assert.match(license, /s\.expires_at>\?/);
  assert.match(license, /binding_status='bound'/);
  assert.match(admin, /origin === new URL\(request\.url\)\.origin/);
  assert.match(license, /requestIsSameOrigin\(request\)/);
  assert.match(backup, /requestIsSameOrigin\(request\)/);
  assert.match(claim, /requestIsSameOrigin\(request\)/);
});

test("duplicate device transfers and license activations are guarded atomically", () => {
  assert.match(account, /await env\.DB\.batch\(batch\)/);
  assert.match(account, /binding_status='transferred'.*binding_status='bound'/s);
  assert.match(license, /WHERE NOT EXISTS \(SELECT 1 FROM activations WHERE license_hash = \? AND device_hash != \?\)/);
  assert.match(claim, /WHERE NOT EXISTS \(SELECT 1 FROM activations WHERE license_hash = \? AND device_hash != \?\)/);
  assert.match(webhook, /deriveLicenseKey\(env\.LICENSE_ISSUANCE_SECRET, transaction\.id\)/);
  assert.match(webhook, /ON CONFLICT\(transaction_id\) DO UPDATE/);
});

test("new verified accounts receive their own seven-day trial, not an old device trial", () => {
  assert.match(account, /const startedAt = now;/);
  assert.match(account, /const expiresAtTrial = now \+ 7 \* 24 \* 60 \* 60 \* 1000;/);
  assert.doesNotMatch(account, /SELECT started_at,expires_at FROM trials WHERE device_hash/);
});

test("license controls exist only inside the signed-in personal profile", () => {
  const index = read("index.html");
  const client = read("license-client.js");
  const profileStart = index.indexOf('<section id="accountProfileCard"');
  const profileEnd = index.indexOf('</section>', profileStart);
  const slot = index.indexOf('id="accountProfileLicenseSlot"');
  assert.ok(profileStart >= 0 && profileEnd > profileStart && slot > profileStart && slot < profileEnd);
  assert.doesNotMatch(index, /licensePanelHomeSlot|licenseSettingsSlot/);
  assert.match(client, /accountProfileLicenseSlot/);
  assert.doesNotMatch(client, /licensePanelHomeSlot|licenseSettingsSlot/);
});

test("first-run settings page defers license initialization until the main app route", () => {
  const settings = read("settings.html");
  assert.doesNotMatch(settings, /license-client\.js/);
  assert.match(settings, /activity-overlay\.js/);
});

test("signed-out account boot waits for a valid cloud snapshot and boots after login", () => {
  const index = read("index.html");
  assert.ok(index.includes("if (workHoursAppBootStarted) return;"));
  assert.ok(index.includes("const accountSnapshot = window.WorkHoursAccount?.getData?.();"));
  assert.ok(index.includes("document.documentElement.dataset.appTheme = accountTheme;"));
  assert.match(index, /ready\.then\(isReady => \{\s*if \(isReady\) bootWorkHoursApp\(\);\s*\}\)/);
  assert.match(index, /addEventListener\("workhours:login-complete", bootWorkHoursApp\)/);
});

test("new activity overlay retains cloud account and route lifecycle", () => { const loader = read("activity-overlay.js"); assert.match(loader, /workhours:login-complete/); assert.match(loader, /workhours:license-ready/); assert.match(loader, /workhours:route-ready/); });


