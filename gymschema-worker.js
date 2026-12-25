// GymSchema-mellanhanden (Cloudflare Worker)
// 1) Gardinen: skickar vidare appens anrop till api.switch-bot.com (SwitchBots moln släpper inte in webbappar).
//    Token och secret kommer från appen och sparas inte här.
// 2) Påminnelser: sparar appens notisschema i KV (bindningen GS) och skickar notiserna med web push.
//    Cron-schemat (varje minut) kollar vad som ska skickas.
// 3) Vilan är slut (version 2): när mobilen låses under vilan lämnar appen en notis med klockslag på sekunden.
//    Cron-körningen stannar kvar den minut den äger, hittar notisen och skickar den precis när vilan är slut.
//    Varje nyckel som används för det läses bara en gång – då kan KV aldrig svara med ett gammalt värde.
// 4) Önskelistan: vem som köper vad, sakerna Filip lägger till, chatten och notiserna (KV-nycklarna ol:mamma, ol:pappa, ol:annan, ol:filip och ol:push).
// 5) Jobbmotorn (version 3): påminner om Försäkringskassan och aktivitetsrapporten tills Filip bockar av dem i appen.
//    Egen prenumeration och egna nycklar (jm:cfg och jm:sent), så GymSchemas påminnelser påverkas inte.
// 6) Sök nu (version 4): knappen i Jobbmotorn startar Claudes schemalagda uppgift "Jobbmotorn: Sök nu" via dess API.
//    Uppgiftens token sparas bara här i KV (jm:fire), aldrig i appen eller på GitHub.
// 7) AI-luckorna i önskelistan: Claude letar fram nya idéer till adventsluckorna (KV-nycklarna ol:aiko och ol:aivis:*, hemligheten ANTHROPIC_API_KEY).
// 8) Flytta hit (version 5): har en annan Jobbmotorn-ikon påminnelserna (ofta en gammal som är borttagen) kan Filip flytta dem
//    till ikonen han använder nu. Den gamla får en notis om flytten om den finns kvar.
// 9) Mejlnotiserna (version 6): Claude kollar Filips Gmail varannan timme 08–22 och lägger svar på ansökningar och viktiga mejl i
//    jobb/notis.json, krypterat med en nyckel som appen räknar fram ur sin egen nyckel och lämnar här (jm:cfg.nk). Workern kan läsa
//    notiserna men inte resten av datan. Cron-körningen tittar var femte minut och skickar varje mejl som notis en gång (jm:notis:*).
// 10) Kom ihåg: familjens påminnelselappar, låsta med en nyckel som bara finns i mobilerna, och notiserna inför tiderna
//     (KV-nycklarna ki:filip, ki:mamma, ki:pappa, ki:push, ki:sant och ki:ai). Se del 10 längre ner.
// 11) Kira (version 7): loggen om Kira som Filip och mamma delar, och notiserna om mat, skötsel och hälsa
//     (KV-nycklarna kira:d:*, kira:push och kira:sant). Se del 11 längre ner.
// 12) Listan: larm på det som har klockslag i dagens lista, även när appen är stängd (KV-nycklarna li:cfg och li:sant).
//     Se del 12 längre ner.
const V = 7;
const SLOT = 10e3, REST_MAX = 12 * 60e3;
const sleep = ms => new Promise(r => setTimeout(r, Math.max(0, ms)));
const APP = "https://filipkymmer79-pixel.github.io";
const CONTACT = "https://filipkymmer79-pixel.github.io/GymSchema/";
const te = new TextEncoder();
const b64u = b => { let s = ""; const u = new Uint8Array(b); for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const unb64u = s => { s = String(s).replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a){ o.set(x, p); p += x.length; } return o; };
const sha = async s => b64u(await crypto.subtle.digest("SHA-256", te.encode(s)));
async function hkdf(salt, ikm, info, len){
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({name: "HKDF", hash: "SHA-256", salt, info}, k, len * 8));
}
async function vapid(env){
  let v = await env.GS.get("vapid", "json");
  if (!v){
    const kp = await crypto.subtle.generateKey({name: "ECDSA", namedCurve: "P-256"}, true, ["sign", "verify"]);
    v = {jwk: await crypto.subtle.exportKey("jwk", kp.privateKey), pub: b64u(await crypto.subtle.exportKey("raw", kp.publicKey))};
    await env.GS.put("vapid", JSON.stringify(v));
  }
  return v;
}
// Web push (RFC 8291 aes128gcm + RFC 8292 VAPID)
async function push(env, sub, msg, ttl){
  const v = await vapid(env);
  const jh = b64u(te.encode('{"typ":"JWT","alg":"ES256"}'));
  const jb = b64u(te.encode(JSON.stringify({aud: new URL(sub.endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: CONTACT})));
  const sk = await crypto.subtle.importKey("jwk", v.jwk, {name: "ECDSA", namedCurve: "P-256"}, false, ["sign"]);
  const sig = await crypto.subtle.sign({name: "ECDSA", hash: "SHA-256"}, sk, te.encode(jh + "." + jb));
  const ua = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  const eph = await crypto.subtle.generateKey({name: "ECDH", namedCurve: "P-256"}, true, ["deriveBits"]);
  const as = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
  const uk = await crypto.subtle.importKey("raw", ua, {name: "ECDH", namedCurve: "P-256"}, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({name: "ECDH", public: uk}, eph.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(te.encode("WebPush: info\0"), ua, as), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await crypto.subtle.importKey("raw", await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({name: "AES-GCM", iv: nonce}, cek, cat(te.encode(JSON.stringify(msg)), new Uint8Array([2]))));
  const r = await fetch(sub.endpoint, {method: "POST", body: cat(salt, new Uint8Array([0, 0, 16, 0, 65]), as, ct), headers: {
    "Authorization": "vapid t=" + jh + "." + jb + "." + b64u(sig) + ", k=" + v.pub,
    "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", "TTL": String(ttl || 3600), "Urgency": "high"}});
  return r.status;
}
// Schemat: det som är dags nu. Svarar false om prenumerationen är borta hos Apple.
async function sendDue(env, cfg, now){
  const due = cfg.events.filter(e => e.at <= now + 20e3 && now - e.at < 15 * 60e3);
  if (!due.length) return true;
  const sent = (await env.GS.get("sent", "json")) || {}, todo = due.filter(e => !sent[e.id]);
  if (!todo.length) return true;
  for (const e of todo){
    const st = await push(env, cfg.sub, {title: e.title, body: e.body, url: e.url, tag: e.id});
    if (st === 404 || st === 410){ await env.GS.delete("cfg"); return false; }
    sent[e.id] = now;
  }
  for (const k in sent) if (now - sent[k] > 3 * 864e5) delete sent[k];
  await env.GS.put("sent", JSON.stringify(sent));
  return true;
}
// Vilan är slut: väntar till en och en halv sekund före, frågar om notisen är avbokad och skickar den så att den landar i tid.
async function restJob(env, cfg, e){
  if (Date.now() - e.at > 20e3 || e.at - Date.now() > REST_MAX) return;   // för gammal för att vara till nytta, eller orimligt långt bort
  await sleep(e.at - 1500 - Date.now());
  let off = null; try { off = await env.GS.get("rx:" + e.id); } catch(x){}
  if (off) return;
  await sleep(e.at - 600 - Date.now());
  const st = await push(env, cfg.sub, {title: e.title, body: e.body, url: e.url, tag: e.id, kind: "vila"}, 120);
  if (st === 404 || st === 410) await env.GS.delete("cfg");
}
// Körningen äger sin minut (sex luckor om tio sekunder). Tre sekunder efter att en lucka stängts läses dess nyckel – en enda gång.
async function rests(env, cfg, S){
  if (!(cfg.rest > Date.now())) return;
  const n0 = Math.floor(S / SLOT), jobs = [];
  for (let k = 0; k < 6; k++){
    await sleep((n0 + k + 1) * SLOT + 3000 - Date.now());
    let e = null; try { e = await env.GS.get("rs:" + (n0 + k), "json"); } catch(x){}
    if (e && e.id && typeof e.at === "number") jobs.push(restJob(env, cfg, e).catch(() => {}));
  }
  await Promise.all(jobs);
}
async function tick(env, S){
  if (!env.GS) return;
  const now = Date.now(), last = Number(await env.GS.get("cron")) || 0;
  if (now - last > 50 * 60e3) await env.GS.put("cron", String(now));
  const cfg = await env.GS.get("cfg", "json");
  if (!cfg || !cfg.sub || !Array.isArray(cfg.events)) return;
  if (!(await sendDue(env, cfg, now))) return;
  await rests(env, cfg, S || now);
}
async function pushApi(request, env, path, json){
  if (!env.GS) return json({error: "kv"}, 503);
  if (path === "/push/key" && request.method === "GET"){
    const v = await vapid(env);
    return json({key: v.pub, cron: Number(await env.GS.get("cron")) || 0, on: !!(await env.GS.get("cfg")), v: V});
  }
  if (request.method !== "POST") return json({error: "method"}, 405);
  let b = {}; try { b = JSON.parse(await request.text()) || {}; } catch(e){}
  // nyckeln kommer i rubriken – eller i kroppen från /push/rest, som skickas medan appen göms (sendBeacon kan inte sätta rubriker)
  const key = request.headers.get("X-GS-Key") || (path === "/push/rest" && typeof b.key === "string" ? b.key : "");
  if (key.length < 20) return json({error: "key"}, 400);
  const kh = await sha(key), cfg = await env.GS.get("cfg", "json");
  const sub = b && b.sub && typeof b.sub.endpoint === "string" && /^https:\/\//.test(b.sub.endpoint) && b.sub.keys && b.sub.keys.p256dh && b.sub.keys.auth ? b.sub : null;
  if (cfg && cfg.kh !== kh && !(sub && cfg.sub && sub.endpoint === cfg.sub.endpoint)) return json({error: "taken"}, 409);
  if (path === "/push/save"){
    if (!sub) return json({error: "sub"}, 400);
    const events = (Array.isArray(b.events) ? b.events : []).filter(e => e && typeof e.at === "number" && e.title).slice(0, 300)
      .map(e => ({id: String(e.id || e.at).slice(0, 60), at: e.at, title: String(e.title).slice(0, 90), body: String(e.body || "").slice(0, 300), url: String(e.url || "./").slice(0, 80)}));
    // rest: till när appen kan lämna notiser om att vilan är slut – bara då stannar cron-körningen kvar och letar
    const rest = Math.max(0, Math.min(Number(b.rest) || 0, Date.now() + 6 * 3600e3));
    await env.GS.put("cfg", JSON.stringify({kh, sub: {endpoint: sub.endpoint, keys: {p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth)}}, events, rest}));
    return json({ok: true, n: events.length, cron: Number(await env.GS.get("cron")) || 0, v: V, rest});
  }
  if (path === "/push/test"){
    if (!cfg) return json({error: "off"}, 404);
    const st = await push(env, cfg.sub, {title: "Påminnelserna funkar ✓", body: "Så här ser det ut när GymSchema påminner dig.", url: "./#vanor", tag: "test"});
    if (st === 404 || st === 410) await env.GS.delete("cfg");
    return json({ok: st >= 200 && st < 300, status: st});
  }
  if (path === "/push/off"){ if (cfg) await env.GS.delete("cfg"); return json({ok: true}); }
  if (path === "/push/rest"){
    if (!cfg) return json({error: "off"}, 404);
    const clean = x => String(x || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
    const prev = clean(b.prev), id = clean(b.id), at = Number(b.at) || 0;
    if (prev.length >= 6) await env.GS.put("rx:" + prev, "1", {expirationTtl: 900});     // avboka den förra
    if (!at) return json({ok: true, v: V});
    const now = Date.now();
    if (id.length < 6 || at < now + 5e3 || at > now + REST_MAX) return json({error: "at"}, 400);
    // luckan: en och en halv sekund fram, så att skrivningen hinner bli klar innan cron-körningen läser nyckeln
    await env.GS.put("rs:" + Math.floor((now + 1500) / SLOT), JSON.stringify({id, at, title: String(b.title || "Vilan är slut").slice(0, 90), body: String(b.body || "").slice(0, 300), url: String(b.url || "./#pass").slice(0, 80)}), {expirationTtl: 120});
    return json({ok: true, v: V, rest: cfg.rest || 0});
  }
  return json({error: "path"}, 404);
}
// 4) Önskelistan (GymSchema/onskelista/): vem som köper vad, sakerna Filip lägger till själv, chatten och notiserna.
//    Alla som har länken får läsa, markera köp och skriva i chatten. Att ändra själva listan kräver Filips nyckel –
//    här står bara nyckelns SHA-256. Kommer nyckeln med i ett anrop svarar workern utan köpen och utan den del av
//    chatten som inte är skriven till Filip. Hans egen mobil får alltså aldrig veta vad som är köpt.
//    Var och en skriver bara i sin egen KV-nyckel (ol:mamma, ol:pappa, ol:annan och ol:filip). KV kan svara med ett
//    halvminutsgammalt värde, och med en gemensam nyckel hade mamma och pappa kunnat skriva över varandra.
//    Varje nyckel har en tidsstämpel (r) som byts vid varje skrivning. Appen skickar med de stämplar den redan har
//    och får bara tillbaka det som har ändrats.
//    Varje mobil har en hemlig kod (d). Utåt syns bara kodens avtryck (p).
const OL_AGARE = "emaASCYKnJPGyni8n0VtBXXTizQfEV7IKdoSN8JAz7Q";
const OL_V = 3;                                                   // 2: notiser om ångrade köp, Filips ändringar och adventsluckorna, val av notiser och testnotis. 3: AI-luckorna
const OL_SLOTS = ["mamma", "pappa", "annan", "filip"];
const OL_TAK = {mamma: 200, pappa: 200, annan: 150, filip: 120, push: 40, lucka: 8,   // skrivningar per dygn och nyckel (KV-kvoten är 1 000 om dagen)
  aiko: 40, "aivis:mamma": 60, "aivis:pappa": 60, "aivis:annan": 40};
const OL_MAX_KOP = 60, OL_MAX_EGNA = 40, OL_MAX_CHATT = 60, OL_MAX_PUSH = 12, OL_DYGN = 864e5;
const OL_BILDER = ["paket", "matta", "shorts", "airpods", "tofflor", "satoro", "panna", "stekspade", "hantel", "italki", "vinyl", "tungskrapa", "icebug", "hoodie", "dorr", "hopprep", "shaker", "tang", "glas", "borste", "bio", "ljuslist", "halsduk", "balans", "foamroller", "hantelset", "massagebollar", "gymgolv", "boxer",
  "gluteband", "maghjul", "rivjarn", "skarbrada", "kamera", "fickor", "uttag", "mugg", "vakuum", "vakuumlador", "blackroll", "tights", "viktvast", "grepp", "parfym", "whey", "magnesium", "handkram", "matt"];   // samma som BILDNAMN i appen
const OL_PUSHVARD = /^https:\/\/[a-z0-9.-]+\.(push\.apple\.com|googleapis\.com|notify\.windows\.com|mozilla\.com|mozaws\.net)\//;
const olText = (x, n) => String(x == null ? "" : x).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, n);
const olId = x => typeof x === "string" && /^[a-z0-9-]{1,32}$/.test(x) ? x : "";
const olNamn = (v, n) => v === "mamma" ? "Mamma" : v === "pappa" ? "Pappa" : v === "filip" ? "Filip" : (n || "Någon");
async function olLas(env, k){
  let v = null;
  try { v = await env.GS.get("ol:" + k, {type: "json", cacheTtl: 30}); }      // 30 s är det kortaste KV går med på
  catch(e){ v = await env.GS.get("ol:" + k, "json"); }
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
// Sparar en nyckel. Svarar "tak" när dygnets skrivningar är slut och "snabbt" när KV säger nej (högst en skrivning i sekunden per nyckel).
async function olSpara(env, k, v){
  const dag = new Date().toISOString().slice(0, 10), antal = v.n && v.n.dag === dag ? (v.n.antal || 0) + 1 : 1;
  if (antal > OL_TAK[k]) return "tak";
  const fore = v.r || 0;
  v.n = {dag, antal}; v.r = Math.max(Date.now(), fore + 1);
  try { await env.GS.put("ol:" + k, JSON.stringify(v)); } catch(e){ v.r = fore; return "snabbt"; }
  return "";
}
// Det som skickas ut av en nyckel. Med Filips nyckel: inga köp, och bara den chatt som är skriven till honom.
function olVy(k, s, agare){
  const m = (Array.isArray(s.m) ? s.m : []).filter(x => !agare || x.f || k === "filip");
  if (k === "filip") return {r: s.r || 0, lista: {egna: Array.isArray(s.egna) ? s.egna : [], lappar: s.lappar || {}, dolda: s.dolda || {}}, m};
  return agare ? {r: s.r || 0, m} : {r: s.r || 0, kopt: s.kopt || {}, borta: s.borta || {}, m};
}
// Notiser till dem som har slagit på dem. till väljer mottagare, typ är vad det gäller (kop, angra, chatt, filip, lucka, fraga, test),
// och den som har stängt av en typ i inställningarna slipper den. Prenumerationer som push-tjänsten har glömt städas bort.
const OL_TYPER = ["kop", "angra", "chatt", "filip", "lucka"];
const OL_LUCKOR = [["2026-11-29", "Första advent"], ["2026-12-06", "Andra advent"], ["2026-12-13", "Tredje advent"], ["2026-12-20", "Fjärde advent"]];
async function olNotis(env, till, msg, typ){
  const P = await olLas(env, "push"), subs = Array.isArray(P.subs) ? P.subs : [];
  const mot = subs.filter(x => till(x) && !(typ && Array.isArray(x.nej) && x.nej.indexOf(typ) >= 0));
  if (!mot.length) return;
  const st = await Promise.all(mot.map(x => push(env, {endpoint: x.e, keys: {p256dh: x.k, auth: x.a}}, msg, 12 * 3600).catch(() => 0)));
  const dod = mot.filter((x, i) => st[i] === 404 || st[i] === 410);
  if (dod.length){ P.subs = subs.filter(x => dod.indexOf(x) < 0); await olSpara(env, "push", P); }
}
async function olLucka(env, nu){
  if (!env.GS) return;
  const lok = new Date(nu + 3600e3), dag = lok.toISOString().slice(0, 10), tim = lok.getUTCHours();   // svensk vintertid
  const i = OL_LUCKOR.findIndex(x => x[0] === dag);
  if (i < 0 || tim < 9 || tim >= 21) return;
  const L = await olLas(env, "lucka");
  if ((L.sist || 0) > i) return;                                        // redan skickad
  L.sist = i + 1;
  if (await olSpara(env, "lucka", L)) return;
  await olNotis(env, x => !x.ag, {title: OL_LUCKOR[i][1] + ": lucka " + (i + 1) + " är öppen", body: "Bakom den ligger ett par små idéer för ett par hundralappar, om du vill.", url: "./#lucka-" + (i + 1), tag: "ol-lucka-" + (i + 1)}, "lucka");
}
// 7) AI-luckorna (OL_V 3). Varje gång någon öppnar en lucka får den två idéer som ingen har sett förut.
//    Claude letar fram dem i förväg med webbsökning, bara i svenska webbutiker, och lägger dem i en kö per lucka (ol:aiko).
//    Cron-körningen fyller på varannan minut: sex idéer åt gången i den lucka där färre än fyra väntar, högst åtta
//    omgångar om dygnet. Den som öppnar en lucka tar de två första som ingen har sett och skriver dem i sin egen historik
//    (ol:aivis:mamma, ol:aivis:pappa och ol:aivis:annan – var och en sin nyckel, precis som köpen). En idé som har visats
//    kommer aldrig tillbaka som ny, men alla ser den under Tidigare idéer. Länken måste finnas i Claudes egna sökresultat
//    och höra till en av butikerna nedan, så den kan inte vara påhittad. Nyckeln till Claude ligger som hemlighet
//    (ANTHROPIC_API_KEY) i workerns inställningar, aldrig i koden. Utan den visar luckorna de inbyggda idéerna som förut.
const OL_AI_MODELL = "claude-sonnet-5-5";
const OL_AI_PER = 6, OL_AI_MIN = 4, OL_AI_TAK = 8, OL_AI_HIST = 400, OL_AI_SETT = 150;
const OL_AI_SLUT = "2026-12-25";                                  // efter julafton letar den inte mer
const OL_AI_VEM = ["mamma", "pappa", "annan"];
const OL_AI_PRIS = {in: 2, ut: 10, sok: 0.01, kr: 10.5};         // dollar per miljon tokens in och ut och per sökning, och ungefär kronor per dollar
const OL_AI_TEMA = {
  1: "Rör på dig: träning hemma och på gym – styrka, rörlighet, hållning, mage, säte och återhämtning. Inga kosttillskott.",
  2: "Till köket: redskap och små saker utan teflon och utan plast som rör maten – rostfritt stål, gjutjärn, kolstål, glas, trä och keramik.",
  3: "Skivor och film: vinyl och skivspelaren, filmkvällar (gärna A24 och uppväxtfilmer), bio, analoga kameror och film till dem.",
  4: "Hemma: ett mysigt och smart rum – smarta prylar som fungerar med Home Assistant (Zigbee, Philips Hue, Tapo, SwitchBot), belysning, Arsenal och sådant som gör rummet fint."
};
const OL_AI_BUTIKER = ["gymgrossisten.com", "mmsports.se", "stadium.se", "xxl.se", "intersport.se", "boozt.com/se",
  "kitchenlab.se", "kitchentime.se", "cervera.se", "designtorget.se", "nordicnest.se", "royaldesign.se", "ahlens.se", "ikea.com/se",
  "clasohlson.com/se", "kjell.com/se", "webhallen.com/se", "elgiganten.se", "netonnet.se", "inet.se", "komplett.se", "jula.se", "biltema.se",
  "svalander.se", "ginza.se", "bengans.se", "scandinavianphoto.se", "cyberphoto.se", "fotokungen.se", "adlibris.com/se", "bokus.com",
  "supporterprylar.se", "coolstuff.se"];
const OL_AI_BILDER = {paket: "ett inslaget paket, för allt som inte har en egen bild", hantel: "hantel eller vikter", hantelset: "hantelställ", hopprep: "hopprep",
  shaker: "shaker eller flaska i stål", gluteband: "träningsband", maghjul: "maghjul", foamroller: "massagerulle", massagebollar: "massagebollar", balans: "balansbräda",
  matta: "yoga- eller träningsmatta", gymgolv: "golvplattor till gym", panna: "stekpanna, gryta eller kastrull", stekspade: "stekspade, slev eller annat köksredskap",
  tang: "tång", glas: "dricksglas eller karaff", rivjarn: "rivjärn, skalare eller annat litet köksverktyg", skarbrada: "skär- eller serveringsbräda i trä", mugg: "mugg eller kopp",
  vinyl: "vinylskiva", fickor: "skivfickor eller förvaring för skivor", borste: "borste eller rengöring för skivor", bio: "biobiljett eller film", kamera: "kamera eller film till en kamera",
  airpods: "hörlurar", ljuslist: "LED-list eller annan belysning", uttag: "smart kontakt eller annan smart pryl", halsduk: "halsduk, mössa eller filt"};
const OL_AI_KANDA = ["yogamatta (Manduka PRO)", "löparshorts", "AirPods Pro 3", "sherpatofflor", "merinotröja", "stekpanna (Demeyere)", "perforerad stekspade (Cristel)",
  "ställbar hantel", "presentkort på italki", "vinylskiva TV Girl – Death of a Party Girl", "tungskrapa i koppar", "löparskor (Icebug)", "hoodie (Gymshark)", "balansbräda",
  "foam roller", "hantelpaket med ställ", "massagebollar", "gymgolv i gummi", "boxer (Craft)", "hopprep (Everlast)", "shaker i stål (Smartshake)", "träningsband (MM Sports Glute Band)",
  "maghjul", "kökstång (Zwilling)", "dricksglas (Duralex Picardie)", "rivjärn (Microplane)", "skärbräda i bok", "skivborste (Pro-Ject)", "presentkort på bio", "engångskamera (Kodak)",
  "innerfickor för vinyl", "ljuslist (Tapo)", "Arsenal-halsduk", "smart kontakt (Tapo P115)", "Arsenal-mugg"];
const aiNorm = s => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "");
function aiUrl(u){                                                // samma sida oavsett www, snedstreck på slutet, frågetecken och ankare
  try { const x = new URL(String(u)); return (x.hostname.replace(/^www\./, "") + x.pathname.replace(/\/+$/, "")).toLowerCase(); } catch(e){ return ""; }
}
const aiButik = u => OL_AI_BUTIKER.some(d => {
  const del = d.split("/"), host = u.hostname.replace(/^www\./, "").toLowerCase(), vag = del.length > 1 ? "/" + del.slice(1).join("/") : "";
  return (host === del[0] || host.endsWith("." + del[0])) && (!vag || u.pathname.toLowerCase().startsWith(vag));
});
const aiId = () => "ai-" + Array.from(crypto.getRandomValues(new Uint8Array(9)), x => "abcdefghijklmnopqrstuvwxyz0123456789"[x % 36]).join("");
async function aiKo(env){
  const K = await olLas(env, "aiko"), ko = K.ko && typeof K.ko === "object" ? K.ko : {};
  K.ko = {}; [1, 2, 3, 4].forEach(n => { K.ko[n] = Array.isArray(ko[n]) ? ko[n] : []; });
  K.m = K.m && typeof K.m === "object" ? K.m : {};
  return K;
}
async function aiHist(env){
  const L = await Promise.all(OL_AI_VEM.map(v => olLas(env, "aivis:" + v))), per = {}, ids = new Set(), saker = [];
  OL_AI_VEM.forEach((v, i) => { per[v] = L[i]; (Array.isArray(L[i].s) ? L[i].s : []).forEach(s => { if (s && s.id && !ids.has(s.id)){ ids.add(s.id); saker.push(s); } }); });
  saker.sort((a, b) => (a.v || 0) - (b.v || 0));
  return {per, ids, saker, rev: L.map(x => x.r || 0).join(".")};
}
// Det appen får veta om en idé
const aiUt = s => ({id: s.id, lucka: s.lucka, t: s.t, bild: s.bild, namn: s.namn, hos: s.hos, butik: s.butik, pris: s.pris, var: s.var || undefined, url: s.url, fakta: s.fakta, rim: s.rim, v: s.v || 0});
async function aiInfo(env, kand, agare){
  const H = await aiHist(env), o = {pa: !!env.ANTHROPIC_API_KEY, rev: H.rev};
  if (kand !== H.rev) o.saker = H.saker.map(aiUt);
  if (agare){                                                     // bara Filip: hur det går
    const K = await aiKo(env), idag = new Date(Date.now() + 3600e3).toISOString().slice(0, 10);
    o.status = {vantar: [1, 2, 3, 4].map(n => K.ko[n].filter(s => !H.ids.has(s.id)).length), idag: K.m.dag === idag ? K.m.antal || 0 : 0, tak: OL_AI_TAK,
      kr: Math.round((K.m.usd || 0) * OL_AI_PRIS.kr), fel: K.m.fel || "", felT: K.m.felT || 0, senast: K.m.senast || 0, visade: H.saker.length};
  }
  return o;
}
// En omgång: Claude söker i butikerna och lämnar idéerna genom verktyget spara_ideer
async function aiFraga(env, nr, uteslut){
  const spara = {name: "spara_ideer", description: "Sparar idéerna. Anropa en enda gång, när du har hittat alla.", input_schema: {type: "object", required: ["ideer"], properties: {ideer: {type: "array", items: {type: "object",
    required: ["namn", "marke", "butik", "url", "pris", "fakta", "rim", "bild"], properties: {
      namn: {type: "string", description: "Märke, modell och vad det är, som \"Everlast Speed Rope, hopprep\""},
      marke: {type: "string"}, butik: {type: "string", description: "Butikens namn, som \"Clas Ohlson\""},
      url: {type: "string", description: "Produktsidan, exakt som i sökresultaten"},
      pris: {type: "integer", description: "Priset nu, i hela kronor"},
      var: {type: "integer", description: "Ordinarie pris om varan är nedsatt, annars 0"},
      fakta: {type: "string"}, rim: {type: "string"}, bild: {type: "string", enum: Object.keys(OL_AI_BILDER)}}}}}}};
  const system = [
    "Du letar fram små julklappar till en ung man i Umeå. Hans mamma och pappa ser dem bakom en adventslucka i hans önskelista.",
    "Han gillar styrketräning (hållning, mage, säte och rörlighet), ett giftfritt kök (rostfritt stål, gjutjärn, glas, trä och keramik, inget teflon och ingen plast som rör maten), vinyl och sin skivspelare, film (A24 och uppväxtfilmer), analoga kameror och retrokameror, smarta hem med Home Assistant (Zigbee, Philips Hue, Tapo, SwitchBot), Arsenal och lugn skandinavisk stil.",
    "Varje idé ska vara en bestämd produkt som går att köpa nu i en av de svenska webbutiker du kan söka i, och kosta mellan 100 och 500 kr.",
    "Aldrig: mat, godis, dryck, kosttillskott, hudvård, hygien, smink, parfym, kläder eller skor i storlekar, presentkort, alkohol, tobak, plast som rör mat eller dryck, teflon, begagnat eller sådant som kan vara farligt.",
    "Sök med web_search. Ta bara produktsidor som finns i sökresultaten och skriv av länken exakt. Välj varor som verkar finnas i lager.",
    "Gör idéerna olika varandra: olika sorters saker, gärna från olika butiker.",
    "fakta: en eller två korta, konkreta meningar om vad det är och vad det är bra till, till exempel material, storlek och användning. Inga utropstecken och inga överord.",
    "rim: ett julklappsrim på svenska, två korta rader som rimmar, med radbrytning emellan. Det ska antyda saken utan att säga vad den är, i samma ton som \"Hoppa högt och hoppa lätt –\\npulsen stiger på rätt sätt.\"",
    "bild: den teckning som passar bäst. " + Object.entries(OL_AI_BILDER).map(([k, v]) => k + " = " + v).join("; ") + ".",
    "Anropa spara_ideer en enda gång när du är klar."
  ].join("\n");
  const fraga = "Lucka " + nr + ". " + OL_AI_TEMA[nr] + "\nHitta " + OL_AI_PER + " idéer.\n\nDet här finns redan i listan eller har redan visats. Föreslå inte samma saker igen, och inte heller samma sorts saker:\n- " + uteslut.join("\n- ");
  const bas = {model: OL_AI_MODELL, max_tokens: 6000, system, tools: [
    {type: "web_search_20250305", name: "web_search", max_uses: 6, allowed_domains: OL_AI_BUTIKER, user_location: {type: "approximate", city: "Umeå", region: "Västerbotten", country: "SE", timezone: "Europe/Stockholm"}},
    spara]};
  const msgs = [{role: "user", content: fraga}], urls = new Set();
  let svar = [], input = null, usd = 0, text = "", varv = 0;
  while (varv++ < 4){
    const r = await fetch("https://api.anthropic.com/v1/messages", {method: "POST", signal: AbortSignal.timeout(170e3),
      headers: {"x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2026-10-21", "content-type": "application/json"},
      body: JSON.stringify(Object.assign({messages: svar.length ? msgs.concat([{role: "assistant", content: svar}]) : msgs}, bas))});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("Claude svarade " + r.status + (j.error && j.error.message ? ": " + j.error.message : ""));
    const u = j.usage || {};
    usd += ((u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) / 10) * OL_AI_PRIS.in / 1e6
      + (u.output_tokens || 0) * OL_AI_PRIS.ut / 1e6 + ((u.server_tool_use || {}).web_search_requests || 0) * OL_AI_PRIS.sok;
    for (const blk of Array.isArray(j.content) ? j.content : []){
      if (blk.type === "web_search_tool_result" && Array.isArray(blk.content)) blk.content.forEach(x => { if (x && x.url) urls.add(aiUrl(x.url)); });
      if (blk.type === "text"){ text += blk.text || ""; (blk.citations || []).forEach(c => { if (c && c.url) urls.add(aiUrl(c.url)); }); }
      if (blk.type === "tool_use" && blk.name === "spara_ideer") input = blk.input;
    }
    if (input || j.stop_reason !== "pause_turn") break;
    svar = svar.concat(j.content || []);                          // en lång sökning som pausades: skicka tillbaka den så fortsätter Claude
  }
  let ideer = input && Array.isArray(input.ideer) ? input.ideer : null;
  if (!ideer){ try { const m = text.match(/\[[\s\S]*\]/); ideer = m ? JSON.parse(m[0]) : null; } catch(e){} }
  if (!Array.isArray(ideer)) throw new Error("Claude lämnade inga idéer den här gången.");
  return {ideer, urls, usd};
}
// Granskar en idé: länken från sökresultaten och en av butikerna, rimligt pris, två rader rim och inget som redan finns
function aiRensa(x, nr, urls, sett){
  if (!x || typeof x !== "object") return null;
  const namn = olText(x.namn, 80), marke = olText(x.marke, 40), butik = olText(x.butik, 40), fakta = olText(x.fakta, 260);
  const rim = String(x.rim == null ? "" : x.rim).replace(/\\n/g, "\n").split(/\n+|\s\/\s/).map(r => olText(r, 70)).filter(Boolean);
  let u = null; try { u = new URL(String(x.url || "").trim()); } catch(e){}
  if (!u || u.protocol !== "https:" || !aiButik(u)) return null;
  const nyckel = aiUrl(u.href), pris = Math.round(Number(x.pris)), forr = Math.round(Number(x.var)) || 0, n = aiNorm(namn);
  if (!urls.has(nyckel) || !(pris >= 49 && pris <= 600) || namn.length < 4 || !butik || fakta.length < 12 || rim.length !== 2) return null;
  if (sett.has(n) || sett.has(nyckel)) return null;
  sett.add(n); sett.add(nyckel);
  return {id: aiId(), lucka: nr, t: Math.floor(Math.random() * 4), bild: Object.prototype.hasOwnProperty.call(OL_AI_BILDER, x.bild) ? x.bild : "paket", namn,
    hos: (marke && marke.toLowerCase() !== butik.toLowerCase() ? marke + ", hos " : "Hos ") + butik, butik, pris, var: forr > pris ? forr : undefined,
    url: u.href, fakta, rim: rim.join("\n"), k: Date.now()};
}
// Cron: fyll på den lucka där minst väntar
async function aiFyll(env, nu){
  if (!env.GS || !env.ANTHROPIC_API_KEY) return;
  if (Math.floor(nu / 60e3) % 2) return;                          // varannan minut räcker
  const idag = new Date(nu + 3600e3).toISOString().slice(0, 10);
  if (idag >= OL_AI_SLUT) return;
  if (await env.GS.get("ol:ailas")) return;                       // en omgång pågår redan
  const [K, H] = await Promise.all([aiKo(env), aiHist(env)]);
  if (K.m.dag === idag && (K.m.antal || 0) >= OL_AI_TAK) return;
  if (K.m.felT && nu - K.m.felT < 20 * 60e3) return;             // vänta en stund efter ett fel
  [1, 2, 3, 4].forEach(n => { K.ko[n] = K.ko[n].filter(s => !H.ids.has(s.id)); });
  const nr = [1, 2, 3, 4].filter(n => K.ko[n].length < OL_AI_MIN).sort((a, b) => K.ko[a].length - K.ko[b].length)[0];
  if (!nr) return;
  await env.GS.put("ol:ailas", String(nu), {expirationTtl: 300});
  const F = await olLas(env, "filip"), sett = new Set(), uteslut = OL_AI_KANDA.slice();
  OL_AI_KANDA.forEach(x => sett.add(aiNorm(x)));
  H.saker.concat(K.ko[1], K.ko[2], K.ko[3], K.ko[4]).forEach(s => { uteslut.push(s.namn); sett.add(aiNorm(s.namn)); sett.add(aiUrl(s.url)); });
  (Array.isArray(F.egna) ? F.egna : []).forEach(e => { if (e && e.namn){ uteslut.push(olText(e.namn, 60)); sett.add(aiNorm(e.namn)); } });
  if (K.m.dag === idag) K.m.antal = (K.m.antal || 0) + 1; else { K.m.dag = idag; K.m.antal = 1; }
  try {
    const R = await aiFraga(env, nr, uteslut.slice(-250));
    const nya = R.ideer.map(x => aiRensa(x, nr, R.urls, sett)).filter(Boolean).slice(0, OL_AI_PER);
    K.ko[nr] = K.ko[nr].concat(nya);
    K.m.usd = (K.m.usd || 0) + R.usd; K.m.senast = nu; K.m.ideer = (K.m.ideer || 0) + nya.length;
    if (nya.length){ K.m.fel = ""; K.m.felT = 0; }
    else { K.m.fel = "Claude hittade inga idéer som klarade kontrollen."; K.m.felT = nu; }
  } catch(e){
    K.m.fel = olText(e && e.message, 200) || "Okänt fel"; K.m.felT = nu;
  }
  await olSpara(env, "aiko", K);
  try { await env.GS.delete("ol:ailas"); } catch(e){}               // nästa lucka kan fyllas på redan nästa varv
}
async function wishApi(request, env, ctx, url, json){
  if (!env.GS) return json({error: "kv"}, 503);
  const path = url.pathname, GET = request.method === "GET";
  const key = request.headers.get("X-OL-Key") || "";
  const agare = !!key && key.length >= 20 && (await sha(key)) === OL_AGARE;
  if (key && !agare) return json({error: "agare"}, 403);                 // fel nyckel får aldrig ett svar med köpen i
  if (path === "/onskelista/pushnyckel" && GET) return json({ol: 1, key: (await vapid(env)).pub});
  let b = {};
  if (!GET){
    if (request.method !== "POST") return json({error: "method"}, 405);
    const raw = await request.text();
    if (raw.length > 6000) return json({error: "in"}, 413);
    try { b = JSON.parse(raw); } catch(e){}
    if (!b || typeof b !== "object") b = {};
  }
  const fel = (kod, status) => json({error: kod}, status || 400);
  const r0 = GET ? url.searchParams.get("r") : b.r;
  const kand = typeof r0 === "string" && /^\d{1,16}(\.\d{1,16}){3}$/.test(r0) ? r0.split(".").map(Number) : null;
  const L = await Promise.all(OL_SLOTS.map(k => olLas(env, k))), S = {};
  OL_SLOTS.forEach((k, i) => { S[k] = L[i]; });
  const svar = (extra, status) => {
    const rev = {}, slots = {};
    OL_SLOTS.forEach((k, i) => { rev[k] = S[k].r || 0; if (!kand || kand[i] !== rev[k]) slots[k] = olVy(k, S[k], agare); });
    return json(Object.assign({ol: 1, nv: OL_V, rev, slots, t: Date.now()}, agare ? {agare: true} : null, extra || null), status);
  };
  if (GET){
    if (path !== "/onskelista") return fel("path", 404);
    // a: den version av AI-historiken appen redan har, så att den bara skickas när något har hänt
    return svar({ai: await aiInfo(env, String(url.searchParams.get("a") || ""), agare)});
  }
  const d = typeof b.d === "string" && /^[A-Za-z0-9_-]{16,40}$/.test(b.d) ? b.d : "";
  const p = d ? (await sha(d)).slice(0, 12) : "";
  const vem = agare ? "filip" : (["mamma", "pappa", "annan"].indexOf(b.vem) >= 0 ? b.vem : "");
  const namn = vem === "annan" ? olText(b.namn, 16) : "";
  const id = olId(b.id);
  // i mammas och pappas nyckel är allt deras eget; i ol:annan skiljs folk åt på mobilens avtryck eller namnet de har skrivit
  const min = x => x.p === p || vem === "mamma" || vem === "pappa" || vem === "filip" || (!!namn && x.n === namn);
  const skriv = async k => { const f = await olSpara(env, k, S[k]); return f ? fel(f, 429) : null; };
  const efter = jobb => { const j = jobb.catch(() => {}); if (ctx && ctx.waitUntil) ctx.waitUntil(j); return j; };

  if (path === "/onskelista/ai"){                                         // två idéer i en lucka som ingen har sett förut
    if (agare) return fel("agare");                                       // Filip ser alla, men tar inga ur kön
    const nr = Math.round(Number(b.nr));
    if (!(nr >= 1 && nr <= 4)) return fel("in");
    const v = OL_AI_VEM.indexOf(vem) >= 0 ? vem : "annan";
    const [K, H] = await Promise.all([aiKo(env), aiHist(env)]), sett = new Set(H.ids);
    // det mobilen redan har sett följer med, ifall KV skulle svara med en lite för gammal historik
    (Array.isArray(b.sett) ? b.sett : []).slice(-OL_AI_SETT).forEach(x => { const y = olId(x); if (y) sett.add(y); });
    const nya = K.ko[nr].filter(s => !sett.has(s.id)).slice(0, 2);
    if (!nya.length) return json({ol: 1, nv: OL_V, tom: true, pa: !!env.ANTHROPIC_API_KEY});
    const mitt = H.per[v], nu = Date.now();
    mitt.s = (Array.isArray(mitt.s) ? mitt.s : []).concat(nya.map(s => Object.assign({}, s, {v: nu}))).slice(-OL_AI_HIST);
    const f = await olSpara(env, "aivis:" + v, mitt); if (f) return fel(f, 429);
    return json({ol: 1, nv: OL_V, nya: nya.map(s => aiUt(Object.assign({}, s, {v: nu})))});
  }

  if (path === "/onskelista/kop"){
    if (agare || !id || !p || !vem) return fel("in");
    let angrat = false;
    const s = S[vem], kopt = s.kopt || (s.kopt = {}), borta = s.borta || (s.borta = {}), har = kopt[id];
    if (b.av){
      if (!har || !min(har)) return svar({ok: true, du: p});              // inte din markering: inget att ta bort
      if (!b.tyst) angrat = true;                                          // tyst: appen städar själv, ingen har ångrat något
      delete kopt[id]; borta[id] = Date.now();                             // borta: så att personens andra mobil förstår att det var meningen
    } else {
      if (har && !min(har)) return svar({error: "tagen", du: p}, 409);    // någon annan hann före
      if (har) return svar({ok: true, du: p});                             // redan sparat: ingen skrivning
      if (OL_SLOTS.some(k => k !== vem && k !== "filip" && S[k].kopt && S[k].kopt[id])) return svar({error: "tagen", du: p}, 409);
      if (Object.keys(kopt).length >= OL_MAX_KOP) return fel("full");
      kopt[id] = namn ? {t: Date.now(), p, n: namn} : {t: Date.now(), p};
      delete borta[id];
    }
    for (const k in borta) if (Date.now() - borta[k] > 14 * OL_DYGN) delete borta[k];
    const f = await skriv(vem); if (f) return f;
    // sak: sakens id, låst med köparnas lösenord, så att bara deras mobiler kan skriva ut vilken sak det är
    if (!b.av && !b.tyst) efter(olNotis(env, x => !x.ag && x.p !== p, {title: olNamn(vem, namn) + " köper en sak", body: olText(b.sak, 80) || "Öppna listan och se vilken.", url: "./#sak-" + id, tag: "ol-k-" + id}, "kop"));
    if (angrat) efter(olNotis(env, x => !x.ag && x.p !== p, {title: olNamn(vem, namn) + " köper inte en sak längre", body: olText(b.sak, 80) || "Den är ledig igen. Öppna listan och se vilken.", url: "./#sak-" + id, tag: "ol-k-" + id}, "angra"));
    return svar({ok: true, du: p});
  }

  if (path === "/onskelista/chatt"){
    if (!p || !vem) return fel("in");
    const s = S[vem], m = Array.isArray(s.m) ? s.m : (s.m = []), bort = olId(b.bort), nya = [];
    if (bort){
      const i = m.findIndex(x => x.id === bort && min(x));
      if (i < 0) return svar({ok: true, du: p});
      m.splice(i, 1);
    } else {
      // flera: appen samlar ihop det som väntar och skickar allt i en skrivning (KV tar en skrivning i sekunden per nyckel)
      const flera = Array.isArray(b.flera) ? b.flera.slice(0, 8) : [{id: b.id, text: b.text, f: b.f, sak: b.sak}];
      let giltiga = 0;
      for (const q of flera){
        const qid = olId(q && q.id), x = olText(q && q.text, 500);
        if (!qid || !x) continue;
        giltiga++;
        if (nya.some(y => y.id === qid) || OL_SLOTS.some(k => (Array.isArray(S[k].m) ? S[k].m : []).some(y => y.id === qid))) continue;   // redan framme
        const e = {id: qid, t: Date.now() + nya.length, p, x};
        if (namn) e.n = namn;
        if (agare || q.f) e.f = 1;                                         // f: Filip får se den
        const om = olId(q.sak); if (om) e.s = om;
        m.push(e); nya.push(e);
      }
      if (!giltiga) return fel("in");
      if (!nya.length) return svar({ok: true, du: p});
      while (m.length > OL_MAX_CHATT) m.shift();
    }
    const f = await skriv(vem); if (f) return f;
    if (nya.length){
      const sist = nya[nya.length - 1], tillF = agare ? null : nya.filter(y => y.f).pop();
      const text = y => y.x.slice(0, 140) + (nya.length > 1 ? " (" + nya.length + " meddelanden)" : "");
      efter(olNotis(env, x => !x.ag && x.p !== p, {title: agare ? "Filip svarar" : olNamn(vem, namn) + (sist.f ? " frågar Filip" : " skriver"), body: text(sist), url: "./#chatt", tag: "ol-c"}, "chatt"));
      if (tillF) efter(olNotis(env, x => !!x.ag && x.p !== p, {title: olNamn(vem, namn) + " frågar dig", body: text(tillF), url: "./#chatt", tag: "ol-c"}, "fraga"));
    }
    return svar({ok: true, du: p});
  }

  if (path === "/onskelista/lista"){
    if (!agare) return fel("agare", 403);
    if (b.op === "hej") return svar({ok: true});
    const s = S.filip, egna = Array.isArray(s.egna) ? s.egna : (s.egna = []), lappar = s.lappar || (s.lappar = {}), dolda = s.dolda || (s.dolda = {});
    let ny = null, extra = null, andrat = null;
    const rubrik = olText(b.rubrik, 80), egenNamn = x => (egna.find(e => e.id === x) || {}).namn || rubrik;
    if (b.op === "ny" || b.op === "andra"){
      const i = b.op === "andra" ? egna.findIndex(e => e.id === id) : -1, k = b.sak && typeof b.sak === "object" ? b.sak : {};
      const sakNamn = olText(k.namn, 80), lank = olText(k.url, 400), pris = Number(k.pris), lucka = Number(k.lucka);
      if (!sakNamn || !/^https:\/\/[^\s/]+\.[^\s/]+/.test(lank) || (b.op === "andra" && i < 0)) return fel("in");
      if (i < 0 && egna.length >= OL_MAX_EGNA) return fel("full");
      const e = {id: i < 0 ? "e" + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36) : id, namn: sakNamn, url: lank,
        pris: k.pris != null && k.pris !== "" && Number.isFinite(pris) && pris > 0 && pris < 1e7 ? Math.round(pris) : null,
        butik: olText(k.butik, 40), lapp: olText(k.lapp, 160), bild: OL_BILDER.indexOf(k.bild) >= 0 ? k.bild : "paket",
        lucka: lucka >= 1 && lucka <= 4 ? Math.floor(lucka) : 0, t: i < 0 ? Date.now() : egna[i].t};
      if (i < 0){ egna.push(e); ny = e; } else { egna[i] = e; andrat = {title: "Filip har ändrat en önskning", body: e.namn}; }
      extra = {id: e.id};
    } else if (!id) return fel("in");
    else if (b.op === "bort"){ andrat = {title: "Filip har tagit bort en önskning", body: egenNamn(id)}; s.egna = egna.filter(e => e.id !== id); delete lappar[id]; delete dolda[id]; }
    else if (b.op === "lapp"){
      if (typeof b.text === "string") lappar[id] = olText(b.text, 160); else delete lappar[id];     // tom text: ingen lapp alls
      andrat = lappar[id] ? {title: "Filip har skrivit en lapp", body: (egenNamn(id) ? egenNamn(id) + ": " : "") + lappar[id]} : {title: "Filip har tagit bort en lapp", body: egenNamn(id)};
      if (Object.keys(lappar).length > 120) return fel("full");
    } else if (b.op === "dolj"){
      if (b.dold) dolda[id] = 1; else delete dolda[id];
      andrat = {title: b.dold ? "Filip har tagit bort en önskning" : "Filip har lagt tillbaka en önskning", body: egenNamn(id)};
      if (Object.keys(dolda).length > 120) return fel("full");
    } else return fel("op");
    const f = await skriv("filip"); if (f) return f;
    if (ny) efter(olNotis(env, x => !x.ag, {title: "Filip har lagt till en önskning", body: ny.namn, url: "./#sak-" + ny.id, tag: "ol-ny"}, "filip"));
    if (andrat && !b.tyst) efter(olNotis(env, x => !x.ag, {title: andrat.title, body: olText(andrat.body, 140) || "Öppna listan och se vad.", url: "./#sak-" + id, tag: "ol-a-" + id}, "filip"));
    return svar(Object.assign({ok: true}, extra));
  }

  if (path === "/onskelista/push"){
    if (!p) return fel("in");
    const P = await olLas(env, "push"), subs = Array.isArray(P.subs) ? P.subs : [], u = b.sub, ag = agare ? 1 : 0;
    const nej = Array.isArray(b.nej) ? OL_TYPER.filter(t => b.nej.indexOf(t) >= 0) : null;
    if (b.test){                                                           // en notis till den här mobilen, för att se att det fungerar
      const mina = subs.filter(x => x.p === p);
      if (!mina.length) return fel("ingen", 404);
      await olNotis(env, x => x.p === p, {title: "Det fungerar", body: "Så här ser notiserna från önskelistan ut.", url: "./", tag: "ol-test"});
      return json({ol: 1, nv: OL_V, ok: true});
    }
    if (nej && !u && !b.av){                                               // bara valen ändras
      if (!subs.some(x => x.p === p)) return fel("ingen", 404);
      P.subs = subs.map(x => { if (x.p !== p) return x; const y = Object.assign({}, x); if (nej.length) y.nej = nej; else delete y.nej; return y; });
      const f = await olSpara(env, "push", P); if (f) return fel(f, 429);
      return json({ol: 1, nv: OL_V, ok: true});
    }
    const ok = u && typeof u.endpoint === "string" && u.endpoint.length < 600 && OL_PUSHVARD.test(u.endpoint) && u.keys
      && typeof u.keys.p256dh === "string" && u.keys.p256dh.length < 200 && typeof u.keys.auth === "string" && u.keys.auth.length < 80;
    if (!b.av && !ok) return fel("in");
    const gammal = subs.find(x => x.p === p), valen = nej || (gammal && gammal.nej) || [];
    if (b.av ? !gammal : subs.some(x => x.p === p && x.e === u.endpoint && x.k === u.keys.p256dh && x.a === u.keys.auth && x.ag === ag && (x.nej || []).join() === valen.join())) return json({ol: 1, nv: OL_V, ok: true});
    P.subs = subs.filter(x => x.p !== p && (b.av || x.e !== u.endpoint));
    if (!b.av){ P.subs.push(Object.assign({e: u.endpoint, k: u.keys.p256dh, a: u.keys.auth, p, ag, t: Date.now()}, valen.length ? {nej: valen} : null)); while (P.subs.length > OL_MAX_PUSH) P.subs.shift(); }
    const f = await olSpara(env, "push", P); if (f) return fel(f, 429);
    return json({ol: 1, nv: OL_V, ok: true});
  }
  return fel("path", 404);
}
// 5) Jobbmotorn (GymSchema/jobb/): appen räknar ut när den ska påminna och lämnar listan här. Bockar Filip av en
//    rapport skickar appen en ny lista utan den. Samma web push och samma VAPID-nyckel som GymSchemas påminnelser.
async function jmApi(request, env, path, json){
  if (!env.GS) return json({error: "kv"}, 503);
  if (request.method !== "POST") return json({error: "method"}, 405);
  let b = {}; try { b = JSON.parse(await request.text()) || {}; } catch(e){}
  const key = request.headers.get("X-GS-Key") || "";
  if (key.length < 20) return json({error: "key"}, 400);
  if (path.startsWith("/push/jm/fire")) return jmFire(env, path, b, await sha(key), json);
  const kh = await sha(key), cfg = await env.GS.get("jm:cfg", "json");
  const sub = b && b.sub && typeof b.sub.endpoint === "string" && /^https:\/\//.test(b.sub.endpoint) && b.sub.keys && b.sub.keys.p256dh && b.sub.keys.auth ? b.sub : null;
  if (cfg && cfg.kh !== kh && !(sub && cfg.sub && sub.endpoint === cfg.sub.endpoint)){
    // En annan ikon har påminnelserna. Bara ett uttryckligt "flytta hit" från appen tar över dem (version 5).
    if (!(path === "/push/jm/save" && sub && b.flytta === true)) return json({error: "taken"}, 409);
    if (cfg.sub) try { await push(env, cfg.sub, {title: "Påminnelserna har flyttat", body: "Jobbmotorns påminnelser kommer nu till den Jobbmotorn-ikon du använder.", url: "./", tag: "jm-flytt"}); } catch(e){}
  }
  if (path === "/push/jm/save"){
    if (!sub) return json({error: "sub"}, 400);
    const events = (Array.isArray(b.events) ? b.events : []).filter(e => e && typeof e.at === "number" && e.title).slice(0, 400)
      .map(e => ({id: String(e.id || e.at).slice(0, 60), at: e.at, title: String(e.title).slice(0, 90), body: String(e.body || "").slice(0, 300), url: String(e.url || "./").slice(0, 80), tag: String(e.tag || "").slice(0, 40)}));
    const nk = typeof b.nk === "string" && /^[A-Za-z0-9_-]{43}$/.test(b.nk) ? b.nk : (cfg && cfg.kh === kh && cfg.nk) || undefined;   // version 6: mejlnotisernas nyckel
    await env.GS.put("jm:cfg", JSON.stringify({kh, sub: {endpoint: sub.endpoint, keys: {p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth)}}, events, nk, mail: b.mail !== false}));
    return json({ok: true, n: events.length, cron: Number(await env.GS.get("cron")) || 0, v: V});
  }
  if (path === "/push/jm/test"){
    if (!cfg) return json({error: "off"}, 404);
    const st = await push(env, cfg.sub, {title: "Påminnelserna funkar ✓", body: "Så här påminner Jobbmotorn dig om rapporterna.", url: "./#rapporter", tag: "jm-test"});
    if (st === 404 || st === 410) await env.GS.delete("jm:cfg");
    return json({ok: st >= 200 && st < 300, status: st});
  }
  if (path === "/push/jm/off"){ if (cfg) await env.GS.delete("jm:cfg"); return json({ok: true}); }
  return json({error: "path"}, 404);
}
// Sök nu: sparar uppgiftens id och token (setup), säger om det är klart (status) och startar en körning (fire).
async function jmFire(env, path, b, kh, json){
  const f = await env.GS.get("jm:fire", "json");
  if (f && f.kh !== kh && !(path === "/push/jm/fire/setup" && b.flytta === true)) return json({error: "taken"}, 409);
  if (path === "/push/jm/fire/setup"){
    const id = String(b.id || ""), token = String(b.token || "").trim();
    if (!/^trig_[A-Za-z0-9]{8,60}$/.test(id)) return json({error: "id"}, 400);
    if (!/^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(token)) return json({error: "token"}, 400);
    await env.GS.put("jm:fire", JSON.stringify({kh, id, token, last: f ? f.last || 0 : 0}));
    return json({ok: true, v: V});
  }
  if (path === "/push/jm/fire/status") return json({ok: true, set: !!(f && f.token), last: f ? f.last || 0 : 0, v: V});
  if (path === "/push/jm/fire/off"){ if (f) await env.GS.delete("jm:fire"); return json({ok: true}); }
  if (path === "/push/jm/fire"){
    if (!f || !f.token) return json({error: "setup"}, 404);
    const now = Date.now();
    if (now - (f.last || 0) < 120e3) return json({error: "wait", wait: Math.ceil((120e3 - (now - f.last)) / 1000)}, 429);
    const n = Math.max(1, Math.min(15, Math.round(Number(b.n) || 6)));
    const when = new Date(now).toLocaleTimeString("sv-SE", {timeZone: "Europe/Stockholm", hour: "2-digit", minute: "2-digit"});
    f.last = now; await env.GS.put("jm:fire", JSON.stringify(f));
    let r;
    try {
      r = await fetch("https://api.anthropic.com/v1/claude_code/routines/" + f.id + "/fire", {method: "POST", headers: {"Authorization": "Bearer " + f.token, "anthropic-version": "2026-10-21", "Content-Type": "application/json"},
        body: JSON.stringify({text: "antal: " + n + "\nStartad med knappen Sök jobb nu i Jobbmotorn kl " + when + "."})});
    } catch(e){ f.last = 0; await env.GS.put("jm:fire", JSON.stringify(f)); return json({error: "net"}, 502); }
    let j = null; try { j = await r.json(); } catch(e){}
    if (r.ok) return json({ok: true, n, url: j && j.claude_code_session_url || ""});
    f.last = 0; await env.GS.put("jm:fire", JSON.stringify(f));
    if (r.status === 401) return json({error: "token"}, 401);
    if (r.status === 429) return json({error: "limit"}, 429);
    return json({error: "fire", status: r.status, msg: j && j.error && j.error.message || ""}, 502);
  }
  return json({error: "path"}, 404);
}
// Mejlnotiserna (version 6): var femte minut – finns det en nyare jobb/notis.json skickas mejlen i den som notiser, varje mejl en gång
const JM_NOTIS = "https://filipkymmer79-pixel.github.io/GymSchema/jobb/notis.json";
async function jmMail(env, t){
  if (!env.GS) return;
  const min = Math.floor((Number(t) || Date.now()) / 60e3); if (min % 5) return;
  const cfg = await env.GS.get("jm:cfg", "json");
  if (!cfg || !cfg.sub || !cfg.nk || cfg.mail === false) return;
  let j = null; try { const r = await fetch(JM_NOTIS + "?t=" + min, {headers: {"Cache-Control": "no-cache"}}); if (!r.ok) return; j = await r.json(); } catch(e){ return; }
  if (!j || j.v !== 1 || typeof j.iv !== "string" || typeof j.ct !== "string" || !(Number(j.at) > 0)) return;
  const seenAt = Number(await env.GS.get("jm:notis:at")) || 0;
  if (!(Number(j.at) > seenAt)) return;
  let items = [];
  try {
    const key = await crypto.subtle.importKey("raw", unb64u(cfg.nk), "AES-GCM", false, ["decrypt"]);
    const raw = await crypto.subtle.decrypt({name: "AES-GCM", iv: unb64u(j.iv), additionalData: te.encode("jobbmotorn-notis-v1")}, key, unb64u(j.ct));
    const d = JSON.parse(new TextDecoder().decode(raw)); items = Array.isArray(d.items) ? d.items : [];
  } catch(e){ await env.GS.put("jm:notis:at", String(j.at)); return; }   // fel nyckel: hoppa över just den filen
  const sent = (await env.GS.get("jm:notis:sent", "json")) || {}, now = Date.now();
  for (const it of items.slice(0, 8)){
    const id = it && String(it.id || "").slice(0, 60);
    if (!id || sent[id] || !(now - (Number(it.at) || 0) < 864e5)) continue;   // bara nya mejl, högst ett dygn gamla
    const st = await push(env, cfg.sub, {title: String(it.title || "Nytt mejl").slice(0, 90), body: String(it.body || "").slice(0, 300), url: "./#mejl", tag: "jm-mail-" + id.slice(0, 30)});
    if (st === 404 || st === 410){ await env.GS.delete("jm:cfg"); return; }
    sent[id] = now;
  }
  for (const k in sent) if (now - sent[k] > 7 * 864e5) delete sent[k];
  await env.GS.put("jm:notis:sent", JSON.stringify(sent));
  await env.GS.put("jm:notis:at", String(j.at));
}
async function jmTick(env){
  if (!env.GS) return;
  const cfg = await env.GS.get("jm:cfg", "json");
  if (!cfg || !cfg.sub || !Array.isArray(cfg.events)) return;
  const now = Date.now(), due = cfg.events.filter(e => e.at <= now + 20e3 && now - e.at < 15 * 60e3);
  if (!due.length) return;
  const sent = (await env.GS.get("jm:sent", "json")) || {}, todo = due.filter(e => !sent[e.id]);
  if (!todo.length) return;
  for (const e of todo){
    const st = await push(env, cfg.sub, {title: e.title, body: e.body, url: e.url, tag: e.tag || e.id});
    if (st === 404 || st === 410){ await env.GS.delete("jm:cfg"); return; }
    sent[e.id] = now;
  }
  for (const k in sent) if (now - sent[k] > 3 * 864e5) delete sent[k];
  await env.GS.put("jm:sent", JSON.stringify(sent));
}
// 10) Kom ihåg (GymSchema/komihag/): familjens påminnelselappar. Filip, mamma och pappa har samma länk, och i den
//     står en nyckel som aldrig lämnar mobilerna. Ur nyckeln räknar appen fram ett lösen till mellanhanden – här står
//     bara dess SHA-256 (KI_NYCKEL) – och en krypteringsnyckel som mellanhanden aldrig får se. Det som står på
//     lapparna ligger alltså låst här: mellanhanden ser bara lapparnas id, klockslag och när något ändrades.
//     Var och en skriver i sin egen KV-nyckel (ki:filip, ki:mamma och ki:pappa), precis som i önskelistan, och den
//     nyaste versionen av en lapp vinner (u). Bredvid lappen har var och en en egen liten post (id + ~f, ~m eller ~p)
//     med sina bockar, kommentarer och knuffar, så att två som trycker samtidigt aldrig skriver över varandra.
//     Varje lapp bär sina påminnelser: [klockslag, låst text, vem den gäller, sort, tillfälle]. Cron-körningen skickar
//     dem när det är dags, alla som ska till samma mobil samma minut i en enda notis, och ki:sant minns vad som har gått.
//     Appen låser upp notisen i mobilen. AI-tolken (/komihag/tolka) gör om en kallelse, ett sms eller ett foto till
//     lappar med Claude och sparar ingenting; den behöver hemligheten ANTHROPIC_API_KEY, annars är den avstängd.
const KI_V = 1;
const KI_NYCKEL = "JtZ-zfDsYFa1WpPpbmKAGeo-hygskE9y84LctHyLvfA";
const KI_VEM = ["filip", "mamma", "pappa"], KI_BOKSTAV = {filip: "f", mamma: "m", pappa: "p"};
const KI_TAK = {filip: 240, mamma: 160, pappa: 160, push: 40, sant: 200, ai: 60};   // skrivningar per dygn och nyckel
const KI_TYPER = ["ny", "andrad", "klar", "komm", "knuff", "over", "precis"];       // over: översikterna (kvällen innan, morgonen, veckan), precis: inför klockslaget
const KI_MAX = 400, KI_MAX_UPP = 60, KI_MAX_PUSH = 12, KI_MAX_NOTIS = 120, KI_AI_TAK = 40;
const KI_AI_MODELL = "claude-sonnet-5-5";
const KI_SORTER = ["vard", "prov", "vaccin", "medicin", "tand", "telefon", "traning", "mote", "handla", "pengar", "bil", "resa", "fira", "hem", "djur", "skola", "sova", "annat"];   // samma som MAGNETER i appen
const kiId = x => typeof x === "string" && /^[a-z0-9][a-z0-9~-]{0,39}$/.test(x) ? x : "";
const kiC = (x, n) => typeof x === "string" && x.length > 0 && x.length <= n && /^[A-Za-z0-9_-]+$/.test(x) ? x : "";
async function kiLas(env, k){
  let v = null;
  try { v = await env.GS.get("ki:" + k, {type: "json", cacheTtl: 30}); }
  catch(e){ v = await env.GS.get("ki:" + k, "json"); }
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
async function kiSpara(env, k, v){
  const dag = new Date().toISOString().slice(0, 10), antal = v.n && v.n.dag === dag ? (v.n.antal || 0) + 1 : 1;
  if (antal > KI_TAK[k]) return "tak";
  const fore = v.r || 0;
  v.n = {dag, antal}; v.r = Math.max(Date.now(), fore + 1);
  try { await env.GS.put("ki:" + k, JSON.stringify(v)); } catch(e){ v.r = fore; return "snabbt"; }
  return "";
}
// En post så som den sparas: bara det mellanhanden behöver stå utanför låset. Svarar null om den inte håller måttet.
function kiPost(x, nu){
  if (!x || typeof x !== "object") return null;
  const i = kiId(x.i), u = Math.floor(Number(x.u));
  if (!i || !(u > 17e11) || u > nu + 10 * 60e3) return null;                 // en stämpel långt fram i tiden hade låst lappen för alla andra
  const o = {i, u};
  if (x.x) o.x = 1;
  else { const c = kiC(x.c, 9000); if (!c) return null; o.c = c; }
  if (typeof x.t === "number" && x.t > 0) o.t = Math.floor(x.t);
  if (typeof x.e === "number" && x.e > 0) o.e = Math.floor(x.e);
  if (Array.isArray(x.k) && x.k.length >= 2) o.k = [x.k[0] ? 1 : 0, Math.floor(Number(x.k[1]) || 0), Math.floor(Number(x.k[2]) || 0)];
  if (Array.isArray(x.n) && !o.x){
    const n = [];
    for (const q of x.n.slice(0, 16)){
      if (!Array.isArray(q)) continue;
      const t = Math.floor(Number(q[0])), c = kiC(q[1], 900);
      if (!(t > 0) || !c) continue;
      n.push([t, c, ["f", "m", "p", "a"].indexOf(q[2]) >= 0 ? q[2] : "a", q[3] === "p" ? "p" : "o", Math.floor(Number(q[4]) || 0)]);
    }
    if (n.length) o.n = n;
  }
  return o;
}
// Notiser till dem som har slagit på dem. till väljer mottagare, typ är vad det gäller, och den som har stängt av
// en typ slipper den. Adresser som push-tjänsten har glömt städas bort.
async function kiNotis(env, till, msg, typ, ttl){
  const P = await kiLas(env, "push"), subs = Array.isArray(P.subs) ? P.subs : [];
  const mot = subs.filter(x => till(x) && !(typ && Array.isArray(x.nej) && x.nej.indexOf(typ) >= 0));
  if (!mot.length) return 0;
  const st = await Promise.all(mot.map(x => push(env, {endpoint: x.e, keys: {p256dh: x.k, auth: x.a}}, msg, ttl || 12 * 3600).catch(() => 0)));
  const dod = mot.filter((x, i) => st[i] === 404 || st[i] === 410);
  if (dod.length){ P.subs = subs.filter(x => dod.indexOf(x) < 0); await kiSpara(env, "push", P); }
  return mot.length - dod.length;
}
// Cron: påminnelserna inför tiderna. Den nyaste versionen av varje lapp gäller, och en avbockad lapp påminner inte.
async function kiTick(env, nu){
  if (!env.GS) return;
  const L = await Promise.all(KI_VEM.map(k => kiLas(env, k))), vinn = new Map();
  for (const s of L) for (const x of (Array.isArray(s.l) ? s.l : [])){ const y = vinn.get(x.i); if (!y || y.u < x.u) vinn.set(x.i, x); }
  const klar = {};
  for (const x of vinn.values()){
    const m = /^(.+)~[fmp]$/.exec(x.i);
    if (m && !x.x && Array.isArray(x.k)){ const y = klar[m[1]]; if (!y || y[1] < x.k[1]) klar[m[1]] = x.k; }
  }
  const dags = [];
  for (const x of vinn.values()){
    if (x.x || !Array.isArray(x.n) || x.i.indexOf("~") >= 0) continue;
    const kl = klar[x.i];
    for (const q of x.n){
      if (!(q[0] <= nu + 20e3 && nu - q[0] < 15 * 60e3)) continue;
      if (kl && kl[0] && (kl[2] || 0) === (q[4] || 0)) continue;
      dags.push({id: x.i + ":" + q[0] + ":" + q[3], lapp: x.i, t: q[0], c: q[1], fo: q[2], sort: q[3]});
    }
  }
  if (!dags.length) return;
  const M = await kiLas(env, "sant"), sant = M.s && typeof M.s === "object" ? M.s : (M.s = {}), kvar = dags.filter(x => !sant[x.id]);
  if (!kvar.length) return;
  kvar.forEach(x => { sant[x.id] = nu; });
  for (const k in sant) if (nu - sant[k] > 2 * 864e5) delete sant[k];
  // Går det inte att minnas vad som har gått iväg skickas bara det som är alldeles nytt, så att inget kommer femton gånger
  const skicka = (await kiSpara(env, "sant", M)) ? kvar.filter(x => nu - x.t < 75e3) : kvar;
  if (!skicka.length) return;
  skicka.sort((a, b) => a.t - b.t);
  const P = await kiLas(env, "push"), subs = Array.isArray(P.subs) ? P.subs : [], dod = [];
  await Promise.all(subs.map(async s => {
    const nej = Array.isArray(s.nej) ? s.nej : [], b = KI_BOKSTAV[s.v];
    const mina = skicka.filter(x => nej.indexOf(x.sort === "p" ? "precis" : "over") < 0 && (!s.mina || x.fo === b || x.fo === "a"));
    if (!mina.length) return;
    const cs = []; let langd = 0;
    for (const x of mina){ if (cs.length >= 8 || langd + x.c.length > 2600) break; cs.push(x.c); langd += x.c.length; }
    const msg = {ki: 1, typ: "tid", cs, n: mina.length, url: mina.length === 1 ? "./#lapp-" + mina[0].lapp : "./", tag: "ki-t-" + Math.floor(nu / 60e3)};
    const st = await push(env, {endpoint: s.e, keys: {p256dh: s.k, auth: s.a}}, msg, 3 * 3600).catch(() => 0);
    if (st === 404 || st === 410) dod.push(s);
  }));
  if (dod.length){ P.subs = subs.filter(x => dod.indexOf(x) < 0); await kiSpara(env, "push", P); }
}
// AI-tolken: text eller ett foto blir förslag på lappar. Ingenting sparas här.
async function kiTolka(env, meta, kropp, json){
  if (!env.ANTHROPIC_API_KEY) return json({error: "ai-av"}, 501);
  const bild = ["image/jpeg", "image/png", "image/webp"].indexOf(meta.bild) >= 0 ? meta.bild : "";
  if (bild ? (kropp.length < 100 || kropp.length > 2.4e6 || !/^[A-Za-z0-9+/]+=*$/.test(kropp)) : (!kropp.trim() || kropp.length > 8000)) return json({error: "in"}, 400);
  const A = await kiLas(env, "ai"), dag = new Date().toISOString().slice(0, 10);
  if (A.dag !== dag){ A.dag = dag; A.antal = 0; }
  if ((A.antal || 0) >= KI_AI_TAK) return json({error: "tak"}, 429);
  A.antal = (A.antal || 0) + 1;
  if (await kiSpara(env, "ai", A)) return json({error: "tak"}, 429);
  const idag = /^\d{4}-\d\d-\d\d$/.test(meta.idag) ? meta.idag : new Date(Date.now() + 3600e3).toISOString().slice(0, 10);
  const vd = ["söndag", "måndag", "tisdag", "onsdag", "torsdag", "fredag", "lördag"][new Date(idag + "T12:00:00Z").getUTCDay()];
  const system = [
    "Du gör om det någon har skrivit, klistrat in eller fotat – en kallelse från vården, ett sms, ett mejl eller egna anteckningar – till påminnelselappar för en familj i Umeå.",
    "I dag är det " + vd + " " + idag + ". Alla datum ska ligga i dag eller framåt i tiden. Saknas år gäller nästa gång datumet infaller.",
    meta.stil === "md"
      ? "Den som skriver brukar skriva månad/dag i egna anteckningar: 12/10 betyder 10 december. Tryckta kallelser och sms från vården skriver däremot dag/månad."
      : "Datum som 10/12 betyder dag/månad: 10 december.",
    "En lapp per sak som ska göras eller tid som ska passas. Två tider efter varandra på samma ställe (först sjuksköterska, sedan läkare) blir två lappar.",
    "titel: kort och konkret, det man ska göra eller dit man ska, högst 60 tecken. Inget datum och ingen tid i titeln.",
    "datum: ÅÅÅÅ-MM-DD, eller tom sträng om inget datum står. tid: TT:MM i 24-timmarsformat, eller tom sträng. ungefar: true om tiden är ungefärlig (\"ish\", \"cirka\", \"vid\").",
    "plats: mottagningens eller ställets namn och gärna adress eller våning om det står, annars tom sträng.",
    "forberedelser: det man ska göra eller ta med innan, en kort punkt var, i samma ordning som i texten. Till exempel fasteregler, legitimation, remiss eller att komma i god tid. Tom lista om inget står.",
    "anteckning: annat som är bra att veta, till exempel vem man ska träffa, telefonnummer, hur man avbokar eller vad det kostar. Skriv inte samma sak två gånger. Tom sträng om inget.",
    "sort: den som passar bäst av " + KI_SORTER.join(", ") + " (vard = vårdbesök, prov = provtagning, mote = möte eller intervju, hem = hemma och hushåll, annat = övrigt).",
    "Hitta inte på något som inte står. Rätta uppenbara stavfel och skriv på svenska. Det som redan har varit tar du inte med.",
    "Anropa spara_lappar en enda gång, med en tom lista om det inte finns något att påminna om."
  ].join("\n");
  const verktyg = {name: "spara_lappar", description: "Sparar lapparna.", input_schema: {type: "object", required: ["lappar"], properties: {lappar: {type: "array", items: {type: "object",
    required: ["titel", "datum", "tid", "plats", "forberedelser", "anteckning", "sort"], properties: {
      titel: {type: "string"}, datum: {type: "string"}, tid: {type: "string"}, ungefar: {type: "boolean"}, plats: {type: "string"},
      forberedelser: {type: "array", items: {type: "string"}}, anteckning: {type: "string"}, sort: {type: "string", enum: KI_SORTER}}}}}}};
  const fraga = bild ? "Gör lappar av det som står på bilden." : "Gör lappar av det här:\n\n" + kropp;
  // Bilden klistras in som den är, så att mellanhanden slipper packa upp och packa om flera megabyte
  const inne = bild ? '[{"type":"image","source":{"type":"base64","media_type":"' + bild + '","data":"' + kropp + '"}},{"type":"text","text":' + JSON.stringify(fraga) + "}]" : JSON.stringify(fraga);
  const body = '{"model":' + JSON.stringify(KI_AI_MODELL) + ',"max_tokens":3000,"system":' + JSON.stringify(system) + ',"tools":' + JSON.stringify([verktyg]) +
    ',"tool_choice":{"type":"tool","name":"spara_lappar"},"messages":[{"role":"user","content":' + inne + "}]}";
  let j = {}, status = 0;
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {method: "POST", signal: AbortSignal.timeout(90e3),
      headers: {"x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2026-10-21", "content-type": "application/json"}, body});
    status = r.status; j = await r.json().catch(() => ({}));
  } catch(e){ return json({error: "ai-fel", text: "Claude svarade inte i tid."}, 502); }
  if (status < 200 || status >= 300) return json({error: "ai-fel", text: olText(j && j.error && j.error.message, 200) || "Claude svarade " + status}, 502);
  const blk = (Array.isArray(j.content) ? j.content : []).find(x => x && x.type === "tool_use" && x.name === "spara_lappar");
  const rad = blk && blk.input && Array.isArray(blk.input.lappar) ? blk.input.lappar : [];
  const lappar = rad.slice(0, 20).map(x => {
    const titel = olText(x && x.titel, 80);
    if (!titel) return null;
    return {titel, datum: /^\d{4}-\d\d-\d\d$/.test(x.datum) ? x.datum : "", tid: /^([01]\d|2[0-3]):[0-5]\d$/.test(x.tid) ? x.tid : "", ungefar: !!x.ungefar,
      plats: olText(x.plats, 80), anteckning: olText(x.anteckning, 500),
      forberedelser: (Array.isArray(x.forberedelser) ? x.forberedelser : []).map(s => olText(s, 140)).filter(Boolean).slice(0, 10),
      sort: KI_SORTER.indexOf(x.sort) >= 0 ? x.sort : "annat"};
  }).filter(Boolean);
  return json({ki: 1, v: KI_V, lappar, kvar: KI_AI_TAK - A.antal});
}
async function kiApi(request, env, ctx, url, json){
  const path = url.pathname, fel = (kod, status) => json({error: kod}, status || 400);
  if (path === "/komihag/v") return json({ki: 1, v: KI_V, t: Date.now(), kv: !!env.GS});      // så ser appen att den här delen finns
  if (!env.GS) return fel("kv", 503);
  if (request.method !== "POST") return fel("method", 405);
  const raw = await request.text();
  // AI-tolken skickar en rad med uppgifter och sedan texten eller bilden som den är; allt annat är vanlig JSON
  const tolka = path === "/komihag/tolka", radslut = tolka ? raw.indexOf("\n") : -1;
  if (tolka ? (radslut < 0 || radslut > 600 || raw.length > 2.5e6) : raw.length > 140e3) return fel("in", 413);
  let b = {};
  try { b = JSON.parse(tolka ? raw.slice(0, radslut) : raw); } catch(e){}
  if (!b || typeof b !== "object") b = {};
  if (typeof b.n !== "string" || b.n.length < 30 || b.n.length > 80 || (await sha(b.n)) !== KI_NYCKEL) return fel("nyckel", 403);
  const nu = Date.now();
  const vem = KI_VEM.indexOf(b.vem) >= 0 ? b.vem : "";
  const d = typeof b.d === "string" && /^[A-Za-z0-9_-]{16,40}$/.test(b.d) ? b.d : "";
  if (tolka) return vem && d ? kiTolka(env, b, raw.slice(radslut + 1), json) : fel("in");
  const L = await Promise.all(KI_VEM.map(k => kiLas(env, k))), S = {};
  KI_VEM.forEach((k, i) => { S[k] = L[i]; if (!Array.isArray(S[k].l)) S[k].l = []; });
  const kand = typeof b.r === "string" && /^\d{1,16}(\.\d{1,16}){2}$/.test(b.r) ? b.r.split(".").map(Number) : null;
  const svar = async (extra, status) => {
    const rev = {}, slots = {};
    KI_VEM.forEach((k, i) => { rev[k] = S[k].r || 0; if (!kand || kand[i] !== rev[k]) slots[k] = {r: rev[k], l: S[k].l}; });
    const o = {ki: 1, v: KI_V, rev, slots, t: Date.now(), ai: !!env.ANTHROPIC_API_KEY};
    if (b.p) o.push = (await vapid(env)).pub;                              // notisernas publika nyckel, när appen ber om den
    return json(Object.assign(o, extra || null), status);
  };
  if (path === "/komihag/hamta") return svar();
  if (!vem || !d) return fel("in");
  const p = (await sha(d)).slice(0, 12);
  const efter = jobb => { const j = jobb.catch(() => {}); if (ctx && ctx.waitUntil) ctx.waitUntil(j); return j; };

  if (path === "/komihag/skriv"){
    const s = S[vem], karta = new Map(s.l.map(x => [x.i, x])), avvisade = [];
    let andrat = false;
    for (const q of (Array.isArray(b.upp) ? b.upp : []).slice(0, KI_MAX_UPP)){
      const x = kiPost(q, nu);
      if (!x){ const i = kiId(q && q.i); if (i) avvisade.push(i); continue; }   // oftast en mobil vars klocka går fel: appen stämplar om och skickar igen
      const har = karta.get(x.i);
      if (har && har.u >= x.u) continue;                                    // personens andra mobil har redan något nyare
      karta.set(x.i, x); andrat = true;
    }
    // bort: [id, u] – det appen har städat (utgånget, eller ersatt av någon annans nyare version). Bara om inget nyare har kommit.
    for (const q of (Array.isArray(b.bort) ? b.bort : []).slice(0, 200)){
      const i = kiId(Array.isArray(q) ? q[0] : ""), har = i && karta.get(i);
      if (har && har.u <= Number(q[1])){ karta.delete(i); andrat = true; }
    }
    for (const x of Array.from(karta.values())) if (x.e && x.e < nu - 3600e3){ karta.delete(x.i); andrat = true; }   // det som har ramlat ner städas bort här också
    if (karta.size > KI_MAX) return fel("full");
    // Notiserna som följer med: varje bara en gång, även om appen skickar om samma skrivning
    const sedda = Array.isArray(s.ns) ? s.ns : [], notiser = [];
    for (const q of (Array.isArray(b.notis) ? b.notis : []).slice(0, 6)){
      const id = kiId(q && q.id), c = kiC(q && q.c, 1200), typ = q && KI_TYPER.indexOf(q.typ) >= 0 && q.typ !== "over" && q.typ !== "precis" ? q.typ : "";
      if (!id || !c || !typ || sedda.indexOf(id) >= 0 || notiser.some(y => y.id === id)) continue;
      notiser.push({id, c, typ, till: KI_VEM.indexOf(q.till) >= 0 ? q.till : "", lapp: kiId(q.lapp)});
    }
    const dag = new Date(nu).toISOString().slice(0, 10), nn = s.nn && s.nn.dag === dag ? s.nn.antal || 0 : 0;
    const far = notiser.slice(0, Math.max(0, KI_MAX_NOTIS - nn));
    if (far.length){ s.ns = sedda.concat(far.map(y => y.id)).slice(-40); s.nn = {dag, antal: nn + far.length}; andrat = true; }
    if (andrat){
      s.l = Array.from(karta.values());
      const f = await kiSpara(env, vem, s); if (f) return fel(f, 429);
    }
    for (const y of far) efter(kiNotis(env, x => x.p !== p && (!y.till || x.v === y.till), {ki: 1, typ: y.typ, cs: [y.c], n: 1, url: y.lapp ? "./#lapp-" + y.lapp : "./", tag: "ki-" + y.typ + "-" + (y.lapp || y.id)}, y.typ));
    return svar(Object.assign({ok: true, du: p}, avvisade.length ? {avvisade} : null));
  }

  if (path === "/komihag/push"){
    const P = await kiLas(env, "push"), subs = Array.isArray(P.subs) ? P.subs : [], u = b.sub;
    const nej = Array.isArray(b.nej) ? KI_TYPER.filter(t => b.nej.indexOf(t) >= 0) : null, mina = b.mina == null ? null : (b.mina ? 1 : 0);
    if (b.test){                                                           // en notis till den här mobilen, för att se att det fungerar
      if (!subs.some(x => x.p === p)) return fel("ingen", 404);
      const n = await kiNotis(env, x => x.p === p, {ki: 1, typ: "test", cs: [], n: 1, url: "./", tag: "ki-test"});
      return json({ki: 1, v: KI_V, ok: n > 0});
    }
    if ((nej || mina != null) && !u && !b.av){                             // bara valen ändras
      if (!subs.some(x => x.p === p)) return fel("ingen", 404);
      P.subs = subs.map(x => { if (x.p !== p) return x; const y = Object.assign({}, x); if (nej){ if (nej.length) y.nej = nej; else delete y.nej; } if (mina != null){ if (mina) y.mina = 1; else delete y.mina; } return y; });
      const f = await kiSpara(env, "push", P); if (f) return fel(f, 429);
      return json({ki: 1, v: KI_V, ok: true});
    }
    const ok = u && typeof u.endpoint === "string" && u.endpoint.length < 600 && OL_PUSHVARD.test(u.endpoint) && u.keys
      && typeof u.keys.p256dh === "string" && u.keys.p256dh.length < 200 && typeof u.keys.auth === "string" && u.keys.auth.length < 80;
    if (!b.av && !ok) return fel("in");
    const gammal = subs.find(x => x.p === p), valen = nej || (gammal && gammal.nej) || [], barMina = mina != null ? mina : (gammal && gammal.mina ? 1 : 0);
    if (b.av ? !gammal : subs.some(x => x.p === p && x.e === u.endpoint && x.k === u.keys.p256dh && x.a === u.keys.auth && x.v === vem && (x.nej || []).join() === valen.join() && (x.mina ? 1 : 0) === barMina)) return json({ki: 1, v: KI_V, ok: true});
    P.subs = subs.filter(x => x.p !== p && (b.av || x.e !== u.endpoint));
    if (!b.av){
      P.subs.push(Object.assign({e: u.endpoint, k: u.keys.p256dh, a: u.keys.auth, p, v: vem, t: nu}, valen.length ? {nej: valen} : null, barMina ? {mina: 1} : null));
      while (P.subs.length > KI_MAX_PUSH) P.subs.shift();
    }
    const f = await kiSpara(env, "push", P); if (f) return fel(f, 429);
    return json({ki: 1, v: KI_V, ok: true});
  }
  return fel("path", 404);
}
// 11) Kira (GymSchema/kira/): allt som Filip och mamma loggar om Kira, delat mellan deras mobiler, och notiserna.
//     Allt kräver familjens nyckel, som följer med länken till appen. Här står bara nyckelns SHA-256.
//     Loggen är små poster med id (i) och tidsstämpel (ts). De ligger i delar: "bas" och en del per månad.
//     Var och en skriver bara i sin egen KV-nyckel per del (kira:d:<vem>:<del>), av samma skäl som i önskelistan:
//     KV kan svara med ett gammalt värde, och med en gemensam nyckel hade två mobiler kunnat skriva över varandra.
//     Appen skickar det som är nytt och en kontrollsumma över hur dess egen del ska se ut efteråt. Stämmer den inte
//     sparas inget; appen får tillbaka det som finns här, lägger ihop och skickar hela delen.
//     Notiserna: appen lämnar en plan med regler (klockslag och villkor) i kira:push. Cron-körningen skickar en regel
//     när klockan är slagen och villkoret inte är uppfyllt, t.ex. "maten 17:00 är inte loggad". Villkoren läses ur
//     posternas kvitto (k), t.ex. mat:2026-12-03:1 eller sk:borsta:2026-12-03. Texterna kommer från appen.
//     Albumet: varje bild är en post i delen "album" (id börjar med a), och själva bilden ligger i kira:bild:<id>
//     som en enda fil, den lilla bilden först och den stora sedan (en skrivning per bild). Var den lilla slutar står
//     i nyckelns metadata (tl). Alla med nyckeln kan hämta och ta bort bilder.
//     Varje dels KV-nyckel har r i sin metadata, så att appen med en enda list kan se vilka delar som har ändrats.
//     Filmer till veterinären ligger som bilderna: en liten bild först och filmen sedan, med typ och mime i metadata.
//     Hundvakten: en egen nyckel som familjen skapar (bara dess SHA-256 i kira:vakt, med ett slutdatum). Den gäller bara
//     synk och push, som person h, och får bara se och skriva det en hundvakt behöver (KR_VAKT_LAS och KR_VAKT_SKRIV).
//     Veterinärlänken: en egen nyckel med slutdatum (kira:vetlank) som bara kan läsa det veterinären behöver (KR_VET_LAS),
//     ett år bakåt, och titta på filmerna. Den kan aldrig skriva något.
//     NFC-brickorna: en egen nyckel (kira:nfc) som bara kan logga maten, nytt vatten och promenader via /kira/nfc, också
//     med GET från iPhones Genvägar. Mellanhanden räknar ut vilket mål det gäller, så att ingen ger dubbelt.
const KR_NYCKEL = "U8G4zEl4uc-cRoo2Itlycci1yFk4vYjq0nhZRrz8rw0";
const KR_V = 5;
const KR_VEM = ["f", "m", "a", "b", "h"];
const KR_TAK = 160;                                               // skrivningar per dygn och KV-nyckel
const KR_MAX = {bas: 900, man: 1600, album: 3000}, KR_POST = 700, KR_ENHETER = 10, KR_FONSTER = 20;
const KR_KAT = ["mat", "missad", "gav", "skotsel", "halsa", "andning", "lapp", "larm", "prom", "bild", "logg"];
const KR_TZ = "Europe/Stockholm";
const KR_BILD = {max: 6e6, tumme: 5e5, film: 24e6};             // största bild, största lilla bild och största film, i byte
const KR_VAKT_LAS = new Set(["bas.mat", "bas.id", "bas.folk", "bas.vakt", "bas.mal", "bas.utseende", "bas.hos", "uppgift", "kontakt", "lop", "bokning", "runda",
  "mat", "godis", "vatten", "prom", "kiss", "bajs", "krak", "dag", "andning", "hand", "skotsel", "tran", "lapp", "puls", "temp", "tandkott", "klapp", "vikt"]);
