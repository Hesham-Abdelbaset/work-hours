import * as PlayBilling from "../play/billing.mjs";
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


async function publishAccountTransferSignal(env, licenseHash, oldDeviceHash, newDeviceHash) {
  if (!env.LICENSE_EVENTS) return false;
  try {
    const id = env.LICENSE_EVENTS.idFromName("admin-license-control-events");
    await env.LICENSE_EVENTS.get(id).fetch("https://license-events.internal/publish", {
      method: "POST",
      headers: {"content-type":"application/json"},
      body: JSON.stringify({
        type: "license-control-update",
        event: "account_device_transferred",
        licenseHash,
        deviceHash: newDeviceHash,
        previousDeviceHash: oldDeviceHash,
        emittedAt: Date.now()
      })
    });
    return true;
  } catch (_) {
    return false;
  }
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

async function requestCode(request, env, purpose = "login", authenticatedEmail = "") {
  let stage = "read_request";
  try {
    let data;
    try { data = await readJsonLimited(request, 8192); } catch (error) { return json({ error: error?.status === 413 ? "حجم الطلب أكبر من الحد المسموح." : "أدخل بريدًا إلكترونيًا صحيحًا." }, error?.status || 400); }
    const email = authenticatedEmail || normalizeEmail(data.email);
    if (!validEmail(email)) return json({ error: "تحقق من صحة البريد الإلكتروني." }, 400);

    stage = "security_configuration";
    const now = Date.now();
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const ipHash = await digest(secret(env) + ":account-ip:" + ip);

    stage = "database_rate_limit";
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

    stage = "database_create_challenge";
    const challengeId = crypto.randomUUID();
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
    const codeHash = await digest(secret(env) + ":account-otp:" + challengeId + ":" + email + ":" + code);
    const created = await env.DB.prepare(
      "INSERT INTO account_email_challenges (challenge_id,email,code_hash,purpose,attempts,max_attempts,created_at,expires_at,request_ip_hash,last_sent_at) " +
      "SELECT ?,?,?,?,0,5,?,?,?,? WHERE " +
      "(SELECT COUNT(*) FROM account_email_challenges WHERE email = ? AND created_at > ?) < ? AND " +
      "(SELECT COUNT(*) FROM account_email_challenges WHERE request_ip_hash = ? AND created_at > ?) < ? AND " +
      "NOT EXISTS (SELECT 1 FROM account_email_challenges WHERE email = ? AND created_at > ?)"
    ).bind(
      challengeId, email, codeHash, purpose, now, now + CODE_TTL_MS, ipHash, now,
      email, now - 60 * 60 * 1000, EMAIL_HOURLY_LIMIT,
      ipHash, now - 60 * 60 * 1000, IP_HOURLY_LIMIT,
      email, now - RESEND_COOLDOWN_MS
    ).run();
    if (Number(created.meta?.changes || 0) !== 1) {
      return json({ error: "تم تجاوز حد طلب الرموز. انتظر قليلًا ثم حاول مجددًا." }, 429);
    }

    stage = "email_delivery";
    try {
      await sendCode(env, email, code);
    } catch (error) {
      await env.DB.prepare("DELETE FROM account_email_challenges WHERE challenge_id = ?").bind(challengeId).run();
      if (error?.message === "ACCOUNT_AUTH_NOT_CONFIGURED") return json({ error: "تسجيل الدخول بالبريد غير مهيأ على الخادم." }, 503);
      console.error("Account OTP delivery failed:", error?.message || error);
      return json({ error: "تعذر إرسال رمز التحقق الآن. تحقق من إعداد خدمة البريد وحاول لاحقًا.", errorCode: "ACCOUNT_EMAIL_DELIVERY_FAILED" }, 502);
    }
    return json({ sent: true, challengeId, expiresInSeconds: CODE_TTL_MS / 1000 });
  } catch (error) {
    console.error("Account OTP request failed:", { stage, error: error?.message || String(error) });
    const messages = {
      security_configuration: "إعداد أمان تسجيل الدخول غير مكتمل على الخادم.",
      database_rate_limit: "تعذر قراءة قاعدة بيانات تسجيل الحسابات. تحقق من تطبيق ترحيلات قاعدة البيانات على نسخة Preview.",
      database_create_challenge: "تعذر إنشاء طلب التحقق في قاعدة البيانات. تحقق من مخطط جداول الحسابات في نسخة Preview.",
      email_delivery: "تعذر إرسال رمز التحقق عبر خدمة البريد."
    };
    return json({
      error: messages[stage] || "تعذر تجهيز طلب التسجيل الآن.",
      errorCode: "ACCOUNT_REQUEST_FAILED",
      stage
    }, 503);
  }
}

async function verifyCode(request, env) {
  let data;
  try { data = await readJsonLimited(request, 8192); } catch (error) { return json({ error: error?.status === 413 ? "حجم الطلب أكبر من الحد المسموح." : "بيانات التحقق غير مكتملة." }, error?.status || 400); }
  const email = normalizeEmail(data.email);
  const challengeId = typeof data.challengeId === "string" ? data.challengeId : "";
  const code = typeof data.code === "string" ? data.code.trim() : "";
  if (!validEmail(email) || !/^[a-f0-9-]{36}$/i.test(challengeId) || !/^\d{6}$/.test(code)) {
    return json({ error: "رمز التحقق أو بيانات البريد غير صحيحة." }, 400);
  }

  const now = Date.now();
  const challenge = await env.DB.prepare(
    "SELECT code_hash, attempts, max_attempts, expires_at, consumed_at FROM account_email_challenges WHERE challenge_id = ? AND email = ? AND purpose = 'login'"
  ).bind(challengeId, email).first();
  if (!challenge || challenge.consumed_at || Number(challenge.expires_at) <= now || Number(challenge.attempts) >= Number(challenge.max_attempts)) {
    return json({ error: "انتهت صلاحية رمز التحقق. اطلب رمزًا جديدًا." }, 400);
  }

  const candidate = await digest(secret(env) + ":account-otp:" + challengeId + ":" + email + ":" + code);
  if (candidate !== challenge.code_hash) {
    await env.DB.prepare(
      "UPDATE account_email_challenges SET attempts = attempts + 1 WHERE challenge_id = ? AND consumed_at IS NULL AND expires_at > ? AND attempts < max_attempts"
    ).bind(challengeId, now).run();
    return json({ error: "رمز التحقق غير صحيح." }, 400);
  }

  const consumed = await env.DB.prepare(
    "UPDATE account_email_challenges SET consumed_at = ? WHERE challenge_id = ? AND email = ? AND consumed_at IS NULL AND expires_at > ? AND attempts < max_attempts AND code_hash = ?"
  ).bind(now, challengeId, email, now, challenge.code_hash).run();
  if (Number(consumed.meta?.changes || 0) !== 1) return json({ error: "تم استخدام الرمز أو انتهت صلاحيته. اطلب رمزًا جديدًا." }, 409);

  return completeVerifiedLogin(env, request, email, data.deviceId, now);
}
 
async function requestAccountDeletionCode(request,env){const s=await currentSession(request,env);if(!s)return json({authenticated:false},401);return requestCode(request,env,'account_deletion',s.email);}
async function deleteAccount(request,env){const s=await currentSession(request,env);if(!s)return json({authenticated:false},401);let d;try{d=await readJsonLimited(request,8192)}catch(e){return json({error:'INVALID_JSON'},e?.status||400)}const id=typeof d.challengeId==='string'?d.challengeId:'';const code=typeof d.code==='string'?d.code.trim():'';if(!/^[a-f0-9-]{36}$/i.test(id)||!/^[0-9]{6}$/.test(code))return json({error:'INVALID_DELETE_CONFIRMATION'},400);const now=Date.now();const ch=await env.DB.prepare("SELECT code_hash,attempts,max_attempts,expires_at,consumed_at FROM account_email_challenges WHERE challenge_id=? AND email=? AND purpose='account_deletion'").bind(id,s.email).first();if(!ch||ch.consumed_at||Number(ch.expires_at)<=now||Number(ch.attempts)>=Number(ch.max_attempts))return json({error:'DELETE_CODE_EXPIRED'},400);const candidate=await digest(secret(env)+':account-otp:'+id+':'+s.email+':'+code);if(candidate!==ch.code_hash){await env.DB.prepare("UPDATE account_email_challenges SET attempts=attempts+1 WHERE challenge_id=? AND email=? AND purpose='account_deletion' AND consumed_at IS NULL AND expires_at>? AND attempts<max_attempts").bind(id,s.email,now).run();return json({error:'INVALID_DELETE_CODE'},400)}const used=await env.DB.prepare("UPDATE account_email_challenges SET consumed_at=? WHERE challenge_id=? AND email=? AND purpose='account_deletion' AND consumed_at IS NULL AND expires_at>? AND attempts<max_attempts AND code_hash=?").bind(now,id,s.email,now,ch.code_hash).run();if(Number(used.meta?.changes||0)!==1)return json({error:'DELETE_CONFIRMATION_ALREADY_USED'},409);if(!env.BACKUPS)return json({error:'ACCOUNT_BACKUP_NOT_CONFIGURED'},503);await env.BACKUPS.delete('accounts/'+s.userId+'/latest.enc');await env.DB.batch([env.DB.prepare('DELETE FROM account_sessions WHERE user_id=?').bind(s.userId),env.DB.prepare('DELETE FROM account_devices WHERE user_id=?').bind(s.userId),env.DB.prepare('DELETE FROM account_device_transfers WHERE user_id=?').bind(s.userId),env.DB.prepare('DELETE FROM account_licenses WHERE user_id=?').bind(s.userId),env.DB.prepare('DELETE FROM account_email_challenges WHERE email=?').bind(s.email),env.DB.prepare('DELETE FROM account_audit_events WHERE user_id=?').bind(s.userId),env.DB.prepare('DELETE FROM account_users WHERE user_id=?').bind(s.userId)]);return json({deleted:true},200,{'set-cookie':cookie('',0,new URL(request.url).protocol==='https:')});}
async function completeVerifiedLogin(env, request, email, rawDeviceId, now = Date.now()) {
  const userId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO account_users (user_id,email,email_verified_at,account_status,created_at,updated_at) VALUES (?,?,?,'active',?,?)"
  ).bind(userId, email, now, now, now).run();
  const user = await env.DB.prepare(
    "SELECT user_id,email,account_status,trial_started_at,trial_expires_at FROM account_users WHERE email = ?"
  ).bind(email).first();
  if (!user || user.account_status !== "active") return json({ error: "هذا الحساب موقوف. تواصل مع الدعم." }, 403);
  const deviceId = typeof rawDeviceId === "string" ? rawDeviceId : "";
  if (deviceId.length < 16 || deviceId.length > 100) return json({error:"معرّف الجهاز غير صالح."},400);
  const deviceHash = await digest("work-hours-device-v1:" + deviceId);
  const deviceStatus = await bindLoginDevice(env,user.user_id,deviceHash,request,now);
  if (deviceStatus === "account_conflict") return json({error:"هذا الجهاز مرتبط بحساب آخر. سجّل الخروج من الحساب السابق أو تواصل مع الدعم."},409);
  if (!user.trial_started_at) {
    // A free trial belongs to the verified account. Do not inherit an expired
    // legacy device-only trial when a genuinely new account signs in here.
    const startedAt = now;
    const expiresAtTrial = now + 7 * 24 * 60 * 60 * 1000;
    await env.DB.prepare("UPDATE account_users SET trial_started_at=?,trial_expires_at=?,updated_at=? WHERE user_id=? AND trial_started_at IS NULL")
      .bind(startedAt,expiresAtTrial,now,user.user_id).run();
  }
  await linkMatchingLicenses(env,user.user_id,email,now);
  const token = randomToken(32);
  const sessionHash = await digest(secret(env) + ":account-session:" + token);
  const expiresAt = now + SESSION_TTL_MS;
  const uaHash = await digest(request.headers.get("User-Agent") || "");
  await env.DB.prepare(
    "INSERT INTO account_sessions (session_hash,user_id,created_at,expires_at,last_seen_at,device_hash,user_agent_hash) VALUES (?,?,?,?,?,?,?)"
  ).bind(sessionHash, user.user_id, now, expiresAt, now, deviceHash, uaHash).run();
  return json({
    authenticated: true,
    user: { id: user.user_id, email: user.email, emailVerified: true },
    deviceStatus,
    expiresAt
  }, 200, { "set-cookie": cookie(token, SESSION_TTL_MS / 1000, new URL(request.url).protocol === "https:") });
}


