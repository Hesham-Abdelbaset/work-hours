const CACHE = "work-hours-cache-v119";
const ASSETS = [
  "./welcome.html", "./index.html", "./settings.html", "./styles.css",
  "./app.js", "./install.js", "./account-client.js", "./license-client.js", "./manifest.webmanifest", "./icon.svg"
];

// The creator photo is decorative; its absence must never block offline app setup.
const OPTIONAL_ASSETS = ["./my-photo.jpg"];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);

    // Do not activate a partial offline cache. If any required local asset
    // cannot be downloaded, installation fails and the previous worker/cache
    // remains available.
    // Cache the essential app shell first. A missing optional image must not
    // prevent the service worker from installing and protecting offline access.
    await Promise.all(ASSETS.map(async asset => {
      const request = new Request(new URL(asset, self.registration.scope), { cache: "reload" });
      const response = await fetch(request);
      if (!response || !response.ok) {
        throw new Error(`Failed to cache required app asset: ${asset}`);
      }
      await cache.put(request, response);
    }));

    await Promise.all(OPTIONAL_ASSETS.map(async asset => {
      try {
        const request = new Request(new URL(asset, self.registration.scope), { cache: "reload" });
        const response = await fetch(request);
        if (response && response.ok) await cache.put(request, response);
      } catch (_) {
        // Continue: the application remains usable without decorative imagery.
      }
    }));

    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter(key => key.startsWith("work-hours-cache-") && key !== CACHE)
        .map(key => caches.delete(key))
    );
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

  const cacheUrl = new URL(request.url);
  cacheUrl.search = "";
  cacheUrl.hash = "";
  const cacheRequest = new Request(cacheUrl.href, { method: "GET" });

  if (request.mode === "navigate") {
    // Navigation is network-first: this prevents an old cached HTML page from
    // being served after an update, while preserving an offline fallback.
    event.respondWith((async () => {
      let cache = null;
      try { cache = await caches.open(CACHE); } catch (_) {}

      try {
        const response = await fetch(request);
        if (response && response.ok && cache) {
          try { await cache.put(cacheRequest, response.clone()); } catch (_) {}
        }
        return response;
      } catch (_) {
        if (cache) {
          try {
            const cached = await cache.match(cacheRequest);
            if (cached) return cached;
          } catch (_) {}
          try {
            const indexPage = await cache.match(new URL("./index.html", self.registration.scope).href);
            if (indexPage) return indexPage;
          } catch (_) {}
          try {
            const welcomePage = await cache.match(new URL("./welcome.html", self.registration.scope).href);
            if (welcomePage) return welcomePage;
          } catch (_) {}
        }
        return new Response("لا يوجد اتصال بالإنترنت ولم يتم تخزين التطبيق على هذا الجهاز بعد.", {
          status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      }
    })());
    return;
  }

  const refreshPromise = caches.open(CACHE).then(async cache => {
    const response = await fetch(request);
    if (response && response.ok) await cache.put(cacheRequest, response.clone());
    return response;
  });
  event.waitUntil(refreshPromise.then(() => undefined).catch(() => undefined));
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(cacheRequest);
    if (cached) return cached;

    try {
      return await refreshPromise;
    } catch (_) {
      return new Response("لا يوجد اتصال بالإنترنت", {
        status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }
  })());
});
