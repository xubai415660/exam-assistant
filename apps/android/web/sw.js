const cacheName = "exam-receiver-shell-v2-5";
const root = new URL(self.registration.scope);
const assetPaths = ["./", "./app.js", "./app.css", "./app.webmanifest", "./icon-192.png", "./icon-512.png"];
const staticPaths = new Set(assetPaths.map(path => new URL(path, root).pathname));
const auth = new URL(self.location.href).search;

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await Promise.all(assetPaths.map(async path => {
      const asset = new URL(path, root);
      const request = new URL(asset);
      request.search = auth;
      const response = await fetch(request, { cache: "no-store" });
      if (!response.ok) throw new Error("无法保存离线应用文件");
      await cache.put(asset, response);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith("exam-receiver-shell-") && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== root.origin || !staticPaths.has(url.pathname)) return;
  url.search = "";
  if (event.request.mode === "navigate") {
    event.respondWith((async () => {
      const online = await fetch(event.request).catch(() => null);
      if (online?.ok) return online;
      return (await caches.match(url, { cacheName })) ?? online ?? Response.error();
    })());
  } else {
    event.respondWith(caches.match(url, { cacheName }).then(cached => cached ?? fetch(event.request)));
  }
});
