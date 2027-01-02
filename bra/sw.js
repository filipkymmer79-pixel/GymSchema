// Allt bra: sparar appen i telefonen så att den öppnas utan nät. Sidan hämtas färsk när det går, så nya versioner kommer av sig själva.
// Det privata innehållet och bilderna sparas låsta, precis som de ligger här.
const C = 'bra-skal-4f800d4eed', T = 'bra-last';
const SKAL = ['./', 'manifest.webmanifest', 'manifest-ios.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-512-maskable.png', 'fonts/caprasimo.woff2', 'fonts/figtree.woff2'];
const LAST = ["data.enc?v=e33938010d", "s.enc?v=63ec968801", "l.enc?v=fad62b7dfd", "f.enc?v=9e4b3b7bb7"];
const full = u => new URL(u, location.href).href;
self.addEventListener('install', e => { e.waitUntil((async () => {
  const c = await caches.open(C), t = await caches.open(T);
  await Promise.all(SKAL.map(u => c.add(new Request(u, {cache: 'reload'})).catch(() => {})));
  await Promise.all(LAST.slice(0, 2).map(async u => { if (!(await t.match(u))) await t.add(u).catch(() => {}); }));
  await self.skipWaiting();
})()); });
self.addEventListener('activate', e => { e.waitUntil((async () => {
  for (const n of await caches.keys()) if (n.startsWith('bra-') && n !== C && n !== T) await caches.delete(n);
  const t = await caches.open(T), kvar = LAST.map(full);
  for (const r of await t.keys()) if (!kvar.includes(r.url)) await t.delete(r);
  await self.clients.claim();
})()); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || !u.pathname.startsWith(new URL('./', location.href).pathname)) return;
  if (r.mode === 'navigate' || u.pathname.endsWith('/') || u.pathname.endsWith('/index.html')) {
    e.respondWith(fetch(r, {cache: 'no-cache'}).then(s => { if (s.ok) { const k = s.clone(); caches.open(C).then(c => c.put('./', k)); } return s; }).catch(() => caches.match('./')));
    return;
  }
  const lada = u.pathname.endsWith('.enc') ? T : C;
  e.respondWith(caches.match(r).then(s => s || fetch(r).then(n => { if (n.ok) { const k = n.clone(); caches.open(lada).then(c => c.put(r, k)); } return n; })));
});
