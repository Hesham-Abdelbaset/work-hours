const TRIAL_MS = 7 * 24 * 60 * 60 * 1000;
const OFFLINE_MS = 5 * 24 * 60 * 60 * 1000;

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
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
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
    // independently limited by the client's issuedAt + OFFLINE_WINDOW_MS check.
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

async function handle(request, env) {
  const url = new URL(request.url);
  const action = url.pathname.split("/").filter(Boolean).pop();
  let data = {};
  if (request.method === "POST") {
    try { data = await request.json(); } catch { return json({ error: "Invalid JSON." }, 400); }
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

  if (action === "activate" && request.method === "POST") {
    if (!await allowLicenseAttempt(env, request)) {
      return json({ error: "تم إيقاف محاولات التفعيل مؤقتًا لحماية الترخيص. حاول بعد 15 دقيقة." }, 429);
    }
  }

  if (action === "heartbeat" && request.method === "POST") {
    await ensureDeviceMonitoringSchema(env);
    const saved = await env.DB.prepare("SELECT setting_value FROM admin_settings WHERE setting_key = 'device_monitor'").first();
    let settings = {enabled:true, intervalMinutes:1};
    try { if (saved?.setting_value) settings = {...settings, ...JSON.parse(saved.setting_value)}; } catch {}
    const intervalMinutes = [1,2,5,10,15,30].includes(Number(settings.intervalMinutes)) ? Number(settings.intervalMinutes) : 1;
    if (settings.enabled === false) return json({enabled:false, intervalMinutes});
    const activation = await env.DB.prepare(
      "SELECT license_hash FROM activations WHERE device_hash = ? LIMIT 1"
    ).bind(deviceHash).first();
    if (!activation) return json({enabled:true, intervalMinutes, recorded:false});
    await env.DB.prepare(
      "INSERT INTO device_heartbeats (license_hash, device_hash, last_seen_at) VALUES (?, ?, ?) " +
      "ON CONFLICT(license_hash, device_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at"
    ).bind(activation.license_hash, deviceHash, now).run();
    return json({enabled:true, intervalMinutes, recorded:true, checkedAt:now});
  }

  if (action === "trial" && request.method === "POST") {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO trials (device_hash, started_at, expires_at, created_at) VALUES (?, ?, ?, ?)"
    ).bind(deviceHash, now, now + TRIAL_MS, now).run();
  }

  if (action === "activate" && request.method === "POST") {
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
      const results = await env.DB.batch([
        env.DB.prepare(
          "UPDATE license_recovery_codes SET recovery_hash = ?, created_at = ? WHERE license_hash = ? AND recovery_hash = ?"
        ).bind(recoveryHash, now, licenseHash, suppliedRecoveryHash),
        env.DB.prepare(
          "DELETE FROM activations WHERE license_hash = ? AND device_hash != ? AND EXISTS (SELECT 1 FROM license_recovery_codes WHERE license_hash = ? AND recovery_hash = ?)"
        ).bind(licenseHash, deviceHash, licenseHash, recoveryHash),
        env.DB.prepare(
          "INSERT INTO activations (license_hash, device_hash, activated_at, last_seen_at, recovery_hash, last_status) SELECT ?, ?, ?, ?, ?, 'licensed' WHERE EXISTS (SELECT 1 FROM license_recovery_codes WHERE license_hash = ? AND recovery_hash = ?) ON CONFLICT(license_hash, device_hash) DO UPDATE SET activated_at = excluded.activated_at, last_seen_at = excluded.last_seen_at, recovery_hash = excluded.recovery_hash, last_status = 'licensed'"
        ).bind(licenseHash, deviceHash, now, now, recoveryHash, licenseHash, recoveryHash)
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
      await env.DB.prepare("INSERT INTO activations (license_hash, device_hash, activated_at, last_seen_at, recovery_hash, last_status) VALUES (?, ?, ?, ?, ?, 'licensed') ON CONFLICT(license_hash, device_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at, recovery_hash = excluded.recovery_hash, last_status = 'licensed'").bind(licenseHash, deviceHash, now, now, recoveryHash).run();
      await env.DB.prepare("INSERT INTO license_recovery_codes (license_hash, recovery_hash, created_at) VALUES (?, ?, ?) ON CONFLICT(license_hash) DO UPDATE SET recovery_hash = excluded.recovery_hash, created_at = excluded.created_at").bind(licenseHash, recoveryHash, now).run();
    }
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

  const activation = await env.DB.prepare(
    "SELECT a.license_hash, l.status FROM activations a JOIN licenses l ON l.license_hash = a.license_hash WHERE a.device_hash = ? ORDER BY a.last_seen_at DESC LIMIT 1"
  ).bind(deviceHash).first();

  // Device confirmation is core license behavior. Try writing the optional
  // status column, but never let missing schema metadata prevent last_seen_at
  // from being updated or the authoritative license state reaching the client.
  if (activation?.status === "revoked") {
    try {
      await env.DB.prepare("UPDATE activations SET last_seen_at = ?, last_status = 'revoked' WHERE license_hash = ? AND device_hash = ?")
        .bind(now, activation.license_hash, deviceHash).run();
    } catch (_) {
      try {
        await env.DB.prepare("UPDATE activations SET last_seen_at = ? WHERE license_hash = ? AND device_hash = ?")
          .bind(now, activation.license_hash, deviceHash).run();
      } catch (_) {}
    }
    return json({ status: "revoked", checkedAt: now });
  }

  if (activation?.status === "active") {
    try {
      await env.DB.prepare("UPDATE activations SET last_seen_at = ?, last_status = 'licensed' WHERE license_hash = ? AND device_hash = ?")
        .bind(now, activation.license_hash, deviceHash).run();
    } catch (_) {
      try {
        await env.DB.prepare("UPDATE activations SET last_seen_at = ? WHERE license_hash = ? AND device_hash = ?")
          .bind(now, activation.license_hash, deviceHash).run();
      } catch (_) {}
    }
    const signed = await entitlement(env, "lifetime", deviceHash, now + OFFLINE_MS, activation.license_hash);
    return json({ status: "licensed", checkedAt: now, entitlement: signed });
  }

  const trial = await env.DB.prepare(
    "SELECT started_at, expires_at FROM trials WHERE device_hash = ?"
  ).bind(deviceHash).first();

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
