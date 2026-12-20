function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}
async function readTextLimited(request, maxBytes) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    const error = new Error("PAYLOAD_TOO_LARGE"); error.status = 413; throw error;
  }
  if (!request.body) { const error = new Error("EMPTY_BODY"); error.status = 400; throw error; }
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
    const invalid = new Error("INVALID_BODY"); invalid.status = 400; throw invalid;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { const error = new Error("INVALID_BODY"); error.status = 400; throw error; }
}


function hex(bytes) {
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

async function verifyPaddleSignature(rawBody, header, secret) {
  if (!header || !secret) return false;

  const parts = header.split(";").map(part => part.trim().split("=", 2));
  const timestamp = parts.find(([key]) => key === "ts")?.[1];
  const signatures = parts.filter(([key]) => key === "h1").map(([, value]) => value);

  if (!timestamp || !/^\d+$/.test(timestamp) || signatures.length === 0) return false;

  // Paddle's SDKs use a five-second timestamp tolerance to reduce replay risk.
  const timestampMs = Number(timestamp) * 1000;
  if (!Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > 5000) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signedPayload = new TextEncoder().encode(timestamp + ":" + rawBody);
  const digest = hex(await crypto.subtle.sign("HMAC", key, signedPayload));

  return signatures.some(signature => safeEqual(digest, signature.toLowerCase()));
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

async function sendCustomerLicenseEmail(env, transactionId, customerEmail, recoveryCode) {
  if (!env.RESEND_API_KEY || !customerEmail) return { sent: false, pending: true };
  const recipient = String(customerEmail).trim().toLowerCase();
  if (recipient.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    return { sent: false, pending: true };
  }
  const safeRecoveryCode = escapeHtml(recoveryCode);
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "authorization": "Bearer " + env.RESEND_API_KEY,
      "content-type": "application/json",
      "Idempotency-Key": "work-hours-license-" + transactionId
    },
    body: JSON.stringify({
      from: "Work Hours <licenses@itsheco.com>",
      to: [recipient],
      subject: "Your Work Hours device transfer code",
      text: [
        "Thank you for purchasing Work Hours.",
        "",
        "Your lifetime license has been issued.",
        "",
        "Your secret device transfer code is:",
        recoveryCode,
        "",
        "Keep this code private. It is used only when moving your license to another device."
      ].join("\n"),
      html: [
        "<div style=\"font-family:Arial,sans-serif;line-height:1.7;color:#222;max-width:560px;margin:auto\">",
        "<h2>Thank you for purchasing Work Hours!</h2>",
        "<p>Your lifetime license has been issued successfully.</p>",
        "<p>Your secret device transfer code:</p>",
        "<p style=\"font-family:monospace;font-size:18px;padding:14px;background:#eaf8f0;border-radius:8px;overflow-wrap:anywhere\">" + safeRecoveryCode + "</p>",
        "<p>Keep this code private. It is used only when moving your license to another device.</p>",
        "</div>"
      ].join("")
    })
  });
  return response.ok ? { sent: true, pending: false } : { sent: false, pending: true };
}

async function fetchPaddleCustomerEmail(env, customerId) {
  if (!env.PADDLE_API_KEY || !customerId) return null;
  if (!/^ctm_[a-z0-9]{26}$/.test(customerId)) return null;

  let apiOrigin;
  try {
    const apiUrl = new URL(env.PADDLE_API_BASE_URL || "https://sandbox-api.paddle.com");
    if (
      apiUrl.protocol !== "https:" ||
      !["sandbox-api.paddle.com", "api.paddle.com"].includes(apiUrl.hostname) ||
      apiUrl.pathname !== "/" ||
      apiUrl.search ||
      apiUrl.hash
    ) {
      return null;
    }
    apiOrigin = apiUrl.origin;
  } catch {
    return null;
  }

  try {
    const response = await fetch(apiOrigin + "/customers/" + encodeURIComponent(customerId), {
      method: "GET",
      headers: {
        "authorization": "Bearer " + env.PADDLE_API_KEY,
        "accept": "application/json"
      }
    });
    if (!response.ok) return null;

    const payload = await response.json();
    const customer = payload?.data;
    if (customer?.id !== customerId || typeof customer.email !== "string") return null;

    const email = customer.email.trim().toLowerCase();
    if (
      email.length > 320 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      return null;
    }
    return email;
  } catch {
    return null;
  }
}

