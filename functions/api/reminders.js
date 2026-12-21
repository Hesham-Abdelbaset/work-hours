const encoder = new TextEncoder();

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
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
function validLanguage(value) { return value === "en" || value === "ur" || value === "ar" ? value : "ar"; }
function pushCopy(language, kind) {
  const copy = {
    ar: {test:["Work Hours — إشعار تجريبي","تم اختبار إشعارات الهاتف بنجاح. هذا إشعار تجريبي للتأكد من وصول الإشعارات إلى جهازك."],normal:["Work Hours — تذكير بتسجيل اليوم","حان وقت تسجيل يومك! افتح التطبيق وسجّل ساعات عملك لهذا اليوم."],weekly:["Work Hours — تذكير يوم الإجازة","اليوم يوم إجازتك الأسبوعية! افتح التطبيق لتسجيل أي ساعات عمل إضافية إن كنت قد عملت اليوم، وتحديث سجلّك."]},
    en: {test:["Work Hours — Test notification","Phone notifications were tested successfully. This test confirms that notifications can reach your device."],normal:["Work Hours — Daily work reminder","It's time to log your day. Open the app and record your working hours for today."],weekly:["Work Hours — Weekly day-off reminder","Today is your weekly day off. Open the app to record any extra hours if you worked today and update your records."]},
    ur: {test:["Work Hours — آزمائشی اطلاع","فون اطلاعات کامیابی سے آزمائی گئیں۔ یہ آزمائشی اطلاع تصدیق کرتی ہے کہ اطلاعات آپ کے آلے تک پہنچ سکتی ہیں۔"],normal:["Work Hours — روزانہ کام کی یاد دہانی","اپنے دن کا اندراج کرنے کا وقت ہو گیا ہے۔ ایپ کھولیں اور آج کے کام کے اوقات درج کریں۔"],weekly:["Work Hours — ہفتہ وار چھٹی کی یاد دہانی","آج آپ کی ہفتہ وار چھٹی ہے۔ اگر آپ نے آج اضافی کام کیا ہے تو ایپ کھول کر اس کا اندراج کریں اور اپنا ریکارڈ اپ ڈیٹ کریں۔"]}
  };
  const pair = copy[validLanguage(language)][kind] || copy.ar[kind];
  return { title: pair[0], body: pair[1] };
}
function validDate(value) { return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value); }
function validTimezone(value) {
  if (typeof value !== "string" || value.length > 80) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
}
function isAllowedPushEndpoint(value) {
  try {
    const endpoint = new URL(value);
    const host = endpoint.hostname.toLowerCase().replace(/\\.$/, "");
    const knownProvider = host === "fcm.googleapis.com" || host === "android.googleapis.com" ||
      host === "push.services.mozilla.com" || host.endsWith(".push.services.mozilla.com") ||
      host === "web.push.apple.com" || host.endsWith(".notify.windows.com");
    return endpoint.protocol === "https:" && !endpoint.username && !endpoint.password && !endpoint.port && knownProvider;
  } catch { return false; }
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
  const normalEnabled = data.enabled ? 1 : 0;
  const normalTime = validTime(data.time) ? data.time : null;
  const normalDays = Array.isArray(data.days) ? [...new Set(data.days.map(Number))].filter(day => Number.isInteger(day) && day >= 0 && day <= 6) : [];
  const weeklyEnabled = 1;
  const weeklyTime = validTime(data.weeklyReviewTime) && data.weeklyReviewTime >= "09:00" ? data.weeklyReviewTime : "10:00";
  const weeklyDays = Array.isArray(data.weeklyRestDays) ? [...new Set(data.weeklyRestDays.map(Number))].filter(day => Number.isInteger(day) && day >= 0 && day <= 6) : [];
  const timezone = validTimezone(data.timezone) ? data.timezone : null;
  const language = validLanguage(data.language);
  if (!normalTime || !timezone || (normalEnabled && !normalDays.length)) return false;
  const previous = await env.DB.prepare(
    "SELECT enabled, reminder_time, days_json, weekly_review_enabled, weekly_review_time, weekly_rest_days_json, timezone, language FROM reminder_subscriptions WHERE id = ?"
  ).bind(id).first();
  if (!previous) return false;
  const normalChanged = previous.reminder_time !== normalTime || previous.days_json !== JSON.stringify(normalDays) || Number(previous.enabled) !== normalEnabled;
  const weeklyChanged = previous.weekly_review_time !== weeklyTime || previous.weekly_rest_days_json !== JSON.stringify(weeklyDays) || Number(previous.weekly_review_enabled) !== 1;
  const timezoneChanged = previous.timezone !== timezone;
  await env.DB.prepare(
    "UPDATE reminder_subscriptions SET enabled = ?, reminder_time = ?, days_json = ?, weekly_review_enabled = ?, weekly_review_time = ?, weekly_rest_days_json = ?, timezone = ?, language = ?, last_sent_date = CASE WHEN ? OR ? THEN NULL ELSE last_sent_date END, last_weekly_review_sent_date = CASE WHEN ? OR ? THEN NULL ELSE last_weekly_review_sent_date END, updated_at = ? WHERE id = ?"
  ).bind(normalEnabled, normalTime, JSON.stringify(normalDays), weeklyEnabled, weeklyTime, JSON.stringify(weeklyDays), timezone, language, normalChanged ? 1 : 0, timezoneChanged ? 1 : 0, weeklyChanged ? 1 : 0, timezoneChanged ? 1 : 0, Date.now(), id).run();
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
  try { data = await readJsonLimited(request, 16 * 1024); } catch (error) { return json({ error: error?.status === 413 ? "Payload too large." : "Invalid JSON." }, error?.status || 400); }

  if (action === "subscribe") {
    const token = typeof data.token === "string" ? data.token : "";
    const subscription = data.subscription;
    if (token.length < 32 || token.length > 200 || !subscription || typeof subscription.endpoint !== "string") {
      return json({ error: "بيانات اشتراك الإشعارات غير مكتملة." }, 400);
    }
    let endpoint;
    try { endpoint = new URL(subscription.endpoint); } catch { return json({ error: "عنوان الإشعارات غير صالح." }, 400); }
    let publicKeyBytes, authKeyBytes;
    try {
      publicKeyBytes = fromB64url(subscription.keys?.p256dh || "");
      authKeyBytes = fromB64url(subscription.keys?.auth || "");
    } catch { return json({ error: "مفاتيح اشتراك الإشعارات غير صالحة." }, 400); }
    if (!isAllowedPushEndpoint(endpoint.href) || endpoint.href.length > 2048 ||
        typeof subscription.keys?.p256dh !== "string" || publicKeyBytes.length !== 65 ||
        typeof subscription.keys?.auth !== "string" || authKeyBytes.length < 16 || authKeyBytes.length > 64) {
      return json({ error: "عنوان أو مفاتيح اشتراك الإشعارات غير صالحة." }, 400);
    }
    if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return json({ error: "خدمة الإشعارات لم تُضبط على الخادم بعد." }, 503);
    const tokenHash = await sha256(token);
    const now = Date.now();
    const id = randomId();
    const time = validTime(data.time) ? data.time : "10:00";
    const days = Array.isArray(data.days) ? [...new Set(data.days.map(Number))].filter(day => Number.isInteger(day) && day >= 0 && day <= 6) : [];
    const weeklyTime = validTime(data.weeklyReviewTime) && data.weeklyReviewTime >= "09:00" ? data.weeklyReviewTime : "10:00";
    const weeklyDays = Array.isArray(data.weeklyRestDays) ? [...new Set(data.weeklyRestDays.map(Number))].filter(day => Number.isInteger(day) && day >= 0 && day <= 6) : [];
    const timezone = validTimezone(data.timezone) ? data.timezone : "UTC";
    const language = validLanguage(data.language);
    const enabled = data.enabled && days.length ? 1 : 0;
    const weeklyEnabled = 1;
    await env.DB.prepare(
      "INSERT INTO reminder_subscriptions (id, token_hash, endpoint, p256dh, auth, enabled, reminder_time, days_json, weekly_review_enabled, weekly_review_time, weekly_rest_days_json, timezone, language, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET token_hash = excluded.token_hash, p256dh = excluded.p256dh, auth = excluded.auth, enabled = excluded.enabled, reminder_time = excluded.reminder_time, days_json = excluded.days_json, weekly_review_enabled = excluded.weekly_review_enabled, weekly_review_time = excluded.weekly_review_time, weekly_rest_days_json = excluded.weekly_rest_days_json, timezone = excluded.timezone, language = excluded.language, updated_at = excluded.updated_at"
    ).bind(id, tokenHash, endpoint.href, subscription.keys.p256dh, subscription.keys.auth, enabled, time, JSON.stringify(days), weeklyEnabled, weeklyTime, JSON.stringify(weeklyDays), timezone, language, now, now).run();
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
  if (!owned) return json({ error: "اشتراك إشعارات الهاتف غير موجود على هذا الجهاز. أعد ربط الإشعارات." }, 404);

  if (action === "settings") {
    if (!await savePreferences(env, owned.id, data)) return json({ error: "تحقق من وقت التذكير والأيام والمنطقة الزمنية." }, 400);
    return json({ ok: true, enabled: Boolean(data.enabled), weeklyReviewEnabled: true });
  }
  if (action === "test") {
    if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
      console.warn("Test push unavailable: VAPID keys are not configured");
      return json({ error: "خدمة الإشعارات غير مهيأة على الخادم. تحقق من إعداد مفتاح VAPID الخاص." }, 503);
    }
    try {
      const response = await sendWebPush(owned, {
        ...pushCopy(owned.language, "test").title,
        ...pushCopy(owned.language, "test").body,
        url: "/index.html",
        tag: "work-hours-push-test"
      }, env);
      if (response.status === 404 || response.status === 410) {
        await env.DB.prepare("DELETE FROM reminder_subscriptions WHERE id = ?").bind(owned.id).run();
        console.warn("Test push failed: subscription expired", { subscriptionRef: String(owned.id).slice(0, 8), providerStatus: response.status });
        return json({ error: "انتهت صلاحية ربط الإشعارات. أعد تفعيل إشعارات الهاتف." }, 410);
      }
      if (!response.ok) {
        const providerMessage = (await response.text()).slice(0, 300);
        console.error("Test push rejected by provider", { subscriptionRef: String(owned.id).slice(0, 8), providerStatus: response.status, response: providerMessage });
        return json({ error: "رفض مزود الإشعارات إرسال الاختبار (رمز " + response.status + "). راجع سجلات Worker لمعرفة السبب." }, 502);
      }
      console.info("Test push accepted by provider", { subscriptionRef: String(owned.id).slice(0, 8), providerStatus: response.status });
      return json({ ok: true, providerStatus: response.status });
    } catch (error) {
      console.error("Test push delivery failed", { subscriptionRef: String(owned.id).slice(0, 8), message: String(error?.message || error) });
      return json({ error: "تعذر إرسال الإشعار التجريبي. تحقق من مفاتيح VAPID وسجلات Worker." }, 502);
    }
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
  if (!isAllowedPushEndpoint(row.endpoint)) throw new Error("Untrusted push endpoint");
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
  catch (error) { console.error("Reminder API error", error); return json({ error: "تعذر إتمام طلب الإشعارات حاليًا." }, 500); }
}
export async function sendDueReminders(env) {
  if (!env.DB || !env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
    console.warn("Web Push scheduled run skipped", { databaseConfigured: Boolean(env.DB), publicKeyConfigured: Boolean(env.VAPID_PUBLIC_KEY), privateKeyConfigured: Boolean(env.VAPID_PRIVATE_KEY) });
    return;
  }
  const result = await env.DB.prepare("SELECT * FROM reminder_subscriptions WHERE enabled = 1 OR weekly_review_enabled = 1").all();
  const subscriptions = result.results || [];
  const now = new Date();
  console.info("Reminder run started", { activeSubscriptions: subscriptions.length, checkedAt: now.toISOString(), cron: "every minute" });
  for (const row of subscriptions) {
    const subscriptionRef = String(row.id || "").slice(0, 8);
    let local;
    try { local = localParts(now, row.timezone); }
    catch (error) { console.warn("Reminder skipped: invalid timezone", { subscriptionRef }); continue; }

    const schedules = [
      {
        kind: "normal",
        enabled: Number(row.enabled) === 1,
        time: row.reminder_time,
        daysJson: row.days_json,
        lastDate: row.last_sent_date,
        guardColumn: "last_sent_date",
        ...pushCopy(row.language, "normal").title,
        ...pushCopy(row.language, "normal").body,
        url: "/index.html",
        tag: "work-hours-normal-reminder"
      },
      {
        kind: "weekly-review",
        enabled: Number(row.weekly_review_enabled) === 1,
        time: row.weekly_review_time,
        daysJson: row.weekly_rest_days_json,
        lastDate: row.last_weekly_review_sent_date,
        guardColumn: "last_weekly_review_sent_date",
        ...pushCopy(row.language, "weekly").title,
        ...pushCopy(row.language, "weekly").body,
        url: "/index.html?weekly-review=1",
        tag: "work-hours-weekly-review"
      }
    ];
    for (const schedule of schedules) {
      if (!schedule.enabled) continue;
      if (!validTime(schedule.time)) {
        console.warn("Reminder schedule skipped: invalid time", { subscriptionRef, kind: schedule.kind, configuredTime: schedule.time });
        continue;
      }
      if (local.time < schedule.time) continue;
      if (schedule.lastDate === local.date) continue;
      let days;
      try { days = JSON.parse(schedule.daysJson || "[]"); } catch { days = []; }
      if (!Array.isArray(days) || !days.includes(local.weekday)) {
        if (schedule.kind === "weekly-review") console.info("Weekly reminder skipped: today is not a configured rest day", { subscriptionRef, localDate: local.date, localTime: local.time, weekday: local.weekday, configuredRestDays: Array.isArray(days) ? days : [] });
        continue;
      }
      console.info("Reminder due", { subscriptionRef, kind: schedule.kind, localDate: local.date, localTime: local.time, configuredTime: schedule.time });
      const claim = await env.DB.prepare(
        `UPDATE reminder_subscriptions SET ${schedule.guardColumn} = ?, updated_at = ? WHERE id = ? AND (${schedule.guardColumn} IS NULL OR ${schedule.guardColumn} != ?)`
      ).bind(local.date, Date.now(), row.id, local.date).run();
      if (!(claim.meta?.changes > 0)) continue;
      try {
        const response = await sendWebPush(row, {
          title: schedule.title, body: schedule.body, url: schedule.url, tag: schedule.tag
        }, env);
        if (response.status === 404 || response.status === 410) {
          await env.DB.prepare("DELETE FROM reminder_subscriptions WHERE id = ?").bind(row.id).run();
          console.warn("Reminder subscription removed: push endpoint expired", { subscriptionRef, providerStatus: response.status });
          break;
        }
        if (!response.ok) {
          await env.DB.prepare(`UPDATE reminder_subscriptions SET ${schedule.guardColumn} = NULL WHERE id = ? AND ${schedule.guardColumn} = ?`).bind(row.id, local.date).run();
          console.error("Web Push provider rejected notification", { subscriptionRef, kind: schedule.kind, providerStatus: response.status, response: (await response.text()).slice(0, 300) });
        } else {
          console.info("Web Push accepted by provider", { subscriptionRef, kind: schedule.kind, providerStatus: response.status, date: local.date });
        }
      } catch (error) {
        await env.DB.prepare(`UPDATE reminder_subscriptions SET ${schedule.guardColumn} = NULL WHERE id = ? AND ${schedule.guardColumn} = ?`).bind(row.id, local.date).run();
        console.error("Web Push delivery failed", { subscriptionRef, kind: schedule.kind, message: String(error?.message || error) });
      }
    }
  }
  console.info("Reminder run finished", { activeSubscriptions: subscriptions.length });
}
