const TRIAL_MS = 7 * 24 * 60 * 60 * 1000;
const OFFLINE_MS = 5 * 24 * 60 * 60 * 1000;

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
    expiresAt: Math.min(expiresAt || (now + OFFLINE_MS), now + OFFLINE_MS)
  };
  return signEntitlement(env, payload);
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

  // Creator access is a server-verified, device-independent entitlement.
  // The high-entropy creator key is stored only as a Cloudflare Worker secret.
  if (action === "creator" && request.method === "POST") {
    if (!env.CREATOR_ACCESS_KEY) return json({ error: "ترخيص صانع التطبيق غير مهيأ على الخادم." }, 503);
    if (typeof data.creatorKey !== "string" || data.creatorKey.length !== env.CREATOR_ACCESS_KEY.length) {
      return json({ error: "رمز صانع التطبيق غير صحيح." }, 403);
    }
    let difference = 0;
    for (let i = 0; i < env.CREATOR_ACCESS_KEY.length; i++) {
      difference |= data.creatorKey.charCodeAt(i) ^ env.CREATOR_ACCESS_KEY.charCodeAt(i);
    }
    if (difference !== 0) return json({ error: "رمز صانع التطبيق غير صحيح." }, 403);
    const signed = await entitlement(env, "creator", null, now + OFFLINE_MS);
    return json({ status: "creator", entitlement: signed });
  }

  if (!env.DB) return json({ error: "D1 database binding DB is missing." }, 503);

  if (action === "trial" && request.method === "POST") {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO trials (device_hash, started_at, expires_at, created_at) VALUES (?, ?, ?, ?)"
    ).bind(deviceHash, now, now + TRIAL_MS, now).run();
  }

  if (action === "activate" && request.method === "POST") {
    if (typeof data.licenseKey !== "string" || data.licenseKey.trim().length < 8) {
      return json({ error: "أدخل مفتاح ترخيص صحيح." }, 400);
    }
    const licenseHash = await sha256(data.licenseKey.trim().toUpperCase());
    const license = await env.DB.prepare(
      "SELECT license_hash, status, max_devices FROM licenses WHERE license_hash = ?"
    ).bind(licenseHash).first();
    if (!license || license.status !== "active") return json({ error: "مفتاح الترخيص غير صالح أو موقوف." }, 403);

    const current = await env.DB.prepare(
      "SELECT device_hash, recovery_hash FROM activations WHERE license_hash = ?"
    ).bind(licenseHash).all();
    const sameDevice = (current.results || []).find(x => x.device_hash === deviceHash);
    let recoveryCode = null;

    if (current.results?.length && !sameDevice) {
      if (typeof data.recoveryCode !== "string" || !data.recoveryCode.trim()) {
        return json({ error: "هذا الترخيص مرتبط بجهاز آخر. أدخل رمز الاسترداد لنقله." }, 409);
      }
      const recoveryHash = await sha256(data.recoveryCode.trim().toUpperCase());
      const match = (current.results || []).find(x => x.recovery_hash === recoveryHash);
      if (!match) return json({ error: "رمز الاسترداد غير صحيح." }, 403);
      await env.DB.prepare("DELETE FROM activations WHERE license_hash = ?").bind(licenseHash).run();
      recoveryCode = newCode();
    } else if (!sameDevice) {
      const count = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM activations WHERE license_hash = ?"
      ).bind(licenseHash).first();
      if ((count?.n || 0) >= license.max_devices) return json({ error: "تم الوصول إلى الحد الأقصى للأجهزة." }, 409);
      recoveryCode = newCode();
    } else {
      // Re-activating with the license key on its current device rotates the
      // one-time recovery code, allowing the owner to safely generate a replacement.
      recoveryCode = newCode();
    }

    const recoveryHash = await sha256(recoveryCode);
    await env.DB.prepare(
      "INSERT INTO activations (license_hash, device_hash, activated_at, last_seen_at, recovery_hash) VALUES (?, ?, ?, ?, ?) ON CONFLICT(license_hash, device_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at, recovery_hash = excluded.recovery_hash"
    ).bind(licenseHash, deviceHash, now, now, recoveryHash).run();

    const signed = await entitlement(env, "lifetime", deviceHash, now + OFFLINE_MS, licenseHash);
    return json({ status: "licensed", entitlement: signed, recoveryCode, recoveryCodeShownOnce: !!recoveryCode });
  }

  if (action !== "status" && action !== "trial") return json({ error: "Unknown license action." }, 404);

  const activation = await env.DB.prepare(
    "SELECT a.license_hash, l.status FROM activations a JOIN licenses l ON l.license_hash = a.license_hash WHERE a.device_hash = ? LIMIT 1"
  ).bind(deviceHash).first();

  if (activation?.status === "active") {
    await env.DB.prepare("UPDATE activations SET last_seen_at = ? WHERE license_hash = ? AND device_hash = ?")
      .bind(now, activation.license_hash, deviceHash).run();
    const signed = await entitlement(env, "lifetime", deviceHash, now + OFFLINE_MS, activation.license_hash);
    return json({ status: "licensed", entitlement: signed });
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
