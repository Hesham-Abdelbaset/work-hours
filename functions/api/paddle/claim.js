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


function bytesToBase64(bytes) {
  let value = "";
  for (const byte of new Uint8Array(bytes)) value += String.fromCharCode(byte);
  return btoa(value);
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function signEntitlement(env, payload) {
  if (!env.LICENSE_PRIVATE_KEY_PKCS8) throw new Error("LICENSE_SIGNING_NOT_CONFIGURED");
  const raw = atob(env.LICENSE_PRIVATE_KEY_PKCS8);
  const keyBytes = Uint8Array.from(raw, character => character.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", keyBytes, { name: "Ed25519" }, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, key, new TextEncoder().encode(JSON.stringify(payload)));
  return { payload, signature: bytesToBase64(signature) };
}


async function ensureLicenseControlTables(env) {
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
}
async function publishPurchaseActivation(env, licenseHash, deviceHash) {
  if (!env.LICENSE_EVENTS) return;
  try {
    const id = env.LICENSE_EVENTS.idFromName("admin-license-control-events");
    await env.LICENSE_EVENTS.get(id).fetch("https://license-events.internal/publish", {
      method:"POST", headers:{"content-type":"application/json"},
      body:JSON.stringify({type:"license-control-update", event:"paddle_device_activated", licenseHash, deviceHash, emittedAt:Date.now()})
    });
  } catch (_) {}
}


async function verifiedAccountForPurchase(request, env, deviceHash) {
  const secret=env.ACCOUNT_SESSION_SECRET||env.ADMIN_SESSION_SECRET;
  if(!secret||secret.length<32)return null;
  const token=(request.headers.get("Cookie")||"").split(";").map(x=>x.trim()).find(x=>x.startsWith("wh_account_session="))?.slice("wh_account_session=".length)||"";
  if(!/^[a-f0-9]{64}$/.test(token))return null;
  const sessionHash=await sha256(secret+":account-session:"+token);
  const session=await env.DB.prepare("SELECT s.user_id,s.device_hash,u.email FROM account_sessions s JOIN account_users u ON u.user_id=s.user_id WHERE s.session_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND u.account_status='active' LIMIT 1").bind(sessionHash,Date.now()).first();
  if(!session||session.device_hash!==deviceHash)return null;
  const bound=await env.DB.prepare("SELECT 1 AS ok FROM account_devices WHERE user_id=? AND device_hash=? AND binding_status='bound' LIMIT 1").bind(session.user_id,deviceHash).first();
  return bound?{userId:session.user_id,email:session.email}:null;
}

const CLAIM_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const MAX_CLAIM_ATTEMPTS = 10;

// Keep purchase-claim throttling separate from dashboard and manual-license attempts.
async function allowClaimAttempt(env, request) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const ipHash = await sha256("work-hours-paddle-claim-v1:" + env.LICENSE_PRIVATE_KEY_PKCS8 + ":" + ip);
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
  ).bind(ipHash, now, now, CLAIM_ATTEMPT_WINDOW_MS, now,
    now, CLAIM_ATTEMPT_WINDOW_MS, now, CLAIM_ATTEMPT_WINDOW_MS,
    MAX_CLAIM_ATTEMPTS, now, CLAIM_ATTEMPT_WINDOW_MS).run();

  const updated = await env.DB.prepare(
    "SELECT locked_until FROM admin_login_attempts WHERE ip_hash = ?"
  ).bind(ipHash).first();
  return !(updated?.locked_until && updated.locked_until > now);
}

