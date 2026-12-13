import { onRequest as handleLicenseRequest } from "./functions/api/license/[[path]].js";
import { onRequest as handleAdminRequest } from "./functions/api/admin/[[path]].js";
import { onRequest as handlePaddleWebhook } from "./functions/api/paddle/webhook.js";
import { onReminderRequest, sendDueReminders } from "./functions/api/reminders.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/api/admin" || url.pathname.startsWith("/api/admin/")) {
      return handleAdminRequest({ request, env, waitUntil: promise => ctx.waitUntil(promise) });
    }
    if (url.pathname.startsWith("/api/reminders/")) {
      return onReminderRequest({ request, env, waitUntil: promise => ctx.waitUntil(promise) });
    }
    if (url.pathname === "/api/paddle/webhook") {
      return handlePaddleWebhook({ request, env, waitUntil: promise => ctx.waitUntil(promise) });
    }
    if (url.pathname === "/api/license" || url.pathname.startsWith("/api/license/")) {
      return handleLicenseRequest({ request, env, waitUntil: promise => ctx.waitUntil(promise) });
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(sendDueReminders(env));
  }
};
