"""Azure Key Vault and Managed HSM: P-256 keys only. The vault signs the SHA-256 of the signing input (ES256) and
returns R and S. REST calls only."""

from __future__ import annotations

import base64
import json
from typing import Any, Callable, Dict, Optional, Tuple
from urllib.parse import quote, urlencode

from .shared import Cached, VaultError, VaultKey, VaultSeams, json_of

_API = "api-version=7.4"


def azure_access_token(seams: VaultSeams, resource: str) -> Callable[[], str]:
    """A token from the managed identity of Functions and App Service, a workload identity token, a client secret,
    then the managed identity of a virtual machine."""

    def token(answer: Dict[str, Any]) -> Tuple[str, int]:
        value = answer.get("access_token")
        if not isinstance(value, str):
            raise VaultError("Azure sign-in returned no access token")
        try:
            on = float(answer.get("expires_on") or 0)
        except (TypeError, ValueError):
            on = 0
        try:
            within = float(answer.get("expires_in") or 0)
        except (TypeError, ValueError):
            within = 0
        return value, int(on * 1000) if on > 0 else seams.now() + int((within if within > 0 else 3600) * 1000)

    def load() -> Tuple[str, int]:
        env = seams.env
        client = env.get("AZURE_CLIENT_ID")
        client_part = "" if client is None else f"&client_id={quote(client, safe='')}"
        if env.get("IDENTITY_ENDPOINT") is not None and env.get("IDENTITY_HEADER") is not None:
            url = f"{env['IDENTITY_ENDPOINT']}?api-version=2019-08-01&resource={quote(resource, safe='')}{client_part}"
            return token(
                json_of(seams.fetch(url, "GET", {"X-IDENTITY-HEADER": env["IDENTITY_HEADER"]}, None, 5.0), "the Azure managed identity")
            )
        tenant = env.get("AZURE_TENANT_ID")
        if (
            tenant is not None
            and client is not None
            and (env.get("AZURE_FEDERATED_TOKEN_FILE") is not None or env.get("AZURE_CLIENT_SECRET") is not None)
        ):
            form = {"grant_type": "client_credentials", "client_id": client, "scope": f"{resource}/.default"}
            if env.get("AZURE_FEDERATED_TOKEN_FILE") is not None:
                form["client_assertion_type"] = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"
                form["client_assertion"] = seams.read_file(env["AZURE_FEDERATED_TOKEN_FILE"]).strip()
            else:
                form["client_secret"] = env["AZURE_CLIENT_SECRET"]
            url = f"{env.get('AZURE_AUTHORITY_HOST') or 'https://login.microsoftonline.com'}/{quote(tenant, safe='')}/oauth2/v2.0/token"
            return token(
                json_of(
                    seams.fetch(url, "POST", {"Content-Type": "application/x-www-form-urlencoded"}, urlencode(form).encode("ascii"), 10.0),
                    "Azure sign-in",
                )
            )
        url = (
            f"http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource={quote(resource, safe='')}{client_part}"
        )
        return token(json_of(seams.fetch(url, "GET", {"Metadata": "true"}, None, 5.0), "the Azure managed identity"))

    return Cached(load, seams.now)


def _from_b64url(text: Any, length: int) -> bytes:
    try:
        data = base64.urlsafe_b64decode((text if isinstance(text, str) else "") + "==")
    except ValueError:
        data = b""
    if len(data) > length:
        raise VaultError("the Azure key's public key can't be read")
    return data.rjust(length, b"\x00")


def azure_key_vault_key(
    reference: Dict[str, Any], role: str, seams: VaultSeams, access_token: Optional[Callable[[], str]] = None
) -> VaultKey:
    """The signing key for one version of an Azure Key Vault (or Managed HSM) key. Reads its public key now."""
    token = access_token or azure_access_token(
        seams, "https://managedhsm.azure.net" if reference["managedHsm"] else "https://vault.azure.net"
    )
    base = f"{reference['vaultUrl']}/keys/{reference['name']}/{reference['version']}"

    def headers() -> Dict[str, str]:
        return {"Authorization": f"Bearer {token()}", "Content-Type": "application/json"}

    info = json_of(seams.fetch(f"{base}?{_API}", "GET", headers(), None, 10.0), "Azure Key Vault")
    raw_key = info.get("key")
    key: Dict[str, Any] = raw_key if isinstance(raw_key, dict) else {}
    if key.get("kty") not in ("EC", "EC-HSM") or key.get("crv") != "P-256":
        raise VaultError("the Azure Key Vault key must be an EC key on the curve P-256")
    public = _from_b64url(key.get("x"), 32) + _from_b64url(key.get("y"), 32)

    def sign_raw(digest: bytes) -> Tuple[bytes, bool]:
        body = json.dumps({"alg": "ES256", "value": base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")}, separators=(",", ":"))
        answer = json_of(seams.fetch(f"{base}/sign?{_API}", "POST", headers(), body.encode("utf-8"), 10.0), "Azure Key Vault")
        value = answer.get("value")
        try:
            return base64.urlsafe_b64decode((value if isinstance(value, str) else "") + "=="), False
        except ValueError:
            return b"", False

    return VaultKey("azure-kv", role, "p256", public, sign_raw)
