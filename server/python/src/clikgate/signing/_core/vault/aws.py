"""AWS KMS: the key stays in KMS; this sends it the signing input (Ed25519) or its SHA-256 (P-256) and reads the
signature back. Plain HTTPS calls with AWS Signature Version 4."""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Any, Callable, Dict, Mapping, Optional, Tuple
from urllib.parse import parse_qsl, quote, urlsplit

from clikgate.signing._core._util import hmac_sha256, sha256

from .shared import Cached, VaultError, VaultKey, VaultSeams, b64, from_b64, json_of, read_spki


def _encode(text: str) -> str:
    return quote(text, safe="-_.!~*'()")


def sign_aws_request(
    method: str, url: str, headers: Mapping[str, str], body: str, region: str, service: str, credentials: Mapping[str, str], now_ms: int
) -> Dict[str, str]:
    """AWS Signature Version 4 for one request: the given headers plus ``x-amz-date``, ``x-amz-security-token``
    (with a session token) and ``authorization``. The host header is signed but left for the HTTP client."""
    parts = urlsplit(url)
    stamp = datetime.fromtimestamp(now_ms / 1000, timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    day = stamp[:8]
    out: Dict[str, str] = {**headers, "x-amz-date": stamp}
    if credentials.get("sessionToken") is not None:
        out["x-amz-security-token"] = credentials["sessionToken"]
    signed: Dict[str, str] = {"host": parts.netloc}
    for name, value in out.items():
        signed[name.lower()] = re.sub(r"\s+", " ", value.strip())
    names = sorted(signed)
    query = "&".join(sorted(f"{_encode(name)}={_encode(value)}" for name, value in parse_qsl(parts.query, keep_blank_values=True)))
    canonical = "\n".join(
        [
            method,
            parts.path or "/",
            query,
            *(f"{name}:{signed[name]}" for name in names),
            "",
            ";".join(names),
            sha256(body.encode("utf-8")).hex(),
        ]
    )
    scope = f"{day}/{region}/{service}/aws4_request"
    to_sign = "\n".join(["AWS4-HMAC-SHA256", stamp, scope, sha256(canonical.encode("utf-8")).hex()])
    key = hmac_sha256(f"AWS4{credentials['secretAccessKey']}".encode(), day.encode("ascii"))
    for part in (region, service, "aws4_request"):
        key = hmac_sha256(key, part.encode("utf-8"))
    signature = hmac_sha256(key, to_sign.encode("utf-8")).hex()
    out["authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={credentials['accessKeyId']}/{scope}, SignedHeaders={';'.join(names)}, Signature={signature}"
    )
    return out


def _read(value: Any) -> Tuple[Dict[str, str], Optional[int]]:
    item = value if isinstance(value, dict) else {}
    key_id = item.get("AccessKeyId")
    secret = item.get("SecretAccessKey")
    token = item.get("Token") or item.get("SessionToken")
    if not isinstance(key_id, str) or not isinstance(secret, str):
        raise VaultError("AWS returned no credentials")
    found = {"accessKeyId": key_id, "secretAccessKey": secret}
    if isinstance(token, str):
        found["sessionToken"] = token
    expires: Optional[int] = None
    expiration = item.get("Expiration")
    if isinstance(expiration, str):
        try:
            expires = int(datetime.fromisoformat(expiration.replace("Z", "+00:00")).timestamp() * 1000)
        except ValueError:
            expires = None
    elif isinstance(expiration, (int, float)) and not isinstance(expiration, bool):
        expires = int(expiration * 1000)
    return found, expires


_LOCAL_ENDPOINT = re.compile(r"http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?(/|$)")


def _aws_domain(region: str) -> str:
    """The domain of AWS's services for a region: the China regions have their own."""
    return "amazonaws.com.cn" if region.startswith("cn-") else "amazonaws.com"


def aws_credentials(seams: VaultSeams, region: str) -> Callable[[], Dict[str, str]]:
    """Credentials from the environment, a web identity token, the container credentials address or the instance
    metadata service, the first that applies."""

    def load() -> Tuple[Dict[str, str], int]:
        env = seams.env
        hour = seams.now() + 3_600_000
        if env.get("AWS_ACCESS_KEY_ID") and env.get("AWS_SECRET_ACCESS_KEY") is not None:
            value = {"accessKeyId": env["AWS_ACCESS_KEY_ID"], "secretAccessKey": env["AWS_SECRET_ACCESS_KEY"]}
            if env.get("AWS_SESSION_TOKEN"):
                value["sessionToken"] = env["AWS_SESSION_TOKEN"]
            return value, hour
        if env.get("AWS_WEB_IDENTITY_TOKEN_FILE") is not None and env.get("AWS_ROLE_ARN") is not None:
            token = seams.read_file(env["AWS_WEB_IDENTITY_TOKEN_FILE"]).strip()
            # The token goes in the body of a POST, as AWS's own clients send it: an address is what proxies and logs keep
            form = (
                "Action=AssumeRoleWithWebIdentity&Version=2011-06-15&RoleSessionName=clikgate-signing"
                f"&RoleArn={_encode(env['AWS_ROLE_ARN'])}&WebIdentityToken={_encode(token)}"
            )
            answer = json_of(
                seams.fetch(
                    f"https://sts.{region}.{_aws_domain(region)}/",
                    "POST",
                    {"Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded"},
                    form.encode("utf-8"),
                    10.0,
                ),
                "AWS sign-in",
            )
            result = ((answer.get("AssumeRoleWithWebIdentityResponse") or {}).get("AssumeRoleWithWebIdentityResult") or {}).get(
                "Credentials"
            )
            found, expires = _read(result)
            return found, expires or hour
        full = env.get("AWS_CONTAINER_CREDENTIALS_FULL_URI")
        relative = env.get("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI")
        if full is not None or relative is not None:
            headers: Dict[str, str] = {}
            file = env.get("AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE")
            authorization = seams.read_file(file).strip() if file is not None else env.get("AWS_CONTAINER_AUTHORIZATION_TOKEN")
            if authorization:
                headers["Authorization"] = authorization
            found, expires = _read(
                json_of(
                    seams.fetch(full or f"http://169.254.170.2{relative}", "GET", headers, None, 5.0),
                    "the AWS container credentials address",
                )
            )
            return found, expires or hour
        metadata = "http://169.254.169.254/latest"
        session = seams.fetch(f"{metadata}/api/token", "PUT", {"X-aws-ec2-metadata-token-ttl-seconds": "21600"}, None, 3.0)
        if session.status != 200:
            raise VaultError("no AWS credentials were found for the key vault")
        header = {"X-aws-ec2-metadata-token": session.text().strip()}
        role = seams.fetch(f"{metadata}/meta-data/iam/security-credentials/", "GET", header, None, 3.0)
        if role.status != 200:
            raise VaultError("no AWS credentials were found for the key vault")
        name = role.text().split("\n")[0].strip()
        found, expires = _read(
            json_of(
                seams.fetch(f"{metadata}/meta-data/iam/security-credentials/{_encode(name)}", "GET", header, None, 3.0),
                "the AWS instance metadata service",
            )
        )
        return found, expires or hour

    return Cached(load, seams.now, 300_000)


def aws_kms_key(
    reference: Dict[str, Any], role: str, seams: VaultSeams, credentials: Optional[Callable[[], Dict[str, str]]] = None
) -> VaultKey:
    """The signing key for an AWS KMS key. Reads its public key now."""
    get_credentials = credentials or aws_credentials(seams, reference["region"])
    custom = seams.env.get("AWS_ENDPOINT_URL_KMS")
    # An endpoint of one's own (a VPC endpoint) is https; plain http only for a stand-in on this machine
    if custom and not custom.startswith("https://") and _LOCAL_ENDPOINT.match(custom) is None:
        raise VaultError("AWS_ENDPOINT_URL_KMS must be an https address")
    url = custom or f"https://kms.{reference['region']}.{'amazonaws.com.cn' if reference['partition'] == 'aws-cn' else 'amazonaws.com'}/"

    def call(target: str, body: Dict[str, Any]) -> Dict[str, Any]:
        text = json.dumps(body, separators=(",", ":"))
        headers = sign_aws_request(
            "POST",
            url,
            {"content-type": "application/x-amz-json-1.1", "x-amz-target": f"TrentService.{target}"},
            text,
            reference["region"],
            "kms",
            get_credentials(),
            seams.now(),
        )
        return json_of(seams.fetch(url, "POST", headers, text.encode("utf-8"), 10.0), "AWS KMS")

    info = call("GetPublicKey", {"KeyId": reference["keyId"]})
    algorithm = {"ECC_NIST_EDWARDS25519": "ed25519", "ECC_NIST_P256": "p256"}.get(str(info.get("KeySpec")))
    if algorithm is None or info.get("KeyUsage") != "SIGN_VERIFY":
        raise VaultError("the AWS KMS key must be a signing key: ECC_NIST_EDWARDS25519 or ECC_NIST_P256 with the usage SIGN_VERIFY")
    found, public = read_spki(from_b64(info.get("PublicKey")))
    if found != algorithm:
        raise VaultError("the AWS KMS key's public key doesn't match its key spec")

    def sign_raw(message: bytes) -> Tuple[bytes, bool]:
        answer = call(
            "Sign",
            {
                "KeyId": reference["keyId"],
                "Message": b64(message),
                "MessageType": "RAW" if algorithm == "ed25519" else "DIGEST",
                "SigningAlgorithm": "ED25519_SHA_512" if algorithm == "ed25519" else "ECDSA_SHA_256",
            },
        )
        return from_b64(answer.get("Signature")), algorithm == "p256"

    return VaultKey("aws-kms", role, algorithm, public, sign_raw)
