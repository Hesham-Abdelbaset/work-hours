const encoder = new TextEncoder();

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}
function b64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function fromB64url(value) {
  const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(raw, char => char.charCodeAt(0));
}
function concat(...parts) {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
}
function validTime(value) { return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value); }
function validDate(value) { return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value); }
function validTimezone(value) {
  if (typeof value !== "string" || value.length > 80) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
}
function localParts(date, timezone) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short"
  }).formatToParts(date);
  const get = type => parts.find(part => part.type === type)?.value;
  const weekday = ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 })[get("weekday")];
  return { date: get("year") + "-" + get("month") + "-" + get("day"), time: get("hour") + ":" + get("minute"), weekday };
}
async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return b64url(new Uint8Array(digest));
}
function randomId() {
  return crypto.randomUUID();
}
function allowedOrigin(request) {
  const origin = request.headers.get("Origin");
  return !origin || origin === new URL(request.url).origin;
}
async function getOwnedSubscription(request, env) {
  const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") || "";
  if (token.length < 32 || token.length > 200) return null;
  const tokenHash = await sha256(token);
  return env.DB.prepare("SELECT * FROM reminder_subscriptions WHERE token_hash = ?").bind(tokenHash).first();
}
async function savePreferences(env, id, data) {
  const enabled = data.enabled ? 1 : 0;
  const time = validTime(data.time) ? data.time : null;
  const days = Array.isArray(data.days) ? [...new Set(data.days.map(Number))].filter(day => Number.isInteger(day) && day >= 0 && day <= 6) : [];
  const timezone = validTimezone(data.timezone) ? data.timezone : null;
  if (!time || !timezone || (enabled && !days.length)) return false;

  const previous = await env.DB.prepare(
    "SELECT enabled, reminder_time, days_json, timezone FROM reminder_subscriptions WHERE id = ?"
  ).bind(id).first();
  if (!previous) return false;

  const daysJson = JSON.stringify(days);
  const scheduleChanged =
    previous.reminder_time !== time ||
    previous.days_json !== daysJson ||
    previous.timezone !== timezone;
  const newlyEnabled = Number(previous.enabled) !== 1 && enabled === 1;

  // A genuinely changed schedule or re-enabled reminder gets a fresh chance today.
  // Repeated autosave requests with unchanged settings do not reset the daily guard.
  if (scheduleChanged || newlyEnabled) {
    await env.DB.prepare(
      "UPDATE reminder_subscriptions SET enabled = ?, reminder_time = ?, days_json = ?, timezone = ?, last_sent_date = NULL, updated_at = ? WHERE id = ?"
    ).bind(enabled, time, daysJson, timezone, Date.now(), id).run();
    console.info("Reminder schedule updated; today's reminder eligibility reset", {
      scheduleChanged,
      newlyEnabled,
      reminderTime: time,
      timezone
    });
  } else {
    await env.DB.prepare(
      "UPDATE reminder_subscriptions SET enabled = ?, reminder_time = ?, days_json = ?, timezone = ?, updated_at = ? WHERE id = ?"
    ).bind(enabled, time, daysJson, timezone, Date.now(), id).run();
  }
  return true;
}
async function handleReminderApi(request, env) {
  if (!env.DB) return json({ error: "قاعدة بيانات التذكيرات غير متصلة." }, 503);
  if (!allowedOrigin(request)) return json({ error: "Origin not allowed." }, 403);
  const url = new URL(request.url);
  const action = url.pathname.split("/").filter(Boolean).pop();

  if (request.method === "GET" && action === "config") {
    return json({ publicKey: env.VAPID_PUBLIC_KEY || "", configured: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) });
  }
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);

  let data;
  try { data = await request.json(); } catch { return json({ error: "Invalid JSON." }, 400); }

  if (action === "subscribe") {
    const token = typeof data.token === "string" ? data.token : "";
    const subscription = data.subscription;
    if (token.length < 32 || token.length > 200 || !subscription || typeof subscription.endpoint !== "string") {
      return json({ error: "بيانات اشتراك الإشعارات غير مكتملة." }, 400);
    }
    let endpoint;
    try { endpoint = new URL(subscription.endpoint); } catch { return json({ error: "عنوان الإشعارات غير صالح." }, 400); }
    if (endpoint.protocol !== "https:" || endpoint.href.length > 2048 ||
        typeof subscription.keys?.p256dh !== "string" || typeof subscription.keys?.auth !== "string") {
      return json({ error: "بيانات اشتراك الإشعارات غير صالحة." }, 400);
    }
    if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return json({ error: "خدمة الإشعارات لم تُضبط على الخادم بعد." }, 503);
    const tokenHash = await sha256(token);
    const now = Date.now();
    const id = randomId();
    const time = validTime(data.time) ? data.time : "18:00";
    const days = Array.isArray(data.days) ? [...new Set(data.days.map(Number))].filter(day => Number.isInteger(day) && day >= 0 && day <= 6) : [0,1,2,3,4,5,6];
    const timezone = validTimezone(data.timezone) ? data.timezone : "UTC";
    const enabled = data.enabled && days.length ? 1 : 0;
    await env.DB.prepare(
      "INSERT INTO reminder_subscriptions (id, token_hash, endpoint, p256dh, auth, enabled, reminder_time, days_json, timezone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET token_hash = excluded.token_hash, p256dh = excluded.p256dh, auth = excluded.auth, enabled = excluded.enabled, reminder_time = excluded.reminder_time, days_json = excluded.days_json, timezone = excluded.timezone, updated_at = excluded.updated_at"
    ).bind(id, tokenHash, endpoint.href, subscription.keys.p256dh, subscription.keys.auth, enabled, time, JSON.stringify(days), timezone, now, now).run();
    const row = await env.DB.prepare("SELECT id FROM reminder_subscriptions WHERE token_hash = ?").bind(tokenHash).first();
    if (row) {
      const today = localParts(new Date(), timezone).date;
      if (data.completedToday === true) {
        await env.DB.prepare("INSERT OR REPLACE INTO reminder_completions (subscription_id, work_date, completed_at) VALUES (?, ?, ?)").bind(row.id, today, now).run();
      } else {
        await env.DB.prepare("DELETE FROM reminder_completions WHERE subscription_id = ? AND work_date = ?").bind(row.id, today).run();
      }
    }
    return json({ ok: true, enabled: Boolean(enabled) });
  }

  const owned = await getOwnedSubscription(request, env);
  if (!owned) return json({ error: "اشتراك التذكير غير موجود على هذا الجهاز. أعد السماح بالإشعارات." }, 404);

  if (action === "settings") {
    if (!await savePreferences(env, owned.id, data)) return json({ error: "تحقق من وقت التذكير والأيام والمنطقة الزمنية." }, 400);
    return json({ ok: true, enabled: Boolean(data.enabled) });
  }
  if (action === "complete" || action === "incomplete") {
    if (!validDate(data.date)) return json({ error: "تاريخ السجل غير صالح." }, 400);
    if (action === "complete") {
      await env.DB.prepare("INSERT OR REPLACE INTO reminder_completions (subscription_id, work_date, completed_at) VALUES (?, ?, ?)").bind(owned.id, data.date, Date.now()).run();
    } else {
      await env.DB.prepare("DELETE FROM reminder_completions WHERE subscription_id = ? AND work_date = ?").bind(owned.id, data.date).run();
    }
    return json({ ok: true });
  }
  if (action === "unsubscribe") {
    await env.DB.prepare("DELETE FROM reminder_completions WHERE subscription_id = ?").bind(owned.id).run();
    await env.DB.prepare("DELETE FROM reminder_subscriptions WHERE id = ?").bind(owned.id).run();
    return json({ ok: true });
  }
  return json({ error: "Unknown reminder action." }, 404);
}

