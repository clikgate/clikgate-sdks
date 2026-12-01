"""Key vault signing: a reference in place of a key. The key never leaves the vault; the signer asks the vault for
each signature and checks every answer with the key's public half before using it."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Callable, Dict, Mapping, Optional

from clikgate.signing._core._util import Secret, refuse_copy
from clikgate.signing._core.http import Fetch
from clikgate.signing._core.keys import SigningKey

from .aws import aws_credentials, aws_kms_key, sign_aws_request
from .azure import azure_access_token, azure_key_vault_key
from .gcp import gcp_access_token, gcp_kms_key
from .reference import is_vault_reference, read_vault_reference
from .shared import VaultError, VaultSeams

__all__ = ["VaultError", "VaultResolver", "is_vault_reference", "read_vault_reference", "sign_aws_request", "vault_resolver"]

VaultResolver = Callable[[str, str], SigningKey]


class _Resolver:
    """Turns references into keys. One sign-in per vault (and per AWS region, per Azure resource), shared."""

    __slots__ = ("_own", "_seams", "_sign_ins")

    def __init__(self, seams: VaultSeams, own: Dict[str, Any]) -> None:
        self._seams = seams
        self._own = Secret(own)
        self._sign_ins: Dict[str, Any] = {}

    def _shared(self, name: str, make: Callable[[], Any]) -> Any:
        if name not in self._sign_ins:
            self._sign_ins[name] = make()
        return self._sign_ins[name]

    def __call__(self, text: str, role: str) -> SigningKey:
        reference = read_vault_reference(text)
        own: Dict[str, Any] = self._own.reveal()
        if reference is None:
            raise VaultError(
                "the key vault reference is not written correctly (gcp-kms://projects/\u2026/cryptoKeys/\u2026, aws-kms://<key ARN>, azure-kv://<vault>/keys/<name>/<version>)"
            )
        seams = self._seams
        if reference["vault"] == "gcp-kms":
            return gcp_kms_key(
                reference["name"], role, seams, own.get("gcp_access_token") or self._shared("gcp", lambda: gcp_access_token(seams))
            )
        if reference["vault"] == "aws-kms":
            region = reference["region"]
            return aws_kms_key(
                reference, role, seams, own.get("aws_credentials") or self._shared(f"aws:{region}", lambda: aws_credentials(seams, region))
            )
        resource = "https://managedhsm.azure.net" if reference["managedHsm"] else "https://vault.azure.net"
        return azure_key_vault_key(
            reference,
            role,
            seams,
            own.get("azure_access_token") or self._shared(f"azure:{resource}", lambda: azure_access_token(seams, resource)),
        )

    def __repr__(self) -> str:
        return "VaultResolver()"

    __reduce__ = __reduce_ex__ = refuse_copy("VaultResolver")


def vault_resolver(
    fetch: Fetch,
    env: Optional[Mapping[str, str]] = None,
    now: Optional[Callable[[], int]] = None,
    read_file: Optional[Callable[[str], str]] = None,
    gcp_access_token: Optional[Callable[[], str]] = None,
    aws_credentials: Optional[Callable[[], Dict[str, str]]] = None,
    azure_access_token: Optional[Callable[[], str]] = None,
) -> VaultResolver:
    """Turns ``gcp-kms://…``, ``aws-kms://…`` and ``azure-kv://…`` references into keys that sign inside the vault.
    Pass your own token or credentials functions instead of the sign-in the adapters do by themselves."""
    import time

    seams = VaultSeams(
        fetch,
        dict(env) if env is not None else dict(os.environ),
        now or (lambda: int(time.time() * 1000)),
        read_file or (lambda path: Path(path).read_text(encoding="utf-8")),
    )
    own = {"gcp_access_token": gcp_access_token, "aws_credentials": aws_credentials, "azure_access_token": azure_access_token}
    return _Resolver(seams, own)
