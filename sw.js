const CACHE = "work-hours-cache-v270";
const ASSETS = [
  "./styles.css", "./activity-overlay.css", "./activity-overlay.js", "./app.js", "./install.js", "./account-client.js", "./onboarding-policy.js", "./i18n.js", "./vendor/capacitor-core.js", "./vendor/capacitor-google-sign-in.js",
  "./fonts/urdu.css", "./fonts/NotoSansArabic-Regular.woff2", "./fonts/NotoSansArabic-Bold.woff2",
  "./locales/ar.json", "./locales/ur.json", "./locales/en.json",
  "./license-client.js", "./manifest.webmanifest", "./icon.svg", "./icons/wh-loader.svg", "./icons/work-hours-pictograms-v252.png",
];

// The creator photo is decorative; its absence must never block app installation.
const OPTIONAL_ASSETS = ["./my-photo.jpg"];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);

    // Cache only versioned interface assets. HTML navigation and account data
    // always require the network and are deliberately excluded from Cache Storage.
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
  event.waitUntil(self.registration.showNotification(data.title || "Work Hours - ????? ?????? ?????", {
    body: data.body || "?? ???? ?????? ????? ????.",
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

// Only interface resources are eligible for Cache Storage.
// HTML navigation, account data, API responses, and user records are never cached.
const STATIC_ASSETS = new Set([
  "styles.css", "activity-overlay.css", "activity-overlay.js", "app.js", "install.js", "account-client.js", "onboarding-policy.js", "i18n.js", "vendor/capacitor-core.js", "vendor/capacitor-google-sign-in.js",
  "fonts/urdu.css", "fonts/NotoSansArabic-Regular.woff2", "fonts/NotoSansArabic-Bold.woff2",
  "locales/ar.json", "locales/ur.json", "locales/en.json",
  "license-client.js", "manifest.webmanifest", "icon.svg", "icons/wh-loader.svg", "my-photo.jpg"
]);

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  const requestUrl = new URL(request.url);
  if (requestUrl.origin !== self.location.origin) return;

  // Navigation must reach the network. In particular, never serve a cached
  // calculator/settings page while offline; account access requires connectivity.
  if (request.mode === "navigate") return;

  const relativePath = requestUrl.pathname.startsWith(new URL(self.registration.scope).pathname)
    ? requestUrl.pathname.slice(new URL(self.registration.scope).pathname.length)
    : "";
  if (!STATIC_ASSETS.has(relativePath)) return;

  const cacheUrl = new URL(request.url);
  cacheUrl.search = "";
  cacheUrl.hash = "";
  const cacheRequest = new Request(cacheUrl.href, { method: "GET" });

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(request);
      if (response && response.ok) {
        try { await cache.put(cacheRequest, response.clone()); } catch (_) {}
      }
      return response;
    } catch (error) {
      const cached = await cache.match(cacheRequest);
      if (cached) return cached;
      throw error;
    }
  })());
});