const GOOGLE_WEB_CLIENT_ID = "269333989603-7p88surcpele0sddioi0b66m2aj3enck.apps.googleusercontent.com";
// No production Android OAuth client until official Play signing certificate is known.
const GOOGLE_ANDROID_CLIENT_ID = "";
async function verifyGoogleIdToken(idToken) {
  if (!GOOGLE_ANDROID_CLIENT_ID) throw new Error("Google sign-in for Android is not configured.");
  if (typeof idToken !== "string" || idToken.length < 100 || idToken.length > 8192) throw new Error("Google did not return a valid identity token. Please try again.");
  const response = await fetch("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(idToken), {headers:{"accept":"application/json"},cf:{cacheTtl:0}});
  if (!response.ok) throw new Error("Google could not verify this sign-in. Please try again.");
  const info = await response.json();
  if ((info.aud || "") !== GOOGLE_WEB_CLIENT_ID) throw new Error("The Google identity token was issued for a different application client.");
  if (info.azp !== GOOGLE_ANDROID_CLIENT_ID) throw new Error("The Google identity token was issued by an untrusted Android client.");
  if (!Number.isFinite(Number(info.exp)) || Number(info.exp) * 1000 <= Date.now()) throw new Error("The Google sign-in token has expired. Please try again.");
  if (!["accounts.google.com", "https://accounts.google.com"].includes(info.iss)) throw new Error("Google returned an untrusted token issuer.");
  const email = normalizeEmail(info.email || "");
  if (!info.sub || !(info.email_verified === true || info.email_verified === "true") || !validEmail(email)) throw new Error("Google did not confirm a verified email address.");
  return email;
}
async function verifyGoogleAccessToken(accessToken) {
  if (typeof accessToken !== "string" || accessToken.length < 20 || accessToken.length > 8192) throw new Error("Google did not return a valid access token. Please try again.");
  const response = await fetch("https://oauth2.googleapis.com/tokeninfo?access_token=" + encodeURIComponent(accessToken), {headers:{"accept":"application/json"},cf:{cacheTtl:0}});
  if (!response.ok) throw new Error("Google could not verify this sign-in. Please try again.");
  const info = await response.json();
  const audience = info.issued_to || info.azp || info.aud || info.audience || "";
  if (audience !== GOOGLE_WEB_CLIENT_ID) throw new Error("The Google access token was issued for a different application client.");
  if (!Number.isFinite(Number(info.expires_in)) || Number(info.expires_in) <= 0) throw new Error("The Google access token has expired. Please try again.");
  const scopes = String(info.scope || "").split(/\s+/);
  const hasEmailScope = scopes.includes("email") || scopes.includes("https://www.googleapis.com/auth/userinfo.email");
  if (!scopes.includes("openid") || !hasEmailScope) throw new Error("Google did not grant the required email verification permissions.");
  const profileResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {headers:{authorization:"Bearer " + accessToken,accept:"application/json"},cf:{cacheTtl:0}});
  if (!profileResponse.ok) throw new Error("Google could not retrieve the verified account profile.");
  const profile = await profileResponse.json();
  const email = normalizeEmail(profile.email || info.email);
  const verified = profile.email_verified === true || profile.email_verified === "true" || info.email_verified === true || info.email_verified === "true" || info.verified_email === true || info.verified_email === "true";
  if (!verified || !validEmail(email)) throw new Error("Google did not confirm a verified email address.");
  return email;
}

