// Kom ihåg – service worker.
// 1) Sparar appen i mobilen, så att den öppnas utan nät. Sidan hämtas alltid färsk när det går, så nya versioner
//    kommer av sig själva.
// 2) Tar emot notiserna. Texten kommer låst från mellanhanden och låses upp här, med nyckeln som appen har lagt i
//    cachen ki-nyckel. Går den inte att låsa upp visas bara att det finns en påminnelse. Tiden för den senaste
//    notisen sparas där också (ki-sist), så att appen kan visa de andra att notiserna kommer fram.
const C = 'komihag-5';
const SKAL = ['./', 'index.html', 'manifest.webmanifest', 'manifest-ios.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-512-maskable.png', 'badge-96.png',
  'fonts/archivo.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => Promise.all(SKAL.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('komihag-') && n !== C).map(n => caches.delete(n)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || !u.pathname.startsWith(new URL('./', location.href).pathname)) return;
  const sida = r.mode === 'navigate' || u.pathname.endsWith('/') || u.pathname.endsWith('index.html');
  if (sida) e.respondWith(fetch(r).then(s => { if (s.ok) { const k = s.clone(); caches.open(C).then(c => c.put('./', k)); } return s; }).catch(() => caches.match('./').then(s => s || caches.match('index.html'))));
  else e.respondWith(caches.match(r).then(s => s || fetch(r).then(n => { if (n.ok) { const k = n.clone(); caches.open(C).then(c => c.put(r, k)); } return n; })));
});

