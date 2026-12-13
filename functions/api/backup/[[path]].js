function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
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
  if (!env.DB || !env.BACKUPS) return json({ error: "BACKUP_STORAGE_NOT_CONFIGURED" }, 503);
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > 3 * 1024 * 1024) return json({ error: "BACKUP_TOO_LARGE" }, 413);
  let data;
  try { data = await request.json(); } catch { return json({ error: "Invalid JSON." }, 400); }
  const deviceId = typeof data.deviceId === "string" ? data.deviceId : "";
  const licenseHash = typeof data.licenseHash === "string" ? data.licenseHash : "";
  if (deviceId.length < 16 || deviceId.length > 100 || !/^[a-f0-9]{64}$/.test(licenseHash)) {
    return json({ error: "بيانات التحقق غير صالحة." }, 400);
  }
  const deviceHash = await sha256("work-hours-device-v1:" + deviceId);
  const activation = await env.DB.prepare(
    "SELECT 1 AS active FROM activations a JOIN licenses l ON l.license_hash = a.license_hash WHERE a.license_hash = ? AND a.device_hash = ? AND l.status = 'active' LIMIT 1"
  ).bind(licenseHash, deviceHash).first();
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
    await env.BACKUPS.put(objectKey, JSON.stringify({
      iv: toB64(iv), data: toB64(cipher), updatedAt
    }), { httpMetadata: { contentType: "application/json" } });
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
