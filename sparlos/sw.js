// Spårlös: offline-skal. Listan (data.enc) hämtas från nätet först och visas från cachen utan nät. Bara den här appens egna cacher städas, eftersom de andra apparna ligger på samma webbplats.
const PREFIX = "sparlos-";
const CACHE = PREFIX + "v202612281";
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./icon.svg", "./ord.json", "./icon-180.png", "./icon-192.png", "./icon-512.png", "./icon-512-maskable.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const req = e.request; if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || !url.pathname.includes("/sparlos/")) return;
  // nätet först, så att nya versioner kommer fram; cachen när nätet saknas
  const key = url.pathname.endsWith("data.enc") ? new Request(url.origin + url.pathname) : req;
  e.respondWith(fetch(req).then(r => { if (r.ok){ const copy = r.clone(); caches.open(CACHE).then(c => c.put(key, copy)); } return r; })
    .catch(() => caches.open(CACHE).then(c => c.match(key).then(r => r || c.match("./index.html")))));
});
