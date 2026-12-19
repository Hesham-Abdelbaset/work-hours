const SESSION_COOKIE = "wh_account_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const EMAIL_HOURLY_LIMIT = 5;
const IP_HOURLY_LIMIT = 20;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers
    }
  });
}

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function validEmail(value) {
  return value.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function secret(env) {
  const value = env.ACCOUNT_SESSION_SECRET || env.ADMIN_SESSION_SECRET;
  if (!value || value.length < 32) throw new Error("ACCOUNT_AUTH_NOT_CONFIGURED");
  return value;
}

async function digest(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function randomToken(bytes = 32) {
  const value = crypto.getRandomValues(new Uint8Array(bytes));
  return [...value].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function cookie(value, maxAge, secure) {
  return SESSION_COOKIE + "=" + value + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + maxAge + (secure ? "; Secure" : "");
}

function requestAllowed(request) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return false;
  const site = request.headers.get("Sec-Fetch-Site");
  if (site && site !== "same-origin" && site !== "none") return false;
  return true;
}

async function sendCode(env, email, code) {
  if (!env.RESEND_API_KEY) throw new Error("ACCOUNT_EMAIL_NOT_CONFIGURED");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "authorization": "Bearer " + env.RESEND_API_KEY,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      from: "Work Hours <licenses@itsheco.com>",
      to: [email],
      subject: "رمز تسجيل الدخول إلى Work Hours",
      html: '<div dir="rtl" style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:24px;color:#18324b"><h2>تسجيل الدخول إلى Work Hours</h2><p>استخدم رمز التحقق التالي لإثبات ملكية بريدك الإلكتروني:</p><div style="font-size:30px;font-weight:700;letter-spacing:8px;background:#f1f6fc;padding:18px;text-align:center;border-radius:12px">' + code + '</div><p>صلاحية الرمز 10 دقائق، ولا تشاركه مع أي شخص.</p><p style="color:#718096;font-size:12px">إذا لم تطلب هذا الرمز، يمكنك تجاهل الرسالة.</p></div>'
    })
  });
  if (!response.ok) throw new Error("ACCOUNT_EMAIL_DELIVERY_FAILED");
}

async function requestCode(request, env) {
  let data;
  try { data = await request.json(); } catch { return json({ error: "أدخل بريدًا إلكترونيًا صحيحًا." }, 400); }
  const email = normalizeEmail(data.email);
  if (!validEmail(email)) return json({ error: "تحقق من صحة البريد الإلكتروني." }, 400);

  const now = Date.now();
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const ipHash = await digest(secret(env) + ":account-ip:" + ip);
  const recentEmail = await env.DB.prepare(
    "SELECT COUNT(*) AS count, MAX(created_at) AS last_at FROM account_email_challenges WHERE email = ? AND created_at > ?"
  ).bind(email, now - 60 * 60 * 1000).first();
  const recentIp = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM account_email_challenges WHERE request_ip_hash = ? AND created_at > ?"
  ).bind(ipHash, now - 60 * 60 * 1000).first();

  if (Number(recentEmail?.last_at || 0) > now - RESEND_COOLDOWN_MS) {
    return json({ error: "انتظر دقيقة قبل طلب رمز جديد." }, 429);
  }
  if (Number(recentEmail?.count || 0) >= EMAIL_HOURLY_LIMIT || Number(recentIp?.count || 0) >= IP_HOURLY_LIMIT) {
    return json({ error: "تم تجاوز عدد محاولات إرسال الرموز. حاول لاحقًا." }, 429);
  }

  const challengeId = crypto.randomUUID();
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
  const codeHash = await digest(secret(env) + ":account-otp:" + challengeId + ":" + email + ":" + code);
  await env.DB.prepare(
    "INSERT INTO account_email_challenges (challenge_id,email,code_hash,attempts,max_attempts,created_at,expires_at,request_ip_hash,last_sent_at) VALUES (?,?,?,0,5,?,?,?,?,?)"
  ).bind(challengeId, email, codeHash, now, now + CODE_TTL_MS, ipHash, now).run();

  try {
    await sendCode(env, email, code);
  } catch (error) {
    await env.DB.prepare("DELETE FROM account_email_challenges WHERE challenge_id = ?").bind(challengeId).run();
    if (error?.message === "ACCOUNT_AUTH_NOT_CONFIGURED") return json({ error: "تسجيل الدخول بالبريد غير مهيأ على الخادم." }, 503);
    return json({ error: "تعذر إرسال رمز التحقق الآن. حاول لاحقًا." }, 502);
  }
  return json({ sent: true, challengeId, expiresInSeconds: CODE_TTL_MS / 1000 });
}

