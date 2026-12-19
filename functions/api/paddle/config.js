function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

export async function onRequest({ request, env }) {
  if (request.method !== "GET") {
    return json({ error: "Method not allowed." }, 405);
  }

  const clientToken = String(env.PADDLE_CLIENT_TOKEN || "").trim();
  const priceId = String(env.PADDLE_PRICE_ID || "").trim();
  const environment = String(env.PADDLE_ENVIRONMENT || "").trim().toLowerCase();

  if (!clientToken || !/^pri_[a-z0-9]{26}$/.test(priceId) ||
      !["sandbox", "production"].includes(environment)) {
    return json({ error: "Paddle checkout is not configured for this environment." }, 503);
  }

  const expectedPrefix = environment === "sandbox" ? "test_" : "live_";
  if (!clientToken.startsWith(expectedPrefix)) {
    return json({ error: "Paddle client token does not match the configured environment." }, 503);
  }

  return json({ clientToken, priceId, environment });
}
