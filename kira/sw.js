// Kira: sidan sparas så att den öppnas utan nät. Bara den här appens egna cacher städas,
// eftersom de andra apparna ligger på samma webbplats och har egna.
const PREFIX = "kira-";
const CACHE = PREFIX + "v202612070039";
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./fonts/unbounded.woff2", "./fonts/figtree.woff2", "./fonts/figtree-italic.woff2", "./icon-180.png", "./icon-192.png", "./icon-512.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const req = e.request; if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || !url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;
  if (url.pathname.indexOf("/levande/") >= 0) return;   // levande Kira sparar appen själv, en gång
  // nätet först, annars det som är sparat (så kommer ändringar fram, men appen öppnas även utan nät)
  e.respondWith(fetch(req).then(r => { if (r.ok){ const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); } return r; }).catch(() => caches.open(CACHE).then(c => c.match(req, {ignoreSearch: true}).then(r => r || c.match("./index.html")))));
});
// Notiser: mellanhanden på Cloudflare skickar web push hit. Ett tryck öppnar appen på rätt ställe.
self.addEventListener("push", e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch(x){ d = {body: e.data ? e.data.text() : ""}; }
  e.waitUntil(self.registration.showNotification(d.title || "Kira", {body: d.body || "", tag: d.tag || undefined, renotify: !!d.tag, data: {url: d.url || "./"}, icon: "icon-192.png", badge: "icon-192.png"}));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "./", self.registration.scope), m = /[#&]g=([a-z0-9.-]+)/.exec(url.hash);
  e.waitUntil(self.clients.matchAll({type: "window", includeUncontrolled: true}).then(list => {
    const c = list.find(x => x.url.indexOf(self.registration.scope) === 0);
    if (c){ c.postMessage({nav: m ? m[1] : "idag"}); return c.focus(); }
    return self.clients.openWindow(url.href);
  }));
});
