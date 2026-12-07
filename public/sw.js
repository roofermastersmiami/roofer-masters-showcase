/*
 * Roofer Masters CRM service worker.
 *
 * Deliberately conservative: the CRM is a live business tool, and a
 * stale-data bug would be worse than no app at all. The worker only
 * ever caches the app shell and static build assets. It NEVER caches:
 *   - cross-origin requests (Supabase data/auth, the roof-detection
 *     service, Google, map tiles) — always straight to the network;
 *   - /api/ routes and server functions;
 *   - PDF documents (report files must never be served stale);
 *   - /version.json — the build stamp the app's update checker polls
 *     (src/lib/app-update.ts); it is never intercepted or cached, so
 *     the checker always sees the currently served build;
 *   - anything that is not a GET.
 * Page navigations are network-first: online, Fredy always gets the
 * current app; the cache is only an offline fallback.
 */
const VERSION = "rm-crm-v4";
const STATIC_CACHE = `static-${VERSION}`;
const PAGE_CACHE = `pages-${VERSION}`;
const APP_SHELL = [
  "/",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/maskable-512.png",
  "/apple-touch-icon.png",
  "/apple-touch-icon-v2.png",
  "/favicon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      // Cache each shell URL independently: cache.addAll is atomic, so
      // one missing file (e.g. a publish built before an asset landed)
      // would reject the whole install and the worker would never
      // activate. A missing asset simply stays uncached; the fetch
      // handler still serves it from the network when it exists.
      .then((cache) =>
        Promise.all(
          APP_SHELL.map((url) =>
            cache.add(url).catch(() => {
              // Intentionally silent: installability must never depend
              // on every shell asset being present at install time.
            }),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== STATIC_CACHE && key !== PAGE_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isStaticAsset(url) {
  return (
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/manifest.webmanifest" ||
    url.pathname === "/favicon.png" ||
    url.pathname === "/apple-touch-icon.png" ||
    url.pathname === "/apple-touch-icon-v2.png"
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  // Data, auth, APIs and documents: network only, never cached.
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (url.pathname.toLowerCase().endsWith(".pdf")) return;
  // The build stamp must always come straight from the network.
  if (url.pathname === "/version.json") return;

  if (isStaticAsset(url)) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((response) => {
            const copy = response.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put(request, copy));
            return response;
          }),
      ),
    );
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(PAGE_CACHE).then((cache) => cache.put(request, copy));
          return response;
        })
        .catch(() => caches.match(request).then((hit) => hit || caches.match("/"))),
    );
  }
});
