const CACHE = "work-hours-cache-v86";
const ASSETS = [
  "./", "./welcome.html", "./index.html", "./settings.html", "./styles.css",
  "./app.js", "./install.js", "./license-client.js", "./manifest.webmanifest", "./icon.svg"
];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Cache each core file independently so one missing/temporary asset cannot
    // prevent the service worker from installing at all.
    await Promise.all(ASSETS.map(async asset => {
      const request = new Request(new URL(asset, self.registration.scope), { cache: "reload" });
      try {
        const response = await fetch(request);
        if (response && response.ok) await cache.put(request, response);
      } catch (_) {}
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith("work-hours-cache-") && key !== CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch {}
  event.waitUntil(self.registration.showNotification(data.title || "Work Hours — تذكير ساعات العمل", {
    body: data.body || "لا تنسَ مراجعة ساعات عملك.",
    icon: "./icon.svg",
    badge: "./icon.svg",
    tag: data.tag || "work-hours-reminder",
    data: { url: data.url || "/index.html" },
    renotify: false
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL(event.notification.data?.url || "/index.html", self.location.origin).href;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) {
        if ("navigate" in client) await client.navigate(target);
        client.postMessage({ type: "OPEN_WORK_HOURS_HOME" });
        return client.focus();
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(target);
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const requestUrl = new URL(request.url);
  if (requestUrl.origin !== self.location.origin || requestUrl.pathname.startsWith("/api/")) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cacheUrl = new URL(request.url);
    cacheUrl.search = "";
    cacheUrl.hash = "";
    const cacheRequest = new Request(cacheUrl.href, { method: "GET" });
    const cached = await cache.match(cacheRequest);

    if (request.mode === "navigate") {
      try {
        const response = await fetch(request);
        if (response && response.ok) await cache.put(cacheRequest, response.clone());
        return response;
      } catch (_) {
        if (cached) return cached;
        const indexPage = await cache.match(new URL("./index.html", self.registration.scope).href);
        if (indexPage) return indexPage;
        const welcomePage = await cache.match(new URL("./welcome.html", self.registration.scope).href);
        if (welcomePage) return welcomePage;
        return new Response("لا يوجد اتصال بالإنترنت ولم يتم تخزين التطبيق على هذا الجهاز بعد.", {
          status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      }
    }

    // Static app assets are served from cache immediately; successful network
    // responses refresh the cache for the next offline session.
    if (cached) {
      event.waitUntil(fetch(request).then(response => {
        if (response && response.ok) return cache.put(cacheRequest, response.clone());
      }).catch(() => {}));
      return cached;
    }

    try {
      const response = await fetch(request);
      if (response && response.ok) await cache.put(cacheRequest, response.clone());
      return response;
    } catch (_) {
      return new Response("لا يوجد اتصال بالإنترنت", {
        status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }
  })());
});
