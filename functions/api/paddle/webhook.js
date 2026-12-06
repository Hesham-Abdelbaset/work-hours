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

export async function onRequest({ request, env }) {
  if (request.method !== "POST") {
    return json({ error: "Method not allowed." }, 405);
  }

  if (!env.DB || !env.PADDLE_WEBHOOK_SECRET || !env.PADDLE_PRICE_ID) {
    return json({ error: "Paddle webhook is not fully configured." }, 503);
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

  const now = Date.now();
  try {
    // Both writes are atomic. Unique event and transaction IDs make retries idempotent.
    await env.DB.batch([
      env.DB.prepare(
        "INSERT OR IGNORE INTO paddle_events (event_id, event_type, transaction_id, received_at) VALUES (?, ?, ?, ?)"
      ).bind(event.event_id, event.event_type, transaction.id, now),
      env.DB.prepare(
        "INSERT OR IGNORE INTO paddle_orders (transaction_id, paddle_customer_id, price_id, currency_code, total_amount, payment_status, purchased_at, created_at) VALUES (?, ?, ?, ?, ?, 'completed', ?, ?)"
      ).bind(
        transaction.id,
        transaction.customer_id || null,
        priceId,
        currencyCode,
        totalAmount,
        event.occurred_at || null,
        now
      )
    ]);
  } catch {
    // Return a failure so Paddle can retry rather than silently losing a paid order.
    return json({ error: "Unable to record completed transaction." }, 500);
  }

  return json({ received: true, recorded: true });
}
