import { reconcileVoids } from "./functions/api/play/billing.mjs";
import { onRequest as handleLicenseRequest } from "./functions/api/license/[[path]].js";
import { onRequest as handleAccountRequest } from "./functions/api/account/[[path]].js";
import { onRequest as handleBackupRequest } from "./functions/api/backup/[[path]].js";
import { onRequest as handleAdminRequest } from "./functions/api/admin/[[path]].js";
import { onRequest as handlePaddleWebhook } from "./functions/api/paddle/webhook.js";
import { onRequest as handlePaddleClaim } from "./functions/api/paddle/claim.js";
import { onRequest as handlePaddleConfig } from "./functions/api/paddle/config.js";
import { onReminderRequest, sendDueReminders } from "./functions/api/reminders.js";

export class LicenseEventsHub {
  constructor(state, env) { this.state = state; this.env = env; }
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/publish") && request.method === "POST") {
      const message = await request.text();
      for (const socket of this.state.getWebSockets()) {
        try { socket.send(message); } catch {}
      }
      return new Response("published");
    }
    if (request.headers.get("Upgrade") !== "websocket") return new Response("WebSocket upgrade required", {status:426});
    const pair = new WebSocketPair();
    this.state.acceptWebSocket(pair[1]);
    return new Response(null, {status:101, webSocket:pair[0]});
  }
  webSocketMessage() {}
  webSocketClose() {}
  webSocketError() {}
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) {
      const response = await env.ASSETS.fetch(request);
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "no-store");
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("X-Frame-Options", "DENY");
      headers.set("Referrer-Policy", "no-referrer");
      headers.set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' wss:; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'");
      return new Response(response.body, {status:response.status, statusText:response.statusText, headers});
    }
    if (url.pathname === "/api/account" || url.pathname.startsWith("/api/account/")) {
      return handleAccountRequest({ request, env, waitUntil: promise => ctx.waitUntil(promise) });
    }
    if (url.pathname === "/api/admin" || url.pathname.startsWith("/api/admin/")) {
      return handleAdminRequest({ request, env, waitUntil: promise => ctx.waitUntil(promise) });
    }
    if (url.pathname.startsWith("/api/reminders/")) {
      return onReminderRequest({ request, env, waitUntil: promise => ctx.waitUntil(promise) });
    }
    if (url.pathname === "/api/paddle/webhook") {
      return handlePaddleWebhook({ request, env, waitUntil: promise => ctx.waitUntil(promise) });
    }
    if (url.pathname === "/api/paddle/claim") {
      return handlePaddleClaim({ request, env, waitUntil: promise => ctx.waitUntil(promise) });
    }
    if (url.pathname === "/api/paddle/config") {
      return handlePaddleConfig({ request, env });
    }
    if (url.pathname === "/api/backup" || url.pathname.startsWith("/api/backup/")) {
      return handleBackupRequest({ request, env, waitUntil: promise => ctx.waitUntil(promise) });
    }
    if (url.pathname === "/api/license" || url.pathname.startsWith("/api/license/")) {
      return handleLicenseRequest({ request, env, waitUntil: promise => ctx.waitUntil(promise) });
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(sendDueReminders(env));
    if(Math.floor(controller.scheduledTime/60000)%60===0) ctx.waitUntil(reconcileVoids(env).catch(()=>console.error("Google Play void reconciliation failed")));
  }
};
