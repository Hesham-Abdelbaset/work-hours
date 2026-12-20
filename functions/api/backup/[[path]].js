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

function fromB64(value) {
  const raw = atob(value);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function encryptionKey(env) {
  if (!env.BACKUP_ENCRYPTION_KEY) throw new Error("BACKUP_NOT_CONFIGURED");
  const raw = fromB64(env.BACKUP_ENCRYPTION_KEY);
  if (raw.length !== 32) throw new Error("BACKUP_NOT_CONFIGURED");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function handle(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!requestIsSameOrigin(request)) return json({error:"Cross-origin request denied."},403);
  if (!env.DB || !env.BACKUPS) return json({ error: "BACKUP_STORAGE_NOT_CONFIGURED" }, 503);
  let data;
  try { data = await readJsonLimited(request, 3 * 1024 * 1024); }
  catch (error) { return json({ error: error?.status === 413 ? "BACKUP_TOO_LARGE" : "Invalid JSON." }, error?.status || 400); }
  const deviceId = typeof data.deviceId === "string" ? data.deviceId : "";
  const licenseHash = typeof data.licenseHash === "string" ? data.licenseHash : "";
  if (deviceId.length < 16 || deviceId.length > 100 || !/^[a-f0-9]{64}$/.test(licenseHash)) {
    return json({ error: "بيانات التحقق غير صالحة." }, 400);
  }
  const deviceHash = await sha256("work-hours-device-v1:" + deviceId);
  const accountSecret=env.ACCOUNT_SESSION_SECRET||env.ADMIN_SESSION_SECRET;
  const token=(request.headers.get("Cookie")||"").split(";").map(x=>x.trim()).find(x=>x.startsWith("wh_account_session="))?.slice("wh_account_session=".length)||"";
  if(!accountSecret||accountSecret.length<32||! /^[a-f0-9]{64}$/.test(token)) return json({error:"يلزم تسجيل الدخول إلى حسابك قبل الوصول إلى النسخة الاحتياطية."},401);
  const sessionHash=await sha256(accountSecret+":account-session:"+token);
  const account=await env.DB.prepare("SELECT s.user_id,s.device_hash FROM account_sessions s JOIN account_users u ON u.user_id=s.user_id WHERE s.session_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND u.account_status='active' LIMIT 1")
    .bind(sessionHash,Date.now()).first();
  if(!account||account.device_hash!==deviceHash) return json({error:"جلسة الحساب غير صالحة لهذا الجهاز."},401);
  const bound=await env.DB.prepare("SELECT 1 AS ok FROM account_devices WHERE user_id=? AND device_hash=? AND binding_status='bound' LIMIT 1").bind(account.user_id,deviceHash).first();
  if(!bound) return json({error:"هذا الجهاز لم يعد مرتبطًا بالحساب."},403);
  const activation = await env.DB.prepare(
    "SELECT 1 AS active FROM activations a JOIN licenses l ON l.license_hash = a.license_hash JOIN account_licenses al ON al.license_hash=a.license_hash AND al.user_id=? AND al.unlinked_at IS NULL WHERE a.license_hash = ? AND a.device_hash = ? AND l.status = 'active' LIMIT 1"
  ).bind(account.user_id,licenseHash, deviceHash).first();
  if (!activation) return json({ error: "الجهاز غير مرتبط بترخيص نشط." }, 403);
  const objectKey = "licenses/" + licenseHash + "/latest.enc";
  if (data.action === "restore") {
    const object = await env.BACKUPS.get(objectKey);
    if (!object) return json({ exists: false });
    const encrypted = await object.json();
    const key = await encryptionKey(env);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64(encrypted.iv) },
      key,
      fromB64(encrypted.data)
    );
    const backup = JSON.parse(new TextDecoder().decode(plain));
    if (!backup || !Array.isArray(backup.records) || !backup.settings || typeof backup.settings !== "object") {
      return json({ error: "BACKUP_INVALID" }, 500);
    }
    return json({ exists: true, backup, updatedAt: encrypted.updatedAt || null });
  }
  if (data.action === "save") {
    const backup = data.backup;
    if (!backup || !Array.isArray(backup.records) || !backup.settings || typeof backup.settings !== "object") {
      return json({ error: "نسخة البيانات غير صالحة." }, 400);
    }
    const plain = new TextEncoder().encode(JSON.stringify({
      version: 1,
      records: backup.records,
      settings: backup.settings,
      createdAt: Date.now()
    }));
    if (plain.byteLength > 2 * 1024 * 1024) return json({ error: "BACKUP_TOO_LARGE" }, 413);
    const baseUpdatedAt = Number(data.baseUpdatedAt);
    if (!Number.isSafeInteger(baseUpdatedAt) || baseUpdatedAt < 0) {
      return json({ error: "إصدار النسخة الاحتياطية غير صالح. حدّث التطبيق ثم أعد المحاولة." }, 400);
    }
    const existingObject = await env.BACKUPS.get(objectKey);
    let onlyIf;
    if (existingObject) {
      let existingEnvelope;
      try { existingEnvelope = await existingObject.json(); } catch {
        return json({ error: "تعذر التحقق من النسخة الاحتياطية الحالية؛ لم يتم استبدالها." }, 500);
      }
      const currentUpdatedAt = Number(existingEnvelope?.updatedAt);
      if (!Number.isSafeInteger(currentUpdatedAt) || currentUpdatedAt !== baseUpdatedAt) {
        return json({
          error: "توجد نسخة احتياطية أحدث من النسخة التي يعمل عليها هذا الجهاز. استعد النسخة الأحدث أولاً ثم أعد التعديل.",
          conflict: true,
          updatedAt: Number.isSafeInteger(currentUpdatedAt) ? currentUpdatedAt : null
        }, 409);
      }
      onlyIf = { etagMatches: existingObject.etag };
    } else {
      if (baseUpdatedAt !== 0) {
        return json({ error: "النسخة الاحتياطية السابقة لم تعد موجودة. أعد تحميل بيانات المزامنة قبل الحفظ.", conflict: true }, 409);
      }
      onlyIf = { etagDoesNotMatch: "*" };
    }
    const key = await encryptionKey(env);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain);
    const toB64 = bytes => {
      const view = new Uint8Array(bytes);
      let binary = "";
      for (let i = 0; i < view.length; i += 0x8000) {
        binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
      }
      return btoa(binary);
    };
    const updatedAt = Date.now();
    const stored = await env.BACKUPS.put(objectKey, JSON.stringify({
      iv: toB64(iv), data: toB64(cipher), updatedAt
    }), {
      onlyIf,
      httpMetadata: { contentType: "application/json" }
    });
    if (!stored) {
      return json({
        error: "تم تحديث النسخة الاحتياطية من جهاز آخر أثناء الحفظ. لم يتم استبدالها؛ استعد النسخة الأحدث ثم أعد المحاولة.",
        conflict: true
      }, 409);
    }
    return json({ saved: true, updatedAt });
  }
  return json({ error: "Unknown backup action." }, 400);
}
export async function onRequest(context) {
  try {
    return await handle(context.request, context.env);
  } catch (error) {
    const message = error?.message === "BACKUP_NOT_CONFIGURED"
      ? "خدمة النسخ الاحتياطي لم تكتمل إعداداتها بعد."
      : "تعذر إتمام النسخ الاحتياطي الآن.";
    return json({ error: message }, 503);
  }
}