async function googleLogin(request, env) {
  let data;
  try { data = await readJsonLimited(request, 16384); }
  catch (error) { return json({error:"بيانات تسجيل الدخول غير صالحة."},error?.status||400); }
  if (data?.idToken && !GOOGLE_ANDROID_CLIENT_ID) return json({error:"GOOGLE_ANDROID_NOT_CONFIGURED"},503);
  try {
    const email = data.idToken ? await verifyGoogleIdToken(data.idToken) : await verifyGoogleAccessToken(data.accessToken);
    return await completeVerifiedLogin(env,request,email,data.deviceId);
  } catch (error) {
    return json({error:error?.message || "تعذر التحقق من حساب Google."},401);
  }
}

async function currentSession(request, env, allowTransferPending = false) {
  const header = request.headers.get("Cookie") || "";
  const token = header.split(";").map(part => part.trim()).find(part => part.startsWith(SESSION_COOKIE + "="))?.slice(SESSION_COOKIE.length + 1) || "";
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const sessionHash = await digest(secret(env) + ":account-session:" + token);
  const now = Date.now();
  const row = await env.DB.prepare(
    "SELECT s.session_hash,s.user_id,s.device_hash,s.created_at,s.expires_at,u.email,u.account_status,d.binding_status AS device_binding_status FROM account_sessions s JOIN account_users u ON u.user_id = s.user_id LEFT JOIN account_devices d ON d.user_id = s.user_id AND d.device_hash = s.device_hash WHERE s.session_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? LIMIT 1"
  ).bind(sessionHash, now).first();
  if (!row || row.account_status !== "active") return null;
  // The transfer endpoint may accept a freshly OTP-verified session from a
  // device that has never been bound OR was previously transferred away.
  // This allows a user to move the account back to an earlier device without
  // weakening normal session checks: this exception is used only by
  // transfer-device, and the previous transfer revoked that device's old sessions.
  // A revoked device may be reactivated only through a freshly OTP-verified
  // session. Older sessions on revoked devices must not regain transfer access.
  const freshVerifiedSession = now - Number(row.created_at || 0) <= 10 * 60 * 1000;
  const transferEligibleStatus =
    row.device_binding_status == null ||
    row.device_binding_status === "transferred" ||
    (row.device_binding_status === "revoked" && freshVerifiedSession);
  if (row.device_binding_status !== "bound" && !(allowTransferPending && transferEligibleStatus)) return null;
  await env.DB.prepare("UPDATE account_sessions SET last_seen_at = ? WHERE session_hash = ?").bind(now, sessionHash).run();
  return { userId: row.user_id, email: row.email, deviceHash: row.device_hash, expiresAt: row.expires_at, sessionHash };
}


