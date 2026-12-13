function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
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

async function sendCustomerLicenseEmail(env, transactionId, customerEmail, licenseKey, recoveryCode) {
  if (!env.RESEND_API_KEY || !customerEmail) {
    return { sent: false, pending: true };
  }

  const recipient = String(customerEmail).trim().toLowerCase();
  if (
    recipient.length > 320 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)
  ) {
    return { sent: false, pending: true };
  }

  const safeTransactionId = escapeHtml(transactionId);
  const safeLicenseKey = escapeHtml(licenseKey);
  const safeRecoveryCode = escapeHtml(recoveryCode);
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "authorization": "Bearer " + env.RESEND_API_KEY,
      "content-type": "application/json",
      // Resend idempotency protects retries of the same paid transaction.
      "Idempotency-Key": "work-hours-license-" + transactionId
    },
    body: JSON.stringify({
      from: "Work Hours <licenses@itsheco.com>",
      to: [recipient],
      subject: "Your Work Hours License and Recovery Code",
      text: [
        "Thank you for purchasing Work Hours.",
        "",
        "Your lifetime license key:",
        licenseKey,
        "",
        "Transaction: " + transactionId,
        "",
        "Keep this key in a safe place.",
        "",
        "Your recovery code (use it to move the license to another device):",
        recoveryCode,
        "",
        "The recovery code is single-use and changes after it is used. Keep the newest code safe."
      ].join("\n"),
      html: [
        "<div style=\"font-family:Arial,sans-serif;line-height:1.7;color:#222;max-width:560px;margin:auto\">",
        "<h2>Thank you for purchasing Work Hours!</h2>",
        "<p>Your lifetime license key is:</p>",
        "<p style=\"font-family:monospace;font-size:16px;padding:14px;background:#f3f4f6;border-radius:8px;overflow-wrap:anywhere\">" + safeLicenseKey + "</p>",
        "<p>Keep this key in a safe place.</p>",
        "<h3>Your recovery code</h3>",
        "<p style=\\"font-family:monospace;font-size:16px;padding:14px;background:#eaf8f0;border-radius:8px;overflow-wrap:anywhere\\">" + safeRecoveryCode + "</p>",
        "<p>Use this one-time code to move your license to another device. It changes after use, so keep the newest code safe.</p>",
        "<p style=\"color:#666;font-size:13px\">Transaction: " + safeTransactionId + "</p>",
        "</div>"
      ].join("")
    })
  });

  if (!response.ok) {
    return { sent: false, pending: true };
  }
  return { sent: true, pending: false };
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

  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > 1024 * 1024) return json({ error: "Payload too large." }, 413);

  // Signature verification must use the exact raw body sent by Paddle.
  const rawBody = await request.text();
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
    // The same transaction always derives the same key, making retries and concurrent
    // deliveries idempotent. Only the SHA-256 hash is stored in the licenses table.
    await env.DB.batch([
      env.DB.prepare(
        "INSERT OR IGNORE INTO licenses (license_hash, status, max_devices, created_at, note) VALUES (?, 'active', 1, ?, ?)"
      ).bind(licenseHash, now, "Paddle transaction " + transaction.id),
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
  } catch {
    // Return a failure so Paddle can retry rather than silently losing a paid order.
    return json({ error: "Unable to record completed transaction and issue its license." }, 500);
  }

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
          licenseKey,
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

  return json({
    received: true,
    recorded: true,
    licenseIssued: true,
    customerEmailCaptured: Boolean(customerEmail),
    customerEmailPending: !customerEmail,
    emailSent: emailDelivery.sent,
    emailPending: emailDelivery.pending
  });
}