const KR_VAKT_SKRIV = new Set(["mat", "godis", "vatten", "prom", "kiss", "bajs", "krak", "dag", "andning", "hand", "skotsel", "tran", "lapp", "puls", "temp", "tandkott", "klapp", "film", "vikt"]);
const krVaktLas = x => !!x && typeof x.t === "string" && (KR_VAKT_LAS.has(x.t) || x.t.startsWith("bas.u.") || (x.t === "film" && (x.av === "h" || x.x === 1)));
const krVaktOk = (V, nu) => !!V && typeof V.h === "string" && !(V.till && krDagar(V.till, krLokal(nu).dag) > 1);   // till och med dagen efter "till"
const KR_VET_LAS = new Set(["bas.id", "bas.mat", "bas.folk", "andning", "puls", "temp", "tandkott", "vikt", "hand", "krak", "bajs", "dag", "mat", "godis", "prom", "vet", "vaccin", "film", "lop", "skotsel", "bokning"]);
const krVetLas = x => !!x && typeof x.t === "string" && KR_VET_LAS.has(x.t);
const krVetOk = (W, nu) => !!W && typeof W.h === "string" && !(W.till && krLokal(nu).dag > W.till);   // till och med sista dagen
// Vems nyckel det är: familjens, hundvaktens eller veterinärens (så länge de gäller) eller ingens.
async function krRoll(env, k){
  if (typeof k !== "string" || k.length < 20) return "";
  const hk = await sha(k);
  if (hk === KR_NYCKEL) return "familj";
  const [V, W] = await Promise.all([krLas(env, "kira:vakt"), krLas(env, "kira:vetlank")]);
  if (V.h === hk && krVaktOk(V, Date.now())) return "vakt";
  return W.h === hk && krVetOk(W, Date.now()) ? "vet" : "";
}
// ---- NFC-brickorna ----
const krNyast = docs => { const m = new Map(); for (const d of docs) for (const x of (Array.isArray(d && d.p) ? d.p : [])){ const f = m.get(x.i); if (!f || x.ts > f.ts) m.set(x.i, x); } return m; };
const krKlock = min => String(Math.floor(min / 60)).padStart(2, "0") + ":" + String(min % 60).padStart(2, "0");
const krMal = min => min < 600 ? "frukosten" : min < 900 ? "lunchen" : min < 1200 ? "middagen" : "kvällsmaten";
const krStor = t => t.charAt(0).toUpperCase() + t.slice(1);
const krMin = m => m < 60 ? m + " min" : Math.floor(m / 60) + " h" + (m % 60 ? " " + (m % 60) + " min" : "");
async function krNfc(env, b, ctx){                                // svar: [status, {ok, text, sub, ...}]
  if (!b || typeof b.k !== "string" || b.k.length < 20) return [403, {error: "nyckel", text: "Brickan saknar sin nyckel"}];
  const hk = await sha(b.k), N = hk === KR_NYCKEL ? {h: hk} : await krLas(env, "kira:nfc");
  if (N.h !== hk) return [403, {error: "nyckel", text: "Brickan fungerar inte längre", sub: "Gör nya länkar i appen under Kira, NFC-brickor."}];
  const nu = Date.now(), L = krLokal(nu), dag = L.dag, man = dag.slice(0, 7), fl = "m" + dag.slice(2, 4) + dag.slice(5, 7), tid = krKlock(L.min);
  const [basD, manD, V] = await Promise.all([Promise.all(KR_VEM.map(v => krLas(env, "kira:d:" + v + ":bas"))), Promise.all(KR_VEM.map(v => krLas(env, "kira:d:" + v + ":" + man))), krLas(env, "kira:vakt")]);
  const bas = krNyast(basD), poster = krNyast(manD), F = bas.get("b.folk") || {}, namn = {f: olText(F.f, 20) || "Filip", m: olText(F.m, 20) || "Mamma"};
  if (F.a) namn.a = olText(F.a, 20); if (F.b) namn.b = olText(F.b, 20); if (F.h && krVaktOk(V, nu)) namn.h = olText(F.h, 20);
  const vad = ["mat", "prom", "vatten", "angra", "namn"].indexOf(b.vad) >= 0 ? b.vad : "", vem = typeof b.vem === "string" && namn[b.vem] ? b.vem : "";
  if (vad === "namn") return [200, {ok: true, folk: namn}];
  if (!vad) return [400, {error: "vad", text: "Brickan vet inte vad den ska logga"}];
  if (!vem) return [400, {error: "vem", folk: namn, text: "Vem är du?"}];
  const vemN = namn[vem], bas0 = {d: dag, h: tid, ts: nu, av: vem, nfc: 1};
  const nyId = () => fl + "n" + nu.toString(36) + Math.random().toString(36).slice(2, 5);
  const lagg = async x => {                                        // posten i personens egen del för månaden, som en mobil till
    const key = "kira:d:" + vem + ":" + man, D = await krLas(env, key), l = (Array.isArray(D.p) ? D.p : []).filter(y => y.i !== x.i);
    l.push(x); if (l.length > KR_MAX.man) l.splice(0, l.length - KR_MAX.man);
    return krSpara(env, key, {r: D.r || 0, n: D.n, p: l});
  };
  const skicka = (kat, title, body, tag) => {
    const jobb = krLas(env, "kira:push").then(P => krSkicka(env, P, (id, x) => x.vem !== vem, [{kat, msg: krMsg({title, body, tag, url: "./#g=idag"})}])).catch(() => {});
    if (ctx && ctx.waitUntil) ctx.waitUntil(jobb);
  };
  const svar = (o, f) => f ? [429, {error: f, text: "Det gick inte just nu", sub: "Försök igen om en stund."}] : [200, Object.assign({ok: true, folk: namn, tid}, o)];
  if (vad === "mat"){
    const m = bas.get("b.mat") || {}, tider = (Array.isArray(m.tider) && m.tider.length ? m.tider : ["17:00", "22:00"]).filter(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)).slice().sort();
    const mal = tider.map((t, i) => { const n = i + 1, id = fl + "mat" + dag.slice(8, 10) + n, p = poster.get(id); return {n, id, t, min: Number(t.slice(0, 2)) * 60 + Number(t.slice(3)), p: p && p.x !== 1 ? p : null}; });
    const dags = mal.filter(x => L.min >= x.min - 60), senast = dags[dags.length - 1], nasta = mal.find(x => !x.p && L.min < x.min - 60);
    let val = senast && !senast.p ? senast : null;
    if (!val && (b.ja === 1 || b.ja === "1") && nasta) val = nasta;
    if (!val){
      const g = senast && senast.p;
      return svar({klar: 1, typ: "mat", text: g ? krStor(krMal(senast.min)) + " är redan given" : "Inget mål är dags än",
        sub: (g ? (namn[g.av] || "Någon") + " gav den " + (g.h || "") + ". " : "") + (nasta ? "Nästa är " + krMal(nasta.min) + " klockan " + nasta.t + "." : "Inget mer i dag."),
        fraga: nasta ? "Ge " + krMal(nasta.min) + " nu ändå" : ""});
    }
    const x = Object.assign({i: val.id, t: "mat"}, bas0, {n: val.n, k: "mat:" + dag + ":" + val.n}); if (m.gram > 0) x.g = m.gram;
    const f = await lagg(x);
    if (!f) skicka("gav", "Kira har fått " + krMal(val.min), vemN + " gav maten " + tid + ".", "gav" + val.n);
    return svar({typ: "mat", id: x.i, text: "Kira har fått " + krMal(val.min), sub: vemN + ", " + tid + (m.gram > 0 ? ", " + m.gram + " g" : "")}, f);
  }
  if (vad === "prom"){
    let pa = null;
    for (const x of poster.values()) if (x.t === "prom" && x.pa && x.st && x.x !== 1 && nu - x.st < 4 * 3600e3 && (!pa || x.st > pa.st)) pa = x;
    if (pa){
      const min = Math.max(1, Math.round((nu - pa.st) / 60000)), x = Object.assign({}, pa, {ts: nu, min, nfc: 1}); delete x.pa;
      return svar({typ: "promslut", id: x.i, text: "Promenaden är slut", sub: krMin(min) + ". Bra jobbat!"}, await lagg(x));
    }
    const x = Object.assign({i: nyId(), t: "prom"}, bas0, {sort: "vanlig", pa: 1, st: nu}), f = await lagg(x);
    if (!f) skicka("prom", vemN + " är ute med Kira", "Promenad, startade " + tid + ".", "prom");
    return svar({typ: "prom", id: x.i, text: "Promenaden har börjat", sub: "Klockan " + tid + ". Blippa igen när ni är hemma."}, f);
  }
  if (vad === "vatten"){
    const x = Object.assign({i: nyId(), t: "vatten"}, bas0);
    return svar({typ: "vatten", id: x.i, text: "Nytt vatten", sub: vemN + ", " + tid}, await lagg(x));
  }
  const D = await krLas(env, "kira:d:" + vem + ":" + man), x = (Array.isArray(D.p) ? D.p : []).find(y => y.i === b.id);   // ångra
  if (!x || !x.nfc || x.x === 1 || nu - x.ts > 15 * 60e3) return [400, {error: "angra", text: "Det går inte att ångra längre"}];
  let y;
  if (x.t === "prom" && x.min && x.st){ y = Object.assign({}, x, {ts: nu, pa: 1}); delete y.min; }
  else y = {i: x.i, t: x.t, d: x.d, ts: nu, x: 1};
  return svar({typ: "angra", text: "Ångrat", sub: ""}, await lagg(y));
}
// Från Genvägar i iPhone: GET /kira/nfc?n=nyckel&vem=f&vad=mat svarar med en rad text, som genvägen kan visa som notis.
async function krNfcLank(url, env, ctx){
  const q = url.searchParams, r = await krNfc(env, {k: q.get("n") || "", vem: q.get("vem") || "", vad: q.get("vad") || "mat", ja: q.get("ja") || ""}, ctx);
  return new Response(r[1].text ? r[1].text + (r[1].sub ? ". " + r[1].sub : "") : "Det gick inte", {status: r[0], headers: {"Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store"}});
}
const krDel = x => typeof x === "string" && /^(bas|album|20\d\d-(0[1-9]|1[0-2]))$/.test(x);
const krHor = (id, del) => del === "bas" ? id[0] === "b" : del === "album" ? id[0] === "a" : id.slice(0, 5) === "m" + del.slice(2, 4) + del.slice(5, 7);
const krBildId = x => typeof x === "string" && /^[am][a-z0-9]{6,27}$/.test(x);   // a = albumet, m = en film i månadens logg
const krJpeg = (u, o) => u.length > o + 3 && u[o] === 0xFF && u[o + 1] === 0xD8;
const krVideo = (u, o) => u.length > o + 12 && ((u[o + 4] === 0x66 && u[o + 5] === 0x74 && u[o + 6] === 0x79 && u[o + 7] === 0x70) || (u[o] === 0x1A && u[o + 1] === 0x45 && u[o + 2] === 0xDF && u[o + 3] === 0xA3));
function krSumma(p){                                               // samma räkning som i appen
  const s = p.map(x => x.i + ":" + x.ts).sort().join(";"); let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return p.length + ":" + (h >>> 0).toString(36);
}
function krPost(x, del){
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  if (typeof x.i !== "string" || !/^[a-z0-9.]{3,28}$/.test(x.i) || !krHor(x.i, del)) return null;
  if (typeof x.ts !== "number" || !(x.ts > 1.7e12) || x.ts > Date.now() + 864e5) return null;
  if (x.k != null && (typeof x.k !== "string" || x.k.length > 48)) return null;
  let s; try { s = JSON.stringify(x); } catch(e){ return null; }
  return s.length > KR_POST ? null : JSON.parse(s);
}
async function krLas(env, nyckel){
  let v = null;
  try { v = await env.GS.get(nyckel, {type: "json", cacheTtl: 30}); } catch(e){ try { v = await env.GS.get(nyckel, "json"); } catch(e2){} }
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
async function krSpara(env, nyckel, v){
  const dag = new Date().toISOString().slice(0, 10), antal = v.n && v.n.dag === dag ? (v.n.antal || 0) + 1 : 1;
  if (antal > KR_TAK) return "tak";
  const fore = v.r || 0;
  v.n = {dag, antal}; v.r = Math.max(Date.now(), fore + 1);
  try { await env.GS.put(nyckel, JSON.stringify(v), {metadata: {r: v.r}}); } catch(e){ v.r = fore; return "snabbt"; }
  return "";
}
function krLokal(ms){                                              // svensk dag och minut på dygnet
  const f = new Intl.DateTimeFormat("sv-SE", {timeZone: KR_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"}).formatToParts(new Date(ms));
  const g = t => (f.find(x => x.type === t) || {}).value || "00";
  return {dag: g("year") + "-" + g("month") + "-" + g("day"), min: (Number(g("hour")) % 24) * 60 + Number(g("minute"))};
}
const krDagar = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5);
const krMsg = x => ({title: olText(x && x.title, 80), body: olText(x && x.body, 180), url: typeof (x && x.url) === "string" && /^\.\/(#[a-z0-9=.&-]{0,60})?$/.test(x.url) ? x.url : "./",
  tag: "kira-" + (olText(x && x.tag, 40).replace(/[^a-z0-9.:-]/gi, "") || "x")});
// Skickar till de mobiler som vill ha den sortens notis. vill: 1 = alltid, 2 = bara när Kira är hos mig.
async function krSkicka(env, P, till, lista){
  const vakt = Object.keys(P.enh || {}).some(id => P.enh[id].vem === "h") && krVaktOk(await krLas(env, "kira:vakt"), Date.now());   // hundvakten bara så länge nyckeln gäller
  const enh = Object.keys(P.enh || {}).filter(id => till(id, P.enh[id]) && (P.enh[id].vem !== "h" || vakt)), hos = P.lage && P.lage.hos, dod = [];
  await Promise.all(enh.map(async id => {
    const x = P.enh[id], vill = kat => { const v = x.vill && x.vill[kat]; return v === 1 || (v === 2 && hos === x.vem); };
    for (const m of lista.filter(m => vill(m.kat))){
      const st = await push(env, {endpoint: x.e, keys: {p256dh: x.k, auth: x.a}}, m.msg, 6 * 3600).catch(() => 0);
      if (st === 404 || st === 410){ dod.push(id); break; }
    }
  }));
  if (dod.length){ dod.forEach(id => delete P.enh[id]); await krSpara(env, "kira:push", P); }
}
function krPlan(p){
  const id = x => typeof x === "string" && /^[a-z0-9.:-]{1,40}$/.test(x) ? x : "";
  const regler = (Array.isArray(p.regler) ? p.regler : []).slice(0, 40).map(r => {
    if (!r || !id(r.id) || KR_KAT.indexOf(r.kat) < 0 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.tid || "")) return null;
    const u = {id: r.id, kat: r.kat, tid: r.tid, ...krMsg(r)}; u.tag = "kira-" + r.id;
    if (r.grupp){ u.grupp = olText(r.grupp, 40); u.kort = olText(r.kort, 40); }
    if (r.om && typeof r.om === "object"){
      if (typeof r.om.k === "string" && r.om.k.length <= 48) u.om = {k: r.om.k};
      else if (typeof r.om.p === "string" && r.om.p.length <= 40 && r.om.dagar >= 1 && r.om.dagar <= 200)
        u.om = {p: r.om.p, dagar: Math.round(r.om.dagar), fran: /^20\d\d-\d\d-\d\d$/.test(r.om.fran || "") ? r.om.fran : ""};
    }
    return u;
  }).filter(Boolean);
  const datum = (Array.isArray(p.datum) ? p.datum : []).slice(0, 40).map(e => {
    if (!e || !id(e.id) || KR_KAT.indexOf(e.kat) < 0 || !(e.at > 1.7e12)) return null;
    const u = {id: e.id, kat: e.kat, at: Math.round(e.at), ...krMsg(e)}; u.tag = "kira-" + e.id; return u;
  }).filter(Boolean);
  return {h: olText(p.h, 24), regler, datum};
}
// Kvittona i loggen: vilka k som finns, och senaste dag per början av k (sk:borsta: → 2026-12-01).
async function krKvitton(env, dag, bak){
  const man = [], start = new Date(Date.parse(dag + "T12:00:00Z") - Math.min(bak, 185) * 864e5);
  for (let d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1)); d.toISOString().slice(0, 7) <= dag.slice(0, 7) && man.length < 8; d.setUTCMonth(d.getUTCMonth() + 1)) man.push(d.toISOString().slice(0, 7));
  const docs = await Promise.all(man.flatMap(m => KR_VEM.map(v => krLas(env, "kira:d:" + v + ":" + m))));
  const sist = new Map();
  for (const doc of docs) for (const x of (Array.isArray(doc.p) ? doc.p : [])){ const f = sist.get(x.i); if (!f || x.ts > f.ts) sist.set(x.i, x); }
  const finns = new Set();
  for (const x of sist.values()) if (!x.x && typeof x.k === "string") finns.add(x.k);
  return finns;
}
function krKlar(om, finns, dag){                                   // true = redan gjort, ingen notis
  if (om.k) return finns.has(om.k.replace("{dag}", dag));
  let senast = om.fran || "";
  for (const k of finns) if (k.startsWith(om.p)){ const d = k.slice(om.p.length, om.p.length + 10); if (/^20\d\d-\d\d-\d\d$/.test(d) && d > senast) senast = d; }
  return !!senast && krDagar(senast, dag) < om.dagar;
}
async function krTick(env, nu){
  if (!env.GS) return;
  const P = await krLas(env, "kira:push");
  if (!P.plan || !P.enh || !Object.keys(P.enh).length) return;
  const lok = krLokal(nu), min = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  // En notis går i sin egen minut. Missades den minuten skickas den i efterhand, men först från tredje minuten:
  // KV kan visa ett upp till en minut gammalt kira:sant, och då hade samma notis annars kunnat komma två gånger.
  const vanta = m => m >= 1 && m < 3;
  const regler = P.plan.regler.filter(r => { const m = lok.min - min(r.tid); return m >= 0 && m < KR_FONSTER && !vanta(m); });
  const datum = P.plan.datum.filter(e => { const m = Math.floor((nu - e.at) / 60e3); return e.at <= nu + 20e3 && m < KR_FONSTER && !vanta(m); });
  if (!regler.length && !datum.length) return;
  let S = null; try { S = await env.GS.get("kira:sant", "json"); } catch(e){}
  if (!S || S.dag !== lok.dag) S = {dag: lok.dag, r: {}, d: (S && S.d) || {}};
  S.r = S.r || {}; S.d = S.d || {};
  const nyaR = regler.filter(r => !S.r[r.id]), nyaD = datum.filter(e => !S.d[e.id]);
  if (!nyaR.length && !nyaD.length) return;
  nyaR.forEach(r => { S.r[r.id] = 1; }); nyaD.forEach(e => { S.d[e.id] = nu; });
  for (const k of Object.keys(S.d)) if (nu - S.d[k] > 2 * 864e5) delete S.d[k];
  await env.GS.put("kira:sant", JSON.stringify(S));                  // först, så att ingen notis kan komma två gånger
  const medOm = nyaR.filter(r => r.om);
  const finns = medOm.length ? await krKvitton(env, lok.dag, Math.max(1, ...medOm.map(r => r.om.dagar || 1))) : new Set();
  const ska = nyaR.filter(r => !r.om || !krKlar(r.om, finns, lok.dag));
  const lista = [], grupper = {};
  for (const r of ska){
    if (r.grupp) (grupper[r.kat + "|" + r.grupp] = grupper[r.kat + "|" + r.grupp] || []).push(r);
    else lista.push({kat: r.kat, msg: {title: r.title, body: r.body, url: r.url, tag: r.tag}});
  }
  for (const g of Object.keys(grupper)){
    const l = grupper[g], namn = l.map(r => r.kort || r.title);
    lista.push({kat: l[0].kat, msg: {title: l[0].grupp, body: namn.length > 1 ? namn.slice(0, -1).join(", ") + " och " + namn[namn.length - 1] : namn[0], url: l[0].url, tag: "kira-g-" + l[0].kat}});
  }
  for (const e of nyaD) lista.push({kat: e.kat, msg: {title: e.title, body: e.body, url: e.url, tag: e.tag}});
  if (lista.length) await krSkicka(env, P, () => true, lista);
}
// En bild till albumet eller en film till veterinären: formulär med nyckel, vem, id, typ (bild/film), mime,
// tl (var den lilla bilden slutar) och fil (liten bild + stor bild eller film). Hundvakten får bara spara filmer.
async function krBildSpara(request, env, json){
  let fd; try { fd = await request.formData(); } catch(e){ return json({error: "form"}, 400); }
  const k = fd.get("k"), vem = fd.get("vem"), id = fd.get("id"), tl = Number(fd.get("tl")), fil = fd.get("fil"), film = fd.get("typ") === "film";
  const mime = film ? String(fd.get("mime") || "").split(";")[0].trim() : "image/jpeg";
  const roll = await krRoll(env, k), vakt = roll === "vakt";
  if (!roll) return json({error: "nyckel", ki: KR_V}, 403);
  if (!vakt && (KR_VEM.indexOf(vem) < 0 || vem === "h")) return json({error: "vem"}, 400);
  if (vakt && (!film || String(id)[0] !== "m")) return json({error: "vakt", ki: KR_V}, 403);
  if (!krBildId(id) || id[0] !== (film ? "m" : "a") || !fil || typeof fil === "string" || typeof fil.arrayBuffer !== "function") return json({error: "bild"}, 400);
  if (film && !/^video\/(mp4|webm|quicktime)$/.test(mime)) return json({error: "bild"}, 400);
  if (fil.size > (film ? KR_BILD.film : KR_BILD.max)) return json({error: "stor"}, 413);
  const u = new Uint8Array(await fil.arrayBuffer());
  if (!(tl >= 200 && tl <= KR_BILD.tumme && tl <= u.length - 200) || !krJpeg(u, 0) || !(film ? krVideo(u, tl) : krJpeg(u, tl))) return json({error: "bild"}, 400);
  try { await env.GS.put("kira:bild:" + id, u, {metadata: film ? {tl, vem: vakt ? "h" : vem, t: Date.now(), typ: "film", mime} : {tl, vem, t: Date.now()}}); } catch(e){ return json({error: "snabbt"}, 429); }
  return json({ok: true, ki: KR_V});
}
async function kiraApi(request, env, ctx, url, json){
  if (!env.GS) return json({error: "kv"}, 503);
  const path = url.pathname;
  if (path === "/kira/pushnyckel" && request.method === "GET") return json({ki: KR_V, key: (await vapid(env)).pub});
  if (request.method !== "POST") return json({error: "metod"}, 405);
  if (path === "/kira/bild/spara") return krBildSpara(request, env, json);
  let b = {};
  try { const t = await request.text(); if (t.length > 9e5) return json({error: "stor"}, 413); b = JSON.parse(t || "{}"); } catch(e){ return json({error: "json"}, 400); }
  if (path === "/kira/nfc"){ const r = await krNfc(env, b, ctx); return json(r[1], r[0]); }
  const roll = b ? await krRoll(env, b.k) : "", vakt = roll === "vakt", vet = roll === "vet";
  if (!roll) return json({error: "nyckel", ki: KR_V}, 403);
  const vem = vakt ? "h" : vet ? "v" : KR_VEM.indexOf(b.vem) >= 0 && b.vem !== "h" ? b.vem : "";
  if (!vem) return json({error: "vem"}, 400);
  if (vakt && ["/kira/synk", "/kira/push", "/kira/bild/hamta", "/kira/bild/bort"].indexOf(path) < 0) return json({error: "vakt", ki: KR_V}, 403);
  if (vet && ["/kira/synk", "/kira/bild/hamta"].indexOf(path) < 0) return json({error: "vet", ki: KR_V}, 403);   // veterinären läser bara
  const enhet = typeof b.d === "string" && /^[a-z0-9]{16,40}$/.test(b.d) ? (await sha("kira-enhet:" + b.d)).slice(0, 16) : "";
  const nu = Date.now();

  if (path === "/kira/bild/hamta"){                                // s: "t" = den lilla bilden, annars den stora
    if (!krBildId(b.id)) return json({error: "bild"}, 400);
    let v = null; try { v = await env.GS.getWithMetadata("kira:bild:" + b.id, {type: "arrayBuffer", cacheTtl: 86400}); } catch(e){}
    if (!v || !v.value || (vakt && !(v.metadata && v.metadata.vem === "h")) || (vet && !(v.metadata && v.metadata.typ === "film"))) return json({error: "saknas"}, 404);   // hundvakten ser bara sina egna filmer, veterinären bara filmerna
    const u = new Uint8Array(v.value), m = v.metadata || {}, tl = Number(m.tl) || 0, ok = tl > 0 && tl < u.length, liten = b.s === "t" && ok;
    return new Response(liten ? u.subarray(0, tl) : u.subarray(ok ? tl : 0),
      {headers: {"Access-Control-Allow-Origin": APP, "Vary": "Origin", "Content-Type": !liten && m.typ === "film" && m.mime ? m.mime : "image/jpeg", "Cache-Control": "private, max-age=31536000, immutable"}});
  }
  if (path === "/kira/bild/bort"){
    if (!krBildId(b.id)) return json({error: "bild"}, 400);
    if (vakt){                                                     // hundvakten får bara ta bort sina egna filmer
      let egen = false;
      try { const l = await env.GS.list({prefix: "kira:bild:" + b.id}); egen = l.keys.some(x => x.name === "kira:bild:" + b.id && x.metadata && x.metadata.vem === "h"); } catch(e){}
      if (!egen) return json({error: "vakt", ki: KR_V}, 403);
    }
    try { await env.GS.delete("kira:bild:" + b.id); } catch(e){}
    return json({ok: true, ki: KR_V});
  }
  if (path === "/kira/vetlank"){                                   // familjen skapar eller stänger veterinärens länk
    if (b.stopp){ try { await env.GS.delete("kira:vetlank"); } catch(e){} return json({ok: true, ki: KR_V}); }
    const n = b.ny && typeof b.ny === "object" ? b.ny : {}, dag = krLokal(nu).dag;
    if (typeof n.nyckel !== "string" || !/^[A-Za-z0-9_-]{20,64}$/.test(n.nyckel) || !/^20\d\d-\d\d-\d\d$/.test(n.till || "") || n.till < dag || krDagar(dag, n.till) > 31) return json({error: "vet"}, 400);
    try { await env.GS.put("kira:vetlank", JSON.stringify({h: await sha(n.nyckel), namn: olText(n.namn, 40), till: n.till, av: vem, t: nu})); } catch(e){ return json({error: "snabbt"}, 429); }
    return json({ok: true, ki: KR_V});
  }
  if (path === "/kira/nfc/nyckel"){                                // familjen skapar eller byter NFC-brickornas nyckel
    if (b.stopp){ try { await env.GS.delete("kira:nfc"); } catch(e){} return json({ok: true, ki: KR_V}); }
    const n = b.ny && typeof b.ny.nyckel === "string" && /^[A-Za-z0-9_-]{20,64}$/.test(b.ny.nyckel) ? b.ny.nyckel : "";
    if (!n) return json({error: "nfc"}, 400);
    try { await env.GS.put("kira:nfc", JSON.stringify({h: await sha(n), av: vem, t: nu})); } catch(e){ return json({error: "snabbt"}, 429); }
    return json({ok: true, ki: KR_V});
  }
  if (path === "/kira/vakt"){                                      // familjen skapar eller stänger hundvaktens nyckel
    if (b.stopp){ try { await env.GS.delete("kira:vakt"); } catch(e){} return json({ok: true, ki: KR_V}); }
    const n = b.ny && typeof b.ny === "object" ? b.ny : {};
    if (typeof n.nyckel !== "string" || !/^[A-Za-z0-9_-]{20,64}$/.test(n.nyckel) || (n.till && !/^20\d\d-\d\d-\d\d$/.test(n.till))) return json({error: "vakt"}, 400);
    try { await env.GS.put("kira:vakt", JSON.stringify({h: await sha(n.nyckel), namn: olText(n.namn, 30), till: n.till || "", av: vem, t: nu})); } catch(e){ return json({error: "snabbt"}, 429); }
    return json({ok: true, ki: KR_V});
  }

  if (path === "/kira/synk"){
    const ut = {ki: KR_V, t: nu, delar: {}};
    const slots = KR_VEM.filter(x => x === vem || (Array.isArray(b.slots) && b.slots.indexOf(x) >= 0));
    const forra = (() => { const d = new Date(Date.parse(krLokal(nu).dag.slice(0, 7) + "-15T12:00:00Z")); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })();
    const vaktDel = del => del === "bas" || (del !== "album" && del >= forra);   // hundvakten: basen, den här och förra månaden
    const tolv = (() => { const d = new Date(Date.parse(krLokal(nu).dag.slice(0, 7) + "-15T12:00:00Z")); d.setUTCMonth(d.getUTCMonth() - 12); return d.toISOString().slice(0, 7); })();
    const vetDel = del => del === "bas" || (del !== "album" && del >= tolv);           // veterinären: basen och ett år bakåt
    const delar = b.delar && typeof b.delar === "object" ? Object.keys(b.delar).filter(krDel).filter(d => (!vakt || vaktDel(d)) && (!vet || vetDel(d))).slice(0, 8) : [];
    let skrev = false;
    for (const del of delar){
      const q = b.delar[del] || {}, har = q.har && typeof q.har === "object" ? q.har : {}, max = KR_MAX[del] || KR_MAX.man;
      const docs = await Promise.all(slots.map(x => krLas(env, "kira:d:" + x + ":" + del)));
      const egen = vet ? {p: []} : docs[slots.indexOf(vem)], fore = Array.isArray(egen.p) ? egen.p : [];
      const ren = l => (Array.isArray(l) ? l : []).map(x => krPost(x, del)).filter(x => x && (!vakt || (del !== "bas" && KR_VAKT_SKRIV.has(x.t))));
      const svar = {r: {}, docs: {}, ok: true};
      let S = fore, andrat = false;
      if (vet){}                                                   // veterinären skriver aldrig
      else if (Array.isArray(q.hel)){
        const m = new Map(); for (const x of ren(q.hel)){ const f = m.get(x.i); if (!f || x.ts >= f.ts) m.set(x.i, x); }
        S = [...m.values()]; andrat = krSumma(S) !== krSumma(fore);
      } else if ((Array.isArray(q.ny) && q.ny.length) || (Array.isArray(q.bort) && q.bort.length)){
        const m = new Map(fore.map(x => [x.i, x]));
        for (const x of ren(q.ny)){ const f = m.get(x.i); if (!f || x.ts > f.ts){ m.set(x.i, x); andrat = true; } }
        for (const i of (Array.isArray(q.bort) ? q.bort : [])) if (typeof i === "string" && m.delete(i)) andrat = true;
        S = [...m.values()];
      }
      if (S.length > max) S = S.sort((x, y) => x.ts - y.ts).slice(-max);
      if (!vet && !Array.isArray(q.hel) && typeof q.sum === "string" && krSumma(S) !== q.sum){ svar.ok = false; svar.egen = {r: egen.r || 0, p: fore}; }
      else if (andrat){
        const d = {r: egen.r || 0, n: egen.n, p: S}, f = await krSpara(env, "kira:d:" + vem + ":" + del, d);
        if (f){ svar.ok = false; svar.fel = f; } else { egen.r = d.r; skrev = true; }
      }
      slots.forEach((x, i) => {
        svar.r[x] = docs[i].r || 0;
        if (x !== vem && docs[i].r && docs[i].r !== har[x]) svar.docs[x] = {r: docs[i].r, p: (Array.isArray(docs[i].p) ? docs[i].p : []).filter(p => vakt ? krVaktLas(p) : vet ? krVetLas(p) : true)};
      });
      ut.delar[del] = svar;
    }
    if (b.lista){                                                  // alla delar, och hur nya de är per person (r)
      try {
        const l = await env.GS.list({prefix: "kira:d:"}), r = {};
        for (const x of l.keys){ const [, , v, del] = x.name.split(":"); if (!krDel(del) || KR_VEM.indexOf(v) < 0 || (vakt && !vaktDel(del)) || (vet && !vetDel(del))) continue; (r[del] = r[del] || {})[v] = Number(x.metadata && x.metadata.r) || 0; }
        ut.lista = Object.keys(r); ut.rlista = r;
      } catch(e){ ut.lista = []; }
    }
    if (skrev && Array.isArray(b.notis) && b.notis.length){        // det som just hände, till de andra mobilerna
      const lista = b.notis.slice(0, 3).filter(x => x && KR_KAT.indexOf(x.kat) >= 0).map(x => ({kat: x.kat, msg: krMsg(x)})).filter(x => x.msg.title);
      if (lista.length){
        const jobb = krLas(env, "kira:push").then(P => krSkicka(env, P, id => id !== enhet, lista)).catch(() => {});
        if (ctx && ctx.waitUntil) ctx.waitUntil(jobb); else await jobb;
      }
    }
    return json(ut);
  }

  if (path === "/kira/push"){
    const P = await krLas(env, "kira:push");
    P.enh = P.enh && typeof P.enh === "object" ? P.enh : {};
    const vill = v => { const u = {}; for (const k of KR_KAT){ const n = v && v[k]; u[k] = n === 1 || n === 2 ? n : 0; } return u; };
    let andrat = false;
    if (b.sub && enhet){
      const s = b.sub, e = String(s.endpoint || ""), kk = s.keys || {};
      if (e.length > 600 || !OL_PUSHVARD.test(e) || !/^[A-Za-z0-9_-]{80,100}$/.test(kk.p256dh || "") || !/^[A-Za-z0-9_-]{16,32}$/.test(kk.auth || "")) return json({error: "sub"}, 400);
      P.enh[enhet] = {vem, e, k: kk.p256dh, a: kk.auth, vill: vill(b.vill), t: nu};
      const ids = Object.keys(P.enh).sort((x, y) => (P.enh[x].t || 0) - (P.enh[y].t || 0));
      while (ids.length > KR_ENHETER) delete P.enh[ids.shift()];
      andrat = true;
    } else if (b.av && enhet && P.enh[enhet]){ delete P.enh[enhet]; andrat = true; }
    else if (b.vill && enhet && P.enh[enhet]){ P.enh[enhet].vill = vill(b.vill); P.enh[enhet].vem = vem; andrat = true; }
    if (!vakt && b.lage && KR_VEM.indexOf(b.lage.hos) >= 0 && (!P.lage || P.lage.hos !== b.lage.hos)){ P.lage = {hos: b.lage.hos, t: nu}; andrat = true; }
    if (!vakt && b.plan && typeof b.plan === "object"){ const pl = krPlan(b.plan); if (pl.h && (!P.plan || P.plan.h !== pl.h)){ P.plan = pl; andrat = true; } }
    if (andrat){ const f = await krSpara(env, "kira:push", P); if (f) return json({error: f, ki: KR_V}, 429); }
    let test = null;
    if (b.test && enhet && P.enh[enhet]){
      const x = P.enh[enhet];
      test = await push(env, {endpoint: x.e, keys: {p256dh: x.k, auth: x.a}}, {title: "Kira säger hej", body: "Notiserna fungerar på den här mobilen.", url: "./", tag: "kira-test"}, 600).catch(() => 0);
    }
    const folk = [...new Set(Object.values(P.enh).map(x => x.vem).filter(v => KR_VEM.indexOf(v) >= 0 && v !== "h"))];   // vilka i familjen som har notiser på
    return json({ki: KR_V, h: P.plan ? P.plan.h : "", hos: P.lage ? P.lage.hos : "", pa: !!(enhet && P.enh[enhet]), antal: Object.keys(P.enh).length, folk, test});
  }
  return json({error: "okand"}, 404);
}
// 12) Listan (GymSchema/listan/): appen lämnar larmen för de närmaste dagarna här varje gång något med klockslag ändras.
//     Bockar Filip av en sak skickar appen en ny lista utan den. Det som står på larmet är låst i mobilen innan det
//     kommer hit: här syns bara när det ska skickas (at), och mobilen låser upp texten (c) när notisen kommer fram.
//     Egen prenumeration och egna nycklar, så de andra apparnas notiser påverkas inte. Samma web push och VAPID-nyckel.
const LI_V = 1, LI_MAX = 120, LI_TEXT = 1400;
async function liApi(request, env, path, json){
  if (!env.GS) return json({error: "kv"}, 503);
  if (path === "/listan/nyckel" && request.method === "GET") return json({li: LI_V, key: (await vapid(env)).pub});
  if (request.method !== "POST") return json({error: "method"}, 405);
  let b = {}; try { b = JSON.parse((await request.text()).slice(0, 250000)) || {}; } catch(e){}
  const key = request.headers.get("X-GS-Key") || "";
  if (key.length < 20) return json({error: "key"}, 400);
  const kh = await sha(key), cfg = await env.GS.get("li:cfg", "json"), k = b.sub && b.sub.keys;
  const sub = b.sub && typeof b.sub.endpoint === "string" && /^https:\/\//.test(b.sub.endpoint) && k && k.p256dh && k.auth ? {endpoint: b.sub.endpoint, keys: {p256dh: String(k.p256dh), auth: String(k.auth)}} : null;
  if (cfg && cfg.kh !== kh && !(sub && sub.endpoint === cfg.sub.endpoint) && !(path === "/listan/larm" && sub && b.flytta === true)) return json({error: "upptagen", li: LI_V}, 409);
  if (path === "/listan/larm"){
    if (!sub) return json({error: "sub"}, 400);
    const larm = (Array.isArray(b.larm) ? b.larm : []).filter(e => e && typeof e.at === "number" && typeof e.c === "string" && e.c.length <= LI_TEXT && /^[\w-]+$/.test(e.c) && /^[\w-]{4,40}$/.test(e.id)).slice(0, LI_MAX).map(e => ({id: e.id, at: e.at, c: e.c}));
    await env.GS.put("li:cfg", JSON.stringify({kh, sub, larm}));
    return json({li: LI_V, ok: true, n: larm.length, cron: Number(await env.GS.get("cron")) || 0});
  }
  if (path === "/listan/prov"){
    if (!cfg) return json({error: "av"}, 404);
    const st = await push(env, cfg.sub, {title: "Larmen funkar", body: "Så här säger Listan till när det är dags.", url: "./", tag: "li-prov"});
    if (st === 404 || st === 410) await env.GS.delete("li:cfg");
    return json({li: LI_V, ok: st >= 200 && st < 300, status: st});
  }
  if (path === "/listan/av"){ if (cfg) await env.GS.delete("li:cfg"); return json({li: LI_V, ok: true}); }
  return json({error: "path"}, 404);
}
async function liTick(env){
  if (!env.GS) return;
  const cfg = await env.GS.get("li:cfg", "json");
  if (!cfg || !cfg.sub || !Array.isArray(cfg.larm)) return;
  const nu = Date.now(), dags = cfg.larm.filter(e => e.at <= nu + 20e3 && nu - e.at < 15 * 60e3);
  if (!dags.length) return;
  const sant = (await env.GS.get("li:sant", "json")) || {}, kvar = dags.filter(e => !sant[e.id]);
  if (!kvar.length) return;
  for (const e of kvar){
    const st = await push(env, cfg.sub, {c: e.c, url: "./", tag: e.id});
    if (st === 404 || st === 410){ await env.GS.delete("li:cfg"); return; }
    sant[e.id] = nu;
  }
  for (const k in sant) if (nu - sant[k] > 3 * 864e5) delete sant[k];
  await env.GS.put("li:sant", JSON.stringify(sant));
}
export default {
  async fetch(request, env, ctx){
    const cors = {
      "Access-Control-Allow-Origin": APP,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, sign, t, nonce, Content-Type, X-GS-Key, X-OL-Key",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin"
    };
    const json = (o, status) => new Response(JSON.stringify(o), {status: status || 200, headers: {...cors, "Content-Type": "application/json; charset=utf-8"}});
    if (request.method === "OPTIONS") return new Response(null, {status: 204, headers: cors});
    const url = new URL(request.url);
    if (url.pathname === "/kira/nfc" && request.method === "GET" && env.GS) return krNfcLank(url, env, ctx).catch(() => new Response("Det gick inte", {status: 500}));   // NFC-brickan via Genvägar, utan Origin
    if (request.headers.get("Origin") !== APP) return json({message: "not allowed"}, 403);
    if (url.pathname.startsWith("/push/jm/")) return jmApi(request, env, url.pathname, json);
    if (url.pathname.startsWith("/push/")) return pushApi(request, env, url.pathname, json);
    if (url.pathname === "/onskelista" || url.pathname.startsWith("/onskelista/")) return wishApi(request, env, ctx, url, json).catch(() => json({error: "fel"}, 500));
    if (url.pathname.startsWith("/komihag/")) return kiApi(request, env, ctx, url, json).catch(() => json({error: "fel"}, 500));
    if (url.pathname.startsWith("/listan/")) return liApi(request, env, url.pathname, json).catch(() => json({error: "fel"}, 500));
    if (url.pathname.startsWith("/kira/")) return kiraApi(request, env, ctx, url, json).catch(() => json({error: "fel"}, 500));
    if (!/^\/v1\.1\/devices(\/[A-Za-z0-9_-]+\/(commands|status))?$/.test(url.pathname)) return json({message: "not allowed"}, 403);
    const headers = new Headers();
    for (const h of ["Authorization", "sign", "t", "nonce", "Content-Type"]){
      const v = request.headers.get(h);
      if (v) headers.set(h, v);
    }
    const res = await fetch("https://api.switch-bot.com" + url.pathname, {
      method: request.method,
      headers,
      body: request.method === "POST" ? await request.text() : undefined
    });
    return new Response(await res.text(), {status: res.status, headers: {...cors, "Content-Type": "application/json; charset=utf-8"}});
  },
  async scheduled(event, env, ctx){
    const t = Number(event && event.scheduledTime) || Date.now();
    const p = Promise.all([tick(env, t), olLucka(env, t).catch(() => {}), jmTick(env).catch(() => {}), jmMail(env, t).catch(() => {}), aiFyll(env, t).catch(() => {}), kiTick(env, t).catch(() => {}), krTick(env, t).catch(() => {}), liTick(env).catch(() => {})]);
    ctx.waitUntil(p); await p;
  }
};
