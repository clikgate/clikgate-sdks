"""What the key vault adapters share: the network, the clock and the environment, and how a vault's key becomes a
signing key. Every answer is checked with the key's public half before it is used (by the signer)."""

from __future__ import annotations

import base64
import json
import threading
from typing import Any, Callable, Dict, Generic, Mapping, Optional, Tuple, TypeVar

from clikgate.signing._core._util import Secret, refuse_copy, sha256
from clikgate.signing._core.http import Fetch, HttpResponse
from clikgate.signing._core.keys import PublicKey, SigningKey, low_s, make_public_key
from clikgate.signing._core.signature import ecdsa_der_to_raw

T = TypeVar("T")


class VaultError(RuntimeError):
    """A vault answered something that can't be used. The message says what, never a credential."""


class VaultSeams:
    """The network, the environment (kept hidden), the clock (milliseconds) and file reading."""

    __slots__ = ("_env", "fetch", "now", "read_file")

    def __init__(self, fetch: Fetch, env: Mapping[str, str], now: Callable[[], int], read_file: Callable[[str], str]) -> None:
        self.fetch = fetch
        self._env = Secret(dict(env))
        self.now = now
        self.read_file = read_file

    @property
    def env(self) -> Dict[str, str]:
        value: Dict[str, str] = self._env.reveal()
        return value

    def __repr__(self) -> str:
        return "VaultSeams()"

    __reduce__ = __reduce_ex__ = refuse_copy("VaultSeams")


def json_of(response: HttpResponse, what: str) -> Dict[str, Any]:
    text = response.text()
    if not 200 <= response.status < 300:
        reason = ""
        try:
            body = json.loads(text)
            error = body.get("error") if isinstance(body, dict) else None
            found = (
                (error.get("status") if isinstance(error, dict) else None)
                or (error.get("code") if isinstance(error, dict) else None)
                or (body.get("__type") if isinstance(body, dict) else None)
                or ""
            )
            reason = f" ({found[:80]})" if isinstance(found, str) and found else ""
        except Exception:
            reason = ""
        raise VaultError(f"{what} answered {response.status}{reason}")
    try:
        value = json.loads(text)
        if isinstance(value, dict):
            return value
    except ValueError:
        pass
    raise VaultError(f"{what} didn't answer JSON")


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def from_b64(text: Any) -> bytes:
    try:
        return base64.b64decode(text if isinstance(text, str) else "")
    except ValueError:
        return b""


class Cached(Generic[T]):
    """A token or credentials, asked again shortly before they run out. The value is kept hidden."""

    __slots__ = ("_held", "_load", "_lock", "_margin", "_now")

    def __init__(self, load: Callable[[], Tuple[T, int]], now: Callable[[], int], margin_ms: int = 120_000) -> None:
        self._load = load
        self._now = now
        self._margin = margin_ms
        self._held: Optional[Secret] = None
        self._lock = threading.Lock()

    def __call__(self) -> T:
        with self._lock:
            if self._held is not None:
                value, expires_at = self._held.reveal()
                if self._now() < expires_at - self._margin:
                    return value  # type: ignore[no-any-return]
            value, expires_at = self._load()
            self._held = Secret((value, expires_at))
            return value

    def __repr__(self) -> str:
        return "Cached(<hidden>)"

    __reduce__ = __reduce_ex__ = refuse_copy("Cached")


class VaultKey(SigningKey):
    """The signing key of a vault key. ``sign_raw`` gets the signing input (Ed25519) or its SHA-256 (P-256) and
    returns the vault's answer as it came: 64 raw bytes, or DER for ECDSA."""

    __slots__ = ("_sign_raw", "algorithm", "public_key", "source")

    def __init__(
        self, source: str, role: str, algorithm: str, public_bytes: bytes, sign_raw: Callable[[bytes], Tuple[bytes, bool]]
    ) -> None:
        self.public_key: PublicKey = make_public_key(role, algorithm, public_bytes)
        self.source = source
        self.algorithm = algorithm
        self._sign_raw = sign_raw

    def sign(self, data: bytes) -> bytes:
        signature, der = self._sign_raw(data if self.algorithm == "ed25519" else sha256(data))
        if self.algorithm == "ed25519":
            return signature
        raw = ecdsa_der_to_raw(signature) if der else signature
        if raw is None or len(raw) != 64:
            raise VaultError(f"{self.source} returned a signature that can't be read")
        return low_s(raw)

    def __repr__(self) -> str:
        return f"SigningKey(key_id={self.public_key.key_id!r}, role={self.public_key.role!r}, source={self.source!r})"

    __reduce__ = __reduce_ex__ = refuse_copy("SigningKey")
    __copy__ = __deepcopy__ = refuse_copy("SigningKey")


def read_spki(key: Any) -> Tuple[str, bytes]:
    """An Ed25519 or P-256 public key from DER bytes or PEM text, as (algorithm, raw bytes)."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec, ed25519

    try:
        loaded = (
            serialization.load_pem_public_key(key.encode("utf-8"))
            if isinstance(key, str)
            else serialization.load_der_public_key(bytes(key))
        )
    except (ValueError, TypeError):
        raise VaultError("the key vault key is not an Ed25519 or P-256 signing key") from None
    if isinstance(loaded, ed25519.Ed25519PublicKey):
        return "ed25519", loaded.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    if isinstance(loaded, ec.EllipticCurvePublicKey) and isinstance(loaded.curve, ec.SECP256R1):
        numbers = loaded.public_numbers()
        return "p256", numbers.x.to_bytes(32, "big") + numbers.y.to_bytes(32, "big")
    raise VaultError("the key vault key is not an Ed25519 or P-256 signing key")
