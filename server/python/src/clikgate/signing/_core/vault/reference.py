"""Key vault references: ``gcp-kms://\u2026``, ``aws-kms://\u2026``, ``azure-kv://\u2026``."""

from __future__ import annotations

import re
from typing import Any, Dict, Optional

_PART = "[A-Za-z0-9_-]+"
_GCP = re.compile(
    f"gcp-kms://(projects/{_PART}/locations/{_PART}/keyRings/{_PART}/cryptoKeys/{_PART})(?:/cryptoKeyVersions/([1-9][0-9]*))?"
)
_AWS_ARN = re.compile(r"aws-kms://(arn:(aws|aws-cn|aws-us-gov):kms:([a-z0-9-]+):[0-9]{12}:(?:key|alias)/[A-Za-z0-9/_-]+)")
_AWS_SHORT = re.compile(r"aws-kms://([a-z]{2}(?:-[a-z]+)+-[0-9])/((?:alias/)?[A-Za-z0-9/_-]+)")
_AZURE_HOSTS = (".vault.azure.net", ".managedhsm.azure.net", ".vault.azure.cn", ".vault.usgovcloudapi.net", ".vault.microsoftazure.de")
_AZURE_FULL = re.compile(r"azure-kv://([a-z0-9-]+(?:\.[a-z0-9-]+)+)/keys/([A-Za-z0-9-]{1,127})/([0-9a-f]{32})")
_AZURE_SHORT = re.compile(r"azure-kv://([a-z0-9-]{3,24})/([A-Za-z0-9-]{1,127})/([0-9a-f]{32})")
_ANY = re.compile(r"(gcp-kms|aws-kms|azure-kv)://")


def is_vault_reference(text: str) -> bool:
    return isinstance(text, str) and _ANY.match(text) is not None


def read_vault_reference(text: str) -> Optional[Dict[str, Any]]:
    """The parts of a reference, or None when it isn't one of the forms the vaults use."""
    gcp = _GCP.fullmatch(text)
    if gcp is not None:
        return {"vault": "gcp-kms", "name": f"{gcp.group(1)}/cryptoKeyVersions/{gcp.group(2) or '1'}"}
    arn = _AWS_ARN.fullmatch(text)
    if arn is not None:
        return {"vault": "aws-kms", "region": arn.group(3), "keyId": arn.group(1), "partition": arn.group(2)}
    short = _AWS_SHORT.fullmatch(text)
    if short is not None:
        region = short.group(1)
        partition = "aws-cn" if region.startswith("cn-") else "aws-us-gov" if region.startswith("us-gov-") else "aws"
        return {"vault": "aws-kms", "region": region, "keyId": short.group(2), "partition": partition}
    full = _AZURE_FULL.fullmatch(text)
    if full is not None:
        host = full.group(1)
        if not host.endswith(_AZURE_HOSTS):
            return None
        return {
            "vault": "azure-kv",
            "vaultUrl": f"https://{host}",
            "name": full.group(2),
            "version": full.group(3),
            "managedHsm": ".managedhsm." in host,
        }
    brief = _AZURE_SHORT.fullmatch(text)
    if brief is not None:
        return {
            "vault": "azure-kv",
            "vaultUrl": f"https://{brief.group(1)}.vault.azure.net",
            "name": brief.group(2),
            "version": brief.group(3),
            "managedHsm": False,
        }
    return None
