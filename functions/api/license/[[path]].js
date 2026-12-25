const TRIAL_MS = 7 * 24 * 60 * 60 * 1000;
const OFFLINE_MS = 7 * 24 * 60 * 60 * 1000;

async function hasActivationStatusColumn(env) {
  const columns = await env.DB.prepare("PRAGMA table_info(activations)").all();
  return (columns.results || []).some(column => column.name === "last_status");
}
async function ensureDeviceMonitoringSchema(env) {
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS admin_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL, updated_at INTEGER NOT NULL)"
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS device_heartbeats (license_hash TEXT NOT NULL, device_hash TEXT NOT NULL, last_seen_at INTEGER NOT NULL, PRIMARY KEY (license_hash, device_hash))"
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_device_heartbeats_license_seen ON device_heartbeats (license_hash, last_seen_at)"
  ).run();
}
let licenseControlSchemaReady = false;
async function ensureLicenseControlSchema(env) {
  if (licenseControlSchemaReady) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS license_devices (
    license_hash TEXT NOT NULL, device_hash TEXT NOT NULL,
    binding_status TEXT NOT NULL DEFAULT 'bound' CHECK (binding_status IN ('bound','removed','transferred')),
    activated_at INTEGER NOT NULL, last_verified_at INTEGER,
    last_verified_status TEXT NOT NULL DEFAULT 'pending' CHECK (last_verified_status IN ('pending','licensed','revoked','not_bound')),
    last_heartbeat_at INTEGER, device_label TEXT, user_agent TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (license_hash, device_hash),
    FOREIGN KEY (license_hash) REFERENCES licenses(license_hash) ON DELETE RESTRICT
  )`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS license_control_events (
    event_id TEXT PRIMARY KEY, license_hash TEXT, device_hash TEXT, event_type TEXT NOT NULL,
    actor_type TEXT NOT NULL CHECK (actor_type IN ('admin','client','paddle','system')),
    actor_id TEXT, outcome TEXT NOT NULL DEFAULT 'success' CHECK (outcome IN ('success','failure','pending')),
    previous_state_json TEXT, new_state_json TEXT, details_json TEXT, correlation_id TEXT, created_at INTEGER NOT NULL,
    FOREIGN KEY (license_hash) REFERENCES licenses(license_hash) ON DELETE RESTRICT
  )`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS license_device_commands (
    command_id TEXT PRIMARY KEY, license_hash TEXT NOT NULL, device_hash TEXT,
    command_type TEXT NOT NULL CHECK (command_type IN ('revoke','reactivate','remove_device','transfer')),
    delivery_status TEXT NOT NULL DEFAULT 'pending' CHECK (delivery_status IN ('pending','sent','acknowledged','failed','expired')),
    created_at INTEGER NOT NULL, sent_at INTEGER, acknowledged_at INTEGER, result_json TEXT,
    FOREIGN KEY (license_hash) REFERENCES licenses(license_hash) ON DELETE RESTRICT
  )`).run();
  await env.DB.prepare("INSERT OR IGNORE INTO license_devices (license_hash, device_hash, binding_status, activated_at, last_verified_status, created_at, updated_at) SELECT license_hash, device_hash, 'bound', activated_at, 'pending', activated_at, activated_at FROM activations").run();
  licenseControlSchemaReady = true;
}
async function publishLicenseControlSignal(env, payload) {
  if (!env.LICENSE_EVENTS) return false;
  const names = ["admin-license-control-events"];
  if (payload.licenseHash) names.push("license-device:" + payload.licenseHash);
  let delivered = false;
  for (const name of names) {
    try {
      const id = env.LICENSE_EVENTS.idFromName(name);
      await env.LICENSE_EVENTS.get(id).fetch("https://license-events.internal/publish", {
        method:"POST", headers:{"content-type":"application/json"},
        body:JSON.stringify({type:"license-control-update", ...payload, emittedAt:Date.now()})
      });
      delivered = true;
    } catch (_) {}
  }
  return delivered;
}

async function recordClientLicenseEvent(env, event) {
  await env.DB.prepare(
    "INSERT INTO license_control_events (event_id, license_hash, device_hash, event_type, actor_type, actor_id, outcome, previous_state_json, new_state_json, details_json, correlation_id, created_at) VALUES (?, ?, ?, ?, 'client', 'license-client', ?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), event.licenseHash, event.deviceHash, event.type, event.outcome || "success",
    event.previous == null ? null : JSON.stringify(event.previous),
    event.next == null ? null : JSON.stringify(event.next),
    event.details == null ? null : JSON.stringify(event.details),
    event.correlationId || null, Date.now()).run();
  await publishLicenseControlSignal(env, {event:event.type, licenseHash:event.licenseHash, deviceHash:event.deviceHash});
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}
function requestIsSameOrigin(request) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return false;
  const site = request.headers.get("Sec-Fetch-Site");
  if (site && site !== "same-origin" && site !== "none") return false;
  return true;
}
async function readJsonLimited(request, maxBytes) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    const error = new Error("PAYLOAD_TOO_LARGE"); error.status = 413; throw error;
  }
  if (!request.body) { const error = new Error("INVALID_JSON"); error.status = 400; throw error; }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch {}
        const error = new Error("PAYLOAD_TOO_LARGE"); error.status = 413; throw error;
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error?.status) throw error;
    const invalid = new Error("INVALID_JSON"); invalid.status = 400; throw invalid;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { const error = new Error("INVALID_JSON"); error.status = 400; throw error; }
}

function b64(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}
function fromB64(value) {
  const raw = atob(value);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

const LICENSE_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const MAX_LICENSE_ATTEMPTS = 10;

// Reuse the existing D1 attempt table with a separate namespace so license
// protection never changes or clears developer-dashboard login limits.
async function allowLicenseAttempt(env, request) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const secret = env.LICENSE_PRIVATE_KEY_PKCS8 || env.LICENSE_ISSUANCE_SECRET;
  if (!secret) return false;
  const ipHash = await sha256("work-hours-license-attempt-v1:" + secret + ":" + ip);
  const now = Date.now();
  const existing = await env.DB.prepare(
    "SELECT locked_until FROM admin_login_attempts WHERE ip_hash = ?"
  ).bind(ipHash).first();
  if (existing?.locked_until && existing.locked_until > now) return false;

  await env.DB.prepare(
    "INSERT INTO admin_login_attempts (ip_hash, window_started_at, attempts, locked_until) VALUES (?, ?, 1, NULL) " +
    "ON CONFLICT(ip_hash) DO UPDATE SET " +
    "window_started_at = CASE WHEN ? - admin_login_attempts.window_started_at >= ? THEN ? ELSE admin_login_attempts.window_started_at END, " +
    "attempts = CASE WHEN ? - admin_login_attempts.window_started_at >= ? THEN 1 ELSE admin_login_attempts.attempts + 1 END, " +
    "locked_until = CASE WHEN ? - admin_login_attempts.window_started_at >= ? THEN NULL " +
    "WHEN admin_login_attempts.attempts + 1 >= ? THEN ? + ? ELSE admin_login_attempts.locked_until END"
  ).bind(ipHash, now, now, LICENSE_ATTEMPT_WINDOW_MS, now,
    now, LICENSE_ATTEMPT_WINDOW_MS, now, LICENSE_ATTEMPT_WINDOW_MS,
    MAX_LICENSE_ATTEMPTS, now, LICENSE_ATTEMPT_WINDOW_MS).run();

  const updated = await env.DB.prepare(
    "SELECT locked_until FROM admin_login_attempts WHERE ip_hash = ?"
  ).bind(ipHash).first();
  return !(updated?.locked_until && updated.locked_until > now);
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function signEntitlement(env, payload) {
  if (!env.LICENSE_PRIVATE_KEY_PKCS8) throw new Error("LICENSE_SIGNING_NOT_CONFIGURED");
  const key = await crypto.subtle.importKey(
    "pkcs8",
    fromB64(env.LICENSE_PRIVATE_KEY_PKCS8),
    { name: "Ed25519" },
    false,
    ["sign"]
  );
  const body = new TextEncoder().encode(JSON.stringify(payload));
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, key, body);
  return { payload, signature: b64(signature) };
}
function newCode(bytes = 18) {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return [...data].map(x => x.toString(16).padStart(2, "0")).join("").toUpperCase();
}
function validDeviceId(value) {
  return typeof value === "string" && value.length >= 16 && value.length <= 100;
}
async function getDeviceHash(requestData) {
  if (!validDeviceId(requestData.deviceId)) throw new Error("INVALID_DEVICE_ID");
  return sha256("work-hours-device-v1:" + requestData.deviceId);
}
async function entitlement(env, kind, deviceHash, expiresAt, licenseHash = null) {
  const now = Date.now();
  const payload = {
    v: 1,
    kind,
    deviceHash,
    licenseHash,
    issuedAt: now,
    // Trial expiry is the full 7-day trial end; offline authorization is
    // independently limited by the client's seven-day offline verification window.
    expiresAt: kind === "trial"
      ? expiresAt
      : Math.min(expiresAt || (now + OFFLINE_MS), now + OFFLINE_MS)
  };
  return signEntitlement(env, payload);
}
async function sendRecoveryCodeEmail(env, licenseHash, recoveryCode) {
  if (!env.RESEND_API_KEY || !env.DB || !recoveryCode) return false;
  try {
    const order = await env.DB.prepare(
      "SELECT transaction_id, customer_email FROM paddle_orders WHERE license_hash = ? AND customer_email IS NOT NULL ORDER BY purchased_at DESC LIMIT 1"
    ).bind(licenseHash).first();
    const recipient = String(order?.customer_email || "").trim().toLowerCase();
    if (!recipient || recipient.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) return false;
    const safeCode = recoveryCode.replace(/[&<>"']/g, ch => ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === '"' ? "&quot;" : "&#39;");
    const idempotency = await sha256("work-hours-recovery-email:" + licenseHash + ":" + recoveryCode);
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "authorization": "Bearer " + env.RESEND_API_KEY,
        "content-type": "application/json",
        "Idempotency-Key": "work-hours-recovery-" + idempotency
      },
      body: JSON.stringify({
        from: "Work Hours <licenses@itsheco.com>",
        to: [recipient],
        subject: "Your Work Hours device transfer code",
        text: [
          "Your Work Hours license is active.",
          "",
          "Your latest device transfer code is:",
          recoveryCode,
          "",
          "Use this one-time code to move your lifetime license to another device. It replaces any previous transfer code. Keep it safe."
        ].join("\n"),
        html: [
          "<div style='font-family:Arial,sans-serif;line-height:1.7;color:#222;max-width:560px;margin:auto'>",
          "<h2>Your Work Hours license is active</h2>",
          "<p>Your latest device transfer code is:</p>",
          "<p style='font-family:monospace;font-size:18px;padding:14px;background:#eaf8f0;border-radius:8px;overflow-wrap:anywhere'>" + safeCode + "</p>",
          "<p>Use this one-time code to move your lifetime license to another device. This code replaces any previous transfer code. Keep the latest one safe.</p>",
          "</div>"
        ].join("")
      })
    });
    return response.ok;
  } catch (_) {
    return false;
  }
}


async function getVerifiedAccount(request, env, deviceHash) {
  const secret = env.ACCOUNT_SESSION_SECRET || env.ADMIN_SESSION_SECRET;
  if (!secret || secret.length < 32) return null;
  const header = request.headers.get("Cookie") || "";
  const token = header.split(";").map(part=>part.trim()).find(part=>part.startsWith("wh_account_session="))?.slice("wh_account_session=".length) || "";
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const sessionHash = await sha256(secret + ":account-session:" + token);
  const now = Date.now();
  const session = await env.DB.prepare(
    "SELECT s.user_id,s.device_hash,u.email FROM account_sessions s JOIN account_users u ON u.user_id=s.user_id WHERE s.session_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND u.account_status='active' LIMIT 1"
  ).bind(sessionHash,now).first();
  if (!session || session.device_hash !== deviceHash) return null;
  const binding = await env.DB.prepare(
    "SELECT 1 AS ok FROM account_devices WHERE user_id=? AND device_hash=? AND binding_status='bound' LIMIT 1"
  ).bind(session.user_id,deviceHash).first();
  if (!binding) return null;
  return {userId:session.user_id,email:session.email};
}

async function handle(request, env) {
  if (request.method === "POST" && !requestIsSameOrigin(request)) return json({error:"Cross-origin request denied."},403);
  const url = new URL(request.url);
  const action = url.pathname.split("/").filter(Boolean).pop();
  let data = {};
  if (request.method === "POST") {
    try { data = await readJsonLimited(request, 64 * 1024); } catch (error) { return json({ error: error?.status === 413 ? "Payload too large." : "Invalid JSON." }, error?.status || 400); }
  } else if (request.method === "GET") {
    data = { deviceId: url.searchParams.get("deviceId") };
  } else {
    return json({ error: "Method not allowed." }, 405);
  }

  let deviceHash;
  try { deviceHash = await getDeviceHash(data); }
  catch { return json({ error: "معرّف الجهاز غير صالح." }, 400); }

  const now = Date.now();

  if (!env.DB) return json({ error: "D1 database binding DB is missing." }, 503);
  const account = await getVerifiedAccount(request,env,deviceHash);
  if (!account) return json({error:"يجب تسجيل الدخول بالبريد الإلكتروني وربط هذا الجهاز بحسابك قبل استخدام التطبيق."},401);

  if (action === "activate" && request.method === "POST") {
    if (!await allowLicenseAttempt(env, request)) {
      return json({ error: "تم إيقاف محاولات التفعيل مؤقتًا لحماية الترخيص. حاول بعد 15 دقيقة." }, 429);
    }
  }

  if (action === "events-stream" && request.method === "GET") {
    const origin = request.headers.get("Origin");
    if (!origin || origin !== url.origin) return json({error:"طلب اتصال غير مسموح."}, 403);
    if (request.headers.get("Upgrade") !== "websocket") return json({error:"يلزم اتصال WebSocket."}, 426);
    if (!env.LICENSE_EVENTS) return json({error:"خدمة الاتصال اللحظي غير مهيأة."}, 503);
    const activation = await env.DB.prepare(
      "SELECT a.license_hash FROM activations a JOIN licenses l ON l.license_hash = a.license_hash JOIN account_licenses al ON al.license_hash=a.license_hash AND al.user_id=? AND al.unlinked_at IS NULL WHERE a.device_hash = ? AND l.status IN ('active','revoked') ORDER BY a.last_seen_at DESC LIMIT 1"
    ).bind(account.userId,deviceHash).first();
    if (!activation) return json({error:"لا يوجد ترخيص مرتبط بهذا الجهاز."}, 403);
    const id = env.LICENSE_EVENTS.idFromName("license-device:" + activation.license_hash);
    return env.LICENSE_EVENTS.get(id).fetch(request);
  }

  if (action === "heartbeat" && request.method === "POST") {
    await ensureLicenseControlSchema(env);
    await ensureDeviceMonitoringSchema(env);
    const saved = await env.DB.prepare("SELECT setting_value FROM admin_settings WHERE setting_key = 'device_monitor'").first();
    let settings = {enabled:true, intervalMinutes:0.5};
    try { if (saved?.setting_value) settings = {...settings, ...JSON.parse(saved.setting_value)}; } catch {}
    const intervalMinutes = [0.5,1,2,5,10,15,30].includes(Number(settings.intervalMinutes)) ? Number(settings.intervalMinutes)  : 0.5;
    if (settings.enabled === false) return json({enabled:false, intervalMinutes});
    const activation = await env.DB.prepare(
      "SELECT a.license_hash FROM activations a JOIN account_licenses al ON al.license_hash=a.license_hash AND al.user_id=? AND al.unlinked_at IS NULL WHERE a.device_hash = ? LIMIT 1"
    ).bind(account.userId,deviceHash).first();
    if (!activation) return json({enabled:true, intervalMinutes, recorded:false});
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO device_heartbeats (license_hash, device_hash, last_seen_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(license_hash, device_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at"
      ).bind(activation.license_hash, deviceHash, now),
      env.DB.prepare(
        "INSERT INTO license_devices (license_hash, device_hash, binding_status, activated_at, last_heartbeat_at, device_label, user_agent, created_at, updated_at) " +
        "SELECT ?, ?, 'bound', a.activated_at, ?, ?, ?, ?, ? FROM activations a WHERE a.license_hash = ? AND a.device_hash = ? " +
        "ON CONFLICT(license_hash, device_hash) DO UPDATE SET last_heartbeat_at = excluded.last_heartbeat_at, user_agent = excluded.user_agent, updated_at = excluded.updated_at"
      ).bind(activation.license_hash, deviceHash, now, String(data.deviceLabel || "").slice(0,80), request.headers.get("User-Agent") || "", now, now, activation.license_hash, deviceHash)
    ]);
    await publishLicenseControlSignal(env, {event:"device_heartbeat", licenseHash:activation.license_hash, deviceHash, checkedAt:now});
    return json({enabled:true, intervalMinutes, recorded:true, checkedAt:now});
  }

  if (action === "trial" && request.method === "POST") {
    await env.DB.prepare(
      "UPDATE account_users SET trial_started_at=COALESCE(trial_started_at,?), trial_expires_at=COALESCE(trial_expires_at,?), updated_at=? WHERE user_id=?"
    ).bind(now,now+TRIAL_MS,now,account.userId).run();
  }

  if (action === "activate" && request.method === "POST") {
    await ensureLicenseControlSchema(env);
    const licenseKey = typeof data.licenseKey === "string" ? data.licenseKey.trim().toUpperCase() : "";
    const recoveryInput = typeof data.recoveryCode === "string" ? data.recoveryCode.trim().toUpperCase() : "";
    if (licenseKey.length < 8 && recoveryInput.length < 16) return json({ error: "أدخل مفتاح الترخيص أو رمز الاسترداد." }, 400);
    let licenseHash = licenseKey.length >= 8 ? await sha256(licenseKey) : "";
    let license = licenseHash ? await env.DB.prepare("SELECT license_hash, status, max_devices FROM licenses WHERE license_hash = ?").bind(licenseHash).first() : null;
    const suppliedRecoveryHash = recoveryInput ? await sha256(recoveryInput) : "";
    if (!license && suppliedRecoveryHash) {
      const found = await env.DB.prepare("SELECT r.license_hash, l.status, l.max_devices FROM license_recovery_codes r JOIN licenses l ON l.license_hash = r.license_hash WHERE r.recovery_hash = ? LIMIT 1").bind(suppliedRecoveryHash).first();
      if (found) { licenseHash = found.license_hash; license = found; }
    }
    if (!license || license.status !== "active") return json({ error: "مفتاح الترخيص أو رمز الاسترداد غير صالح أو الترخيص موقوف." }, 403);
    const accountLicense = await env.DB.prepare(
      "SELECT 1 AS linked FROM account_licenses WHERE license_hash=? AND user_id=? AND unlinked_at IS NULL LIMIT 1"
    ).bind(licenseHash,account.userId).first();
    if (!accountLicense) return json({error:"هذا الترخيص غير مرتبط ببريد حسابك الموثق. سجّل الدخول بالبريد الذي تم شراء الترخيص أو استلامه عليه، أو اطلب من المطور ربطه بحسابك."},403);
    const deviceBinding = await env.DB.prepare(
      "SELECT binding_status FROM license_devices WHERE license_hash = ? AND device_hash = ? LIMIT 1"
    ).bind(licenseHash, deviceHash).first();
    if (deviceBinding && deviceBinding.binding_status !== "bound") {
      return json({error:"تم منع هذا الجهاز من استخدام الترخيص. اطلب من المطور إعادة السماح به من لوحة التحكم."}, 403);
    }
    const current = await env.DB.prepare("SELECT device_hash, recovery_hash FROM activations WHERE license_hash = ?").bind(licenseHash).all();
    const sameDevice = (current.results || []).find(x => x.device_hash === deviceHash);
    let recoveryCode = null;
    let recoveryHash = suppliedRecoveryHash;
    let activationHandled = false;
    if (recoveryInput) {
      recoveryCode = newCode();
      recoveryHash = await sha256(recoveryCode);

      // Consume the recovery code, revoke the previous device, and activate
      // the new device in one atomic D1 batch. Conditional statements ensure
      // a stale/replayed code cannot revoke an existing activation.
      const hasStatusColumn = await hasActivationStatusColumn(env);
      const activationStatement = hasStatusColumn
        ? env.DB.prepare(
          "INSERT INTO activations (license_hash, device_hash, activated_at, last_seen_at, recovery_hash, last_status) SELECT ?, ?, ?, ?, ?, 'licensed' WHERE EXISTS (SELECT 1 FROM license_recovery_codes WHERE license_hash = ? AND recovery_hash = ?) ON CONFLICT(license_hash, device_hash) DO UPDATE SET activated_at = excluded.activated_at, last_seen_at = excluded.last_seen_at, recovery_hash = excluded.recovery_hash, last_status = 'licensed'"
        ).bind(licenseHash, deviceHash, now, now, recoveryHash, licenseHash, recoveryHash)
        : env.DB.prepare(
          "INSERT INTO activations (license_hash, device_hash, activated_at, last_seen_at, recovery_hash) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM license_recovery_codes WHERE license_hash = ? AND recovery_hash = ?) ON CONFLICT(license_hash, device_hash) DO UPDATE SET activated_at = excluded.activated_at, last_seen_at = excluded.last_seen_at, recovery_hash = excluded.recovery_hash"
        ).bind(licenseHash, deviceHash, now, now, recoveryHash, licenseHash, recoveryHash);
      const results = await env.DB.batch([
        env.DB.prepare(
          "UPDATE license_recovery_codes SET recovery_hash = ?, created_at = ? WHERE license_hash = ? AND recovery_hash = ?"
        ).bind(recoveryHash, now, licenseHash, suppliedRecoveryHash),
        env.DB.prepare(
          "DELETE FROM activations WHERE license_hash = ? AND device_hash != ? AND EXISTS (SELECT 1 FROM license_recovery_codes WHERE license_hash = ? AND recovery_hash = ?)"
        ).bind(licenseHash, deviceHash, licenseHash, recoveryHash),
        activationStatement
      ]);
      if (!results[0]?.meta?.changes) {
        return json({ error: "تم استخدام رمز الاسترداد بالفعل. استخدم أحدث رمز لديك." }, 409);
      }
      activationHandled = true;
    } else if (current.results?.length && !sameDevice) {
      return json({ error: "هذا الترخيص مرتبط بجهاز آخر. أدخل رمز الاسترداد لنقله." }, 409);
    } else if (sameDevice) {
      recoveryCode = newCode();
      recoveryHash = await sha256(recoveryCode);
    } else {
      const saved = await env.DB.prepare("SELECT recovery_hash FROM license_recovery_codes WHERE license_hash = ? LIMIT 1").bind(licenseHash).first();
      if (saved) recoveryHash = saved.recovery_hash;
      else { recoveryCode = newCode(); recoveryHash = await sha256(recoveryCode); }
    }
    if (!activationHandled) {
      const hasStatusColumn = await hasActivationStatusColumn(env);
      if (hasStatusColumn) {
        const inserted = await env.DB.prepare(
          "INSERT INTO activations (license_hash, device_hash, activated_at, last_seen_at, recovery_hash, last_status) " +
          "SELECT ?, ?, ?, ?, ?, 'licensed' WHERE NOT EXISTS (SELECT 1 FROM activations WHERE license_hash = ? AND device_hash != ?) " +
          "ON CONFLICT(license_hash, device_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at, recovery_hash = excluded.recovery_hash, last_status = 'licensed'"
        ).bind(licenseHash, deviceHash, now, now, recoveryHash, licenseHash, deviceHash).run();
        if (!inserted?.meta?.changes) {
          const currentDevice = await env.DB.prepare("SELECT device_hash FROM activations WHERE license_hash = ? LIMIT 1").bind(licenseHash).first();
          if (!currentDevice || currentDevice.device_hash !== deviceHash) {
            return json({ error: "هذا الترخيص مرتبط بجهاز آخر. أدخل رمز الاسترداد لنقله." }, 409);
          }
        }
      } else {
        const inserted = await env.DB.prepare(
          "INSERT INTO activations (license_hash, device_hash, activated_at, last_seen_at, recovery_hash) " +
          "SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM activations WHERE license_hash = ? AND device_hash != ?) " +
          "ON CONFLICT(license_hash, device_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at, recovery_hash = excluded.recovery_hash"
        ).bind(licenseHash, deviceHash, now, now, recoveryHash, licenseHash, deviceHash).run();
        if (!inserted?.meta?.changes) {
          const currentDevice = await env.DB.prepare("SELECT device_hash FROM activations WHERE license_hash = ? LIMIT 1").bind(licenseHash).first();
          if (!currentDevice || currentDevice.device_hash !== deviceHash) {
            return json({ error: "هذا الترخيص مرتبط بجهاز آخر. أدخل رمز الاسترداد لنقله." }, 409);
          }
        }
      }
      await env.DB.prepare("INSERT INTO license_recovery_codes (license_hash, recovery_hash, created_at) VALUES (?, ?, ?) ON CONFLICT(license_hash) DO UPDATE SET recovery_hash = excluded.recovery_hash, created_at = excluded.created_at").bind(licenseHash, recoveryHash, now).run();
    }
    if (recoveryInput) {
      await env.DB.prepare("UPDATE license_devices SET binding_status = 'transferred', last_verified_status = 'not_bound', updated_at = ? WHERE license_hash = ? AND device_hash != ? AND binding_status = 'bound'").bind(now, licenseHash, deviceHash).run();
    }
    await env.DB.prepare(
      "INSERT INTO license_devices (license_hash, device_hash, binding_status, activated_at, last_verified_at, last_verified_status, user_agent, created_at, updated_at) " +
      "SELECT ?, ?, 'bound', a.activated_at, ?, 'licensed', ?, a.activated_at, ? FROM activations a WHERE a.license_hash = ? AND a.device_hash = ? " +
      "ON CONFLICT(license_hash, device_hash) DO UPDATE SET binding_status = 'bound', last_verified_at = excluded.last_verified_at, last_verified_status = 'licensed', user_agent = excluded.user_agent, updated_at = excluded.updated_at"
    ).bind(licenseHash, deviceHash, now, request.headers.get("User-Agent") || "", now, licenseHash, deviceHash).run();
    await recordClientLicenseEvent(env, {
      licenseHash, deviceHash, type:recoveryInput ? "license_device_transferred" : "license_device_activated",
      previous:{status:sameDevice ? "bound" : "not_bound"},
      next:{status:"licensed"}, details:{recoveryTransfer:!!recoveryInput, activatedAt:now}
    });
    const signed = await entitlement(env, "lifetime", deviceHash, now + OFFLINE_MS, licenseHash);
    const recoveryCodeEmailSent = recoveryCode
      ? await sendRecoveryCodeEmail(env, licenseHash, recoveryCode)
      : false;
    return json({
      status: "licensed",
      entitlement: signed,
      recoveryCode: recoveryCodeEmailSent ? null : recoveryCode,
      recoveryCodeEmailSent,
      recoveryCodeShownOnce: !!recoveryCode && !recoveryCodeEmailSent
    });
  }
  if (action !== "status" && action !== "trial") return json({ error: "Unknown license action." }, 404);
  if (action === "status") {
    await ensureLicenseControlSchema(env);
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS creator_account_entitlements (
      user_id TEXT PRIMARY KEY,
      activated_at INTEGER NOT NULL,
      activated_by TEXT NOT NULL DEFAULT 'developer-dashboard',
      revoked_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES account_users(user_id) ON DELETE RESTRICT
    )`).run();
    const creatorAccount = await env.DB.prepare(
      "SELECT activated_at FROM creator_account_entitlements WHERE user_id = ? AND revoked_at IS NULL LIMIT 1"
    ).bind(account.userId).first();
    if (creatorAccount) {
      // The privilege belongs to the verified account, but each signed client
      // envelope remains bound to the current device to prevent token copying.
      const creatorEntitlement = await signEntitlement(env, {
        v:1,
        kind:"creator",
        deviceHash,
        licenseHash:null,
        issuedAt:now,
        expiresAt:null
      });
      return json({status:"creator", checkedAt:now, activatedAt:creatorAccount.activated_at, entitlement:creatorEntitlement});
    }
  }

  const activation = await env.DB.prepare(
    "SELECT a.license_hash, l.status FROM activations a JOIN licenses l ON l.license_hash = a.license_hash JOIN account_licenses al ON al.license_hash=a.license_hash AND al.user_id=? AND al.unlinked_at IS NULL WHERE a.device_hash = ? ORDER BY a.last_seen_at DESC LIMIT 1"
  ).bind(account.userId,deviceHash).first();

  // Device confirmation is core license behavior. Try writing the optional
  // status column, but never let missing schema metadata prevent last_seen_at
  // from being updated or the authoritative license state reaching the client.
  if (activation?.status === "revoked" || activation?.status === "active") {
    const verifiedStatus = activation.status === "revoked" ? "revoked" : "licensed";
    const previousDevice = await env.DB.prepare(
      "SELECT last_verified_status, (SELECT MAX(created_at) FROM license_control_events WHERE license_hash = ? AND device_hash = ? AND event_type = 'device_license_verification_succeeded') AS last_success_event_at FROM license_devices WHERE license_hash = ? AND device_hash = ?"
    ).bind(activation.license_hash, deviceHash, activation.license_hash, deviceHash).first();
    try {
      await env.DB.prepare("UPDATE activations SET last_seen_at = ?, last_status = ? WHERE license_hash = ? AND device_hash = ?")
        .bind(now, verifiedStatus, activation.license_hash, deviceHash).run();
    } catch (_) {
      await env.DB.prepare("UPDATE activations SET last_seen_at = ? WHERE license_hash = ? AND device_hash = ?")
        .bind(now, activation.license_hash, deviceHash).run();
    }
    await env.DB.prepare(
      "INSERT INTO license_devices (license_hash, device_hash, binding_status, activated_at, last_verified_at, last_verified_status, user_agent, created_at, updated_at) " +
      "SELECT ?, ?, 'bound', a.activated_at, ?, ?, ?, a.activated_at, ? FROM activations a WHERE a.license_hash = ? AND a.device_hash = ? " +
      "ON CONFLICT(license_hash, device_hash) DO UPDATE SET binding_status = 'bound', last_verified_at = excluded.last_verified_at, last_verified_status = excluded.last_verified_status, user_agent = excluded.user_agent, updated_at = excluded.updated_at"
    ).bind(activation.license_hash, deviceHash, now, verifiedStatus, request.headers.get("User-Agent") || "", now, activation.license_hash, deviceHash).run();
    const verificationFailed = verifiedStatus === "revoked";
    const stateChanged = previousDevice?.last_verified_status !== verifiedStatus;
    const successLogDue = !verificationFailed &&
      (!Number(previousDevice?.last_success_event_at || 0) || now - Number(previousDevice.last_success_event_at) >= 5 * 60 * 1000);
    if (stateChanged || successLogDue) {
      await recordClientLicenseEvent(env, {
        licenseHash:activation.license_hash, deviceHash,
        type:verificationFailed ? "device_license_verification_failed"
          : successLogDue ? "device_license_verification_succeeded" : "device_license_state_confirmed",
        outcome:verificationFailed ? "failure" : "success",
        previous:{status:previousDevice?.last_verified_status || "pending"},
        next:{status:verifiedStatus},
        details:{checkedAt:now, reason:verificationFailed ? "license_revoked" : "license_active"}
      });
    }
    await env.DB.prepare(
      "UPDATE license_device_commands SET delivery_status = 'acknowledged', acknowledged_at = ?, result_json = ? " +
      "WHERE license_hash = ? AND device_hash = ? AND command_type = ? AND delivery_status IN ('pending','sent')"
    ).bind(now, JSON.stringify({status:verifiedStatus, checkedAt:now}), activation.license_hash, deviceHash, verifiedStatus === "revoked" ? "revoke" : "reactivate").run();
    if (verifiedStatus === "revoked") return json({status:"revoked", checkedAt:now, commandAcknowledged:true});
    const signed = await entitlement(env, "lifetime", deviceHash, now + OFFLINE_MS, activation.license_hash);
    return json({status:"licensed", checkedAt:now, entitlement:signed, commandAcknowledged:true});
  }

  const removedBinding = await env.DB.prepare(
    "SELECT license_hash, last_verified_status FROM license_devices WHERE device_hash = ? AND binding_status IN ('transferred','removed') ORDER BY updated_at DESC LIMIT 1"
  ).bind(deviceHash).first();
  if (removedBinding) {
    const pendingTransfer = await env.DB.prepare(
      "SELECT command_id FROM license_device_commands WHERE license_hash = ? AND device_hash = ? AND command_type IN ('transfer','remove_device') AND delivery_status IN ('pending','sent') LIMIT 1"
    ).bind(removedBinding.license_hash, deviceHash).first();
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE license_device_commands SET delivery_status = 'acknowledged', acknowledged_at = ?, result_json = ? WHERE license_hash = ? AND device_hash = ? AND command_type IN ('transfer','remove_device') AND delivery_status IN ('pending','sent')"
      ).bind(now, JSON.stringify({status:"not_bound", checkedAt:now}), removedBinding.license_hash, deviceHash),
      env.DB.prepare(
        "UPDATE license_devices SET last_verified_at = ?, last_verified_status = 'not_bound', updated_at = ? WHERE license_hash = ? AND device_hash = ?"
      ).bind(now, now, removedBinding.license_hash, deviceHash)
    ]);
    if (pendingTransfer) {
      await recordClientLicenseEvent(env, {
        licenseHash:removedBinding.license_hash, deviceHash, type:"device_transfer_acknowledged",
        previous:{status:"transferred"}, next:{status:"not_bound"}, details:{checkedAt:now}
      });
    }
    if (removedBinding.last_verified_status !== "not_bound") {
      await recordClientLicenseEvent(env, {
        licenseHash:removedBinding.license_hash, deviceHash,
        type:"device_license_verification_failed", outcome:"failure",
        previous:{status:removedBinding.last_verified_status || "pending"},
        next:{status:"not_bound"}, details:{checkedAt:now, reason:"device_unbound"}
      });
    }
    return json({status:"revoked", reason:"device_unbound", checkedAt:now, commandAcknowledged:!!pendingTransfer});
  }

  const trial = await env.DB.prepare(
    "SELECT trial_started_at AS started_at, trial_expires_at AS expires_at FROM account_users WHERE user_id = ?"
  ).bind(account.userId).first();

  if (!trial) {
    if (action === "status") return json({ status: "not_started" });
    return json({ status: "not_started" }, 500);
  }
  if (trial.expires_at <= now) return json({ status: "expired", trialEndsAt: trial.expires_at });

  const signed = await entitlement(env, "trial", deviceHash, trial.expires_at);
  return json({
    status: "trial",
    trialStartedAt: trial.started_at,
    trialEndsAt: trial.expires_at,
    entitlement: signed
  });
}

export async function onRequest(context) {
  try {
    return await handle(context.request, context.env);
  } catch (error) {
    const message = error?.message === "LICENSE_SIGNING_NOT_CONFIGURED"
      ? "مفتاح توقيع التراخيص غير مضبوط على Cloudflare."
      : "حدث خطأ داخلي أثناء معالجة الترخيص.";
    return json({ error: message }, 503);
  }
}
