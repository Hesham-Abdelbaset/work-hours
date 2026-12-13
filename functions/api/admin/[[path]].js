const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 5;

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders }
  });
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
async function audit(env, action, subject = null) {
  await env.DB.prepare("INSERT INTO admin_audit_log (action, subject, created_at) VALUES (?, ?, ?)")
    .bind(action, subject, Date.now()).run();
}
async function login(request, env) {
  if (request.method !== "POST" || !sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
  if (!env.DB || !env.ADMIN_DASHBOARD_PASSWORD || env.ADMIN_DASHBOARD_PASSWORD.length < 32 || !env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32) {
    return json({error:"لوحة المطور غير مهيأة بالكامل على الخادم."}, 503);
  }
  let data;
  try { data = await request.json(); } catch { return json({error:"بيانات الطلب غير صحيحة."}, 400); }
  const password = typeof data.password === "string" ? data.password : "";
  if (password.length > 256) return json({error:"كلمة المرور غير صحيحة."}, 400);
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const ipHash = await digest(env.ADMIN_SESSION_SECRET + ":admin-ip:" + ip);
  const now = Date.now();
  const row = await env.DB.prepare("SELECT window_started_at, attempts, locked_until FROM admin_login_attempts WHERE ip_hash = ?").bind(ipHash).first();
  if (row?.locked_until && row.locked_until > now) {
    return json({error:"تم إيقاف محاولات الدخول مؤقتاً. حاول بعد 15 دقيقة."}, 429, {"retry-after":"900"});
  }
  let difference = password.length ^ env.ADMIN_DASHBOARD_PASSWORD.length;
  const length = Math.max(password.length, env.ADMIN_DASHBOARD_PASSWORD.length);
  for (let i = 0; i < length; i++) difference |= (password.charCodeAt(i) || 0) ^ (env.ADMIN_DASHBOARD_PASSWORD.charCodeAt(i) || 0);
  if (difference !== 0) {
    const freshWindow = !row || now - row.window_started_at >= LOGIN_WINDOW_MS;
    const attempts = freshWindow ? 1 : (row.attempts || 0) + 1;
    const lockedUntil = attempts >= MAX_LOGIN_ATTEMPTS ? now + LOGIN_WINDOW_MS : null;
    await env.DB.prepare("INSERT INTO admin_login_attempts (ip_hash, window_started_at, attempts, locked_until) VALUES (?, ?, ?, ?) ON CONFLICT(ip_hash) DO UPDATE SET window_started_at = excluded.window_started_at, attempts = excluded.attempts, locked_until = excluded.locked_until")
      .bind(ipHash, freshWindow ? now : row.window_started_at, attempts, lockedUntil).run();
    return json({error:lockedUntil ? "تم إيقاف محاولات الدخول مؤقتاً. حاول بعد 15 دقيقة." : "كلمة المرور غير صحيحة."}, lockedUntil ? 429 : 401);
  }
  await env.DB.prepare("DELETE FROM admin_login_attempts WHERE ip_hash = ?").bind(ipHash).run();
  const token = await signSession(env, {role:"admin", exp:now + SESSION_TTL_MS, nonce:bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)))});
  await audit(env, "admin_login");
  return json({ok:true}, 200, { "set-cookie": "wh_admin_session=" + token + "; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=28800" });
}
async function handle(request, env) {
  const url = new URL(request.url);
  const action = url.pathname.split("/").filter(Boolean).pop();
  if (action === "login") return login(request, env);
  if (action === "logout") {
    if (request.method !== "POST" || !sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    return json({ok:true}, 200, {"set-cookie":"wh_admin_session=; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=0"});
  }
  if (!env.DB || !await verifySession(env, cookieValue(request, "wh_admin_session"))) return json({error:"انتهت جلسة الدخول. سجّل الدخول مرة أخرى."}, 401);
  if (action === "session" && request.method === "GET") return json({authenticated:true});
  if (action === "creator" && request.method === "POST") {
    if (!sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    if (!env.LICENSE_PRIVATE_KEY_PKCS8) return json({error:"خدمة توقيع التراخيص غير مهيأة."}, 503);
    let data;
    try { data = await request.json(); } catch { return json({error:"بيانات الطلب غير صحيحة."}, 400); }
    if (typeof data.deviceId !== "string" || data.deviceId.length < 16 || data.deviceId.length > 100) {
      return json({error:"تعذر التعرف على هذا الجهاز."}, 400);
    }
    const deviceHash = await digest("work-hours-device-v1:" + data.deviceId);
    const now = Date.now();
    const payload = {v:1, kind:"creator", deviceHash, licenseHash:null, issuedAt:now, expiresAt:now + 5 * 24 * 60 * 60 * 1000};
    const privateKey = await crypto.subtle.importKey("pkcs8", fromB64(env.LICENSE_PRIVATE_KEY_PKCS8), {name:"Ed25519"}, false, ["sign"]);
    const signature = await crypto.subtle.sign({name:"Ed25519"}, privateKey, new TextEncoder().encode(JSON.stringify(payload)));
    const entitlement = {payload, signature:b64(signature)};
    await audit(env, "creator_device_activated", deviceHash.slice(-12));
    return json({ok:true, entitlement});
  }
  if (action === "licenses" && request.method === "GET") {
    const result = await env.DB.prepare(
      "SELECT l.license_hash, l.status, l.max_devices, l.created_at, l.recipient_label, COUNT(a.device_hash) AS activated_devices FROM licenses l LEFT JOIN activations a ON a.license_hash = l.license_hash WHERE l.source = 'gift' GROUP BY l.license_hash ORDER BY l.created_at DESC LIMIT 200"
    ).all();
    return json({licenses:(result.results || []).map(row => ({
      id:row.license_hash, status:row.status, maxDevices:row.max_devices,
      createdAt:row.created_at, recipient:row.recipient_label || "", activatedDevices:row.activated_devices || 0
    }))});
  }
  if (action === "issue" && request.method === "POST") {
    if (!sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    let data;
    try { data = await request.json(); } catch { return json({error:"بيانات الطلب غير صحيحة."}, 400); }
    const recipient = typeof data.recipient === "string" ? data.recipient.trim().slice(0, 80) : "";
    if (!recipient) return json({error:"اكتب اسم المستلم أو وصفاً يميز الترخيص."}, 400);
    const licenseKey = newLicenseKey();
    const licenseHash = await digest(licenseKey);
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO licenses (license_hash, status, max_devices, created_at, note, source, recipient_label) VALUES (?, 'active', 1, ?, 'هدية مجانية من المطور', 'gift', ?)"
    ).bind(licenseHash, now, recipient).run();
    await audit(env, "gift_license_issued", recipient);
    return json({ok:true, licenseKey, recipient, maxDevices:1});
  }
  if (action === "revoke" && request.method === "POST") {
    if (!sameOrigin(request)) return json({error:"طلب غير مسموح."}, 403);
    let data;
    try { data = await request.json(); } catch { return json({error:"بيانات الطلب غير صحيحة."}, 400); }
    const id = typeof data.id === "string" ? data.id : "";
    if (!/^[a-f0-9]{64}$/.test(id)) return json({error:"الترخيص المحدد غير صالح."}, 400);
    const result = await env.DB.prepare("UPDATE licenses SET status = 'revoked' WHERE license_hash = ? AND source = 'gift' AND status = 'active'").bind(id).run();
    if (!result.meta?.changes) return json({error:"لم يتم العثور على ترخيص هدية نشط."}, 404);
    await audit(env, "gift_license_revoked", id.slice(-12));
    return json({ok:true});
  }
  return json({error:"المسار غير موجود."}, 404);
}
export async function onRequest(context) {
  try { return await handle(context.request, context.env); }
  catch (error) {
    return json({error:"حدث خطأ داخلي أثناء معالجة لوحة المطور."}, 503);
  }
}
