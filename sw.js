
const CACHE = "work-hours-cache-v41";

const ASSETS = [
  "./",
  "./welcome.html",
  "./index.html",
  "./settings.html",
  "./styles.css",
  "./app.js",
  "./install.js",
  "./license-client.js",
  "./manifest.webmanifest",
  "./icon.svg"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();

      await Promise.all(
        keys
          .filter(key =>
            key.startsWith("work-hours-cache-") &&
            key !== CACHE
          )
          .map(key => caches.delete(key))
      );

      await self.clients.claim();
    })()
  );
});


self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) {
        client.postMessage({ type: "OPEN_WORK_HOURS_HOME" });
        return client.focus();
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow("./index.html?from-intro=1");
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;

  if (request.method !== "GET") return;

  // لا نتدخل في طلبات المواقع الخارجية
  const requestUrl = new URL(request.url);

  if (requestUrl.origin !== self.location.origin) {
    return;
  }

  // License status responses contain device-specific signed entitlements.
  // Keep API traffic out of the generic static asset cache.
  if (requestUrl.pathname.startsWith("/api/")) {
    return;
  }

  event.respondWith(
    (async () => {
      try {
        // الأولوية للنسخة الجديدة من الإنترنت
        const response = await fetch(request);

        if (response && response.ok) {
          const cache = await caches.open(CACHE);
          await cache.put(request, response.clone());
        }

        return response;
      } catch (error) {
        // عند انقطاع الإنترنت نستخدم النسخة المحفوظة
        const cached = await caches.match(request);

        if (cached) return cached;

        if (request.mode === "navigate") {
          return (
            await caches.match("./welcome.html") ||
            await caches.match("./index.html")
          );
        }

        return new Response("لا يوجد اتصال بالإنترنت", {
          status: 503,
          headers: {
            "Content-Type": "text/plain; charset=utf-8"
          }
        });
      }
    })()
  );
});