async function linkMatchingLicenses(env, userId, email, now) {
  const rows = await env.DB.prepare(
    "SELECT DISTINCT l.license_hash, l.source FROM licenses l LEFT JOIN paddle_orders po ON po.license_hash = l.license_hash WHERE lower(COALESCE(l.recipient_email,'')) = ? OR lower(COALESCE(po.customer_email,'')) = ?"
  ).bind(email, email).all();
  for (const row of rows.results || []) {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO account_licenses (license_hash,user_id,link_method,linked_at,linked_by) VALUES (?,?,?,?,?)"
    ).bind(row.license_hash, userId, row.source === "paddle" ? "paddle_email" : "gift_email", now, "verified_email").run();
  }
}
async function bindLoginDevice(env, userId, deviceHash, request, now) {
  const otherAccount = await env.DB.prepare("SELECT user_id FROM account_devices WHERE device_hash=? AND user_id!=? AND binding_status='bound' LIMIT 1")
    .bind(deviceHash,userId).first();
  if (otherAccount) return "account_conflict";
  const current = await env.DB.prepare(
    "SELECT device_hash FROM account_devices WHERE user_id = ? AND binding_status = 'bound' ORDER BY last_seen_at DESC LIMIT 1"
  ).bind(userId).first();
  if (!current) {
    await env.DB.prepare(
      "INSERT INTO account_devices (user_id,device_hash,binding_status,device_label,user_agent,first_seen_at,last_seen_at,created_at,updated_at) VALUES (?,?,'bound',?,?,?,?,?,?) ON CONFLICT(user_id,device_hash) DO UPDATE SET binding_status='bound',last_seen_at=excluded.last_seen_at,updated_at=excluded.updated_at"
    ).bind(userId, deviceHash, "الجهاز الحالي", request.headers.get("User-Agent") || "", now, now, now, now).run();
    return "bound";
  }
  if (current.device_hash === deviceHash) {
    await env.DB.prepare("UPDATE account_devices SET last_seen_at=?,updated_at=? WHERE user_id=? AND device_hash=? AND binding_status='bound'")
      .bind(now, now, userId, deviceHash).run();
    return "bound";
  }
  return "transfer_required";
}
async function accountEncryptionKey(env) {
  if (!env.BACKUP_ENCRYPTION_KEY) throw new Error("ACCOUNT_BACKUP_NOT_CONFIGURED");
  const raw = Uint8Array.from(atob(env.BACKUP_ENCRYPTION_KEY), c => c.charCodeAt(0));
  if (raw.length !== 32) throw new Error("ACCOUNT_BACKUP_NOT_CONFIGURED");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt","decrypt"]);
}
function toBase64(bytes) {
  let binary = "";
  const view = new Uint8Array(bytes);
  for (let i=0;i<view.length;i+=0x8000) binary += String.fromCharCode(...view.subarray(i,i+0x8000));
  return btoa(binary);
}
async function accountSync(request, env, session, migrationOnly = false) {
  const bound = await env.DB.prepare("SELECT 1 AS ok FROM account_devices WHERE user_id=? AND device_hash=? AND binding_status='bound' LIMIT 1")
    .bind(session.userId,session.deviceHash).first();
  if (!bound) return json({error:"هذا الجهاز لم يعد مرتبطًا بالحساب. سجّل الدخول من الجهاز المسموح أو انقل الحساب إلى هذا الجهاز."},403);
  const activityAt=Date.now();
  await env.DB.prepare("UPDATE account_devices SET last_seen_at=?,updated_at=? WHERE user_id=? AND device_hash=? AND binding_status='bound'")
    .bind(activityAt,activityAt,session.userId,session.deviceHash).run();
  if (!env.BACKUPS) return json({error:"خدمة المزامنة السحابية غير مهيأة."},503);
  const key = "accounts/" + session.userId + "/latest.enc";
  if (request.method === "GET") {
    const object = await env.BACKUPS.get(key);
    if (!object) return json({exists:false,updatedAt:0});
    const envelope = await object.json();
    const plain = await crypto.subtle.decrypt(
      {name:"AES-GCM",iv:Uint8Array.from(atob(envelope.iv),c=>c.charCodeAt(0))},
      await accountEncryptionKey(env),
      Uint8Array.from(atob(envelope.data),c=>c.charCodeAt(0))
    );
    const backup = JSON.parse(new TextDecoder().decode(plain));
    if (!backup || !Array.isArray(backup.records) || !backup.settings || typeof backup.settings !== "object" || (backup.onboarding !== undefined && (!backup.onboarding || typeof backup.onboarding !== "object" || Array.isArray(backup.onboarding)))) {
      return json({error:"نسخة الحساب السحابية غير صالحة."},500);
    }
    return json({exists:true,backup,updatedAt:Number(envelope.updatedAt)||0,migrationId:envelope.migrationId||null});
  }
  if (request.method !== "POST") return json({error:"طريقة الطلب غير مسموحة."},405);
  let data;
  try { data = await readJsonLimited(request, 2 * 1024 * 1024); } catch (error) { return json({error:error?.status===413?"حجم بيانات المزامنة أكبر من الحد المسموح.":"بيانات المزامنة غير صالحة."},error?.status||400); }
  const backup=data.backup;
  if (!backup || !Array.isArray(backup.records) || !backup.settings || typeof backup.settings !== "object" || (backup.onboarding !== undefined && (!backup.onboarding || typeof backup.onboarding !== "object" || Array.isArray(backup.onboarding)))) {
    return json({error:"بيانات النسخة السحابية غير مكتملة."},400);
  }
  const existing = await env.BACKUPS.get(key);
  const currentEnvelope = existing ? await existing.json() : null;
  const currentUpdatedAt = Number(currentEnvelope?.updatedAt)||0;
  const migrationId = migrationOnly ? String(data.migrationId||"") : "";
  if (migrationOnly) {
    if (!/^[a-f0-9-]{36}$/i.test(migrationId)) return json({error:"معرّف نقل البيانات غير صالح."},400);
    if (existing) {
      if (currentEnvelope?.migrationId === migrationId) {
        return json({saved:true,idempotent:true,updatedAt:currentUpdatedAt});
      }
      return json({error:"توجد بيانات سحابية محفوظة بالفعل. لم يتم استبدالها أو تعديلها.",conflict:true,exists:true,updatedAt:currentUpdatedAt},409);
    }
  } else {
    const baseUpdatedAt = Number(data.baseUpdatedAt);
    if (!Number.isSafeInteger(baseUpdatedAt) || (!data.force && baseUpdatedAt !== currentUpdatedAt)) {
      return json({error:"توجد بيانات أحدث على جهاز آخر. استعد النسخة الأحدث قبل الحفظ.",conflict:true,updatedAt:currentUpdatedAt},409);
    }
  }
  const plain = new TextEncoder().encode(JSON.stringify({version:1,records:backup.records,settings:backup.settings,onboarding:backup.onboarding && typeof backup.onboarding === "object" && !Array.isArray(backup.onboarding) ? backup.onboarding : {},createdAt:Date.now()}));
  if (plain.byteLength > 2*1024*1024) return json({error:"حجم بيانات الحساب أكبر من الحد المسموح."},413);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv},await accountEncryptionKey(env),plain);
  const updatedAt=Date.now();
  const storedEnvelope={iv:toBase64(iv),data:toBase64(cipher),updatedAt,migrationId:migrationOnly?migrationId:(currentEnvelope?.migrationId||null)};
  const options=existing?{onlyIf:{etagMatches:existing.etag}}:{onlyIf:{etagDoesNotMatch:"*"}};
  const stored=await env.BACKUPS.put(key,JSON.stringify(storedEnvelope),{
    ...options,httpMetadata:{contentType:"application/json"}
  });
  if(!stored) {
    const latest=await env.BACKUPS.get(key);
    const latestEnvelope=latest?await latest.json():null;
    if (migrationOnly && latestEnvelope?.migrationId===migrationId) return json({saved:true,idempotent:true,updatedAt:Number(latestEnvelope.updatedAt)||0});
    return json({error:"تغيرت البيانات السحابية أثناء الحفظ. أعد تحميل أحدث نسخة.",conflict:true,updatedAt:Number(latestEnvelope?.updatedAt)||0},409);
  }
  return json({saved:true,updatedAt,migrated:migrationOnly});
}
async function transferAccountDevice(env, session, request, data) {
  const deviceId = typeof data.deviceId === "string" ? data.deviceId : "";
  if (deviceId.length < 16 || deviceId.length > 100) return json({error:"معرّف الجهاز غير صالح."},400);
  const newHash = await digest("work-hours-device-v1:" + deviceId);
  if (session.deviceHash !== newHash) return json({error:"لا يمكن نقل الحساب إلى جهاز مختلف عن الجهاز الذي سجل الدخول الحالي."},403);
  const now=Date.now();
  // The verified developer account is exempt from the self-service transfer
  // rate limit so development and cross-device testing can continue.
  // All other accounts retain the three-completed-transfers-per-24h limit.
  const isDeveloperAccount = normalizeEmail(session.email) === "itsheco3@gmail.com";
  if (!isDeveloperAccount) {
    const recentTransfers=await env.DB.prepare("SELECT COUNT(*) AS count FROM account_device_transfers WHERE user_id=? AND transfer_status='completed' AND created_at>?")
      .bind(session.userId,now-24*60*60*1000).first();
    if(Number(recentTransfers?.count||0)>=3) return json({error:"تم بلوغ الحد الآمن لنقل الأجهزة خلال 24 ساعة. حاول غدًا أو تواصل مع الدعم."},429);
  }
  const current=await env.DB.prepare("SELECT device_hash FROM account_devices WHERE user_id=? AND binding_status='bound' LIMIT 1").bind(session.userId).first();
  if (!current) {
    const status=await bindLoginDevice(env,session.userId,newHash,request,now);
    return status==="bound"?json({transferred:false,deviceStatus:"bound"}):json({error:"تعذر تحديد الجهاز الحالي."},409);
  }
  if (current.device_hash===newHash) return json({transferred:false,deviceStatus:"bound"});
  const licenses=await env.DB.prepare(
    "SELECT l.license_hash,l.status FROM account_licenses al JOIN licenses l ON l.license_hash=al.license_hash WHERE al.user_id=? AND al.unlinked_at IS NULL"
  ).bind(session.userId).all();
  const batch=[];
  const movedLicenseHashes=[];
  let movedLicenseCount=0;
  for (const license of licenses.results||[]) {
    if (license.status!=="active") continue;
    const old=await env.DB.prepare("SELECT recovery_hash,activated_at FROM activations WHERE license_hash=? AND device_hash=?")
      .bind(license.license_hash,current.device_hash).first();
    const savedRecovery=old?.recovery_hash ? old : await env.DB.prepare("SELECT recovery_hash FROM license_recovery_codes WHERE license_hash=?")
      .bind(license.license_hash).first();
    if (!savedRecovery?.recovery_hash) continue;
    movedLicenseCount++;
    movedLicenseHashes.push(license.license_hash);
    batch.push(env.DB.prepare(
      "INSERT INTO activations (license_hash,device_hash,activated_at,last_seen_at,recovery_hash) VALUES (?,?,?,?,?) ON CONFLICT(license_hash,device_hash) DO UPDATE SET activated_at=excluded.activated_at,last_seen_at=excluded.last_seen_at,recovery_hash=excluded.recovery_hash"
    ).bind(license.license_hash,newHash,now,now,savedRecovery.recovery_hash));
    batch.push(env.DB.prepare("DELETE FROM activations WHERE license_hash=? AND device_hash!=?").bind(license.license_hash,newHash));
    batch.push(env.DB.prepare("UPDATE license_devices SET binding_status='transferred',last_verified_status='not_bound',updated_at=? WHERE license_hash=? AND device_hash!=? AND binding_status='bound'")
      .bind(now,license.license_hash,newHash));
    batch.push(env.DB.prepare("UPDATE license_devices SET binding_status='transferred',last_verified_status='not_bound',updated_at=? WHERE license_hash=? AND device_hash=?")
      .bind(now,license.license_hash,current.device_hash));
    batch.push(env.DB.prepare(
      "INSERT INTO license_devices (license_hash,device_hash,binding_status,activated_at,last_verified_at,last_verified_status,user_agent,created_at,updated_at) VALUES (?,?,'bound',?,?,'pending',?,?,?) ON CONFLICT(license_hash,device_hash) DO UPDATE SET binding_status='bound',last_verified_at=excluded.last_verified_at,last_verified_status='pending',user_agent=excluded.user_agent,updated_at=excluded.updated_at"
    ).bind(license.license_hash,newHash,now,0,request.headers.get("User-Agent")||"",now,now));
    batch.push(env.DB.prepare(
      "INSERT INTO license_control_events (event_id,license_hash,device_hash,event_type,actor_type,actor_id,outcome,previous_state_json,new_state_json,details_json,correlation_id,created_at) VALUES (?,?,?,'account_device_transferred','client',?,'success',?,?,?,?,?)"
    ).bind(crypto.randomUUID(),license.license_hash,newHash,session.email,JSON.stringify({deviceHash:current.device_hash}),JSON.stringify({deviceHash:newHash}),JSON.stringify({selfService:true}),crypto.randomUUID(),now));
  }
  batch.push(env.DB.prepare("UPDATE account_devices SET binding_status='transferred',transferred_at=?,updated_at=? WHERE user_id=? AND device_hash=? AND binding_status='bound'")
    .bind(now,now,session.userId,current.device_hash));
  // Revoke every session belonging to the old device immediately. The device
  // binding check above also blocks stale sessions if a later transfer occurs.
  batch.push(env.DB.prepare("UPDATE account_sessions SET revoked_at=? WHERE user_id=? AND device_hash=? AND revoked_at IS NULL")
    .bind(now,session.userId,current.device_hash));
  batch.push(env.DB.prepare(
    "INSERT INTO account_devices (user_id,device_hash,binding_status,device_label,user_agent,first_seen_at,last_seen_at,created_at,updated_at) VALUES (?,?,'bound','الجهاز الحالي',?,?,?,?,?) ON CONFLICT(user_id,device_hash) DO UPDATE SET binding_status='bound',last_seen_at=excluded.last_seen_at,transferred_at=NULL,updated_at=excluded.updated_at"
  ).bind(session.userId,newHash,request.headers.get("User-Agent")||"",now,now,now,now));
  batch.push(env.DB.prepare(
    "INSERT INTO account_device_transfers (transfer_id,user_id,old_device_hash,new_device_hash,transfer_status,verification_method,created_at,expires_at,completed_at) VALUES (?,?,?,?,'completed','email_otp',?,?,?)"
  ).bind(crypto.randomUUID(),session.userId,current.device_hash,newHash,now,now,now));
  batch.push(env.DB.prepare(
    "INSERT INTO account_audit_events (event_id,user_id,event_type,actor_type,actor_id,outcome,created_at) VALUES (?,?, 'device_transferred','user',?,'success',?)"
  ).bind(crypto.randomUUID(),session.userId,session.email,now));
  await env.DB.batch(batch);
  await Promise.all(movedLicenseHashes.map(licenseHash =>
    publishAccountTransferSignal(env, licenseHash, current.device_hash, newHash)
  ));
  let emailSent=false;
  if(env.RESEND_API_KEY && session.email) {
    try {
      const notice=await fetch("https://api.resend.com/emails",{method:"POST",headers:{"authorization":"Bearer "+env.RESEND_API_KEY,"content-type":"application/json"},body:JSON.stringify({
        from:"Work Hours <licenses@itsheco.com>",
        to:[session.email],
        subject:"تم نقل حساب Work Hours إلى جهاز جديد",
        html:'<div dir="rtl" style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:24px;color:#18324b"><h2>تم نقل حسابك بنجاح</h2><p>تم نقل ارتباط حساب Work Hours وتراخيصه إلى جهاز جديد بعد التحقق من بريدك الإلكتروني.</p><p>إذا لم تكن أنت من أجرى هذه العملية، غيّر الوصول إلى بريدك الإلكتروني وتواصل مع الدعم فورًا.</p></div>'
      })});
      emailSent=notice.ok;
    } catch(_) {}
  }
  return json({transferred:true,deviceStatus:"bound",movedLicenses:movedLicenseCount,emailSent});
}

