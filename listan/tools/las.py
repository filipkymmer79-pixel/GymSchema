#!/usr/bin/env python3
"""Öppnar och låser innehållet i Listan (listan/data.enc). Nyckeln ges som LISTAN_K och ska aldrig sparas i repot.

  LISTAN_K=… python3 listan/tools/las.py oppna innehall.json    låser upp data.enc till innehall.json (lägg den utanför repot)
  LISTAN_K=… python3 listan/tools/las.py las innehall.json      låser innehall.json till data.enc och höjer ?v= i index.html och sw.js
"""
import base64, hashlib, json, os, re, sys
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
M = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
nyckel = base64.urlsafe_b64decode(os.environ["LISTAN_K"] + "=="); vad, fil = sys.argv[1:3]
if vad == "oppna":
    b = open(os.path.join(M, "data.enc"), "rb").read()
    json.dump(json.loads(AESGCM(nyckel).decrypt(b[:12], b[12:], None)), open(fil, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
elif vad == "las":
    klar = json.dumps(json.load(open(fil, encoding="utf-8")), ensure_ascii=False, separators=(",", ":")).encode()
    v = hashlib.sha256(klar + nyckel).hexdigest()[:10]; iv = hashlib.sha256(b"iv" + klar + nyckel).digest()[:12]
    open(os.path.join(M, "data.enc"), "wb").write(iv + AESGCM(nyckel).encrypt(iv, klar, None))
    for f in ("index.html", "sw.js"):
        p = os.path.join(M, f); s = open(p, encoding="utf-8").read(); s, n = re.subn(r"data\.enc\?v=\w+", "data.enc?v=" + v, s); assert n == 1, f
        if f == "sw.js": s = re.sub(r"const C = 'listan-\w+'", "const C = 'listan-" + hashlib.sha256((v + s).encode()).hexdigest()[:10] + "'", s)
        open(p, "w", encoding="utf-8").write(s)
    print("låst, ny version", v)