const VILKA = {f: 'Filip', m: 'Mamma', p: 'Pappa'};
const VDK = ['sön', 'mån', 'tis', 'ons', 'tors', 'fre', 'lör'], MANK = ['jan', 'feb', 'mars', 'apr', 'maj', 'juni', 'juli', 'aug', 'sep', 'okt', 'nov', 'dec'];
const p2 = n => String(n).padStart(2, '0'), dagStr = d => d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
const unb64u = s => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); const bin = atob(s + '==='.slice((s.length + 3) % 4)), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
async function nyckel() {
  try { const c = await caches.open('ki-nyckel'), r = await c.match('nyckel'), t = r ? await r.text() : ''; if (!t) return null; return await crypto.subtle.importKey('raw', unb64u(t), 'AES-GCM', false, ['decrypt']); } catch (e) { return null; }
}
async function lasUpp(k, s) { const u = unb64u(s); return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name: 'AES-GCM', iv: u.subarray(0, 12)}, k, u.subarray(12)))); }
function narOrd(da) {                                    // "i dag", "i morgon" eller "tors 10 dec"
  if (!da) return '';
  const nu = new Date(), i0 = dagStr(nu), im = new Date(nu); im.setDate(im.getDate() + 1);
  if (da === i0) return 'i dag'; if (da === dagStr(im)) return 'i morgon';
  const a = da.split('-').map(Number), d = new Date(a[0], a[1] - 1, a[2]);
  return VDK[d.getDay()] + ' ' + d.getDate() + ' ' + MANK[d.getMonth()];
}
const stor = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
const kortRad = o => (o.kl ? (o.ca ? 'ca ' : '') + o.kl + ' ' : '') + (o.ti || '') + (o.pl ? ' · ' + o.pl : '');
const narRad = o => [o.da ? stor(narOrd(o.da)) : '', o.kl ? (o.ca ? 'ca ' : '') + o.kl : ''].filter(Boolean).join(' ');
// En påminnelse inför en tid
function tidNotis(o) {
  const s = o.s, tid = o.kl ? ' ' + (o.ca ? 'ca ' : '') + o.kl : '', vi = o.vi ? 'Viktigt: ' : '';
  let title = 'Kom ihåg: ' + (o.ti || ''), rader = [o.pl || ''];
  if (s === 'vk') { title = vi + stor(narOrd(o.da)) + tid + ': ' + o.ti; }
  else if (s === 'kv') { title = vi + 'I morgon' + tid + ': ' + o.ti; if (o.fb && o.fb.length) rader.push('Förbered: ' + o.fb.join(' · ')); }
  else if (s === 'mo') { title = vi + 'I dag' + tid + ': ' + o.ti; }
  else if (s === 'ak') { title = 'Dags att åka: ' + o.ti; rader = ['Åk senast ' + o.ak + (o.kl ? ' för att hinna till ' + o.kl : '') + (o.pl ? ' · ' + o.pl : '')]; }
  else if (s === 'st') { title = 'Förbered: ' + (o.x || ''); rader = ['Inför ' + o.ti + ' ' + narOrd(o.da) + tid]; }
  else if (s === 'm0') { title = vi + 'Nu: ' + o.ti; }
  else if (s === 'sn') { title = vi + 'Påminnelse: ' + o.ti; rader = [o.da ? stor(narOrd(o.da)) + tid : 'Du bad om en påminnelse', o.pl || '']; }
  else if (/^m\d+$/.test(s)) { const m = +s.slice(1); title = vi + 'Om ' + (m === 120 ? '2 timmar' : m === 60 ? '1 timme' : m + ' min') + (o.kl ? ' (' + o.kl + ')' : '') + ': ' + o.ti; if (o.ak) rader.push('Åk senast ' + o.ak); }
  return {title, body: rader.filter(Boolean).join('\n')};
}
// Något som någon har gjort
function handelseNotis(o) {
  const vem = VILKA[o.vem] || 'Någon', s = o.s, nar = narRad(o);
  if (s === 'ny') return {title: vem + ' la till en påminnelse', body: [o.ti, nar, o.pl].filter(Boolean).join(' · ')};
  if (s === 'nya') return {title: vem + ' la till ' + (o.n || 'flera') + ' påminnelser', body: (o.ti || '') + ' med flera'};
  if (s === 'an') return {title: vem + ' ändrade en påminnelse', body: [o.ti, nar, o.pl].filter(Boolean).join(' · ')};
  if (s === 'bo') return {title: vem + ' tog bort en påminnelse', body: o.ti || ''};
  if (s === 'kl') return {title: vem + ' bockade av ✓', body: o.ti || ''};
  if (s === 'ko') return {title: vem + ' kommenterade', body: (o.ti ? o.ti + ': ' : '') + (o.x || '')};
  if (s === 'kn') return {title: vem + ' påminner dig', body: [o.ti, nar].filter(Boolean).join(' · ')};
  if (s === 'ch') return {title: vem, body: o.x || 'Skrev i chatten'};
  if (s === 're') return {title: vem + ' ' + (o.e || '❤️'), body: o.x ? 'Reagerade på: ' + o.x : 'Reagerade på ditt meddelande'};
  return {title: 'Kom ihåg', body: o.ti || ''};
}
const RESERV = {tid: 'Du har en påminnelse.', ny: 'En ny påminnelse har lagts till.', andrad: 'En påminnelse har ändrats.', klar: 'Något har bockats av.', komm: 'Någon har skrivit till dig.', knuff: 'Någon påminner dig.', test: 'Notiserna fungerar i den här mobilen.'};
async function komponera(d) {
  if (d.typ === 'test') return {title: 'Kom ihåg', body: RESERV.test};
  const k = await nyckel(), P = [];
  if (k) for (const c of (Array.isArray(d.cs) ? d.cs : [])) { try { P.push(await lasUpp(k, c)); } catch (e) {} }
  if (!P.length) return {title: 'Kom ihåg', body: (d.n > 1 ? 'Du har ' + d.n + ' påminnelser. ' : (RESERV[d.typ] || RESERV.tid) + ' ') + 'Öppna appen för att se.'};
  if (d.typ !== 'tid') return handelseNotis(P[0]);
  if (P.length === 1) return tidNotis(P[0]);
  // Flera samma minut: en översikt
  const sorter = new Set(P.map(o => o.s)), fler = d.n > P.length ? '\n… och ' + (d.n - P.length) + ' till' : '';
  const rader = P.map(o => (sorter.size === 1 && (o.s === 'kv' || o.s === 'mo') ? '' : (o.da ? stor(narOrd(o.da)) + ' ' : '')) + kortRad(o)).join('\n') + fler;
  const antal = d.n + (P.every(o => o.kl) ? ' tider' : ' saker');
  if (sorter.size === 1 && sorter.has('kv')) return {title: 'I morgon: ' + antal, body: rader};
  if (sorter.size === 1 && sorter.has('mo')) return {title: 'I dag: ' + antal, body: rader};
  if (sorter.size === 1 && sorter.has('vk')) return {title: 'Veckan som kommer: ' + antal, body: rader};
  return {title: 'Kom ihåg: ' + d.n + ' påminnelser', body: P.map(o => tidNotis(o).title).join('\n') + fler};
}
self.addEventListener('push', e => {
  e.waitUntil((async () => {
    let d = {}; try { d = e.data ? e.data.json() : {}; } catch (x) {}
    let o = {title: 'Kom ihåg', body: 'Du har en påminnelse. Öppna appen för att se.'};
    try { if (d && d.ki === 1) o = await komponera(d); else if (d && d.title) o = {title: String(d.title), body: String(d.body || '')}; } catch (x) {}
    await self.registration.showNotification(o.title, {body: o.body, tag: d.tag || 'ki', renotify: true, icon: 'icon-192.png', badge: 'badge-96.png', lang: 'sv', data: {url: d.url || './'}});
    // När den senaste notisen kom fram. Appen berättar det för de andra (under Vem får notiser?).
    try { const c = await caches.open('ki-nyckel'); await c.put('ki-sist', new Response(String(Date.now()))); } catch (x) {}
    // Siffran på appikonen räknas upp tills appen öppnas och sätter den rätt (om den inte är avstängd i appen)
    if (d && d.ki === 1 && !d.test && self.navigator && 'setAppBadge' in self.navigator) {
      try { const c = await caches.open('ki-nyckel'), r = await c.match('ki-siffra'), t = r ? await r.text() : '0'; if (t !== 'av') { const n = (parseInt(t, 10) || 0) + 1; await c.put('ki-siffra', new Response(String(n))); await self.navigator.setAppBadge(n); } } catch (x) {}
    }
    const cl = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
    cl.forEach(c => c.postMessage({ki: 'notis'}));
  })());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || './', m = /#lapp-([a-z0-9-]+)/.exec(url);
  e.waitUntil((async () => {
    const cl = await self.clients.matchAll({type: 'window', includeUncontrolled: true}), bas = new URL('./', location.href).pathname;
    const c = cl.find(x => new URL(x.url).pathname.startsWith(bas));
    if (c) { if (m) c.postMessage({ki: 'oppna', id: m[1]}); return c.focus(); }
    return self.clients.openWindow(new URL(url, location.href).href);
  })());
});
