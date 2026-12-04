// Prime – service worker: sparar appen i telefonen så att den öppnas utan nät.
// Sidan hämtas alltid färsk när det går, så nya versioner kommer av sig själva.
const C = 'prime-2';
const SKAL = ['./', 'index.html', 'manifest.webmanifest', 'manifest-ios.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-512-maskable.png', 'fonts/archivo.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => Promise.all(SKAL.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('prime-') && n !== C).map(n => caches.delete(n)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || !u.pathname.startsWith(new URL('./', location.href).pathname)) return;
  const sida = r.mode === 'navigate' || u.pathname.endsWith('/') || u.pathname.endsWith('index.html');
  if (sida) e.respondWith(fetch(r).then(s => { if (s.ok) { const k = s.clone(); caches.open(C).then(c => c.put('./', k)); } return s; }).catch(() => caches.match('./').then(s => s || caches.match('index.html'))));
  else e.respondWith(caches.match(r).then(s => s || fetch(r).then(n => { if (n.ok) { const k = n.clone(); caches.open(C).then(c => c.put(r, k)); } return n; })));
});
