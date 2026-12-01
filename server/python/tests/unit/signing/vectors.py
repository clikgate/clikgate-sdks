"""The signing vector files and the vector keys, shared by the signing tests."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Dict

from clikgate.signing._core.keys import PublicKey, SigningKey, local_signing_key, make_secret_key

# The shared vector files; CLIKGATE_SIGNING_VECTORS names another copy of them (to check against a given version)
VECTOR_DIR = Path(os.environ.get("CLIKGATE_SIGNING_VECTORS") or Path(__file__).resolve().parents[4] / "conformance" / "vectors" / "signing")
NOW = 1796083260
ORG = "org_01JE0000000000000000000000"


def vectors(name: str) -> Any:
    return json.loads((VECTOR_DIR / name).read_text(encoding="utf-8"))


class VectorKey:
    def __init__(self, item: Dict[str, Any]) -> None:
        self.name: str = item["name"]
        self.role: str = item["role"]
        self.algorithm: str = item["algorithm"]
        self.secret = bytes.fromhex(item["secret_hex"])
        self.secret_text: str = "".join(item["secret_parts"])
        self.signing_key: SigningKey = local_signing_key(make_secret_key(self.role, self.algorithm, self.secret))
        self.public_key: PublicKey = self.signing_key.public_key


KEYS: Dict[str, VectorKey] = {item["name"]: VectorKey(item) for item in vectors("keys.json")["keys"]}


def key(name: str) -> VectorKey:
    return KEYS[name]
