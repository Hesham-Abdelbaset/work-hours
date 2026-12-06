import { onRequest as handleLicenseRequest } from "./functions/api/license/[[path]].js";
import { onRequest as handlePaddleWebhook } from "./functions/api/paddle/webhook.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Paddle webhook endpoint is isolated from the license API.
    if (url.pathname === "/api/paddle/webhook") {
      return handlePaddleWebhook({ request, env, waitUntil: promise => ctx.waitUntil(promise) });
    }

    // Run the license API through the existing Pages Function handler.
    // This keeps the trial, activation, and signature logic in one place.
    if (url.pathname === "/api/license" || url.pathname.startsWith("/api/license/")) {
      return handleLicenseRequest({
        request,
        env,
        waitUntil: promise => ctx.waitUntil(promise)
      });
    }

    // All other requests are served from the existing static PWA files.
    return env.ASSETS.fetch(request);
  }
};