async function deriveLicenseKey(secret, transactionId) {
  // Deterministic per transaction: Paddle retries cannot generate multiple customer keys.
  // Keep LICENSE_ISSUANCE_SECRET private and stable; it is required to recover the key for delivery.
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const message = new TextEncoder().encode("work-hours-lifetime-license-v1:" + transactionId);
  const digest = await crypto.subtle.sign("HMAC", key, message);
  return hex(digest).toUpperCase();
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return hex(digest);
}
async function deriveRecoveryCode(secret, transactionId) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
  const message = new TextEncoder().encode("work-hours-recovery-code-v1:" + transactionId);
  return hex(await crypto.subtle.sign("HMAC", key, message)).slice(0, 36).toUpperCase();
}

async function publishPaddleEvent(env, payload) {
  if (!env.LICENSE_EVENTS) return;
  const names = ["admin-license-control-events"];
  if (payload.licenseHash) names.push("license-device:" + payload.licenseHash);
  for (const name of names) {
    try {
      const id = env.LICENSE_EVENTS.idFromName(name);
      await env.LICENSE_EVENTS.get(id).fetch("https://license-events.internal/publish", {
        method:"POST", headers:{"content-type":"application/json"},
        body:JSON.stringify({type:"license-control-update", ...payload, emittedAt:Date.now()})
      });
    } catch (_) {}
  }
}

