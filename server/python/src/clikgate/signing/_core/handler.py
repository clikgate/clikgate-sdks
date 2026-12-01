"""The signing route: for backends that can't keep an outgoing connection. Clikgate posts a signing request; the
route answers only when it carries the organisation's request key signature (and, when a list is set, comes from
an allowed address). The body is never echoed or logged."""

from __future__ import annotations

import json
from typing import Any, Callable, Dict, Mapping, Optional, Tuple

from .engine import Signer, SigningUnavailableError
from .request import MAX_REQUEST_BYTES, address_allowed, check_request_signature, client_address

RouteAnswer = Tuple[int, Dict[str, str], str]
#: ``route(method, headers, body, remote_address)``
Route = Callable[[str, Mapping[str, Any], bytes, Optional[str]], RouteAnswer]

BASE_HEADERS = {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"}


def refuse(status: int, code: str, message: str, extra: Optional[Dict[str, str]] = None) -> RouteAnswer:
    return (
        status,
        {**BASE_HEADERS, **(extra or {})},
        json.dumps({"error": {"code": code, "message": message}}, ensure_ascii=False, separators=(",", ":")),
    )


def header(headers: Mapping[str, Any], name: str) -> Optional[str]:
    for key, value in headers.items():
        if str(key).lower() == name:
            return ", ".join(str(item) for item in value) if isinstance(value, (list, tuple)) else (None if value is None else str(value))
    return None


def route_handler(signer: Signer) -> Route:
    """In order: only POST; a request key must be set; at most 4 MiB; the address is on the list (when there is
    one); the ``Clikgate-Signature`` header is the request key's signature of the body, made within 5 minutes; the
    body is JSON. Then the signer decides, and the answer is 200 with its JSON."""

    def handle(method: str, headers: Mapping[str, Any], body: bytes, remote_address: Optional[str] = None) -> RouteAnswer:
        if method.upper() != "POST":
            return refuse(405, "method_not_allowed", "Use POST", {"Allow": "POST"})
        key = signer.request_key()
        if key is None:
            return refuse(401, "request_key_not_set", "This signing route has no request key set")
        if len(body) > MAX_REQUEST_BYTES:
            return refuse(413, "request_too_large", "The request is too large")
        if signer.allowed_ranges is not None:
            address = client_address(remote_address, header(headers, "x-forwarded-for"), signer.trusted_proxies)
            if not address_allowed(address, signer.allowed_ranges):
                return refuse(403, "address_not_allowed", "Requests from this address are not accepted")
        problem = check_request_signature(body, header(headers, "clikgate-signature"), key, signer.now_seconds())
        if problem is not None:
            return refuse(401, problem, "The request is not signed with this organisation\u2019s request key")
        try:
            value = json.loads(bytes(body).decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            return refuse(400, "invalid_json", "The request body is not JSON")
        try:
            response = signer.handle(value)
        except SigningUnavailableError:
            return refuse(503, "signing_unavailable", "The signing service cannot sign right now", {"Retry-After": "30"})
        return 200, dict(BASE_HEADERS), json.dumps(response, ensure_ascii=False, separators=(",", ":"))

    return handle