async function hmac(keyBytes, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
}
async function hkdfExpand(prk, info, length) {
  let output = new Uint8Array(0), previous = new Uint8Array(0), counter = 1;
  while (output.length < length) {
    previous = await hmac(prk, concat(previous, info, Uint8Array.of(counter++)));
    output = concat(output, previous);
  }
  return output.slice(0, length);
}
async function encryptPush(subscription, payload) {
  const receiverPublic = fromB64url(subscription.p256dh);
  const authSecret = fromB64url(subscription.auth);
  if (receiverPublic.length !== 65 || authSecret.length < 16) throw new Error("Invalid subscription keys");
  const receiverKey = await crypto.subtle.importKey("raw", receiverPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const senderPublic = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: receiverKey }, ephemeral.privateKey, 256));
  const authPrk = await hmac(authSecret, sharedSecret);
  const keyInfo = concat(encoder.encode("WebPush: info"), Uint8Array.of(0), receiverPublic, senderPublic);
  const inputKey = await hkdfExpand(authPrk, keyInfo, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, inputKey);
  const cek = await hkdfExpand(prk, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdfExpand(prk, encoder.encode("Content-Encoding: nonce\0"), 12);
  const plaintext = concat(encoder.encode(JSON.stringify(payload)), Uint8Array.of(2));
  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, plaintext));
  const rs = new Uint8Array([0, 0, 16, 0]);
  return concat(salt, rs, Uint8Array.of(senderPublic.length), senderPublic, ciphertext);
}
function pemBytes(value) {
  const cleaned = String(value || "").replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const raw = atob(cleaned);
  return Uint8Array.from(raw, char => char.charCodeAt(0));
}
async function createVapidToken(endpoint, env) {
  const publicKey = fromB64url(env.VAPID_PUBLIC_KEY);
  const audience = new URL(endpoint).origin;
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url(encoder.encode(JSON.stringify({ aud: audience, exp: now + 12 * 60 * 60, sub: env.VAPID_SUBJECT || "mailto:itsheco3@gmail.com" })));
  const unsigned = header + "." + claims;
  const privateKey = await crypto.subtle.importKey("pkcs8", pemBytes(env.VAPID_PRIVATE_KEY), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, encoder.encode(unsigned)));
  return unsigned + "." + b64url(signature);
}
async function sendWebPush(row, payload, env) {
  const body = await encryptPush({ p256dh: row.p256dh, auth: row.auth }, payload);
  const token = await createVapidToken(row.endpoint, env);
  return fetch(row.endpoint, {
    method: "POST",
    headers: {
      "Authorization": "vapid t=" + token + ", k=" + env.VAPID_PUBLIC_KEY,
      "Content-Type": "application/octet-stream",
      "Content-Encoding": "aes128gcm",
      "TTL": "86400",
      "Urgency": "normal"
    },
    body
  });
}
export async function onReminderRequest(context) {
  try { return await handleReminderApi(context.request, context.env); }
  catch (error) { console.error("Reminder API error", error); return json({ error: "تعذر حفظ إعدادات التذكير حاليًا." }, 500); }
}
export async function sendDueReminders(env) {
  if (!env.DB || !env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
    console.warn("Web Push is not configured; scheduled reminder run skipped.");
    return;
  }
  const result = await env.DB.prepare("SELECT * FROM reminder_subscriptions WHERE enabled = 1").all();
  const subscriptions = result.results || [];
  const now = new Date();
  console.info("Reminder run started", { activeSubscriptions: subscriptions.length, checkedAt: now.toISOString() });
  for (const row of subscriptions) {
    const subscriptionRef = String(row.id || "").slice(0, 8);
    let local;
    try {
      local = localParts(now, row.timezone);
    } catch (error) {
      console.warn("Reminder skipped: invalid timezone", { subscriptionRef });
      continue;
    }
    if (local.time < row.reminder_time) {
      console.info("Reminder skipped: not due yet", { subscriptionRef, localTime: local.time, reminderTime: row.reminder_time });
      continue;
    }
    if (row.last_sent_date === local.date) {
      console.info("Reminder skipped: already sent today", { subscriptionRef, date: local.date });
      continue;
    }
    let days;
    try { days = JSON.parse(row.days_json); } catch { days = []; }
    if (!Array.isArray(days) || !days.includes(local.weekday)) {
      console.info("Reminder skipped: weekday not selected", { subscriptionRef, weekday: local.weekday });
      continue;
    }
    const completed = await env.DB.prepare("SELECT 1 AS done FROM reminder_completions WHERE subscription_id = ? AND work_date = ?").bind(row.id, local.date).first();
    if (completed) {
      await env.DB.prepare("UPDATE reminder_subscriptions SET last_sent_date = ?, updated_at = ? WHERE id = ?").bind(local.date, Date.now(), row.id).run();
      console.info("Reminder skipped: work already recorded", { subscriptionRef, date: local.date });
      continue;
    }
    const claim = await env.DB.prepare("UPDATE reminder_subscriptions SET last_sent_date = ?, updated_at = ? WHERE id = ? AND (last_sent_date IS NULL OR last_sent_date != ?)").bind(local.date, Date.now(), row.id, local.date).run();
    if (!(claim.meta?.changes > 0)) {
      console.info("Reminder skipped: daily send already claimed", { subscriptionRef, date: local.date });
      continue;
    }
    try {
      const response = await sendWebPush(row, {
        title: "Work Hours — تذكير ساعات العمل",
        body: "لم تسجل ساعات عملك اليوم. افتح التطبيق لتسجيلها.",
        url: "/index.html?reminder=1",
        tag: "work-hours-daily-reminder"
      }, env);
      if (response.status === 404 || response.status === 410) {
        await env.DB.prepare("DELETE FROM reminder_subscriptions WHERE id = ?").bind(row.id).run();
        console.warn("Reminder subscription removed: push endpoint expired", { subscriptionRef, providerStatus: response.status });
      } else if (!response.ok) {
        await env.DB.prepare("UPDATE reminder_subscriptions SET last_sent_date = NULL WHERE id = ? AND last_sent_date = ?").bind(row.id, local.date).run();
        console.error("Web Push provider rejected notification", { subscriptionRef, providerStatus: response.status, response: (await response.text()).slice(0, 300) });
      } else {
        console.info("Web Push accepted by provider", { subscriptionRef, providerStatus: response.status, date: local.date });
      }
    } catch (error) {
      await env.DB.prepare("UPDATE reminder_subscriptions SET last_sent_date = NULL WHERE id = ? AND last_sent_date = ?").bind(row.id, local.date).run();
      console.error("Web Push delivery failed", { subscriptionRef, message: String(error?.message || error) });
    }
  }
  console.info("Reminder run finished", { activeSubscriptions: subscriptions.length });
}
