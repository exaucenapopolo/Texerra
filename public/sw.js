/* Texerra — application shell cache. Private API responses are never cached. */
const CACHE_PREFIX = "texerra-app-";
const CACHE_NAME = CACHE_PREFIX + "shell-v9";
const SHELL_URL = new URL("./", self.registration.scope).href;
const OFFLINE_URL = new URL("offline.html", self.registration.scope).href;
const PRECACHE_URLS = [
  SHELL_URL,
  new URL("manifest.webmanifest", self.registration.scope).href,
  new URL("favicon-192.png", self.registration.scope).href,
  new URL("apple-touch-icon.png", self.registration.scope).href,
  new URL("logo-full.png", self.registration.scope).href,
  OFFLINE_URL
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request, { cache: "no-cache" });
        if (response?.ok && response.headers.get("content-type")?.includes("text/html")) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(SHELL_URL, response.clone());
        }
        return response;
      } catch {
        return (await caches.match(SHELL_URL)) ||
          (await caches.match(OFFLINE_URL)) ||
          new Response("Connexion indisponible.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
      }
    })());
    return;
  }

  const isStaticAsset = /\.(?:css|js|png|jpg|jpeg|webp|svg|ico|woff2?)$/i.test(url.pathname);
  if (!isStaticAsset) return;

  const isHashedViteAsset = url.pathname.startsWith("/assets/") && /-[A-Za-z0-9_-]{8,}\./.test(url.pathname);
  if (isHashedViteAsset) {
    event.respondWith((async () => {
      const cached = await caches.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response?.ok && response.type === "basic") {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      }
      return response;
    })());
    return;
  }

  event.respondWith((async () => {
    try {
      const response = await fetch(request, { cache: "no-cache" });
      if (response?.ok && response.type === "basic") {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      }
      return response;
    } catch {
      return (await caches.match(request)) || new Response("", { status: 504, statusText: "Offline" });
    }
  })());
});
