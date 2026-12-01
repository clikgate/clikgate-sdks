"""Signing keys as text: ``cgsk_<role>_…`` for a secret key, ``cgpk_<role>_…`` for a public key, each with its
algorithm and a checksum inside, plus the key ID every signature names. No message here ever holds a key."""

from __future__ import annotations

import re
from typing import Any, Callable, Optional, Tuple

from ._util import Secret, base32_decode, base32_encode, constant_time_equal, refuse_copy, sha256

KEY_ROLES = ("live", "backup", "test")
_ALGORITHM_ID = {"ed25519": 1, "p256": 2}
_ALGORITHM_BY_ID = {1: "ed25519", 2: "p256"}
_SECRET_BYTES = {"ed25519": 32, "p256": 32}
_PUBLIC_BYTES = {"ed25519": 32, "p256": 64}
_CHECKSUM_BYTES = 4
_KEY_ID_BYTES = 10

P256_ORDER = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551

_TEXT = re.compile(r"cg(sk|pk)_(live|backup|test)_([a-z2-7]+)")


class MissingCryptoError(RuntimeError):
    """The ``cryptography`` package isn't installed."""

    def __init__(self) -> None:
        super().__init__("Message signing needs the cryptography package: pip install 'clikgate[signing]'")


def crypto() -> Any:
    """The parts of ``cryptography`` the core uses, imported when first needed."""
    try:
        from cryptography.exceptions import InvalidSignature
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import ec, ed25519, utils
    except ImportError:  # pragma: no cover - depends on the environment
        raise MissingCryptoError() from None

    class _Crypto:
        pass

    found = _Crypto()
    found.InvalidSignature = InvalidSignature  # type: ignore[attr-defined]
    found.hashes = hashes  # type: ignore[attr-defined]
    found.ec = ec  # type: ignore[attr-defined]
    found.ed25519 = ed25519  # type: ignore[attr-defined]
    found.utils = utils  # type: ignore[attr-defined]
    return found


def crypto_available() -> bool:
    try:
        crypto()
        return True
    except MissingCryptoError:
        return False


