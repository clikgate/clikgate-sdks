"""The signing route: for backends that can't keep an outgoing connection. Clikgate posts a signing request; the
route answers only when it carries the organisation's request key signature (and, when a list is set, comes from
an allowed address). The body is never echoed or logged."""

from __future__ import annotations

import contextlib
import json
import re
from typing import Any, Callable, Dict, Mapping, Optional, Tuple

from ._util import trim_spaces
from .api import read_json
from .engine import Signer, SigningUnavailableError
from .request import MAX_REQUEST_BYTES, address_allowed, client_address, is_unicode_json

RouteAnswer = Tuple[int, Dict[str, str], str]
#: ``route(method, headers, body, remote_address)``
Route = Callable[[str, Mapping[str, Any], bytes, Optional[str]], RouteAnswer]

BASE_HEADERS = {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"}
_NOT_SIGNED = "The request is not signed with this organisation\u2019s request key"
_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")


def refuse(status: int, code: str, message: str, extra: Optional[Dict[str, str]] = None) -> RouteAnswer:
    return (
        status,
        {**BASE_HEADERS, **(extra or {})},
        json.dumps({"error": {"code": code, "message": message}}, ensure_ascii=False, separators=(",", ":")),
    )


def too_large() -> RouteAnswer:
    return refuse(413, "request_too_large", "The request is too large")


def header(headers: Mapping[str, Any], name: str) -> Optional[str]:
    for key, value in headers.items():
        if str(key).lower() == name:
            return ", ".join(str(item) for item in value) if isinstance(value, (list, tuple)) else (None if value is None else str(value))
    return None


def route_precheck(signer: Optional[Signer], method: str) -> Optional[RouteAnswer]:
    """What the route can say before anything else: the method, whether signing is on and whether a request key is
    set. The refusal, or None to go on."""
    if method.upper() != "POST":
        return refuse(405, "method_not_allowed", "Use POST", {"Allow": "POST"})
    # The route exists wherever the application mounted it. With signing off it says so, to every caller
    if signer is None:
        return refuse(503, "signing_off", "Signing is off on this server: no signing keys are set")
    # Without a request key nobody can prove they are Clikgate, so nobody is answered
    if not signer.has_request_key:
        return refuse(401, "request_key_not_set", "This signing route has no request key set")
    return None


def _caller_problem(signer: Signer, headers: Mapping[str, Any], remote_address: Optional[str]) -> Optional[RouteAnswer]:
    if signer.allowed_ranges is not None:
        address = client_address(remote_address, header(headers, "x-forwarded-for"), signer.trusted_proxies)
        if not address_allowed(address, signer.allowed_ranges):
            return refuse(403, "address_not_allowed", "Requests from this address are not accepted")
    signature = header(headers, "clikgate-signature")
    return refuse(401, "missing_signature", _NOT_SIGNED) if signature is None or trim_spaces(signature) == "" else None


def before_body(signer: Optional[Signer], method: str, headers: Mapping[str, Any], remote_address: Optional[str]) -> Optional[RouteAnswer]:
    """Everything a server can check before it reads a body, in the handler's own order: the method, signing on, a
    request key, the address list, that a signature was sent at all, and the length the request says it has. A
    framework runs this first, so that nobody without the key can make it read four megabytes."""
    early = route_precheck(signer, method)
    if early is not None or signer is None:
        return early
    problem = _caller_problem(signer, headers, remote_address)
    if problem is not None:
        return problem
    declared = header(headers, "content-length")
    if (
        declared is not None
        and declared.strip(" \t").isascii()
        and declared.strip(" \t").isdigit()
        and int(declared.strip(" \t")) > MAX_REQUEST_BYTES
    ):
        return too_large()
    return None


def route_handler(signer: Optional[Signer]) -> Route:
    """In order: only POST; signing is on (``503 signing_off`` otherwise); a request key is set; the address is on
    the list (when there is one); a ``Clikgate-Signature`` header was sent; the body is at most 4 MiB; the header is
    the request key's signature of the body, made within 5 minutes; the body is JSON. Then the signer decides, and
    the answer is 200 with its JSON. A key that can't sign is ``503 signing_unavailable``; any other fault of this
    server is ``500 internal_error``. Made with None (signing is off) it answers every POST ``503 signing_off``."""

    def handle(method: str, headers: Mapping[str, Any], body: bytes, remote_address: Optional[str] = None) -> RouteAnswer:
        early = route_precheck(signer, method)
        if early is not None or signer is None:
            return early or refuse(503, "signing_off", "Signing is off on this server: no signing keys are set")
        problem = _caller_problem(signer, headers, remote_address)
        if problem is not None:
            return problem
        if len(body) > MAX_REQUEST_BYTES:
            return too_large()
        signature_problem = signer.route_signature_problem(bytes(body), header(headers, "clikgate-signature"))
        if signature_problem is not None:
            return refuse(401, signature_problem, _NOT_SIGNED)
        try:
            text = bytes(body).decode("utf-8")
            # A byte order mark at the start is passed over, as a UTF-8 reader does
            value = read_json(text[1:] if text.startswith("﻿") else text)
        except (UnicodeDecodeError, ValueError, RecursionError):
            return refuse(400, "invalid_json", "The request body is not JSON")
        # A text that isn't valid Unicode (an escape for half of a pair) is not JSON that every reader accepts
        if not is_unicode_json(value):
            return refuse(400, "invalid_json", "The request body is not JSON")
        try:
            response = signer.handle(value)
            return 200, dict(BASE_HEADERS), json.dumps(response, ensure_ascii=False, separators=(",", ":"))
        except SigningUnavailableError:
            # The key couldn't sign (a key vault is down): say so, and Clikgate tries again
            return refuse(503, "signing_unavailable", "The signing service cannot sign right now", {"Retry-After": "30"})
        except Exception:
            # Anything else is a fault of this server, and is reported as one
            given = value.get("id") if isinstance(value, dict) else None
            request_id = given if isinstance(given, str) and _ID.fullmatch(given) is not None else ""
            # A broken logger never turns into an answer
            with contextlib.suppress(Exception):
                signer.reporter.error(
                    f"Clikgate signing: a request could not be decided because of an internal error ({request_id})",
                    "signing_internal_error",
                )
            return refuse(500, "internal_error", "The signing service could not answer")

    return handle