export async function onRequest({ request, env }) {
  if (request.method !== "POST") {
    return json({ error: "Method not allowed." }, 405);
  }

  if (!env.DB || !env.PADDLE_WEBHOOK_SECRET || !env.PADDLE_PRICE_ID || !env.LICENSE_ISSUANCE_SECRET) {
    return json({ error: "Paddle webhook or automatic license issuance is not fully configured." }, 503);
  }
  if (env.LICENSE_ISSUANCE_SECRET.length < 32) {
    return json({ error: "License issuance secret must be at least 32 characters." }, 503);
  }

  // Read the exact raw bytes with a hard streaming limit before signature verification.
  let rawBody;
  try { rawBody = await readTextLimited(request, 1024 * 1024); }
  catch (error) { return json({ error: error?.status === 413 ? "Payload too large." : "Invalid request body." }, error?.status || 400); }
  const signature = request.headers.get("Paddle-Signature");

  let verified = false;
  try {
    verified = await verifyPaddleSignature(rawBody, signature, env.PADDLE_WEBHOOK_SECRET);
  } catch {
    return json({ error: "Unable to verify webhook signature." }, 401);
  }
  if (!verified) return json({ error: "Invalid webhook signature." }, 401);

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json({ error: "Invalid JSON payload." }, 400);
  }

  // Record Paddle adjustments separately from immutable original transaction totals.
  if (["adjustment.created", "adjustment.updated"].includes(event?.event_type)) {
    const adjustment = event.data || {};
    if (!event.event_id || !adjustment.id || !adjustment.transaction_id || !adjustment.action || !adjustment.status) {
      return json({error:"Invalid Paddle adjustment event."}, 400);
    }
    const amount = adjustment.totals?.total ?? "0";
    const currency = adjustment.currency_code || adjustment.totals?.currency_code || "";
    const now = Date.now();
    try {
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS license_payment_adjustments (
        adjustment_id TEXT PRIMARY KEY, transaction_id TEXT NOT NULL, adjustment_type TEXT NOT NULL,
        status TEXT NOT NULL, amount TEXT, currency_code TEXT, occurred_at TEXT,
        paddle_event_id TEXT, recorded_at INTEGER NOT NULL
      )`).run();
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS license_control_events (
        event_id TEXT PRIMARY KEY, license_hash TEXT, device_hash TEXT, event_type TEXT NOT NULL,
        actor_type TEXT NOT NULL CHECK (actor_type IN ('admin','client','paddle','system')),
        actor_id TEXT, outcome TEXT NOT NULL DEFAULT 'success' CHECK (outcome IN ('success','failure','pending')),
        previous_state_json TEXT, new_state_json TEXT, details_json TEXT, correlation_id TEXT, created_at INTEGER NOT NULL,
        FOREIGN KEY (license_hash) REFERENCES licenses(license_hash) ON DELETE RESTRICT
      )`).run();
      const order = await env.DB.prepare("SELECT license_hash FROM paddle_orders WHERE transaction_id = ? LIMIT 1")
        .bind(adjustment.transaction_id).first();
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO license_payment_adjustments (adjustment_id, transaction_id, adjustment_type, status, amount, currency_code, occurred_at, paddle_event_id, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(adjustment_id) DO UPDATE SET adjustment_type = excluded.adjustment_type, status = excluded.status, amount = excluded.amount, currency_code = excluded.currency_code, occurred_at = excluded.occurred_at, paddle_event_id = excluded.paddle_event_id, recorded_at = excluded.recorded_at"
        ).bind(adjustment.id, adjustment.transaction_id, adjustment.action, adjustment.status, String(amount), currency, event.occurred_at || adjustment.updated_at || null, event.event_id, now),
        env.DB.prepare("INSERT OR IGNORE INTO paddle_events (event_id, event_type, transaction_id, received_at) VALUES (?, ?, ?, ?)")
          .bind(event.event_id, event.event_type, adjustment.transaction_id, now),
        ...(order?.license_hash ? [env.DB.prepare(
          "INSERT OR IGNORE INTO license_control_events (event_id, license_hash, event_type, actor_type, actor_id, outcome, new_state_json, details_json, correlation_id, created_at) VALUES (?, ?, ?, 'paddle', ?, 'success', ?, ?, ?, ?)"
        ).bind(event.event_id, order.license_hash, "paddle_" + event.event_type.replace(".", "_"), adjustment.id,
          JSON.stringify({action:adjustment.action, status:adjustment.status}),
          JSON.stringify({transactionId:adjustment.transaction_id, amount:String(amount), currency, reason:adjustment.reason || ""}),
          event.event_id, now)] : [])
      ]);
      if (env.LICENSE_EVENTS) {
        const names = ["admin-license-control-events"];
        if (order?.license_hash) names.push("license-device:" + order.license_hash);
        for (const name of names) {
          try {
            const id = env.LICENSE_EVENTS.idFromName(name);
            await env.LICENSE_EVENTS.get(id).fetch("https://license-events.internal/publish", {
              method:"POST", headers:{"content-type":"application/json"},
              body:JSON.stringify({type:"license-control-update", event:"paddle_adjustment_updated",
                licenseHash:order?.license_hash || null, transactionId:adjustment.transaction_id,
                adjustmentId:adjustment.id, action:adjustment.action, status:adjustment.status, emittedAt:now})
            });
          } catch (_) {}
        }
      }
    } catch {
      return json({error:"Unable to record Paddle adjustment."}, 500);
    }
    return json({received:true, recorded:true, adjustmentId:adjustment.id, status:adjustment.status});
  }

  // This integration only provisions one-time Work Hours purchases.
  if (event?.event_type !== "transaction.completed") {
    return json({ received: true, ignored: true });
  }

  const transaction = event.data;
  if (!event.event_id || !transaction?.id || transaction.status !== "completed") {
    return json({ error: "Invalid completed transaction event." }, 400);
  }

  const matchingItems = (Array.isArray(transaction.items) ? transaction.items : []).filter(item => {
    const priceId = item?.price?.id || item?.price_id;
    return priceId === env.PADDLE_PRICE_ID;
  });

  // A different product or an unexpected quantity must never create a license.
  if (matchingItems.length !== 1 || Number(matchingItems[0].quantity) !== 1) {
    return json({ received: true, ignored: true, reason: "Product or quantity did not match." });
  }

  const priceId = env.PADDLE_PRICE_ID;
  const totals = transaction.details?.totals || {};
  const currencyCode = transaction.currency_code || totals.currency_code;
  const totalAmount = totals.grand_total || totals.total;

  if (!currencyCode || typeof totalAmount !== "string") {
    return json({ error: "Transaction totals are incomplete." }, 400);
  }

  let licenseKey;
  let licenseHash;
  try {
    licenseKey = await deriveLicenseKey(env.LICENSE_ISSUANCE_SECRET, transaction.id);
    licenseHash = await sha256(licenseKey);
  } catch {
    return json({ error: "Unable to generate the license." }, 500);
  }

  // Paddle transaction webhooks include customer_id, not the customer's email.
  // Resolve the email through Paddle's authenticated Customers API.
  const customerEmail = await fetchPaddleCustomerEmail(env, transaction.customer_id);
  const recoveryCode = await deriveRecoveryCode(env.LICENSE_ISSUANCE_SECRET, transaction.id);
  const recoveryHash = await sha256(recoveryCode);

  const now = Date.now();
  try {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS license_control_events (
      event_id TEXT PRIMARY KEY, license_hash TEXT, device_hash TEXT, event_type TEXT NOT NULL,
      actor_type TEXT NOT NULL CHECK (actor_type IN ('admin','client','paddle','system')),
      actor_id TEXT, outcome TEXT NOT NULL DEFAULT 'success' CHECK (outcome IN ('success','failure','pending')),
      previous_state_json TEXT, new_state_json TEXT, details_json TEXT, correlation_id TEXT, created_at INTEGER NOT NULL,
      FOREIGN KEY (license_hash) REFERENCES licenses(license_hash) ON DELETE RESTRICT
    )`).run();
    // The same transaction always derives the same key, making retries and concurrent
    // deliveries idempotent. Only the SHA-256 hash is stored in the licenses table.
    await env.DB.batch([
      env.DB.prepare(
        "INSERT OR IGNORE INTO licenses (license_hash, status, max_devices, created_at, note) VALUES (?, 'active', 1, ?, ?)"
      ).bind(
        licenseHash,
        now,
        "Paddle transaction " + transaction.id + "|claim_hash:" +
          (typeof transaction.custom_data?.work_hours_claim_token === "string"
            ? await sha256(transaction.custom_data.work_hours_claim_token)
            : "")
      ),
      env.DB.prepare(
        "INSERT INTO paddle_orders (transaction_id, paddle_customer_id, customer_email, price_id, currency_code, total_amount, payment_status, purchased_at, license_status, email_status, license_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, 'completed', ?, 'issued', 'pending', ?, ?) ON CONFLICT(transaction_id) DO UPDATE SET customer_email = COALESCE(excluded.customer_email, paddle_orders.customer_email), license_hash = COALESCE(paddle_orders.license_hash, excluded.license_hash), license_status = CASE WHEN paddle_orders.license_hash IS NULL THEN 'issued' ELSE paddle_orders.license_status END"
      ).bind(
        transaction.id,
        transaction.customer_id || null,
        customerEmail,
        priceId,
        currencyCode,
        totalAmount,
        event.occurred_at || null,
        licenseHash,
        now
      ),
      env.DB.prepare(
        "INSERT INTO license_recovery_codes (license_hash, recovery_hash, created_at) VALUES (?, ?, ?) ON CONFLICT(license_hash) DO NOTHING"
      ).bind(licenseHash, recoveryHash, now),
      env.DB.prepare(
        "INSERT OR IGNORE INTO paddle_events (event_id, event_type, transaction_id, received_at) VALUES (?, ?, ?, ?)"
      ).bind(event.event_id, event.event_type, transaction.id, now)
    ]);
    await env.DB.prepare(
      "INSERT OR IGNORE INTO license_control_events (event_id, license_hash, event_type, actor_type, actor_id, outcome, new_state_json, details_json, correlation_id, created_at) VALUES (?, ?, 'paddle_purchase_completed', 'paddle', ?, 'success', ?, ?, ?, ?)"
    ).bind(event.event_id, licenseHash, transaction.id,
      JSON.stringify({paymentStatus:"completed", licenseStatus:"active"}),
      JSON.stringify({amount:totalAmount, currency:currencyCode, customerEmailCaptured:!!customerEmail}),
      event.event_id, now).run();
  } catch {
    // Return a failure so Paddle can retry rather than silently losing a paid order.
    return json({ error: "Unable to record completed transaction and issue its license." }, 500);
  }
  await publishPaddleEvent(env, {event:"paddle_order_completed", licenseHash, transactionId:transaction.id});

  // Deliver the license to the buyer's verified Paddle customer email.
  // Resend's transaction-scoped idempotency key protects webhook retries.
  let emailDelivery = { sent: false, pending: true };
  if (customerEmail) {
    try {
      const existingOrder = await env.DB.prepare(
        "SELECT email_status FROM paddle_orders WHERE transaction_id = ?"
      ).bind(transaction.id).first();

      if (existingOrder?.email_status === "sent") {
        emailDelivery = { sent: true, pending: false };
      } else {
        emailDelivery = await sendCustomerLicenseEmail(
          env,
          transaction.id,
          customerEmail,
          recoveryCode
        );

        if (emailDelivery.sent) {
          await env.DB.prepare(
            "UPDATE paddle_orders SET email_status = 'sent' WHERE transaction_id = ?"
          ).bind(transaction.id).run();
        }
      }
    } catch {
      // Keep delivery pending so a later Paddle retry can attempt it again.
      emailDelivery = { sent: false, pending: true };
    }
  }

  if (emailDelivery.pending) {
    // A non-2xx response asks Paddle to retry so the buyer's transfer code is not silently lost.
    return json({
      received: true,
      recorded: true,
      licenseIssued: true,
      customerEmailCaptured: Boolean(customerEmail),
      emailSent: false,
      emailPending: true
    }, 503);
  }

  return json({
    received: true,
    recorded: true,
    licenseIssued: true,
    customerEmailCaptured: Boolean(customerEmail),
    emailSent: true,
    emailPending: false
  });
}
