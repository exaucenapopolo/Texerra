/* Texerra — service worker. Private API responses are never cached. */
const CACHE_PREFIX = "texerra-app-";
const CACHE_NAME = CACHE_PREFIX + "shell-v4";
const SHELL_URL = new URL("./", self.registration.scope).href;
const OFFLINE_URL = new URL("offline.html", self.registration.scope).href;
const PRECACHE_URLS = [
  SHELL_URL,
  new URL("manifest.webmanifest", self.registration.scope).href,
  new URL("logo-full.png", self.registration.scope).href,
  new URL("pwa/icons/app-192.png", self.registration.scope).href,
  new URL("pwa/icons/app-512.png", self.registration.scope).href,
  new URL("pwa/shortcuts/order-192.png", self.registration.scope).href,
  new URL("pwa/shortcuts/wallet-192.png", self.registration.scope).href,
  new URL("pwa/shortcuts/history-192.png", self.registration.scope).href,
  new URL("pwa/shortcuts/api-192.png", self.registration.scope).href,
  new URL("favicon-192.png", self.registration.scope).href,
  new URL("apple-touch-icon.png", self.registration.scope).href,
  OFFLINE_URL
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS))
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  /* Do not cache balances, orders, payments, authentication or any API data. */
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request, { cache: "no-cache" });
        if (response && response.ok && response.headers.get("content-type")?.includes("text/html")) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(SHELL_URL, response.clone());
        }
        return response;
      } catch {
        return (await caches.match(SHELL_URL)) ||
          (await caches.match(OFFLINE_URL)) ||
          new Response("Connexion indisponible.", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" }
          });
      }
    })());
    return;
  }

  /* Cache only same-origin static files. Hashed Vite assets are immutable. */
  const isStaticAsset =
    url.pathname.startsWith("/assets/") ||
    /\.(?:css|js|png|jpg|jpeg|webp|svg|ico|woff2?)$/i.test(url.pathname);

  if (!isStaticAsset) return;

  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;

    try {
      const response = await fetch(request);
      if (response && response.ok && response.type === "basic") {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      }
      return response;
    } catch {
      return new Response("", { status: 504, statusText: "Offline" });
    }
  })());
});