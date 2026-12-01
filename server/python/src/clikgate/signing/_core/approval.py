"""Approval: in approval mode a request waits until a person in the organisation's own system says yes. The signer
keeps nothing between requests: what it must remember travels in tokens it signs with its own key."""

from __future__ import annotations

import json
import re
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Union
from urllib.parse import quote

from ._util import base64url_decode, base64url_encode, hmac_sha256, utf8
from .canonical import CanonicalError, canonicalize, parse_canonical
from .http import Fetch
from .keys import PublicKey, SigningKey
from .signature import sign_document, verify_document

_LINK_HOURS = 168

#: ``approved``, ``refused`` or ``pending``; or ``{"decision": …, "approver": …}``.
ApprovalAnswer = Union[str, Dict[str, Any]]
ApprovalCallback = Callable[[Dict[str, Any]], ApprovalAnswer]


def make_token(key: SigningKey, payload: Dict[str, Any]) -> str:
    """``<base64url of canonical JSON>.<key ID>.<signature>``, signed for the purpose ``approval``."""
    data = utf8(canonicalize(payload))
    signature = sign_document(key, "approval", data)
    return f"{base64url_encode(data)}.{signature['kid']}.{signature['sig']}"


def read_token(token: str, keys: Sequence[PublicKey]) -> Optional[Dict[str, Any]]:
    """The payload of a token, only when one of ``keys`` signed it for ``approval``. Never raises."""
    parts = token.split(".")
    if len(parts) != 3:
        return None
    data = base64url_decode(parts[0])
    key = next((item for item in keys if item.key_id == parts[1]), None)
    if data is None or key is None:
        return None
    if not verify_document(key, "approval", data, {"kid": parts[1], "sig": parts[2]}):
        return None
    try:
        value = parse_canonical(data)
    except CanonicalError:
        return None
    return value if isinstance(value, dict) and value.get("v") == 1 and type(value.get("v")) is int else None


def view(request: Dict[str, Any], digest: str) -> Dict[str, Any]:
    """What an approver is asked about: the request as Clikgate sent it, with the hash naming its documents."""
    return {
        "id": request["id"],
        "purpose": request["purpose"],
        "mode": request["mode"],
        "organization_id": request["organization_id"],
        "publisher": request["publisher"],
        "approver": request["approver"],
        "info": request["info"],
        "documents": request["documents"],
        "documents_sha256": digest,
    }


def _normalise(answer: Any) -> Dict[str, Any]:
    if answer in ("approved", "refused", "pending"):
        return {"decision": answer}
    if isinstance(answer, dict) and answer.get("decision") in ("approved", "refused", "pending"):
        if isinstance(answer.get("approver"), str):
            return {"decision": answer["decision"], "approver": answer["approver"][:200]}
        return {"decision": answer["decision"]}
    return {"decision": "pending"}


def webhook_signature(body: str, secret: str, timestamp: int) -> str:
    """``t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>." + body)>``"""
    return f"t={timestamp},v1={hmac_sha256(utf8(secret), utf8(f'{timestamp}.{body}')).hex()}"


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)


class ApprovalContext:
    def __init__(
        self,
        request: Dict[str, Any],
        digest: str,
        keys: List[SigningKey],
        now_seconds: int,
        timeout_hours: int,
        callback: Optional[ApprovalCallback],
        webhook: Optional[Dict[str, str]],
        links: Optional[Dict[str, Optional[str]]],
        env: Mapping[str, str],
        fetch: Fetch,
        warn: Callable[[str, str], None],
    ) -> None:
        self.request = request
        self.digest = digest
        self.keys = keys
        self.now_seconds = now_seconds
        self.timeout_hours = timeout_hours
        self.callback = callback
        self.webhook = webhook
        self.links = links
        self.env = env
        self.fetch = fetch
        self.warn = warn

    def __repr__(self) -> str:
        return f"ApprovalContext(request={self.request['id']!r})"


def _ask_webhook(context: ApprovalContext, webhook: Dict[str, str]) -> Dict[str, Any]:
    secret = context.env.get(webhook["secret_env"])
    if not secret:
        context.warn(
            "approval_webhook_secret_missing", f"the approval webhook's secret ({webhook['secret_env']}) isn't set: nothing can be approved"
        )
        return {"decision": "pending"}
    body = _dumps({"type": "clikgate.signing.approval_request", "request": view(context.request, context.digest)})
    try:
        response = context.fetch(
            webhook["url"],
            "POST",
            {"Content-Type": "application/json", "Clikgate-Signing-Signature": webhook_signature(body, secret, context.now_seconds)},
            body.encode("utf-8"),
            10.0,
        )
        if response.status != 200:
            context.warn("approval_webhook_failed", f"the approval webhook answered {response.status}")
            return {"decision": "pending"}
        return _normalise(json.loads(response.text()))
    except Exception:
        context.warn("approval_webhook_failed", "the approval webhook couldn't be reached or didn't answer JSON")
        return {"decision": "pending"}


