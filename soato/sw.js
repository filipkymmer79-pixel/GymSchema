// Soato: hela appen sparas i telefonen så att den öppnas utan nät. Nätet först, så att nya versioner kommer fram direkt –
// utan nät, eller om nätet dröjer mer än fyra sekunder, visas det som är sparat.
// Bara Soatos egna cacher städas, eftersom de andra apparna ligger på samma webbplats och har egna.
const PREFIX = "soato-";
const CACHE = PREFIX + "v202612050116";
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./manifest-ios.webmanifest", "./logo.png",
  "./icon-180.png", "./icon-192.png", "./icon-512.png", "./icon-512-maskable.png", "./fonts/figtree.woff2", "./fonts/caveat.woff2"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const req = e.request; if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || !url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(req, {ignoreSearch: true}) || (req.mode === "navigate" ? (await c.match("./index.html")) || (await c.match("./")) : undefined);
    const net = fetch(req, {cache: "no-cache"}).then(r => { if (r.ok && !r.redirected) c.put(req, r.clone()); return r; });
    if (!hit) return net;
    const slow = new Promise(res => setTimeout(() => res(hit), 4000));
    return Promise.race([net.catch(() => hit), slow]);
  })());
});
