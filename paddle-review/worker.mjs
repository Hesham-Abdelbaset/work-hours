// Independent, information-only landing. No account, API, payment or data bindings.
const allowed = new Set(["/", "/ar/", "/privacy/", "/terms/", "/refund/", "/contact/", "/delete-account/", "/style.css", "/icon.svg"]);
const headers = {
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "X-Frame-Options": "DENY"
};
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!["GET", "HEAD"].includes(request.method)) {
      return new Response(null, {status: 405, headers: {...headers, Allow:"GET, HEAD"}});
    }
    const path = url.pathname;
    if (!allowed.has(path)) {
      if (!path.endsWith("/") && allowed.has(path + "/")) {
        return new Response(null, {status: 308, headers: {...headers, Location: path + "/"}});
      }
      return new Response(request.method === "HEAD" ? null : "Not found", {status: 404, headers});
    }
    const assetUrl = new URL(path, url.origin);
    const result = await env.ASSETS.fetch(new Request(assetUrl, {method: request.method}));
    const secured = new Headers(result.headers);
    for(const [key, value] of Object.entries(headers)) secured.set(key,value);
    secured.delete("set-cookie");
    return new Response(request.method === "HEAD" ? null : result.body, {status:result.status, headers:secured});
  }
};
