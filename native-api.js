/* Same-origin web requests; packaged Android calls only its scoped native API bridge. */
(function (root) {
  "use strict";
  const isPackagedAndroid = env => env.Capacitor?.getPlatform?.() === "android" &&
    env.Capacitor?.isNativePlatform?.() === true && env.location?.origin === "https://localhost";
  function createFetch(env) {
    return async function apiFetch(path, options = {}) {
      if (!isPackagedAndroid(env)) return env.fetch(path, options);
      const plugin = env.Capacitor?.Plugins?.WorkHoursApi;
      if (!plugin?.request) throw new Error("Android API transport unavailable");
      const url = new URL(path, env.location.origin);
      if (url.origin !== env.location.origin || !url.pathname.startsWith("/api/") || url.hash ||
          url.username || url.password) throw new Error("Unsupported Android API route");
      const method = String(options.method || "GET").toUpperCase();
      const body = options.body === undefined ? null : options.body;
      if (body !== null && typeof body !== "string") throw new Error("Unsupported API request body");
      if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      // The native layer validates the exact path/method and owns the HttpOnly cookie.
      // No arbitrary headers, origin, credentials, URLs or cookies cross this interface.
      const response = await plugin.request({ path: url.pathname + url.search, method, body });
      if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (!Number.isInteger(response?.status) || response.status < 200 || response.status > 599 ||
          typeof response.body !== "string") throw new Error("Invalid Android API response");
      const emptyBody = [204, 205, 304].includes(response.status);
      return new Response(emptyBody ? null : response.body, {
        status: response.status, headers: {"content-type":"application/json"}
      });
    };
  }
  if (typeof module === "object" && module.exports) {
    module.exports = { isPackagedAndroid, createFetch };
  } else {
    root.WorkHoursApi = Object.freeze({ isPackagedAndroid: () => isPackagedAndroid(root), fetch: createFetch(root) });
  }
})(typeof window !== "undefined" ? window : null);