async function handle(request, env) {
  if (!env.DB) return json({ error: "خدمة الحسابات غير متاحة حاليًا." }, 503);
  if (!requestAllowed(request)) return json({ error: "الطلب غير مسموح." }, 403);
  const path = new URL(request.url).pathname.split("/").filter(Boolean).pop();

  if (path === "request-code" && request.method === "POST") return requestCode(request, env);
  if (path === "request-delete-code" && request.method === "POST") return requestAccountDeletionCode(request, env);
  if (path === "delete-account" && request.method === "POST") return deleteAccount(request, env);
  if (path === "verify-code" && request.method === "POST") return verifyCode(request, env);
  if (path === "google" && request.method === "POST") return googleLogin(request, env);

  if (path === "play-billing-config" && request.method === "GET") {
    const session=await currentSession(request,env);
    if(!session)return json({authenticated:false},401);
    if(!PlayBilling.enabled(env,request.url))return json({enabled:false});
    return json({enabled:true,productId:PlayBilling.PRODUCT,accountKey:await PlayBilling.accountKey(env,session.email)});
  }
  if (path === "play-billing-claim" && request.method === "POST") {
    const session=await currentSession(request,env);
    if(!session)return json({authenticated:false},401);
    if(!PlayBilling.enabled(env,request.url))return json({error:"PLAY_BILLING_UNAVAILABLE"},503);
    let data;try{data=await readJsonLimited(request,8192);}catch(e){return json({error:"INVALID_PURCHASE"},e?.status||400);}
    try {
      const {status,...result}=await PlayBilling.claim(env,session,data.purchaseToken,()=>currentSession(request,env));
      return json(result,status);
    }catch(e){return json({error:"PLAY_VERIFICATION_UNAVAILABLE"},e?.status===404||e?.status===400?409:503);}
  }
  if (path === "me" && request.method === "GET") {
    const session = await currentSession(request, env);
    if (!session) return json({ authenticated: false }, 401);
    await linkMatchingLicenses(env,session.userId,session.email,Date.now());
    const licenses = await env.DB.prepare(
      "SELECT l.status,l.max_devices,l.created_at,l.source FROM account_licenses al JOIN licenses l ON l.license_hash = al.license_hash WHERE al.user_id = ? AND al.unlinked_at IS NULL ORDER BY al.linked_at DESC"
    ).bind(session.userId).all();
    const device = await env.DB.prepare("SELECT device_hash,binding_status FROM account_devices WHERE user_id=? AND device_hash=?")
      .bind(session.userId,session.deviceHash).first();
    const user = await env.DB.prepare("SELECT trial_started_at,trial_expires_at FROM account_users WHERE user_id=?").bind(session.userId).first();
    return json({
      authenticated: true,
      user: { id: session.userId, email: session.email, emailVerified: true },
      deviceStatus: device?.binding_status || "transfer_required",
      trial: {startedAt:user?.trial_started_at||null,expiresAt:user?.trial_expires_at||null},
      licenses: licenses.results || [],
      expiresAt: session.expiresAt
    });
  }
  if (path === "transfer-device" && request.method === "POST") {
    const session = await currentSession(request, env, true);
    if (!session) return json({authenticated:false},401);
    let data; try { data=await readJsonLimited(request, 8192); } catch (error) { return json({error:error?.status===413?"حجم الطلب أكبر من الحد المسموح.":"بيانات الجهاز غير صالحة."},error?.status||400); }
    return transferAccountDevice(env,session,request,data);
  }
  if (path === "sync" && (request.method === "GET" || request.method === "POST")) {
    const session = await currentSession(request, env);
    if (!session) return json({authenticated:false},401);
    return accountSync(request,env,session);
  }
  if (path === "migrate" && request.method === "POST") {
    const session = await currentSession(request, env);
    if (!session) return json({authenticated:false},401);
    return accountSync(request,env,session,true);
  }

  if (path === "logout" && request.method === "POST") {
    const session = await currentSession(request, env, true);
    if (session) {
      const now = Date.now();
      // Logging out releases this browser/device for another verified email
      // account. Keep the historical device row for audit; do not touch the
      // user's cloud backup, trial, account identity, or linked licenses.
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE account_sessions SET revoked_at = ? WHERE user_id = ? AND device_hash = ? AND revoked_at IS NULL"
        ).bind(now, session.userId, session.deviceHash),
        env.DB.prepare(
          "UPDATE account_devices SET binding_status = 'revoked', updated_at = ? WHERE user_id = ? AND device_hash = ? AND binding_status = 'bound'"
        ).bind(now, session.userId, session.deviceHash),
        env.DB.prepare(
          "INSERT INTO account_audit_events (event_id,user_id,event_type,actor_type,actor_id,outcome,details_json,created_at) VALUES (?,?,?,'user',?,'success',?,?)"
        ).bind(
          crypto.randomUUID(),
          session.userId,
          "device_unbound_on_logout",
          session.email,
          JSON.stringify({ deviceHash: session.deviceHash }),
          now
        )
      ]);
    }
    return json({ authenticated: false, deviceReleased: !!session }, 200, {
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
      : error?.message === "ACCOUNT_BACKUP_NOT_CONFIGURED"
        ? "خدمة المزامنة السحابية غير مهيأة على الخادم."
        : "تعذر إتمام طلب الحساب الآن.";
    return json({ error: message }, 503);
  }
}

