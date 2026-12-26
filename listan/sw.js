// Listan: sparar appen i telefonen så att den öppnas utan nät. Sidan hämtas färsk när det går, så nya versioner kommer av sig själva.
// Innehållet sparas låst, precis som det ligger här. Bara appens egna minnen städas, för de andra apparna delar samma adress.
// Bilderna till vyn ligger i ett eget minne, så att de bara hämtas en gång och inte vid varje ny version.
const C = 'listan-d2fba5dee4', VY = 'listan-vy-9216114c', SKAL = ["./", "manifest-ios.webmanifest", "icon-180.png", "icon-192.png", "fonts/lexend.woff2"], LAST = 'data.enc?v=c55b0f5abd';
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll([...SKAL, LAST].map(u => new Request(u, {cache: 'reload'})))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(n => Promise.all(n.filter(x => x.startsWith('listan-') && x !== C && x !== VY && x !== 'listan-larm').map(x => caches.delete(x)))).then(() => self.clients.claim())); });
// Larmen kommer hit från mellanhanden, även när appen är stängd. Texten är låst och låses upp här i telefonen.
const b64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function lasUpp(c) {
  const r = await (await caches.open('listan-larm')).match('larmnyckel'), k = await r.text(), b = b64(c), T = new TextEncoder();
  const n = await crypto.subtle.deriveKey({name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: T.encode('listan/larm')}, await crypto.subtle.importKey('raw', b64(k), 'HKDF', false, ['deriveKey']), {name: 'AES-GCM', length: 128}, false, ['decrypt']);
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name: 'AES-GCM', iv: b.slice(0, 12)}, n, b.slice(12))));
}
self.addEventListener('push', e => e.waitUntil((async () => {
  let d = {}, t = 'Listan', b = 'Det är dags för en sak i listan.'; try { d = e.data.json(); if (d.c) [t, b] = await lasUpp(d.c); else if (d.title) { t = d.title; b = d.body || ''; } } catch (x) {}
  await self.registration.showNotification(t, {body: b, tag: d.tag || 'listan', icon: 'icon-192.png', lang: 'sv', data: {url: './'}});
})()));
self.addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil(self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(k => { const f = k.find(c => new URL(c.url).pathname.includes('/listan/')); return f ? f.focus() : self.clients.openWindow('./'); })); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || !u.pathname.startsWith(new URL('./', location.href).pathname)) return;
  if (r.mode === 'navigate' || u.pathname.endsWith('/') || u.pathname.endsWith('/index.html')) {
    const nat = fetch(r, {cache: 'no-cache'}).then(s => { if (s.ok) { const k = s.clone(); caches.open(C).then(c => c.put('./', k)); } return s; });
    e.respondWith(Promise.race([nat, new Promise((_, nej) => setTimeout(nej, 2500))]).catch(() => caches.match('./').then(s => s || nat)));
    return;
  }
  const M = u.pathname.includes('/listan/vy/') ? VY : C;
  e.respondWith(caches.match(r).then(s => s || fetch(r).then(n => { if (n.ok) { const k = n.clone(); caches.open(M).then(c => c.put(r, k)); } return n; })));
});
