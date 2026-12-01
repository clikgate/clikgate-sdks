"""Google Cloud KMS: the key stays in KMS; this sends it the signing input (Ed25519) or its SHA-256 (P-256) and
reads the signature back. REST calls only."""

from __future__ import annotations

import base64
import json
from typing import Any, Callable, Dict, Optional, Tuple
from urllib.parse import quote

from .shared import Cached, VaultError, VaultKey, VaultSeams, b64, from_b64, json_of, read_spki

_SCOPE = "https://www.googleapis.com/auth/cloudkms"
_METADATA = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def gcp_access_token(seams: VaultSeams) -> Callable[[], str]:
    """An access token from a service account file (``GOOGLE_APPLICATION_CREDENTIALS``) or the metadata server."""

    def load() -> Tuple[str, int]:
        file = seams.env.get("GOOGLE_APPLICATION_CREDENTIALS")
        if file:
            try:
                account: Dict[str, Any] = json.loads(seams.read_file(file))
            except Exception:
                raise VaultError("the Google credentials file can't be read") from None
            if (
                account.get("type") != "service_account"
                or not isinstance(account.get("client_email"), str)
                or not isinstance(account.get("private_key"), str)
            ):
                raise VaultError("the Google credentials file is not a service account key; pass your own access token instead")
            from cryptography.hazmat.primitives import hashes, serialization
            from cryptography.hazmat.primitives.asymmetric import padding, rsa

            issued = seams.now() // 1000
            audience = account.get("token_uri") or "https://oauth2.googleapis.com/token"

            def encode(value: Any) -> str:
                return _b64url(json.dumps(value, separators=(",", ":")).encode("utf-8"))

            unsigned = f"{encode({'alg': 'RS256', 'typ': 'JWT'})}.{encode({'iss': account['client_email'], 'scope': _SCOPE, 'aud': audience, 'iat': issued, 'exp': issued + 3600})}"
            private = serialization.load_pem_private_key(account["private_key"].encode("utf-8"), password=None)
            if not isinstance(private, rsa.RSAPrivateKey):
                raise VaultError("the Google credentials file is not a service account key; pass your own access token instead")
            assertion = f"{unsigned}.{_b64url(private.sign(unsigned.encode('ascii'), padding.PKCS1v15(), hashes.SHA256()))}"
            body = f"grant_type={quote('urn:ietf:params:oauth:grant-type:jwt-bearer', safe='')}&assertion={assertion}"
            answer = json_of(
                seams.fetch(audience, "POST", {"Content-Type": "application/x-www-form-urlencoded"}, body.encode("ascii"), 10.0),
                "Google sign-in",
            )
        else:
            answer = json_of(seams.fetch(_METADATA, "GET", {"Metadata-Flavor": "Google"}, None, 5.0), "the Google metadata server")
        token = answer.get("access_token")
        if not isinstance(token, str):
            raise VaultError("Google sign-in returned no access token" if file else "the Google metadata server returned no access token")
        return token, seams.now() + int(float(answer.get("expires_in") or 3600) * 1000)

    return Cached(load, seams.now)


def gcp_kms_key(name: str, role: str, seams: VaultSeams, access_token: Optional[Callable[[], str]] = None) -> VaultKey:
    """The signing key for ``projects/\u2026/cryptoKeyVersions/N``. Reads its public key now."""
    token = access_token or gcp_access_token(seams)
    base = f"https://cloudkms.googleapis.com/v1/{name}"

    def headers() -> Dict[str, str]:
        return {"Authorization": f"Bearer {token()}", "Content-Type": "application/json"}

    info = json_of(seams.fetch(f"{base}/publicKey", "GET", headers(), None, 10.0), "Google Cloud KMS")
    algorithm = {"EC_SIGN_ED25519": "ed25519", "EC_SIGN_P256_SHA256": "p256"}.get(str(info.get("algorithm")))
    if algorithm is None or not isinstance(info.get("pem"), str):
        raise VaultError("the Google Cloud KMS key must be an asymmetric signing key: EC_SIGN_ED25519 or EC_SIGN_P256_SHA256")
    found, public = read_spki(info["pem"])
    if found != algorithm:
        raise VaultError("the Google Cloud KMS key's public key doesn't match its algorithm")

    def sign_raw(message: bytes) -> Tuple[bytes, bool]:
        body = {"data": b64(message)} if algorithm == "ed25519" else {"digest": {"sha256": b64(message)}}
        answer = json_of(
            seams.fetch(f"{base}:asymmetricSign", "POST", headers(), json.dumps(body, separators=(",", ":")).encode("utf-8"), 10.0),
            "Google Cloud KMS",
        )
        return from_b64(answer.get("signature")), algorithm == "p256"

    return VaultKey("gcp-kms", role, algorithm, public, sign_raw)
