#!/usr/bin/env python3
"""Allt bra: låser innehållet och bilderna till filerna som appen läser.

Användning:  BRA_K=<nyckel> python3 bra/tools/las.py innehall.json bilder/s bilder/l bilder/f bra/

Nyckeln är 16 slumpbyte i base64url utan "=" (22 tecken). Den finns bara i Filips länk, efter #k=, och i hans telefon.
Klartexten (innehall.json och bilderna) läggs aldrig i repot. Byt inte nyckel, för då slutar länken att fungera.
Format: IV (12 byte) + AES-128-GCM (chiffertext + tagg). Bildpaketen är längden på registret (uint32, little endian),
registret som JSON {namn: [plats, längd]} och sedan alla webp-filer efter varandra.
"""
import base64, json, os, struct, sys
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


def nyckel():
    s = os.environ.get("BRA_K", "").strip()
    k = base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))
    if len(k) != 16:
        sys.exit("BRA_K saknas eller är fel")
    return k


def las(k, b):
    iv = os.urandom(12)
    return iv + AESGCM(k).encrypt(iv, b, None)


def packa(mapp):
    reg, delar, n = {}, [], 0
    for f in sorted(os.listdir(mapp)):
        if f.endswith(".webp"):
            b = open(os.path.join(mapp, f), "rb").read()
            reg[f[:-5]] = [n, len(b)]
            delar.append(b)
            n += len(b)
    h = json.dumps(reg, separators=(",", ":")).encode()
    return struct.pack("<I", len(h)) + h + b"".join(delar)


if __name__ == "__main__":
    if len(sys.argv) != 6:
        sys.exit(__doc__)
    k, (inn, s, l, f, ut) = nyckel(), sys.argv[1:]
    data = json.dumps(json.load(open(inn, encoding="utf-8")), ensure_ascii=False, separators=(",", ":")).encode()
    for namn, b in (("data.enc", data), ("s.enc", packa(s)), ("l.enc", packa(l)), ("f.enc", packa(f))):
        open(os.path.join(ut, namn), "wb").write(las(k, b))
        print(namn, len(b) // 1024, "kB")
