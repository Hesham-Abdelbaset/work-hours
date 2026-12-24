const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 5;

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
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_license_control_events_license_time ON license_control_events(license_hash, created_at DESC)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_license_device_commands_pending ON license_device_commands(delivery_status, created_at)").run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS license_payment_adjustments (
    adjustment_id TEXT PRIMARY KEY, transaction_id TEXT NOT NULL, adjustment_type TEXT NOT NULL,
    status TEXT NOT NULL, amount TEXT, currency_code TEXT, occurred_at TEXT,
    paddle_event_id TEXT, recorded_at INTEGER NOT NULL
  )`).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_license_payment_adjustments_transaction ON license_payment_adjustments(transaction_id, recorded_at DESC)").run();
  await env.DB.prepare("INSERT OR IGNORE INTO license_devices (license_hash, device_hash, binding_status, activated_at, last_verified_status, created_at, updated_at) SELECT license_hash, device_hash, 'bound', activated_at, 'pending', activated_at, activated_at FROM activations").run();
  licenseControlSchemaReady = true;
}
async function recordLicenseControlEvent(env, event) {
  const now = Date.now();
  const eventId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO license_control_events (event_id, license_hash, device_hash, event_type, actor_type, actor_id, outcome, previous_state_json, new_state_json, details_json, correlation_id, created_at) VALUES (?, ?, ?, ?, 'admin', 'developer-dashboard', ?, ?, ?, ?, ?, ?)"
  ).bind(eventId, event.licenseHash || null, event.deviceHash || null, event.type, event.outcome || "success",
    event.previous == null ? null : JSON.stringify(event.previous),
    event.next == null ? null : JSON.stringify(event.next),
    event.details == null ? null : JSON.stringify(event.details),
    event.correlationId || eventId, now).run();
  return eventId;
}

async function publishLicenseControlEvent(env, payload) {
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
function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders }
  });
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
  let value = "";
  for (const byte of new Uint8Array(bytes)) value += String.fromCharCode(byte);
  return btoa(value);
}
function fromB64(value) {
  const raw = atob(value);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function base64UrlToBytes(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function digest(value) {
  const result = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(result)].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function signSession(env, payload) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.ADMIN_SESSION_SECRET), {name:"HMAC", hash:"SHA-256"}, false, ["sign"]);
  const body = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = bytesToBase64Url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return body + "." + signature;
}
async function verifySession(env, token) {
  if (!env.ADMIN_SESSION_SECRET || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  try {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.ADMIN_SESSION_SECRET), {name:"HMAC", hash:"SHA-256"}, false, ["verify"]);
    const valid = await crypto.subtle.verify("HMAC", key, base64UrlToBytes(parts[1]), new TextEncoder().encode(parts[0]));
    if (!valid) return false;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0])));
    return payload?.role === "admin" && Number.isFinite(payload.exp) && payload.exp > Date.now();
  } catch { return false; }
}
function cookieValue(request, name) {
  const cookie = request.headers.get("Cookie") || "";
  const item = cookie.split(";").map(x => x.trim()).find(x => x.startsWith(name + "="));
  return item ? item.slice(name.length + 1) : "";
}
function sameOrigin(request) {
  const origin = request.headers.get("Origin");
  return !!origin && origin === new URL(request.url).origin;
}
function newLicenseKey() {
  const data = crypto.getRandomValues(new Uint8Array(16));
  const hex = [...data].map(x => x.toString(16).padStart(2, "0").toUpperCase()).join("");
  return "WHG-" + hex.match(/.{1,4}/g).join("-");
}
async function encryptionKey(env) {
  if (!env.LICENSE_KEY_ENCRYPTION_SECRET || env.LICENSE_KEY_ENCRYPTION_SECRET.length < 32) {
    throw new Error("مفتاح تشفير التراخيص غير مهيأ على الخادم.");
  }
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(env.LICENSE_KEY_ENCRYPTION_SECRET));
  return crypto.subtle.importKey("raw", raw, {name:"AES-GCM"}, false, ["encrypt","decrypt"]);
}
async function encryptLicenseKey(env, value) {
  const key = await encryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({name:"AES-GCM", iv}, key, new TextEncoder().encode(value));
  return {iv:bytesToBase64Url(iv), ciphertext:bytesToBase64Url(new Uint8Array(ciphertext))};
}
async function decryptLicenseKey(env, iv, ciphertext) {
  const key = await encryptionKey(env);
  const plain = await crypto.subtle.decrypt({name:"AES-GCM", iv:base64UrlToBytes(iv)}, key, base64UrlToBytes(ciphertext));
  return new TextDecoder().decode(plain);
}
async function hasActivationStatusColumn(env) {
  const columns = await env.DB.prepare("PRAGMA table_info(activations)").all();
  return (columns.results || []).some(column => column.name === "last_status");
}
async function audit(env, action, subject = null) {
  await env.DB.prepare("INSERT INTO admin_audit_log (action, subject, created_at) VALUES (?, ?, ?)")
    .bind(action, subject, Date.now()).run();
}
async function checkLoginLimit(env, ip) {
  const ipHash = await digest(env.ADMIN_SESSION_SECRET + ":admin-ip:" + ip), now = Date.now();
  const row = await env.DB.prepare("SELECT window_started_at, attempts, locked_until FROM admin_login_attempts WHERE ip_hash = ?").bind(ipHash).first();
  if (row?.locked_until && row.locked_until > now) return {blocked:true, ipHash};
  return {blocked:false, ipHash, row, now, freshWindow:!row || now-row.window_started_at>=LOGIN_WINDOW_MS};
}
async function recordLoginFailure(env, s) {
  const attempts=s.freshWindow?1:(s.row?.attempts||0)+1, locked=attempts>=MAX_LOGIN_ATTEMPTS?s.now+LOGIN_WINDOW_MS:null;
  await env.DB.prepare("INSERT INTO admin_login_attempts (ip_hash, window_started_at, attempts, locked_until) VALUES (?, ?, ?, ?) ON CONFLICT(ip_hash) DO UPDATE SET window_started_at=excluded.window_started_at, attempts=excluded.attempts, locked_until=excluded.locked_until").bind(s.ipHash,s.freshWindow?s.now:s.row.window_started_at,attempts,locked).run();
  return !!locked;
}
async function sendLoginCode(request, env) {
  if(request.method!=="POST"||!sameOrigin(request)) return json({error:"طلب غير مسموح."},403);
  if(!env.DB||!env.ADMIN_EMAIL||!env.RESEND_API_KEY||!env.ADMIN_SESSION_SECRET||env.ADMIN_SESSION_SECRET.length<32) return json({error:"تسجيل الدخول بالبريد غير مهيأ بالكامل على الخادم."},503);
  const ip=request.headers.get("CF-Connecting-IP")||"unknown", s=await checkLoginLimit(env,ip);
  if(s.blocked) return json({error:"تم إيقاف محاولات الدخول مؤقتاً. حاول بعد 15 دقيقة."},429,{"retry-after":"900"});
  if(await recordLoginFailure(env,s)) return json({error:"تم تجاوز عدد طلبات الرموز. حاول بعد 15 دقيقة."},429,{"retry-after":"900"});
  const code=String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,"0"), now=Date.now(), email=env.ADMIN_EMAIL.toLowerCase();
  const hash=await digest(env.ADMIN_SESSION_SECRET+":admin-otp:"+email+":"+code);
  await env.DB.prepare("DELETE FROM admin_email_codes WHERE email = ?").bind(email).run();
  await env.DB.prepare("INSERT INTO admin_email_codes (email,code_hash,created_at,expires_at) VALUES (?,?,?,?)").bind(email,hash,now,now+600000).run();
  const sent=await fetch("https://api.resend.com/emails",{method:"POST",headers:{"authorization":"Bearer "+env.RESEND_API_KEY,"content-type":"application/json"},body:JSON.stringify({from:"Work Hours <licenses@itsheco.com>",to:[env.ADMIN_EMAIL],subject:"رمز الدخول إلى لوحة المطور - Work Hours",html:'<div dir="rtl" style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#18324f"><h2>تسجيل دخول لوحة المطور</h2><p>رمز الدخول:</p><div style="font-size:32px;font-weight:bold;letter-spacing:8px;background:#f1f6fc;padding:18px;text-align:center;border-radius:12px">'+code+'</div><p>صالح لمدة 10 دقائق ولمرة واحدة فقط.</p><p style="color:#71839a;font-size:12px">إذا لم تطلب هذا الرمز، فتجاهل الرسالة.</p></div>'})});
  if(!sent.ok){await env.DB.prepare("DELETE FROM admin_email_codes WHERE email = ?").bind(email).run();return json({error:"تعذر إرسال رسالة الدخول. تحقق من إعداد البريد وحاول لاحقاً."},502);}
  await audit(env,"admin_login_code_requested"); return json({ok:true});
}
async function verifyLoginCode(request, env) {
  if(request.method!=="POST"||!sameOrigin(request)) return json({error:"طلب غير مسموح."},403);
  if(!env.DB||!env.ADMIN_EMAIL||!env.ADMIN_SESSION_SECRET||env.ADMIN_SESSION_SECRET.length<32) return json({error:"تسجيل الدخول بالبريد غير مهيأ على الخادم."},503);
  let data;try{data=await readJsonLimited(request, 128 * 1024);}catch (error) { return json({error:"بيانات الطلب غير صحيحة."}, error?.status || 400); }
  const code=typeof data.code==="string"?data.code.trim():"";
  if(!/^\d{6}$/.test(code)) return json({error:"أدخل رمز الدخول المكون من 6 أرقام."},400);
  const ip=request.headers.get("CF-Connecting-IP")||"unknown",s=await checkLoginLimit(env,ip);
  if(s.blocked)return json({error:"تم إيقاف محاولات الدخول مؤقتاً. حاول بعد 15 دقيقة."},429,{"retry-after":"900"});
  const email=env.ADMIN_EMAIL.toLowerCase(),row=await env.DB.prepare("SELECT code_hash,expires_at FROM admin_email_codes WHERE email = ?").bind(email).first();
  const candidate=await digest(env.ADMIN_SESSION_SECRET+":admin-otp:"+email+":"+code);
  if(!row||row.expires_at<=s.now||candidate!==row.code_hash){const locked=await recordLoginFailure(env,s);return json({error:locked?"تم إيقاف محاولات الدخول مؤقتاً. حاول بعد 15 دقيقة.":"رمز الدخول غير صحيح أو انتهت صلاحيته."},locked?429:401);}
  const consumed = await env.DB.prepare("DELETE FROM admin_email_codes WHERE email = ? AND code_hash = ? AND expires_at > ?").bind(email,row.code_hash,s.now).run();
  if (Number(consumed.meta?.changes || 0) !== 1) {
    return json({error:"تم استخدام رمز الدخول بالفعل أو انتهت صلاحيته. اطلب رمزًا جديدًا."},409);
  }
  await env.DB.prepare("DELETE FROM admin_login_attempts WHERE ip_hash = ?").bind(s.ipHash).run();
  const token=await signSession(env,{role:"admin",exp:s.now+SESSION_TTL_MS,nonce:bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)))});
  await audit(env,"admin_login");
  return json({ok:true},200,{"set-cookie":"wh_admin_session="+token+"; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=28800"});
}
async function handle(request, env) {
  const url = new URL(request.url);
  const action = url.pathname.split("/").filter(Boolean).pop();
  if (action === "request-code") return sendLoginCode(request, env);
  if (action === "verify-code") return verifyLoginCode(request, env);
  if (action === "logout") {
    if (request.method !== "POST" || !sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    return json({ok:true}, 200, {"set-cookie":"wh_admin_session=; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=0"});
  }
  if (!env.DB || !await verifySession(env, cookieValue(request, "wh_admin_session"))) return json({error:"انتهت جلسة الدخول. سجّل الدخول مرة أخرى."}, 401);
  if (action === "events-stream" && request.method === "GET") {
    if (!sameOrigin(request)) return json({error:"طلب اتصال غير مسموح."}, 403);
    if (request.headers.get("Upgrade") !== "websocket") return json({error:"يلزم اتصال WebSocket."}, 426);
    if (!env.LICENSE_EVENTS) return json({error:"خدمة الأحداث اللحظية غير مهيأة في نسخة الاختبار."}, 503);
    const id = env.LICENSE_EVENTS.idFromName("admin-license-control-events");
    return env.LICENSE_EVENTS.get(id).fetch(request);
  }
  if (action === "session" && request.method === "GET") return json({authenticated:true});
  if (action === "accounts" && request.method === "GET") {
    const result = await env.DB.prepare(
      "SELECT u.user_id,u.email,u.account_status,u.created_at,u.trial_started_at,u.trial_expires_at," +
      "(SELECT COUNT(*) FROM account_devices d WHERE d.user_id=u.user_id) AS known_devices," +
      "(SELECT COUNT(*) FROM account_devices d WHERE d.user_id=u.user_id AND d.binding_status='bound') AS active_devices," +
      "(SELECT MAX(d.last_seen_at) FROM account_devices d WHERE d.user_id=u.user_id) AS last_device_seen," +
      "(SELECT COUNT(*) FROM account_licenses al WHERE al.user_id=u.user_id AND al.unlinked_at IS NULL) AS linked_licenses," +
      "(SELECT COUNT(*) FROM account_licenses al JOIN licenses l ON l.license_hash=al.license_hash WHERE al.user_id=u.user_id AND al.unlinked_at IS NULL AND l.status='active') AS active_licenses," +
      "(SELECT COUNT(*) FROM account_device_transfers t WHERE t.user_id=u.user_id AND t.transfer_status='completed') AS transfers," +
      "(SELECT MAX(t.completed_at) FROM account_device_transfers t WHERE t.user_id=u.user_id AND t.transfer_status='completed') AS last_transfer " +
      "FROM account_users u ORDER BY u.created_at DESC LIMIT 500"
    ).all();
    return json({accounts:(result.results||[]).map(row=>({
      id:row.user_id,email:row.email,status:row.account_status,createdAt:row.created_at,
      trialStartedAt:row.trial_started_at,trialExpiresAt:row.trial_expires_at,
      knownDevices:row.known_devices||0,activeDevices:row.active_devices||0,lastDeviceSeen:row.last_device_seen||null,
      linkedLicenses:row.linked_licenses||0,activeLicenses:row.active_licenses||0,
      transfers:row.transfers||0,lastTransfer:row.last_transfer||null
    }))});
  }
  if (action === "creator" && request.method === "POST") {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS creator_device_entitlements (
      device_hash TEXT PRIMARY KEY,
      activated_at INTEGER NOT NULL,
      activated_by TEXT NOT NULL DEFAULT 'developer-dashboard',
      revoked_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`).run();
    if (!sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    if (!env.LICENSE_PRIVATE_KEY_PKCS8) return json({error:"خدمة توقيع التراخيص غير مهيأة."}, 503);
    let data;
    try { data = await readJsonLimited(request, 128 * 1024); } catch (error) { return json({error:"بيانات الطلب غير صحيحة."}, error?.status || 400); }
    if (typeof data.deviceId !== "string" || data.deviceId.length < 16 || data.deviceId.length > 100) {
      return json({error:"تعذر التعرف على هذا الجهاز."}, 400);
    }
    const deviceHash = await digest("work-hours-device-v1:" + data.deviceId);
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO creator_device_entitlements (device_hash, activated_at, activated_by, revoked_at, created_at, updated_at) VALUES (?, ?, 'developer-dashboard', NULL, ?, ?) " +
      "ON CONFLICT(device_hash) DO UPDATE SET activated_at = excluded.activated_at, activated_by = excluded.activated_by, revoked_at = NULL, updated_at = excluded.updated_at"
    ).bind(deviceHash, now, now, now).run();
    const payload = {v:1, kind:"creator", deviceHash, licenseHash:null, issuedAt:now, expiresAt:null};
    const privateKey = await crypto.subtle.importKey("pkcs8", fromB64(env.LICENSE_PRIVATE_KEY_PKCS8), {name:"Ed25519"}, false, ["sign"]);
    const signature = await crypto.subtle.sign({name:"Ed25519"}, privateKey, new TextEncoder().encode(JSON.stringify(payload)));
    const entitlement = {payload, signature:b64(signature)};
    await audit(env, "creator_device_activated", deviceHash.slice(-12));
    return json({ok:true, entitlement});
  }
  if (action === "device-monitor" && request.method === "GET") {
    await ensureDeviceMonitoringSchema(env);
    const saved = await env.DB.prepare("SELECT setting_value FROM admin_settings WHERE setting_key = 'device_monitor'").first();
    let settings = {enabled:true, intervalMinutes:0.5};
    try { if (saved?.setting_value) settings = {...settings, ...JSON.parse(saved.setting_value)}; } catch {}
    if (![0.5,1,2,5,10,15,30].includes(Number(settings.intervalMinutes))) settings.intervalMinutes = 0.5;
    settings.enabled = settings.enabled !== false;
    return json({settings});
  }
  if (action === "device-monitor" && request.method === "POST") {
    await ensureDeviceMonitoringSchema(env);
    if (!sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    let data;
    try { data = await readJsonLimited(request, 128 * 1024); } catch (error) { return json({error:"بيانات الإعدادات غير صحيحة."}, error?.status || 400); }
    const enabled = data.enabled === true;
    const intervalMinutes = Number(data.intervalMinutes);
    if (![0.5,1,2,5,10,15,30].includes(intervalMinutes)) return json({error:"اختر فترة تحقق صحيحة."}, 400);
    const settings = {enabled, intervalMinutes};
    await env.DB.prepare(
      "INSERT INTO admin_settings (setting_key, setting_value, updated_at) VALUES ('device_monitor', ?, ?) " +
      "ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at"
    ).bind(JSON.stringify(settings), Date.now()).run();
    await audit(env, "device_monitor_settings_updated", (enabled ? "enabled" : "disabled") + ":" + intervalMinutes);
    return json({ok:true, settings});
  }
  if (action === "licenses" && request.method === "GET") {
    await ensureDeviceMonitoringSchema(env);
    const search = url.searchParams.get("q")?.trim().slice(0,120) || "";
    const pattern = "%" + search + "%";
    const archived = url.searchParams.get("archived") === "1";
    // Keep the dashboard compatible with preview databases where migration 0010
    // has not yet been applied. Missing verification metadata must never hide license records.
    const activationSchema = await env.DB.prepare("PRAGMA table_info(activations)").all();
    const hasDeviceStatus = (activationSchema.results || []).some(column => column.name === "last_status");
    const verifiedActiveSql = hasDeviceStatus
      ? "(SELECT COUNT(DISTINCT a.device_hash) FROM activations a WHERE a.license_hash = l.license_hash AND a.last_status = 'licensed')"
      : "(SELECT COUNT(DISTINCT a.device_hash) FROM activations a WHERE a.license_hash = l.license_hash AND l.status = 'active' AND a.last_seen_at > 0)";
    const verifiedRevokedSql = hasDeviceStatus
      ? "(SELECT COUNT(DISTINCT a.device_hash) FROM activations a WHERE a.license_hash = l.license_hash AND a.last_status = 'revoked')"
      : "(SELECT COUNT(DISTINCT a.device_hash) FROM activations a WHERE a.license_hash = l.license_hash AND l.status = 'revoked' AND a.last_seen_at > 0)";
    const lastDeviceStatusSql = hasDeviceStatus
      ? "(SELECT a.last_status FROM activations a WHERE a.license_hash = l.license_hash ORDER BY COALESCE(a.last_seen_at, 0) DESC LIMIT 1)"
      : "(SELECT CASE WHEN l.status = 'active' THEN 'licensed' ELSE 'revoked' END FROM activations a WHERE a.license_hash = l.license_hash AND a.last_seen_at > 0 ORDER BY a.last_seen_at DESC LIMIT 1)";
    const result = await env.DB.prepare(
      "SELECT l.license_hash, l.status, l.max_devices, l.created_at, l.source, l.recipient_label, l.recipient_phone, l.recipient_email, l.issue_type, l.amount, l.currency, l.order_reference, l.customer_notes, " +
      "po.transaction_id, po.customer_email AS paddle_email, po.currency_code AS paddle_currency, po.total_amount AS paddle_total, " +
      "(SELECT COUNT(DISTINCT a.device_hash) FROM activations a WHERE a.license_hash = l.license_hash AND l.status = 'active') AS activated_devices, " +
      "(SELECT COUNT(DISTINCT a.device_hash) FROM activations a WHERE a.license_hash = l.license_hash) AS known_devices, " +
      verifiedActiveSql + " AS verified_active_devices, " +
      verifiedRevokedSql + " AS verified_revoked_devices, " +
      "(SELECT a.last_seen_at FROM activations a WHERE a.license_hash = l.license_hash ORDER BY COALESCE(a.last_seen_at, 0) DESC LIMIT 1) AS last_seen_at, " +
      "(SELECT MAX(h.last_seen_at) FROM device_heartbeats h WHERE h.license_hash = l.license_hash) AS last_heartbeat_at, " +
      lastDeviceStatusSql + " AS last_device_status " +
      "FROM licenses l LEFT JOIN paddle_orders po ON po.license_hash = l.license_hash " +
      "WHERE (? = '' OR COALESCE(NULLIF(l.recipient_label,''), po.customer_email, '') LIKE ? OR COALESCE(l.recipient_phone,'') LIKE ? OR COALESCE(l.recipient_email, po.customer_email, '') LIKE ? OR COALESCE(l.order_reference, po.transaction_id, '') LIKE ? OR COALESCE(l.customer_notes,'') LIKE ? OR COALESCE(po.transaction_id,'') LIKE ?) " +
      "AND ((? = 1 AND EXISTS (SELECT 1 FROM admin_audit_log h WHERE h.action = 'license_archived' AND h.subject = l.license_hash)) OR (? = 0 AND NOT EXISTS (SELECT 1 FROM admin_audit_log h WHERE h.action = 'license_archived' AND h.subject = l.license_hash))) " +
      "GROUP BY l.license_hash ORDER BY l.created_at DESC LIMIT 500"
    ).bind(search, pattern, pattern, pattern, pattern, pattern, pattern, archived ? 1 : 0, archived ? 1 : 0).all();
    return json({licenses:(result.results || []).map(row => {
      const paddle = row.source === "paddle";
      const paddleAmount = row.paddle_total == null ? null : Number(row.paddle_total) / 100;
      return {
        id:row.license_hash, status:row.status, source:row.source || "paddle", maxDevices:row.max_devices,
        createdAt:row.created_at, recipient:row.recipient_label || row.paddle_email || "", phone:row.recipient_phone || "",
        email:row.recipient_email || row.paddle_email || "",
        saleChannel:paddle ? "online_purchase" : (row.issue_type || "gift"),
        issueType:row.issue_type || "gift",
        amount:paddle ? paddleAmount : row.amount, currency:paddle ? (row.paddle_currency || "USD") : (row.currency || "AED"),
        orderReference:row.order_reference || row.transaction_id || "", customerNotes:row.customer_notes || "",
        activatedDevices:row.activated_devices || 0, knownDevices:row.known_devices || 0,
        verifiedActiveDevices:row.verified_active_devices || 0, verifiedRevokedDevices:row.verified_revoked_devices || 0,
        lastDeviceStatus:row.last_device_status || "pending", lastSeenAt:row.last_seen_at || null, lastHeartbeatAt:row.last_heartbeat_at || null, archived
      };
    }), deviceVerificationAvailable:hasDeviceStatus});
  }
  if (action === "devices" && request.method === "GET") {
    await ensureLicenseControlSchema(env);
    const id = url.searchParams.get("id") || "";
    if (!/^[a-f0-9]{64}$/.test(id)) return json({error:"معرّف الترخيص غير صالح."}, 400);
    const result = await env.DB.prepare(
      "SELECT d.device_hash, d.binding_status, d.activated_at, d.last_verified_at, d.last_verified_status, d.last_heartbeat_at, d.device_label, d.user_agent, " +
      "(SELECT COUNT(*) FROM license_device_commands c WHERE c.license_hash = d.license_hash AND c.device_hash = d.device_hash AND c.delivery_status IN ('pending','sent')) AS pending_commands " +
      "FROM license_devices d WHERE d.license_hash = ? ORDER BY d.updated_at DESC"
    ).bind(id).all();
    return json({devices:(result.results || []).map(row=>({
      deviceIdSuffix:String(row.device_hash || "").slice(-10),
      deviceHash:row.device_hash, bindingStatus:row.binding_status,
      activatedAt:row.activated_at, lastVerifiedAt:row.last_verified_at,
      lastVerifiedStatus:row.last_verified_status, lastHeartbeatAt:row.last_heartbeat_at,
      deviceLabel:row.device_label || "", userAgent:row.user_agent || "",
      pendingCommands:row.pending_commands || 0
    }))});
  }
  if (action === "remove-device" && request.method === "POST") {
    if (!sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    let data; try { data = await readJsonLimited(request, 128 * 1024); } catch (error) { return json({error:"بيانات الطلب غير صحيحة."}, error?.status || 400); }
    const id = typeof data.id === "string" ? data.id : "";
    const deviceHash = typeof data.deviceHash === "string" ? data.deviceHash : "";
    if (!/^[a-f0-9]{64}$/.test(id) || !/^[a-f0-9]{64}$/.test(deviceHash)) return json({error:"بيانات الترخيص أو الجهاز غير صالحة."}, 400);
    await ensureLicenseControlSchema(env);
    const license = await env.DB.prepare("SELECT status FROM licenses WHERE license_hash = ?").bind(id).first();
    if (!license) return json({error:"لم يتم العثور على الترخيص."}, 404);
    const device = await env.DB.prepare("SELECT binding_status FROM license_devices WHERE license_hash = ? AND device_hash = ?").bind(id, deviceHash).first();
    if (!device || device.binding_status !== "bound") return json({error:"هذا الجهاز غير مرتبط حاليًا بهذا الترخيص."}, 409);
    const now = Date.now(), correlationId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM activations WHERE license_hash = ? AND device_hash = ?").bind(id, deviceHash),
      env.DB.prepare("UPDATE license_devices SET binding_status = 'removed', last_verified_status = 'not_bound', last_verified_at = NULL, updated_at = ? WHERE license_hash = ? AND device_hash = ?").bind(now, id, deviceHash),
      env.DB.prepare("INSERT INTO license_device_commands (command_id, license_hash, device_hash, command_type, delivery_status, created_at) VALUES (?, ?, ?, 'remove_device', 'pending', ?)").bind(crypto.randomUUID(), id, deviceHash, now),
      env.DB.prepare("INSERT INTO license_control_events (event_id, license_hash, device_hash, event_type, actor_type, actor_id, outcome, previous_state_json, new_state_json, details_json, correlation_id, created_at) VALUES (?, ?, ?, 'license_device_removed', 'admin', 'developer-dashboard', 'success', ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), id, deviceHash, JSON.stringify({bindingStatus:"bound"}), JSON.stringify({bindingStatus:"removed"}), JSON.stringify({command:"remove_device"}), correlationId, now)
    ]);
    await publishLicenseControlEvent(env, {event:"license_device_removed", licenseHash:id, deviceHash, correlationId});
    await audit(env, "license_device_removed", id.slice(-12) + ":" + deviceHash.slice(-10));
    return json({ok:true, deviceStatus:"removed", commandDelivery:"pending", correlationId});
  }
  if (action === "restore-device" && request.method === "POST") {
    if (!sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    let data; try { data = await readJsonLimited(request, 128 * 1024); } catch (error) { return json({error:"بيانات الطلب غير صحيحة."}, error?.status || 400); }
    const id = typeof data.id === "string" ? data.id : "";
    const deviceHash = typeof data.deviceHash === "string" ? data.deviceHash : "";
    if (!/^[a-f0-9]{64}$/.test(id) || !/^[a-f0-9]{64}$/.test(deviceHash)) return json({error:"بيانات الترخيص أو الجهاز غير صالحة."}, 400);
    await ensureLicenseControlSchema(env);
    const license = await env.DB.prepare("SELECT status FROM licenses WHERE license_hash = ?").bind(id).first();
    if (!license) return json({error:"لم يتم العثور على الترخيص."}, 404);
    if (license.status !== "active") return json({error:"أعد تفعيل الترخيص أولاً قبل السماح بهذا الجهاز."}, 409);
    const device = await env.DB.prepare("SELECT binding_status, activated_at FROM license_devices WHERE license_hash = ? AND device_hash = ?").bind(id, deviceHash).first();
    if (!device || device.binding_status === "bound") return json({error:"الجهاز غير محظور أو غير معروف لهذا الترخيص."}, 409);
    const recovery = await env.DB.prepare("SELECT recovery_hash FROM license_recovery_codes WHERE license_hash = ?").bind(id).first();
    if (!recovery?.recovery_hash) return json({error:"لا يوجد رمز استرداد صالح لإعادة ربط الجهاز."}, 409);
    const now = Date.now(), correlationId = crypto.randomUUID();
    const hasDeviceStatus = await hasActivationStatusColumn(env);
    const statements = [
      env.DB.prepare("UPDATE license_devices SET binding_status = 'bound', last_verified_status = 'pending', last_verified_at = NULL, updated_at = ? WHERE license_hash = ? AND device_hash = ?").bind(now, id, deviceHash),
      hasDeviceStatus
        ? env.DB.prepare("INSERT INTO activations (license_hash, device_hash, activated_at, last_seen_at, recovery_hash, last_status) VALUES (?, ?, ?, 0, ?, 'pending') ON CONFLICT(license_hash, device_hash) DO UPDATE SET last_seen_at = 0, recovery_hash = excluded.recovery_hash, last_status = 'pending'").bind(id, deviceHash, device.activated_at || now, recovery.recovery_hash)
        : env.DB.prepare("INSERT INTO activations (license_hash, device_hash, activated_at, last_seen_at, recovery_hash) VALUES (?, ?, ?, 0, ?) ON CONFLICT(license_hash, device_hash) DO UPDATE SET last_seen_at = 0, recovery_hash = excluded.recovery_hash").bind(id, deviceHash, device.activated_at || now, recovery.recovery_hash),
      env.DB.prepare("INSERT INTO license_device_commands (command_id, license_hash, device_hash, command_type, delivery_status, created_at) VALUES (?, ?, ?, 'reactivate', 'pending', ?)").bind(crypto.randomUUID(), id, deviceHash, now),
      env.DB.prepare("INSERT INTO license_control_events (event_id, license_hash, device_hash, event_type, actor_type, actor_id, outcome, previous_state_json, new_state_json, details_json, correlation_id, created_at) VALUES (?, ?, ?, 'license_device_restored', 'admin', 'developer-dashboard', 'success', ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), id, deviceHash, JSON.stringify({bindingStatus:device.binding_status}), JSON.stringify({bindingStatus:"bound"}), JSON.stringify({command:"restore_device"}), correlationId, now)
    ];
    await env.DB.batch(statements);
    await publishLicenseControlEvent(env, {event:"license_device_restored", licenseHash:id, deviceHash, correlationId});
    await audit(env, "license_device_restored", id.slice(-12) + ":" + deviceHash.slice(-10));
    return json({ok:true, deviceStatus:"bound", commandDelivery:"pending", correlationId});
  }
  if (action === "events" && request.method === "GET") {
    await ensureLicenseControlSchema(env);
    const id = url.searchParams.get("id") || "";
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 100));
    if (id && !/^[a-f0-9]{64}$/.test(id)) return json({error:"معرّف الترخيص غير صالح."}, 400);
    const result = id
      ? await env.DB.prepare("SELECT event_id, license_hash, device_hash, event_type, actor_type, actor_id, outcome, previous_state_json, new_state_json, details_json, correlation_id, created_at FROM license_control_events WHERE license_hash = ? ORDER BY created_at DESC LIMIT ?").bind(id, limit).all()
      : await env.DB.prepare("SELECT event_id, license_hash, device_hash, event_type, actor_type, actor_id, outcome, previous_state_json, new_state_json, details_json, correlation_id, created_at FROM license_control_events ORDER BY created_at DESC LIMIT ?").bind(limit).all();
    return json({events:(result.results || []).map(row=>({
      id:row.event_id, licenseHash:row.license_hash, deviceHash:row.device_hash,
      type:row.event_type, actor:row.actor_type, actorId:row.actor_id,
      outcome:row.outcome, previous:row.previous_state_json ? JSON.parse(row.previous_state_json) : null,
      next:row.new_state_json ? JSON.parse(row.new_state_json) : null,
      details:row.details_json ? JSON.parse(row.details_json) : null,
      correlationId:row.correlation_id, createdAt:row.created_at
    }))});
  }
  if (action === "finance" && request.method === "GET") {
    const result = await env.DB.prepare(
      "SELECT currency, SUM(amount) AS total, COUNT(*) AS transactions FROM (" +
      "SELECT currency_code AS currency, CAST(total_amount AS REAL) / 100.0 AS amount FROM paddle_orders WHERE payment_status = 'completed' " +
      "UNION ALL " +
      "SELECT currency, amount FROM licenses WHERE source = 'gift' AND issue_type IN ('whatsapp_sale','direct_sale') AND amount IS NOT NULL AND amount > 0" +
      ") WHERE currency IS NOT NULL AND amount IS NOT NULL GROUP BY currency ORDER BY currency"
    ).all();
    await ensureLicenseControlSchema(env);
    const adjustmentRows = await env.DB.prepare(
      "SELECT currency_code AS currency, adjustment_type, status, SUM(CAST(amount AS REAL)) / 100.0 AS total, COUNT(*) AS transactions " +
      "FROM license_payment_adjustments GROUP BY currency_code, adjustment_type, status ORDER BY currency_code, adjustment_type, status"
    ).all();
    const target = ["AED","USD","EGP","SAR","EUR"].includes(url.searchParams.get("currency")) ? url.searchParams.get("currency") : "AED";
    let ratesData = null;
    const cacheKey = new Request(new URL("/__internal/exchange-rates-usd-v1", url.origin));
    try {
      const cached = await caches.default.match(cacheKey);
      if (cached) ratesData = await cached.json();
    } catch {}
    if (!ratesData) {
      try {
        const response = await fetch("https://open.er-api.com/v6/latest/USD", {headers:{"accept":"application/json"}});
        if (response.ok) {
          const data = await response.json();
          if (data.result === "success" && data.rates && Number.isFinite(data.rates.USD)) {
            ratesData = data;
            try {
              await caches.default.put(cacheKey, new Response(JSON.stringify(data), {
                headers:{"content-type":"application/json","cache-control":"public, max-age=86400"}
              }));
            } catch {}
          }
        }
      } catch {}
    }
    let convertedTotal = 0, canConvert = !!ratesData?.rates && Number.isFinite(ratesData.rates[target]);
    for (const row of result.results || []) {
      const amount = Number(row.total || 0);
      const sourceRate = ratesData?.rates?.[row.currency];
      if (Number.isFinite(sourceRate) && sourceRate > 0 && canConvert) convertedTotal += amount / sourceRate * ratesData.rates[target];
      else if (row.currency !== target) canConvert = false;
    }
    let approvedAdjustmentsTotal = 0, adjustmentsCanConvert = canConvert;
    for (const row of adjustmentRows.results || []) {
      const action = row.adjustment_type;
      const approved = row.status === "approved";
      const sign = approved && ["refund","chargeback"].includes(action) ? -1
        : approved && ["chargeback_reverse","credit_reverse"].includes(action) ? 1 : 0;
      if (!sign) continue;
      const sourceRate = ratesData?.rates?.[row.currency];
      if (Number.isFinite(sourceRate) && sourceRate > 0 && Number.isFinite(ratesData?.rates?.[target])) {
        approvedAdjustmentsTotal += sign * Number(row.total || 0) / sourceRate * ratesData.rates[target];
      } else if (row.currency !== target) adjustmentsCanConvert = false;
      else approvedAdjustmentsTotal += sign * Number(row.total || 0);
    }
    return json({
      revenue:result.results || [], adjustments:adjustmentRows.results || [], currency:target,
      convertedTotal:canConvert ? convertedTotal : null,
      approvedAdjustmentsTotal:adjustmentsCanConvert ? Math.abs(approvedAdjustmentsTotal) : null,
      netAfterAdjustments:adjustmentsCanConvert && canConvert ? convertedTotal + approvedAdjustmentsTotal : null,
      ratesUpdatedAt:ratesData?.time_last_update_utc || null,
      ratesProvider:"ExchangeRate-API"
    });
  }

  if (action === "issue" && request.method === "POST") {
    if (!sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    let data;
    try { data = await readJsonLimited(request, 128 * 1024); } catch (error) { return json({error:"بيانات الطلب غير صحيحة."}, error?.status || 400); }
    const requestId = typeof data.requestId === "string" ? data.requestId : "";
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) return json({error:"معرّف عملية الإصدار غير صالح. أعد تحميل الصفحة وحاول مرة أخرى."}, 400);
    const recipient = typeof data.recipient === "string" ? data.recipient.trim().slice(0, 80) : "";
    const phone = typeof data.phone === "string" ? data.phone.trim().slice(0, 30) : "";
    const email = typeof data.email === "string" ? data.email.trim().slice(0, 120) : "";
    const issueType = ["gift","whatsapp_sale","direct_sale"].includes(data.issueType) ? data.issueType : "gift";
    const amountText = data.amount == null ? "" : String(data.amount).trim();
    const amount = amountText === "" ? null : Number(amountText);
    const currency = ["AED","USD","EGP","SAR","EUR"].includes(data.currency) ? data.currency : "AED";
    const orderReference = typeof data.orderReference === "string" ? data.orderReference.trim().slice(0, 80) : "";
    const customerNotes = typeof data.customerNotes === "string" ? data.customerNotes.trim().slice(0, 500) : "";
    if (!recipient) return json({error:"اكتب اسم العميل أو المستلم."}, 400);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({error:"تحقق من صحة البريد الإلكتروني."}, 400);
    if (amount !== null && (!Number.isFinite(amount) || amount < 0 || amount > 999999)) return json({error:"المبلغ المدفوع غير صالح."}, 400);
    if (issueType !== "gift" && (amount === null || amount <= 0)) return json({error:"أدخل المبلغ المدفوع لعملية البيع."}, 400);
    if (!env.LICENSE_KEY_ENCRYPTION_SECRET || env.LICENSE_KEY_ENCRYPTION_SECRET.length < 32) return json({error:"خدمة حفظ مفاتيح التراخيص غير مهيأة. أضف سر التشفير إلى إعدادات الخادم."}, 503);
    const licenseKey = newLicenseKey();
    const licenseHash = await digest(licenseKey);
    const encrypted = await encryptLicenseKey(env, licenseKey);
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO admin_gift_issue_requests (request_id, license_hash, encrypted_key, key_iv, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(requestId, licenseHash, encrypted.ciphertext, encrypted.iv, now),
      env.DB.prepare("INSERT INTO licenses (license_hash, status, max_devices, created_at, note, source, recipient_label, recipient_phone, recipient_email, issue_type, amount, currency, order_reference, customer_notes) SELECT ?, 'active', 1, ?, ?, 'gift', ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM admin_gift_issue_requests WHERE request_id = ? AND license_hash = ?)")
        .bind(licenseHash, now, issueType === "gift" ? "هدية مجانية من المطور" : "بيع يدوي عبر لوحة المطور", recipient, phone, email, issueType, amount, currency, orderReference, customerNotes, requestId, licenseHash)
    ]);
    const saved = await env.DB.prepare("SELECT license_hash, encrypted_key, key_iv FROM admin_gift_issue_requests WHERE request_id = ?").bind(requestId).first();
    if (!saved) return json({error:"تعذر تأكيد عملية الإصدار. أعد المحاولة بنفس الطلب."}, 503);
    const recoveredKey = await decryptLicenseKey(env, saved.key_iv, saved.encrypted_key);
    if (saved.license_hash === licenseHash) {
      await ensureLicenseControlSchema(env);
      await env.DB.prepare(
        "INSERT OR IGNORE INTO license_control_events (event_id, license_hash, event_type, actor_type, actor_id, outcome, new_state_json, details_json, correlation_id, created_at) VALUES (?, ?, 'license_issued', 'admin', 'developer-dashboard', 'success', ?, ?, ?, ?)"
      ).bind("gift-issue-" + requestId, saved.license_hash, JSON.stringify({status:"active"}),
        JSON.stringify({source:"local", issueType, amount, currency, recipient}), requestId, now).run();
      await publishLicenseControlEvent(env, {event:"license_issued", licenseHash:saved.license_hash, correlationId:requestId});
      await audit(env, "gift_license_issued", recipient + (phone ? " | " + phone : ""));
    } else await audit(env, "gift_license_issue_retried", saved.license_hash.slice(-12));
    return json({ok:true, licenseKey:recoveredKey, recipient, maxDevices:1, reusedRequest:saved.license_hash !== licenseHash});
  }
  if (action === "key" && request.method === "POST") {
    if (!sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    let data;
    try { data = await readJsonLimited(request, 128 * 1024); } catch (error) { return json({error:"بيانات الطلب غير صحيحة."}, error?.status || 400); }
    const id = typeof data.id === "string" ? data.id : "";
    if (!/^[a-f0-9]{64}$/.test(id)) return json({error:"الترخيص المحدد غير صالح."}, 400);
    const row = await env.DB.prepare("SELECT r.encrypted_key, r.key_iv FROM admin_gift_issue_requests r JOIN licenses l ON l.license_hash = r.license_hash WHERE r.license_hash = ? AND l.source = 'gift' LIMIT 1").bind(id).first();
    if (!row) return json({error:"لا توجد نسخة قابلة للاسترجاع لهذا الترخيص. قد يكون صادراً قبل تفعيل خاصية الحفظ الآمن."}, 404);
    const licenseKey = await decryptLicenseKey(env, row.key_iv, row.encrypted_key);
    await audit(env, "gift_license_key_revealed", id.slice(-12));
    return json({ok:true, licenseKey});
  }
  if (action === "update-customer" && request.method === "POST") {
    if (!sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    let data;
    try { data = await readJsonLimited(request, 128 * 1024); } catch (error) { return json({error:"بيانات الطلب غير صحيحة."}, error?.status || 400); }
    const id = typeof data.id === "string" ? data.id : "";
    const recipient = typeof data.recipient === "string" ? data.recipient.trim().slice(0, 80) : "";
    const phone = typeof data.phone === "string" ? data.phone.trim().slice(0, 30) : "";
    const email = typeof data.email === "string" ? data.email.trim().slice(0, 120) : "";
    const customerNotes = typeof data.customerNotes === "string" ? data.customerNotes.trim().slice(0, 500) : "";
    if (!/^[a-f0-9]{64}$/.test(id)) return json({error:"الترخيص المحدد غير صالح."}, 400);
    if (!recipient) return json({error:"اكتب اسم العميل أو المستلم."}, 400);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({error:"تحقق من صحة البريد الإلكتروني."}, 400);
    const existing = await env.DB.prepare("SELECT source FROM licenses WHERE license_hash = ?").bind(id).first();
    if (!existing) return json({error:"لم يتم العثور على الترخيص المطلوب."}, 404);
    let result;
    if (existing.source === "gift") {
      const issueType = ["gift","whatsapp_sale","direct_sale"].includes(data.issueType) ? data.issueType : "";
      const amountText = data.amount == null ? "" : String(data.amount).trim();
      const amount = amountText === "" ? null : Number(amountText);
      const currency = ["AED","USD","EGP","SAR","EUR"].includes(data.currency) ? data.currency : "AED";
      const orderReference = typeof data.orderReference === "string" ? data.orderReference.trim().slice(0, 80) : "";
      if (!issueType) return json({error:"نوع الإصدار غير صالح."}, 400);
      if (amount !== null && (!Number.isFinite(amount) || amount < 0 || amount > 999999)) return json({error:"المبلغ المدفوع غير صالح."}, 400);
      if (issueType !== "gift" && (amount === null || amount <= 0)) return json({error:"أدخل المبلغ المدفوع لعملية البيع."}, 400);
      result = await env.DB.prepare(
        "UPDATE licenses SET recipient_label = ?, recipient_phone = ?, recipient_email = ?, issue_type = ?, amount = ?, currency = ?, order_reference = ?, customer_notes = ? WHERE license_hash = ? AND source = 'gift'"
      ).bind(recipient, phone, email, issueType, amount, currency, orderReference, customerNotes, id).run();
    } else {
      result = await env.DB.prepare(
        "UPDATE licenses SET recipient_label = ?, recipient_phone = ?, recipient_email = ?, customer_notes = ? WHERE license_hash = ? AND source = 'paddle'"
      ).bind(recipient, phone, email, customerNotes, id).run();
    }
    if (!result.meta?.changes) return json({error:"لم يتم حفظ التعديلات."}, 409);
    await ensureLicenseControlSchema(env);
    await recordLicenseControlEvent(env, {licenseHash:id, type:"license_customer_updated", details:{source:existing.source}});
    await publishLicenseControlEvent(env, {event:"license_customer_updated", licenseHash:id});
    await audit(env, "license_customer_updated", id.slice(-12));
    return json({ok:true, financialDataLocked:existing.source === "paddle"});
  }
  if (action === "revoke" && request.method === "POST") {
    if (!sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    let data; try { data = await readJsonLimited(request, 128 * 1024); } catch (error) { return json({error:"بيانات الطلب غير صحيحة."}, error?.status || 400); }
    const id = typeof data.id === "string" ? data.id : "";
    if (!/^[a-f0-9]{64}$/.test(id)) return json({error:"الترخيص المحدد غير صالح."}, 400);
    await ensureLicenseControlSchema(env);
    const existing = await env.DB.prepare("SELECT status FROM licenses WHERE license_hash = ?").bind(id).first();
    if (!existing) return json({error:"لم يتم العثور على الترخيص."}, 404);
    if (existing.status === "revoked") return json({ok:true, alreadyRevoked:true, serverStatus:"revoked"});
    const rows = await env.DB.prepare("SELECT device_hash FROM activations WHERE license_hash = ?").bind(id).all();
    const devices = rows.results || [];
    const now = Date.now(), correlationId = crypto.randomUUID();
    const hasDeviceStatus = await hasActivationStatusColumn(env);
    const statements = [
      env.DB.prepare("UPDATE licenses SET status = 'revoked' WHERE license_hash = ? AND status = 'active'").bind(id),
      env.DB.prepare("UPDATE paddle_orders SET license_status = 'revoked' WHERE license_hash = ?").bind(id),
      hasDeviceStatus
        ? env.DB.prepare("UPDATE activations SET last_seen_at = 0, last_status = 'pending' WHERE license_hash = ?").bind(id)
        : env.DB.prepare("UPDATE activations SET last_seen_at = 0 WHERE license_hash = ?").bind(id),
      env.DB.prepare("UPDATE license_devices SET last_verified_status = 'pending', last_verified_at = NULL, updated_at = ? WHERE license_hash = ? AND binding_status = 'bound'").bind(now, id)
    ];
    for (const device of devices) {
      statements.push(env.DB.prepare(
        "INSERT INTO license_device_commands (command_id, license_hash, device_hash, command_type, delivery_status, created_at) VALUES (?, ?, ?, 'revoke', 'pending', ?)"
      ).bind(crypto.randomUUID(), id, device.device_hash, now));
    }
    statements.push(env.DB.prepare(
      "INSERT INTO license_control_events (event_id, license_hash, event_type, actor_type, actor_id, outcome, previous_state_json, new_state_json, details_json, correlation_id, created_at) VALUES (?, ?, 'license_revoked', 'admin', 'developer-dashboard', 'success', ?, ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), id, JSON.stringify({status:existing.status}), JSON.stringify({status:"revoked"}),
      JSON.stringify({knownDevices:devices.length, queuedCommands:devices.length}), correlationId, now));
    const results = await env.DB.batch(statements);
    if (!results[0]?.meta?.changes) return json({error:"لم يتم تثبيت الإلغاء؛ لم تتغير حالة الترخيص."}, 409);
    await publishLicenseControlEvent(env, {event:"license_revoked", licenseHash:id, correlationId, queuedCommands:devices.length});
    await audit(env, "license_revoked", id.slice(-12));
    return json({ok:true, serverStatus:"revoked", activeDevices:0, knownDevices:devices.length,
      queuedCommands:devices.length, commandDelivery:"pending", correlationId});
  }
  if (action === "reactivate" && request.method === "POST") {
    if (!sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    let data; try { data = await readJsonLimited(request, 128 * 1024); } catch (error) { return json({error:"بيانات الطلب غير صحيحة."}, error?.status || 400); }
    const id = typeof data.id === "string" ? data.id : "";
    if (!/^[a-f0-9]{64}$/.test(id)) return json({error:"الترخيص المحدد غير صالح."}, 400);
    await ensureLicenseControlSchema(env);
    const existing = await env.DB.prepare("SELECT status FROM licenses WHERE license_hash = ?").bind(id).first();
    if (!existing) return json({error:"لم يتم العثور على الترخيص."}, 404);
    if (existing.status === "active") return json({ok:true, alreadyActive:true, serverStatus:"active"});
    const rows = await env.DB.prepare("SELECT device_hash FROM activations WHERE license_hash = ?").bind(id).all();
    const devices = rows.results || [];
    const now = Date.now(), correlationId = crypto.randomUUID();
    const hasDeviceStatus = await hasActivationStatusColumn(env);
    const statements = [
      env.DB.prepare("UPDATE licenses SET status = 'active' WHERE license_hash = ? AND status = 'revoked'").bind(id),
      env.DB.prepare("UPDATE paddle_orders SET license_status = 'issued' WHERE license_hash = ?").bind(id),
      hasDeviceStatus
        ? env.DB.prepare("UPDATE activations SET last_seen_at = 0, last_status = 'pending' WHERE license_hash = ?").bind(id)
        : env.DB.prepare("UPDATE activations SET last_seen_at = 0 WHERE license_hash = ?").bind(id),
      env.DB.prepare("UPDATE license_devices SET last_verified_status = 'pending', last_verified_at = NULL, updated_at = ? WHERE license_hash = ? AND binding_status = 'bound'").bind(now, id)
    ];
    for (const device of devices) {
      statements.push(env.DB.prepare(
        "INSERT INTO license_device_commands (command_id, license_hash, device_hash, command_type, delivery_status, created_at) VALUES (?, ?, ?, 'reactivate', 'pending', ?)"
      ).bind(crypto.randomUUID(), id, device.device_hash, now));
    }
    statements.push(env.DB.prepare(
      "INSERT INTO license_control_events (event_id, license_hash, event_type, actor_type, actor_id, outcome, previous_state_json, new_state_json, details_json, correlation_id, created_at) VALUES (?, ?, 'license_reactivated', 'admin', 'developer-dashboard', 'success', ?, ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), id, JSON.stringify({status:existing.status}), JSON.stringify({status:"active"}),
      JSON.stringify({knownDevices:devices.length, queuedCommands:devices.length}), correlationId, now));
    const results = await env.DB.batch(statements);
    if (!results[0]?.meta?.changes) return json({error:"لم يتم تثبيت إعادة التفعيل على الخادم."}, 409);
    await publishLicenseControlEvent(env, {event:"license_reactivated", licenseHash:id, correlationId, queuedCommands:devices.length});
    await audit(env, "license_reactivated", id.slice(-12));
    return json({ok:true, serverStatus:"active", activeDevices:devices.length, knownDevices:devices.length,
      queuedCommands:devices.length, commandDelivery:"pending", correlationId});
  }
  if (action === "transfer-device" && request.method === "POST") {
    if (!sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    let data;
    try { data = await readJsonLimited(request, 128 * 1024); } catch (error) { return json({error:"بيانات الطلب غير صحيحة."}, error?.status || 400); }
    const id = typeof data.id === "string" ? data.id : "";
    if (!/^[a-f0-9]{64}$/.test(id)) return json({error:"الترخيص المحدد غير صالح."}, 400);
    const existing = await env.DB.prepare(
      "SELECT l.status, COALESCE(NULLIF(l.recipient_email,''), po.customer_email) AS customer_email FROM licenses l LEFT JOIN paddle_orders po ON po.license_hash = l.license_hash WHERE l.license_hash = ?"
    ).bind(id).first();
    if (!existing) return json({error:"لم يتم العثور على الترخيص."}, 404);
    if (existing.status !== "active") return json({error:"أعد تفعيل الترخيص أولاً قبل نقله إلى جهاز آخر."}, 409);
    const recipient = String(existing.customer_email || "").trim().toLowerCase();
    if (!recipient || recipient.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
      return json({error:"لا يوجد بريد إلكتروني صالح لهذا العميل. حدّث بيانات العميل أولاً."}, 409);
    }
    if (!env.RESEND_API_KEY) return json({error:"خدمة البريد غير مهيأة؛ لم يتم تغيير ارتباط الجهاز."}, 503);
    const recoveryCode = [...crypto.getRandomValues(new Uint8Array(18))].map(x => x.toString(16).padStart(2,"0")).join("").toUpperCase();
    const recoveryHash = await digest(recoveryCode);
    const safeCode = recoveryCode.replace(/[&<>"']/g, ch => ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === '"' ? "&quot;" : "&#39;");
    const mail = await fetch("https://api.resend.com/emails", {
      method:"POST",
      headers:{"authorization":"Bearer "+env.RESEND_API_KEY,"content-type":"application/json"},
      body:JSON.stringify({
        from:"Work Hours <licenses@itsheco.com>", to:[recipient],
        subject:"Work Hours — رمز نقل الترخيص إلى جهاز آخر",
        text:"طلب مطور Work Hours نقل ترخيصك إلى جهاز آخر. رمز النقل لمرة واحدة: "+recoveryCode+" . استخدمه في التطبيق على الجهاز الجديد. هذا الرمز يستبدل الرمز السابق.",
        html:"<div dir='rtl' style='font-family:Arial,sans-serif;line-height:1.8;color:#18324f;max-width:560px;margin:auto'><h2>نقل ترخيص Work Hours</h2><p>تم تجهيز ترخيصك للنقل إلى جهاز آخر بناءً على إجراء من المطور.</p><p>رمز النقل لمرة واحدة:</p><div style='font:700 20px monospace;letter-spacing:2px;padding:16px;background:#eef5fc;border-radius:10px;overflow-wrap:anywhere'>"+safeCode+"</div><p>هذا الرمز يستبدل أي رمز نقل سابق. أدخله في التطبيق على الجهاز الجديد.</p></div>"
      })
    });
    if (!mail.ok) return json({error:"تعذر إرسال رمز النقل إلى العميل؛ لم يتم تغيير ارتباط الجهاز."}, 502);
    await ensureLicenseControlSchema(env);
    const oldDevices = await env.DB.prepare("SELECT device_hash FROM activations WHERE license_hash = ?").bind(id).all();
    const devices = oldDevices.results || [];
    const now = Date.now(), correlationId = crypto.randomUUID();
    const statements = [
      env.DB.prepare("DELETE FROM activations WHERE license_hash = ?").bind(id),
      env.DB.prepare("INSERT INTO license_recovery_codes (license_hash, recovery_hash, created_at) VALUES (?, ?, ?) ON CONFLICT(license_hash) DO UPDATE SET recovery_hash = excluded.recovery_hash, created_at = excluded.created_at").bind(id, recoveryHash, now),
      env.DB.prepare("UPDATE license_devices SET binding_status = 'transferred', last_verified_status = 'not_bound', updated_at = ? WHERE license_hash = ? AND binding_status = 'bound'").bind(now, id)
    ];
    for (const device of devices) {
      statements.push(env.DB.prepare(
        "INSERT INTO license_device_commands (command_id, license_hash, device_hash, command_type, delivery_status, created_at) VALUES (?, ?, ?, 'transfer', 'pending', ?)"
      ).bind(crypto.randomUUID(), id, device.device_hash, now));
    }
    statements.push(env.DB.prepare(
      "INSERT INTO license_control_events (event_id, license_hash, event_type, actor_type, actor_id, outcome, previous_state_json, new_state_json, details_json, correlation_id, created_at) VALUES (?, ?, 'license_device_transfer_prepared', 'admin', 'developer-dashboard', 'success', ?, ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), id, JSON.stringify({boundDevices:devices.length}),
      JSON.stringify({boundDevices:0, transferCodeIssued:true}),
      JSON.stringify({emailSent:true, queuedCommands:devices.length}), correlationId, now));
    await env.DB.batch(statements);
    await publishLicenseControlEvent(env, {event:"license_device_transferred", licenseHash:id, correlationId, queuedCommands:devices.length});
    await audit(env, "license_device_transfer_prepared", id.slice(-12));
    return json({ok:true,emailSent:true,queuedCommands:devices.length,correlationId});
  }
  if (action === "archive" && request.method === "POST") {
    if (!sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    let data; try { data = await readJsonLimited(request, 128 * 1024); } catch (error) { return json({error:"بيانات الطلب غير صحيحة."}, error?.status || 400); }
    const id = typeof data.id === "string" ? data.id : "";
    if (!/^[a-f0-9]{64}$/.test(id)) return json({error:"الترخيص المحدد غير صالح."}, 400);
    const exists = await env.DB.prepare("SELECT license_hash FROM licenses WHERE license_hash = ?").bind(id).first();
    if (!exists) return json({error:"لم يتم العثور على السجل."}, 404);
    const archived = await env.DB.prepare("SELECT id FROM admin_audit_log WHERE action = 'license_archived' AND subject = ? LIMIT 1").bind(id).first();
    if (!archived) await audit(env, "license_archived", id);
    return json({ok:true, archived:true});
  }
  if (action === "restore" && request.method === "POST") {
    if (!sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    let data; try { data = await readJsonLimited(request, 128 * 1024); } catch (error) { return json({error:"بيانات الطلب غير صحيحة."}, error?.status || 400); }
    const id = typeof data.id === "string" ? data.id : "";
    if (!/^[a-f0-9]{64}$/.test(id)) return json({error:"الترخيص المحدد غير صالح."}, 400);
    const result = await env.DB.prepare("DELETE FROM admin_audit_log WHERE action = 'license_archived' AND subject = ?").bind(id).run();
    if (!result.meta?.changes) return json({error:"هذا السجل ليس محذوفاً من العرض."}, 404);
    await audit(env, "license_restored", id.slice(-12));
    return json({ok:true, archived:false});
  }
  return json({error:"المسار غير موجود."}, 404);
}
export async function onRequest(context) {
  try { return await handle(context.request, context.env); }
  catch (error) {
    const request = context.request;
    const env = context.env || {};
    const url = new URL(request.url);
    const action = url.pathname.split("/").filter(Boolean).pop() || "unknown";
    let isAdmin = false;
    try {
      isAdmin = !!env.DB && await verifySession(env, cookieValue(request, "wh_admin_session"));
    } catch {}
    if (!isAdmin) {
      return json({error:"حدث خطأ داخلي أثناء معالجة لوحة المطور."}, 500);
    }
    const technicalMessage = String(error?.message || error || "Unknown error").slice(0, 1200);
    const stack = String(error?.stack || "").split("\n").slice(0, 7).join("\n").slice(0, 2400);
    const errorName = String(error?.name || "Error").slice(0, 120);
    const details = [
      "تفاصيل الخطأ الفني:",
      "العملية: " + action,
      "المسار: " + url.pathname,
      "طريقة الطلب: " + request.method,
      "نوع الخطأ: " + errorName,
      "رسالة الخادم: " + technicalMessage,
      stack ? "موقع الخطأ:\n" + stack : ""
    ].filter(Boolean).join("\n");
    return json({
      error:"تعذر إكمال العملية داخل لوحة المطور.",
      details,
      diagnostics:{action, path:url.pathname, method:request.method, name:errorName, message:technicalMessage, stack}
    }, 500);
  }
}
