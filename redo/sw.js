// Redo: hela appen sparas i mobilen så att den öppnas utan nät – i en kris kan nätet vara borta.
// Bara Redos egna cacher städas, eftersom de andra apparna ligger på samma webbplats och har egna.
const PREFIX = "redo-";
const CACHE = PREFIX + "v202612041400";
const SHELL = ["./", "./index.html", "./manifest.webmanifest",
  "./fonts/barlow-400.woff2", "./fonts/barlow-500.woff2", "./fonts/barlow-600.woff2", "./fonts/barlow-700.woff2",
  "./fonts/barlow-condensed-600.woff2", "./fonts/barlow-condensed-700.woff2",
  "./icon-180.png", "./icon-192.png", "./icon-512.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const req = e.request; if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || !url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;
  // Nätet först, så kommer nya versioner fram direkt. Utan nät – eller om nätet är så segt att det dröjer
  // mer än fyra sekunder – visas det som är sparat.
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(req, {ignoreSearch: true}) || (req.mode === "navigate" ? await c.match("./index.html") : undefined);
    const net = fetch(req, {cache: "no-cache"}).then(r => { if (r.ok && !r.redirected) c.put(req, r.clone()); return r; });
    if (!hit) return net;
    const slow = new Promise(res => setTimeout(() => res(hit), 4000));
    return Promise.race([net.catch(() => hit), slow]);
  })());
});
