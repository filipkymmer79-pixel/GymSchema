#!/usr/bin/env python3
"""Jobbmotorn: notiserna om nya mejl till workern (jobb/notis.json).

Användning:  JM_KEY=<nyckel> python3 jobb/tools/notis.py notiser.json jobb/notis.json

notiser.json: {"items": [{"id": "<gmail-id>", "at": <ms>, "title": "Svar från …", "body": "…"}]}

Texten krypteras (AES-256-GCM) med en nyckel som räknas fram ur appens nyckel: SHA-256 av "jobbmotorn-notis:" + nyckeln.
Appen ger workern bara den framräknade nyckeln, så workern kan läsa notiserna men inte jobben eller mejlen i data.enc och mail.enc.
"""
import base64, hashlib, json, os, sys, time

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

AAD = b"jobbmotorn-notis-v1"


def b64u(b):
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def main():
    if len(sys.argv) != 3:
        sys.exit("användning: JM_KEY=<nyckel> python3 notis.py notiser.json notis.json")
    k = os.environ.get("JM_KEY", "").strip()
    if len(k) < 40:
        sys.exit("JM_KEY saknas eller är fel")
    nk = hashlib.sha256(("jobbmotorn-notis:" + k).encode("utf-8")).digest()
    with open(sys.argv[1], encoding="utf-8") as f:
        data = json.load(f)
    items = [{"id": str(i.get("id", ""))[:60], "at": int(i.get("at") or 0), "title": str(i.get("title", ""))[:90], "body": str(i.get("body", ""))[:300]}
             for i in data.get("items", []) if i and i.get("id")][:8]
    raw = json.dumps({"items": items}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    iv = os.urandom(12)
    ct = AESGCM(nk).encrypt(iv, raw, AAD)
    with open(sys.argv[2], "w", encoding="utf-8") as f:
        json.dump({"v": 1, "at": int(time.time() * 1000), "iv": b64u(iv), "ct": b64u(ct)}, f)
    print("ok:", len(items), "notiser")


if __name__ == "__main__":
    main()
