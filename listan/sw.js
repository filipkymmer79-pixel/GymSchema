// Listan: sparar appen i telefonen så att den öppnas utan nät. Sidan hämtas färsk när det går, så nya versioner kommer av sig själva.
// Innehållet sparas låst, precis som det ligger här. Bara appens egna minnen städas, för de andra apparna delar samma adress.
const C = 'listan-8054cf3795', SKAL = ["./", "manifest-ios.webmanifest", "icon-180.png", "icon-192.png", "fonts/lexend.woff2"], LAST = 'data.enc?v=e4624af356';
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll([...SKAL, LAST].map(u => new Request(u, {cache: 'reload'})))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(n => Promise.all(n.filter(x => x.startsWith('listan-') && x !== C).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || !u.pathname.startsWith(new URL('./', location.href).pathname)) return;
  if (r.mode === 'navigate' || u.pathname.endsWith('/') || u.pathname.endsWith('/index.html')) {
    const nat = fetch(r, {cache: 'no-cache'}).then(s => { if (s.ok) { const k = s.clone(); caches.open(C).then(c => c.put('./', k)); } return s; });
    e.respondWith(Promise.race([nat, new Promise((_, nej) => setTimeout(nej, 2500))]).catch(() => caches.match('./').then(s => s || nat)));
    return;
  }
  e.respondWith(caches.match(r).then(s => s || fetch(r).then(n => { if (n.ok) { const k = n.clone(); caches.open(C).then(c => c.put(r, k)); } return n; })));
});
