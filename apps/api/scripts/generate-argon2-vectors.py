"""Regenerates test/fixtures/argon2-reference-vectors.json with libargon2.

Run with the version recorded in the fixture (argon2-cffi wraps the reference C
implementation of Argon2):

    python3 -m venv /tmp/argon2-venv && /tmp/argon2-venv/bin/pip install argon2-cffi==25.1.0
    /tmp/argon2-venv/bin/python scripts/generate-argon2-vectors.py

The application never runs this; the vectors are committed so tests need no Python.
Passwords are hashed as raw UTF-8 bytes, which is what other systems do.
"""
import json, os, random, sys
import argon2
from argon2.low_level import Type, hash_secret

rng = random.Random(20261217)
vectors = []

def add(label, password, salt_len, tag_len, m, t, p, want_chars=""):
    # Draw salts until the encoding contains the requested Base64 characters.
    for _ in range(100000):
        salt = bytes(rng.randrange(256) for _ in range(salt_len))
        encoded = hash_secret(password.encode(), salt, t, m, p, tag_len, Type.ID).decode()
        salt_b64, tag_b64 = encoded.split("$")[-2:]
        if all(c in salt_b64 or c in tag_b64 for c in want_chars):
            vectors.append({"label": label, "password": password, "hash": encoded})
            return
    sys.exit(f"could not produce {label}")

add("default shape, 16-byte salt, 32-byte tag", "correct horse battery", 16, 32, 19456, 2, 1)
add("both + and / present", "plus/slash mix 123", 16, 32, 1024, 1, 1, "+/")
add("only + present", "plus only password 1", 16, 32, 1024, 1, 1, "+")
add("only / present", "slash only password 1", 16, 32, 1024, 1, 1, "/")
add("8-byte salt", "short salt password", 8, 32, 1024, 1, 1)
add("32-byte salt", "long salt password 12", 32, 32, 1024, 1, 1)
add("16-byte tag", "short tag password 12", 16, 16, 1024, 1, 1)
add("64-byte tag", "long tag password 123", 16, 64, 1024, 1, 1)
add("salt length not a multiple of 3 (11 bytes)", "eleven byte salt pw", 11, 32, 1024, 1, 1)
add("4 lanes, 3 passes, 64 MiB (RFC 9106 low-memory profile)", "rfc9106 low memory pw", 16, 32, 65536, 3, 4)
add("non-ASCII, already NFC", "pässwörd-日本語-🔐-ok", 16, 32, 1024, 1, 1)

out = {
    "generator": f"argon2-cffi {argon2.__version__} (libargon2 API {argon2.low_level.ARGON2_VERSION})",
    "note": "Passwords are hashed as raw UTF-8 bytes, without normalisation.",
    "vectors": vectors,
}
path = os.path.join(os.path.dirname(__file__), "..", "test", "fixtures", "argon2-reference-vectors.json")
with open(path, "w") as f:
    json.dump(out, f, indent=2, ensure_ascii=False)
    f.write("\n")
print(f"wrote {len(vectors)} vectors")