async function verifyCode(request, env) {
  let data;
  try { data = await request.json(); } catch { return json({ error: "بيانات التحقق غير مكتملة." }, 400); }
  const email = normalizeEmail(data.email);
  const challengeId = typeof data.challengeId === "string" ? data.challengeId : "";
  const code = typeof data.code === "string" ? data.code.trim() : "";
  if (!validEmail(email) || !/^[a-f0-9-]{36}$/i.test(challengeId) || !/^\d{6}$/.test(code)) {
    return json({ error: "رمز التحقق أو بيانات البريد غير صحيحة." }, 400);
  }

  const now = Date.now();
  const challenge = await env.DB.prepare(
    "SELECT code_hash, attempts, max_attempts, expires_at, consumed_at FROM account_email_challenges WHERE challenge_id = ? AND email = ?"
  ).bind(challengeId, email).first();
  if (!challenge || challenge.consumed_at || Number(challenge.expires_at) <= now || Number(challenge.attempts) >= Number(challenge.max_attempts)) {
    return json({ error: "انتهت صلاحية رمز التحقق. اطلب رمزًا جديدًا." }, 400);
  }

  const candidate = await digest(secret(env) + ":account-otp:" + challengeId + ":" + email + ":" + code);
  if (candidate !== challenge.code_hash) {
    await env.DB.prepare(
      "UPDATE account_email_challenges SET attempts = attempts + 1 WHERE challenge_id = ? AND consumed_at IS NULL"
    ).bind(challengeId).run();
    return json({ error: "رمز التحقق غير صحيح." }, 400);
  }

  const consumed = await env.DB.prepare(
    "UPDATE account_email_challenges SET consumed_at = ? WHERE challenge_id = ? AND email = ? AND consumed_at IS NULL AND expires_at > ? AND attempts < max_attempts AND code_hash = ?"
  ).bind(now, challengeId, email, now, challenge.code_hash).run();
  if (Number(consumed.meta?.changes || 0) !== 1) return json({ error: "تم استخدام الرمز أو انتهت صلاحيته. اطلب رمزًا جديدًا." }, 409);

  const userId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO account_users (user_id,email,email_verified_at,account_status,created_at,updated_at) VALUES (?,?,?,'active',?,?)"
  ).bind(userId, email, now, now, now).run();
  const user = await env.DB.prepare(
    "SELECT user_id,email,account_status FROM account_users WHERE email = ?"
  ).bind(email).first();
  if (!user || user.account_status !== "active") return json({ error: "هذا الحساب موقوف. تواصل مع الدعم." }, 403);

  const token = randomToken(32);
  const sessionHash = await digest(secret(env) + ":account-session:" + token);
  const expiresAt = now + SESSION_TTL_MS;
  const uaHash = await digest(request.headers.get("User-Agent") || "");
  await env.DB.prepare(
    "INSERT INTO account_sessions (session_hash,user_id,created_at,expires_at,last_seen_at,user_agent_hash) VALUES (?,?,?,?,?,?)"
  ).bind(sessionHash, user.user_id, now, expiresAt, now, uaHash).run();

  return json({
    authenticated: true,
    user: { id: user.user_id, email: user.email, emailVerified: true },
    expiresAt
  }, 200, { "set-cookie": cookie(token, SESSION_TTL_MS / 1000, new URL(request.url).protocol === "https:") });
}

async function currentSession(request, env) {
  const header = request.headers.get("Cookie") || "";
  const token = header.split(";").map(part => part.trim()).find(part => part.startsWith(SESSION_COOKIE + "="))?.slice(SESSION_COOKIE.length + 1) || "";
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const sessionHash = await digest(secret(env) + ":account-session:" + token);
  const now = Date.now();
  const row = await env.DB.prepare(
    "SELECT s.session_hash,s.user_id,s.expires_at,u.email,u.account_status FROM account_sessions s JOIN account_users u ON u.user_id = s.user_id WHERE s.session_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? LIMIT 1"
  ).bind(sessionHash, now).first();
  if (!row || row.account_status !== "active") return null;
  await env.DB.prepare("UPDATE account_sessions SET last_seen_at = ? WHERE session_hash = ?").bind(now, sessionHash).run();
  return { userId: row.user_id, email: row.email, expiresAt: row.expires_at, sessionHash };
}

async function handle(request, env) {
  if (!env.DB) return json({ error: "خدمة الحسابات غير متاحة حاليًا." }, 503);
  if (!requestAllowed(request)) return json({ error: "الطلب غير مسموح." }, 403);
  const path = new URL(request.url).pathname.split("/").filter(Boolean).pop();

  if (path === "request-code" && request.method === "POST") return requestCode(request, env);
  if (path === "verify-code" && request.method === "POST") return verifyCode(request, env);

  if (path === "me" && request.method === "GET") {
    const session = await currentSession(request, env);
    if (!session) return json({ authenticated: false }, 401);
    const licenses = await env.DB.prepare(
      "SELECT l.status,l.max_devices,l.created_at,l.source FROM account_licenses al JOIN licenses l ON l.license_hash = al.license_hash WHERE al.user_id = ? AND al.unlinked_at IS NULL ORDER BY al.linked_at DESC"
    ).bind(session.userId).all();
    return json({
      authenticated: true,
      user: { id: session.userId, email: session.email, emailVerified: true },
      licenses: licenses.results || [],
      expiresAt: session.expiresAt
    });
  }

  if (path === "logout" && request.method === "POST") {
    const session = await currentSession(request, env);
    if (session) await env.DB.prepare("UPDATE account_sessions SET revoked_at = ? WHERE session_hash = ? AND revoked_at IS NULL").bind(Date.now(), session.sessionHash).run();
    return json({ authenticated: false }, 200, {
      "set-cookie": cookie("", 0, new URL(request.url).protocol === "https:")
    });
  }

  return json({ error: "المسار غير معروف." }, 404);
}

export async function onRequest(context) {
  try {
    return await handle(context.request, context.env);
  } catch (error) {
    const message = error?.message === "ACCOUNT_AUTH_NOT_CONFIGURED"
      ? "تسجيل الدخول بالبريد غير مهيأ على الخادم."
      : "تعذر إتمام طلب الحساب الآن.";
    return json({ error: message }, 503);
  }
}