export async function onRequest({ request, env }) {
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!requestIsSameOrigin(request)) return json({error:"Cross-origin request denied."},403);
  if (!env.DB || !env.PADDLE_PRICE_ID || !env.LICENSE_PRIVATE_KEY_PKCS8) {
    return json({ error: "Automatic purchase activation is not configured." }, 503);
  }
  if (!await allowClaimAttempt(env, request)) {
    return json({ error: "تم إيقاف محاولات ربط الشراء مؤقتًا لحماية الترخيص. حاول بعد 15 دقيقة." }, 429);
  }

  let data;
  try { data = await readJsonLimited(request, 16 * 1024); } catch (error) { return json({ error: error?.status === 413 ? "Payload too large." : "Invalid JSON." }, error?.status || 400); }
  const transactionId = typeof data.transactionId === "string" ? data.transactionId.trim() : "";
  const deviceId = typeof data.deviceId === "string" ? data.deviceId : "";
  const claimToken = typeof data.claimToken === "string" ? data.claimToken : "";
  if (!/^txn_[a-z0-9]{26}$/.test(transactionId)) return json({ error: "Invalid purchase reference." }, 400);
  if (deviceId.length < 16 || deviceId.length > 100) return json({ error: "Invalid device identifier." }, 400);
  if (!/^[a-f0-9]{64}$/.test(claimToken)) return json({ error: "Invalid purchase claim." }, 403);

  const order = await env.DB.prepare(
    "SELECT license_hash, price_id, payment_status, email_status, customer_email FROM paddle_orders WHERE transaction_id = ? LIMIT 1"
  ).bind(transactionId).first();
  if (!order || order.payment_status !== "completed" || order.price_id !== env.PADDLE_PRICE_ID || !order.license_hash) {
    return json({ error: "PURCHASE_NOT_READY" }, 409);
  }
  if (order.email_status !== "sent") return json({ error: "PURCHASE_EMAIL_PENDING" }, 409);

  const license = await env.DB.prepare(
    "SELECT status, note FROM licenses WHERE license_hash = ? LIMIT 1"
  ).bind(order.license_hash).first();
  if (!license || license.status !== "active") return json({ error: "LICENSE_NOT_ACTIVE" }, 403);
  const expectedClaimHash = String(license.note || "").split("|claim_hash:")[1] || "";
  const suppliedClaimHash = await sha256(claimToken);
  if (!expectedClaimHash || expectedClaimHash !== suppliedClaimHash) {
    return json({ error: "PURCHASE_CLAIM_MISMATCH" }, 403);
  }

  const deviceHash = await sha256("work-hours-device-v1:" + deviceId);
  const account = await verifiedAccountForPurchase(request,env,deviceHash);
  if(!account) return json({error:"سجّل الدخول إلى حساب Work Hours بالبريد الإلكتروني قبل ربط عملية الشراء."},401);
  if(String(order.customer_email||"").trim().toLowerCase()!==String(account.email||"").trim().toLowerCase()) {
    return json({error:"يجب أن يطابق بريد حساب Work Hours البريد المستخدم في عملية الشراء. سجّل الدخول بالبريد الذي اشتريت به."},403);
  }
  const linked = await env.DB.prepare("INSERT OR IGNORE INTO account_licenses (license_hash,user_id,link_method,linked_at,linked_by) VALUES (?,?, 'paddle_email',?,'paddle_purchase')").bind(order.license_hash,account.userId,Date.now()).run();
  const owner = await env.DB.prepare("SELECT user_id FROM account_licenses WHERE license_hash=? AND unlinked_at IS NULL").bind(order.license_hash).first();
  if(!owner||owner.user_id!==account.userId) return json({error:"عملية الشراء مرتبطة بحساب آخر ولا يمكن نقلها بمجرد معرفة رقم العملية."},409);
  await ensureLicenseControlTables(env);
  const now = Date.now();
  const recovery = await env.DB.prepare(
    "SELECT recovery_hash FROM license_recovery_codes WHERE license_hash = ? LIMIT 1"
  ).bind(order.license_hash).first();
  if (!recovery?.recovery_hash) return json({ error: "TRANSFER_CODE_NOT_READY" }, 409);

  const activation = await env.DB.prepare(
    "SELECT device_hash FROM activations WHERE license_hash = ? LIMIT 1"
  ).bind(order.license_hash).first();
  if (activation && activation.device_hash !== deviceHash) {
    return json({ error: "LICENSE_ALREADY_BOUND_TO_ANOTHER_DEVICE" }, 409);
  }

  const inserted = await env.DB.prepare(
    "INSERT INTO activations (license_hash, device_hash, activated_at, last_seen_at, recovery_hash, last_status) SELECT ?, ?, ?, ?, ?, 'licensed' WHERE NOT EXISTS (SELECT 1 FROM activations WHERE license_hash = ? AND device_hash != ?) ON CONFLICT(license_hash, device_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at, last_status = 'licensed'"
  ).bind(order.license_hash, deviceHash, now, now, recovery.recovery_hash, order.license_hash, deviceHash).run();
  if (!inserted?.meta?.changes) {
    const current = await env.DB.prepare(
      "SELECT device_hash FROM activations WHERE license_hash = ? LIMIT 1"
    ).bind(order.license_hash).first();
    if (!current || current.device_hash !== deviceHash) {
      return json({ error: "LICENSE_ALREADY_BOUND_TO_ANOTHER_DEVICE" }, 409);
    }
  }
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO license_devices (license_hash, device_hash, binding_status, activated_at, last_verified_at, last_verified_status, created_at, updated_at) " +
      "SELECT ?, ?, 'bound', a.activated_at, ?, 'licensed', a.activated_at, ? FROM activations a WHERE a.license_hash = ? AND a.device_hash = ? " +
      "ON CONFLICT(license_hash, device_hash) DO UPDATE SET binding_status = 'bound', last_verified_at = excluded.last_verified_at, last_verified_status = 'licensed', updated_at = excluded.updated_at"
    ).bind(order.license_hash, deviceHash, now, now, order.license_hash, deviceHash),
    env.DB.prepare(
      "INSERT INTO license_control_events (event_id, license_hash, device_hash, event_type, actor_type, actor_id, outcome, new_state_json, details_json, created_at) VALUES (?, ?, ?, 'paddle_device_activated', 'paddle', ?, 'success', ?, ?, ?)"
    ).bind(crypto.randomUUID(), order.license_hash, deviceHash, transactionId,
      JSON.stringify({status:"licensed"}), JSON.stringify({purchaseClaim:true}), now)
  ]);
  await publishPurchaseActivation(env, order.license_hash, deviceHash);

  const payload = {
    v: 1,
    kind: "lifetime",
    deviceHash,
    licenseHash: order.license_hash,
    issuedAt: now,
    expiresAt: now + 30 * 1000
  };
  const entitlement = await signEntitlement(env, payload);
  return json({ status: "licensed", entitlement, recoveryCodeEmailSent: true });
}