def review_url(context: ApprovalContext, base_url: str) -> str:
    """The address of the review page for a request: the organisation's own address with a signed link token."""
    token = make_token(
        context.keys[0],
        {
            "v": 1,
            "type": "approval_link",
            "request_id": context.request["id"],
            "documents_sha256": context.digest,
            "expires_at": context.now_seconds + _LINK_HOURS * 3600,
        },
    )
    return f"{base_url}{'&' if '?' in base_url else '?'}token={quote(token, safe='-_.!~*()' + chr(39))}"


def _send_links(context: ApprovalContext, links: Dict[str, Optional[str]]) -> bool:
    url = review_url(context, str(links["base_url"]))
    info = context.request["info"]
    name = info["message_name"][:120] if isinstance(info.get("message_name"), str) else context.request["id"]
    publisher = context.request["publisher"]
    who = publisher.get("email") or f"API key {publisher.get('api_key_prefix', '')}"
    try:
        slack_env = links.get("slack_webhook_env")
        if slack_env is not None:
            hook = context.env.get(slack_env)
            if not hook:
                context.warn("approval_notify_failed", f"{slack_env} isn't set: the approval link can't be sent")
                return False
            text = f'An in-app message is waiting for your approval before it is signed: "{name}" ({context.request["mode"]}), published in Clikgate by {who}. Review it: {url}'
            response = context.fetch(hook, "POST", {"Content-Type": "application/json"}, _dumps({"text": text}).encode("utf-8"), 10.0)
            if not 200 <= response.status < 300:
                raise RuntimeError(str(response.status))
        notify = links.get("notify_webhook")
        if notify is not None:
            request = view(context.request, context.digest)
            del request["documents"]
            body = _dumps({"type": "clikgate.signing.approval_requested", "request": request, "review_url": url})
            response = context.fetch(notify, "POST", {"Content-Type": "application/json"}, body.encode("utf-8"), 10.0)
            if not 200 <= response.status < 300:
                raise RuntimeError(str(response.status))
        return True
    except Exception:
        context.warn("approval_notify_failed", "the approval link couldn't be sent; it will be tried again")
        return False


def approval_step(context: ApprovalContext) -> Dict[str, Any]:
    """One pass of the approval step: ``{"outcome": "approved" | "refused", "approver"}``, ``{"outcome":
    "timed_out"}`` or ``{"outcome": "held", "state", "retry_after"}``."""
    public_keys = [key.public_key for key in context.keys]

    def mine(token: Optional[Dict[str, Any]], kind: str) -> bool:
        return (
            token is not None
            and token.get("type") == kind
            and token.get("request_id") == context.request["id"]
            and token.get("documents_sha256") == context.digest
        )

    held_since = context.now_seconds
    notified = False
    state = context.request["signer_state"]
    earlier = None if state is None else read_token(state, public_keys)
    if (
        earlier is not None
        and mine(earlier, "approval_state")
        and type(earlier.get("held_since")) is int
        and earlier["held_since"] <= context.now_seconds
    ):
        held_since = earlier["held_since"]
        notified = earlier.get("notified") is True
    if context.now_seconds - held_since > context.timeout_hours * 3600:
        return {"outcome": "timed_out"}

    for handed in context.request["approvals"]:
        token = read_token(handed, public_keys)
        if (
            token is None
            or not mine(token, "approval")
            or type(token.get("expires_at")) is not int
            or token["expires_at"] < context.now_seconds
        ):
            continue
        approver = token.get("approver") if isinstance(token.get("approver"), str) else None
        if token.get("decision") == "approved":
            return {"outcome": "approved", "approver": approver}
        if token.get("decision") == "refused":
            return {"outcome": "refused", "approver": approver}

    retry_after = 30
    if context.callback is not None:
        try:
            answer = _normalise(context.callback(view(context.request, context.digest)))
        except Exception:
            context.warn("approval_callback_failed", "the approval callback threw: the request stays on hold")
            answer = {"decision": "pending"}
        if answer["decision"] != "pending":
            return {"outcome": answer["decision"], "approver": answer.get("approver")}
    elif context.webhook is not None:
        answer = _ask_webhook(context, context.webhook)
        if answer["decision"] != "pending":
            return {"outcome": answer["decision"], "approver": answer.get("approver")}
    elif context.links is not None:
        if not notified:
            notified = _send_links(context, context.links)
        retry_after = 300 if notified else 60
    made = make_token(
        context.keys[0],
        {
            "v": 1,
            "type": "approval_state",
            "request_id": context.request["id"],
            "documents_sha256": context.digest,
            "held_since": held_since,
            "notified": notified,
        },
    )
    return {"outcome": "held", "state": made, "retry_after": retry_after}


def decision_token(key: SigningKey, request_id: str, digest: str, decision: str, approver: str, now_seconds: int) -> str:
    """A decision made on the review page, as a token for Clikgate to carry back to a signer."""
    return make_token(
        key,
        {
            "v": 1,
            "type": "approval",
            "request_id": request_id,
            "documents_sha256": digest,
            "decision": decision,
            "approver": re.sub(r"[\x00-\x1f]", " ", approver)[:200],
            "decided_at": now_seconds,
            "expires_at": now_seconds + 24 * 3600,
        },
    )
