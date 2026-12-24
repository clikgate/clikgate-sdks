"""Signatures: what exactly is signed, and how a signature is checked. A key never signs a document directly; it
signs a short signing input that names the purpose, the key and the SHA-256 of the document."""

from __future__ import annotations

from typing import Any, Dict, Optional

from ._util import base64url_decode, base64url_encode, sha256
from .keys import PublicKey, SigningKey, crypto, public_key_object

SIGNATURE_PURPOSES = ("inapp-message", "revocation", "approval", "setup-check", "inapp-settings", "withdrawal")
_HEADER = "clikgate-signature-v1"

Signature = Dict[str, str]


def signing_input(purpose: str, key_id: str, document: bytes) -> bytes:
    """``clikgate-signature-v1 LF <purpose> LF <key ID> LF <SHA-256 of the document, lowercase hex> LF``"""
    return f"{_HEADER}\n{purpose}\n{key_id}\n{sha256(document).hex()}\n".encode("ascii")


def _verify_bytes(key: PublicKey, data: bytes, signature: bytes) -> bool:
    if len(signature) != 64:
        return False
    try:
        c = crypto()
        public = public_key_object(key.algorithm, key.bytes)
        if key.algorithm == "ed25519":
            public.verify(signature, data)
        else:
            der = c.utils.encode_dss_signature(int.from_bytes(signature[:32], "big"), int.from_bytes(signature[32:], "big"))
            public.verify(der, data, c.ec.ECDSA(c.hashes.SHA256()))
        return True
    except Exception:
        return False


def sign_document(key: SigningKey, purpose: str, document: bytes) -> Signature:
    """Signs a document for a purpose, and checks the signature with the key's public half before returning it."""
    data = signing_input(purpose, key.public_key.key_id, document)
    made = key.sign(data)
    if not isinstance(made, (bytes, bytearray)) or len(made) != 64:
        raise ValueError("the key returned a signature that is not 64 bytes")
    if not _verify_bytes(key.public_key, data, bytes(made)):
        raise ValueError("the key returned a signature that does not verify with its own public key")
    return {"kid": key.public_key.key_id, "sig": base64url_encode(bytes(made))}


def verify_document(key: PublicKey, purpose: str, document: bytes, signature: Any) -> bool:
    """True only when ``signature`` is this key's signature of ``document`` for ``purpose``. Never raises."""
    if not isinstance(signature, dict):
        return False
    kid = signature.get("kid")
    sig = signature.get("sig")
    if not isinstance(kid, str) or not isinstance(sig, str) or kid != key.key_id:
        return False
    data = base64url_decode(sig)
    if data is None:
        return False
    return _verify_bytes(key, signing_input(purpose, key.key_id, document), data)


def ecdsa_der_to_raw(der: bytes) -> Optional[bytes]:
    """An ECDSA signature from strict DER to R then S, 32 bytes each. None for anything else."""
    if len(der) < 8 or len(der) > 72 or der[0] != 0x30 or der[1] != len(der) - 2:
        return None
    out = bytearray(64)
    at = 2
    for part in range(2):
        if at >= len(der) or der[at] != 0x02:
            return None
        if at + 1 >= len(der):
            return None
        length = der[at + 1]
        if length < 1 or length > 33 or at + 2 + length > len(der):
            return None
        value = der[at + 2 : at + 2 + length]
        if value[0] >= 0x80:
            return None
        if value[0] == 0 and length > 1:
            if value[1] < 0x80:
                return None
            value = value[1:]
        if len(value) > 32:
            return None
        start = part * 32 + 32 - len(value)
        out[start : start + len(value)] = value
        at += 2 + length
    return bytes(out) if at == len(der) else None


def ecdsa_raw_to_der(raw: bytes) -> bytes:
    """R then S (64 bytes) to DER."""
    if len(raw) != 64:
        raise ValueError("an ECDSA P-256 signature is 64 bytes")

    def integer(data: bytes) -> bytes:
        start = 0
        while start < len(data) - 1 and data[start] == 0:
            start += 1
        trimmed = data[start:]
        pad = b"\x00" if trimmed[0] >= 0x80 else b""
        return bytes([0x02, len(pad) + len(trimmed)]) + pad + trimmed

    r = integer(raw[:32])
    s = integer(raw[32:])
    return bytes([0x30, len(r) + len(s)]) + r + s
