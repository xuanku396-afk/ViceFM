const CACHE_PREFIX = "vicefm:" + new URL(self.registration.scope).pathname + ":";
const SHELL_CACHE = CACHE_PREFIX + "shell:" + "__VICEFM_VERSION__";
const ASSET_CACHE = CACHE_PREFIX + "assets:" + "__VICEFM_VERSION__";
const shell = __VICEFM_SHELL__;
const shellURLs = new Set(shell.map(path => new URL(path, self.registration.scope).href));
const index = new URL("./index.html", self.registration.scope).href;
const maxEntries = 64;
const maxBytes = 24 * 1024 * 1024;
let cacheWrites = Promise.resolve();

self.addEventListener("install", event => {
  event.waitUntil(caches.open(SHELL_CACHE).then(cache => cache.addAll(
    [...shellURLs].map(url => new Request(url, { cache: "reload" })),
  )).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith(CACHE_PREFIX) && key !== SHELL_CACHE && key !== ASSET_CACHE)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

function touch(cache, request, response) {
  cacheWrites = cacheWrites.catch(() => {}).then(async () => {
    await cache.delete(request);
    await cache.put(request, response);
    const keys = await cache.keys();
    const sizes = await Promise.all(keys.map(async key => {
      const entry = await cache.match(key);
      return Number(entry?.headers.get("Content-Length")) || 0;
    }));
    let bytes = sizes.reduce((n, size) => n + size, 0);
    for (let i = 0; i < keys.length && (keys.length - i > maxEntries || bytes > maxBytes); i++) {
      await cache.delete(keys[i]);
      bytes -= sizes[i];
    }
  });
  return cacheWrites.catch(() => {});
}

async function smallAsset(request, event) {
  const cache = await caches.open(ASSET_CACHE);
  const old = await cache.match(request);
  if (old) {
    event.waitUntil(touch(cache, request, old.clone()));
    return old;
  }
  const response = await fetch(request);
  const bytes = Number(response.headers.get("Content-Length"));
  if (response.status === 200 && Number.isFinite(bytes) && bytes > 0 && bytes <= 3 * 1024 * 1024 &&
      !response.headers.get("Cache-Control")?.includes("no-store")) {
    event.waitUntil(touch(cache, request, response.clone()));
  }
  return response;
}

self.addEventListener("fetch", event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || !url.href.startsWith(self.registration.scope) ||
      request.destination === "audio" || request.headers.has("Range") ||
      /\.(?:m4a|aac|ogg|opus|mp3|wav|flac|webm)$/i.test(url.pathname)) return;
  if (request.mode === "navigate") {
    // The activated worker serves the new shell on the next navigation.
    event.respondWith(caches.open(SHELL_CACHE).then(async cache => await cache.match(index) ?? fetch(request)));
  } else if (shellURLs.has(url.href)) {
    event.respondWith(caches.open(SHELL_CACHE).then(async cache => await cache.match(request) ?? fetch(request)));
  } else if (/\.(?:json|lrc|vtt|srt|png|webp|avif)$/i.test(url.pathname) &&
      /\/(?:artwork|resources\/radio)\//.test(url.pathname)) {
    event.respondWith(smallAsset(request, event));
  }
});