class KeyTextError(ValueError):
    """A key that can't be read. The message never contains the key. ``code`` says what is wrong."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class PublicKey:
    """A public key: its role, algorithm, bytes (Ed25519: 32; P-256: X then Y), key ID and text."""

    __slots__ = ("algorithm", "bytes", "key_id", "role", "text")

    def __init__(self, role: str, algorithm: str, data: bytes, key_id: str, text: str) -> None:
        self.role = role
        self.algorithm = algorithm
        self.bytes = data
        self.key_id = key_id
        self.text = text

    def __eq__(self, other: object) -> bool:
        return isinstance(other, PublicKey) and (self.role, self.algorithm, self.bytes) == (other.role, other.algorithm, other.bytes)

    def __hash__(self) -> int:
        return hash((self.role, self.algorithm, self.bytes))

    def __repr__(self) -> str:
        return f"PublicKey(role={self.role!r}, algorithm={self.algorithm!r}, key_id={self.key_id!r})"


class SecretKey:
    """A secret key held in memory. Its bytes never show in a repr, ``vars()``, a pickle, a copy or an error."""

    __slots__ = ("_bytes", "algorithm", "role")

    def __init__(self, role: str, algorithm: str, data: bytes) -> None:
        self.role = role
        self.algorithm = algorithm
        self._bytes = Secret(bytes(data))

    @property
    def secret_bytes(self) -> bytes:
        """Ed25519: the 32-byte seed. P-256: the private scalar, 32 bytes, big-endian."""
        value: bytes = self._bytes.reveal()
        return value

    def __eq__(self, other: object) -> bool:
        return (
            isinstance(other, SecretKey)
            and (self.role, self.algorithm) == (other.role, other.algorithm)
            and constant_time_equal(self.secret_bytes, other.secret_bytes)
        )

    __hash__ = None  # type: ignore[assignment]

    def __repr__(self) -> str:
        return f"SecretKey(role={self.role!r}, algorithm={self.algorithm!r})"

    __reduce__ = __reduce_ex__ = refuse_copy("SecretKey")
    __copy__ = __deepcopy__ = refuse_copy("SecretKey")


def _checksum(prefix: str, algorithm: int, key: bytes) -> bytes:
    return sha256(prefix.encode("ascii"), bytes([algorithm]), key)[:_CHECKSUM_BYTES]


def _format(kind: str, role: str, algorithm: str, key: bytes) -> str:
    prefix = f"cg{kind}_{role}_"
    algorithm_id = _ALGORITHM_ID[algorithm]
    return prefix + base32_encode(bytes([algorithm_id]) + key + _checksum(prefix, algorithm_id, key))


def _parse(text: str, kind: str) -> Tuple[str, str, bytes]:
    what = "secret" if kind == "sk" else "public"
    match = _TEXT.fullmatch(text) if isinstance(text, str) else None
    if match is None:
        raise KeyTextError(
            "not_a_key", f"Not a Clikgate signing key: a {what} key starts with cg{kind}_live_, cg{kind}_backup_ or cg{kind}_test_."
        )
    if match.group(1) != kind:
        if kind == "sk":
            raise KeyTextError("secret_key_expected", "This is a public key (cgpk_). A secret key (cgsk_) is needed here.")
        raise KeyTextError(
            "public_key_expected", "This is a secret key (cgsk_). Use the public key (cgpk_) here, and keep the secret key out of it."
        )
    role = match.group(2)
    body = base32_decode(match.group(3))
    if body is None or len(body) < 1 + _CHECKSUM_BYTES:
        raise KeyTextError("invalid_encoding", f"The {what} key isn't complete or has a character changed.")
    algorithm_id = body[0]
    key = body[1 : len(body) - _CHECKSUM_BYTES]
    expected = _checksum(f"cg{kind}_{role}_", algorithm_id, key)
    if not constant_time_equal(expected, body[len(body) - _CHECKSUM_BYTES :]):
        raise KeyTextError("invalid_checksum", f"The {what} key has a typing or copying mistake in it (its checksum doesn't match).")
    algorithm = _ALGORITHM_BY_ID.get(algorithm_id)
    if algorithm is None:
        raise KeyTextError("unknown_algorithm", f"The {what} key uses an algorithm this version doesn't know. Update the Clikgate SDK.")
    if len(key) != (_SECRET_BYTES if kind == "sk" else _PUBLIC_BYTES)[algorithm]:
        raise KeyTextError("invalid_length", f"The {what} key has the wrong length for its algorithm.")
    return role, algorithm, bytes(key)


def key_id(algorithm: str, public_bytes: bytes) -> str:
    """The first 10 bytes of SHA-256(algorithm byte, public key bytes), in base32."""
    return base32_encode(sha256(bytes([_ALGORITHM_ID[algorithm]]), public_bytes)[:_KEY_ID_BYTES])


def public_key_object(algorithm: str, data: bytes) -> Any:
    """The ``cryptography`` key for a public key. Raises :class:`KeyTextError` ``invalid_key`` for a point off the curve."""
    c = crypto()
    try:
        if algorithm == "ed25519":
            return c.ed25519.Ed25519PublicKey.from_public_bytes(data)
        return c.ec.EllipticCurvePublicKey.from_encoded_point(c.ec.SECP256R1(), b"\x04" + data)
    except ValueError:
        raise KeyTextError("invalid_key", "The public key is not a valid key for its algorithm.") from None


def make_public_key(role: str, algorithm: str, data: bytes) -> PublicKey:
    if len(data) != _PUBLIC_BYTES[algorithm]:
        raise KeyTextError("invalid_length", "The public key has the wrong length for its algorithm.")
    if algorithm == "p256":
        public_key_object(algorithm, data)
    copy = bytes(data)
    return PublicKey(role, algorithm, copy, key_id(algorithm, copy), _format("pk", role, algorithm, copy))


def parse_public_key(text: str) -> PublicKey:
    """Reads ``cgpk_<role>_\u2026``. Raises :class:`KeyTextError`."""
    role, algorithm, data = _parse(text, "pk")
    return make_public_key(role, algorithm, data)


def _check_secret(algorithm: str, data: bytes) -> None:
    if len(data) != _SECRET_BYTES[algorithm]:
        raise KeyTextError("invalid_length", "The secret key has the wrong length for its algorithm.")
    if algorithm == "p256":
        scalar = int.from_bytes(data, "big")
        if scalar == 0 or scalar >= P256_ORDER:
            raise KeyTextError("invalid_key", "The secret key is not a valid key for its algorithm.")


def make_secret_key(role: str, algorithm: str, data: bytes) -> SecretKey:
    _check_secret(algorithm, data)
    return SecretKey(role, algorithm, data)


def parse_secret_key(text: str) -> SecretKey:
    """Reads ``cgsk_<role>_\u2026``. Raises :class:`KeyTextError`; the message never contains the key."""
    role, algorithm, data = _parse(text, "sk")
    return make_secret_key(role, algorithm, data)


def format_secret_key(key: SecretKey) -> str:
    _check_secret(key.algorithm, key.secret_bytes)
    return _format("sk", key.role, key.algorithm, key.secret_bytes)


def _private_key_object(key: SecretKey) -> Any:
    c = crypto()
    if key.algorithm == "ed25519":
        return c.ed25519.Ed25519PrivateKey.from_private_bytes(key.secret_bytes)
    return c.ec.derive_private_key(int.from_bytes(key.secret_bytes, "big"), c.ec.SECP256R1())


def _p256_point(public: Any) -> bytes:
    numbers = public.public_numbers()
    return bytes(numbers.x.to_bytes(32, "big") + numbers.y.to_bytes(32, "big"))


def public_key_of(key: SecretKey) -> PublicKey:
    """The public key of a secret key, with the same role."""
    _check_secret(key.algorithm, key.secret_bytes)
    private = _private_key_object(key)
    if key.algorithm == "p256":
        return make_public_key(key.role, "p256", _p256_point(private.public_key()))
    from cryptography.hazmat.primitives import serialization

    raw = private.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return make_public_key(key.role, "ed25519", bytes(raw))


def low_s(signature: bytes) -> bytes:
    """ECDSA signatures have two valid forms; signers write the one with the smaller S."""
    if len(signature) != 64:
        raise KeyTextError("invalid_length", "An ECDSA P-256 signature is 64 bytes.")
    s = int.from_bytes(signature[32:], "big")
    if s <= P256_ORDER >> 1:
        return bytes(signature)
    return bytes(signature[:32]) + (P256_ORDER - s).to_bytes(32, "big")


class SigningKey:
    """Something that signs with one key: a secret key in memory, or a key that stays inside a key vault.
    ``sign`` takes the signing input and returns 64 bytes: Ed25519 over the input, or ECDSA P-256 over its SHA-256
    as R then S, with the smaller S."""

    public_key: PublicKey
    #: Where the key lives, for the start-up line: ``secret key``, ``gcp-kms``, ``aws-kms``, ``azure-kv``.
    source: str

    def sign(self, data: bytes) -> bytes:  # pragma: no cover - interface
        raise NotImplementedError


class LocalSigningKey(SigningKey):
    """A :class:`SigningKey` for a secret key held in memory."""

    __slots__ = ("_sign", "public_key", "source")

    def __init__(self, key: SecretKey) -> None:
        c = crypto()
        private = _private_key_object(key)
        algorithm = key.algorithm

        def sign(data: bytes) -> bytes:
            if algorithm == "ed25519":
                return bytes(private.sign(data))
            der = private.sign(data, c.ec.ECDSA(c.hashes.SHA256()))
            r, s = c.utils.decode_dss_signature(der)
            return low_s(r.to_bytes(32, "big") + s.to_bytes(32, "big"))

        self.public_key = public_key_of(key)
        self.source = "secret key"
        self._sign: Callable[[bytes], bytes] = sign

    def sign(self, data: bytes) -> bytes:
        return self._sign(data)

    def __repr__(self) -> str:
        return f"SigningKey(key_id={self.public_key.key_id!r}, role={self.public_key.role!r}, source='secret key')"

    __reduce__ = __reduce_ex__ = refuse_copy("SigningKey")
    __copy__ = __deepcopy__ = refuse_copy("SigningKey")


def local_signing_key(key: SecretKey) -> SigningKey:
    return LocalSigningKey(key)


def signing_key_of(public_key: PublicKey, source: str, sign: Callable[[bytes], bytes]) -> SigningKey:
    """A :class:`SigningKey` of your own: a public key, where it lives, and a function that signs an input."""
    return _OwnSigningKey(public_key, source, sign)


class _OwnSigningKey(SigningKey):
    __slots__ = ("_sign", "public_key", "source")

    def __init__(self, public_key: PublicKey, source: str, sign: Callable[[bytes], bytes]) -> None:
        self.public_key = public_key
        self.source = source
        self._sign = sign

    def sign(self, data: bytes) -> bytes:
        return self._sign(data)

    def __repr__(self) -> str:
        return f"SigningKey(key_id={self.public_key.key_id!r}, role={self.public_key.role!r}, source={self.source!r})"

    __reduce__ = __reduce_ex__ = refuse_copy("SigningKey")
    __copy__ = __deepcopy__ = refuse_copy("SigningKey")


def is_signing_key(value: Any) -> bool:
    return isinstance(value, SigningKey) or (
        hasattr(value, "public_key")
        and isinstance(getattr(value, "public_key", None), PublicKey)
        and callable(getattr(value, "sign", None))
    )


def maybe_key_id(value: Optional[PublicKey]) -> Optional[str]:
    return None if value is None else value.key_id
