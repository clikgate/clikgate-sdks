"""Approval: in approval mode a request waits until a person in the organisation's own system says yes. The signer
keeps nothing between requests: what it must remember travels in tokens it signs with its own key, which Clikgate
stores and sends back but can't make or change.

Every decision, however it arrives, names the exact documents it is for (``documents_sha256``). A decision that
doesn't is no decision: whoever controls Clikgate could otherwise send a harmless message, wait for the approval,
and offer the same request ID again with other documents."""

from __future__ import annotations

import json
import re
from typing import Any, Callable, Dict, List, Optional, Protocol, Sequence, Tuple, Union
from urllib.parse import quote

from ._util import base64url_decode, base64url_encode, first_code_points, hmac_sha256, is_number, is_well_formed, utf8
from .address import read_service_address
from .canonical import CanonicalError, canonicalize, parse_canonical
from .data import FOLD_REMOVE
from .document import read_message_document, read_settings_document
from .http import Fetch
from .keys import PublicKey, SigningKey
from .signature import sign_document, verify_document

_LINK_HOURS = 168
#: The longest an approval tool may take to answer, in seconds, and the most bytes it may answer with.
_WEBHOOK_TIMEOUT = 10.0
_WEBHOOK_MAX_BYTES = 65_536

#: ``{"decision": "approved" | "refused", "documents_sha256": …, "approver": …}`` (made by ``request.approve(hash)``
#: and ``request.refuse(hash)``), or ``"pending"``. A decision without the hash of these documents counts as pending.
ApprovalAnswer = Union[str, Dict[str, Any]]


class ApprovalRequest(Dict[str, Any]):
    """What an approval callback is asked about: the request as Clikgate sent it (``id``, ``purpose``, ``mode``,
    ``organization_id``, ``publisher``, ``approver``, ``info``, ``documents``) and ``documents_sha256``, the one hash
    that names its documents. Keep what a person decided by ``documents_sha256``, never by the request's ID alone,
    and answer with ``request.approve(stored_hash)`` or ``request.refuse(stored_hash)`` (the hash your tool kept,
    not the one of the request in front of it), or with ``"pending"`` until a person has decided."""

    @staticmethod
    def _tied(decision: str, documents_sha256: Any, approver: Optional[str]) -> Dict[str, Any]:
        # The answer names the documents the caller's own tool decided about. What isn't a hash names nothing
        answer: Dict[str, Any] = {"decision": decision}
        if isinstance(documents_sha256, str):
            answer["documents_sha256"] = documents_sha256
        if approver is not None:
            answer["approver"] = approver
        return answer

    def approve(self, documents_sha256: str, approver: Optional[str] = None) -> Dict[str, Any]:
        """``{"decision": "approved", "documents_sha256": …}`` for the documents your tool approved:
        ``documents_sha256`` is the hash your tool stored when the person decided. It counts only when it is the hash
        of the documents in front of the signer now, so a decision can never move to other documents."""
        return self._tied("approved", documents_sha256, approver)

    def refuse(self, documents_sha256: str, approver: Optional[str] = None) -> Dict[str, Any]:
        """``{"decision": "refused", "documents_sha256": …}``, in the same way."""
        return self._tied("refused", documents_sha256, approver)


ApprovalCallback = Callable[[ApprovalRequest], ApprovalAnswer]


# TOKENS


def make_token(key: SigningKey, payload: Dict[str, Any]) -> str:
    """``<base64url of canonical JSON>.<key ID>.<signature>``, signed for the purpose ``approval``."""
    data = utf8(canonicalize(payload))
    signature = sign_document(key, "approval", data)
    return f"{base64url_encode(data)}.{signature['kid']}.{signature['sig']}"


def read_signed_token(token: str, keys: Sequence[PublicKey]) -> Optional[Tuple[Dict[str, Any], str]]:
    """The payload of a token and the key ID that signed it, only when one of ``keys`` did, for ``approval``."""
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
    if isinstance(value, dict) and value.get("v") == 1 and type(value.get("v")) is int:
        return value, key.key_id
    return None


def read_token(token: str, keys: Sequence[PublicKey]) -> Optional[Dict[str, Any]]:
    """The payload of a token, only when one of ``keys`` signed it for the purpose ``approval``. Never raises."""
    found = read_signed_token(token, keys)
    return None if found is None else found[0]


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


_CONTROL = re.compile("[\x00-\x1f\x7f]")
_CHAT_UNSAFE = re.compile("[\x00-\x1f\x7f`]")


def _approver_name(value: str) -> str:
    """A name as it is kept: control characters as spaces, and at most 200 code points."""
    return first_code_points(_CONTROL.sub(" ", value), 200)


def _normalise(answer: Any, digest: str, warn: Callable[[str, str], None]) -> Dict[str, Any]:
    """An answer as the step uses it. Anything that isn't a decision is ``pending``, and so is a decision that
    doesn't name the documents in front of the signer."""
    if answer == "pending" and isinstance(answer, str):
        return {"decision": "pending"}
    if isinstance(answer, str) and answer in ("approved", "refused"):
        warn(
            "approval_answer_not_tied",
            f'an approval answer said "{answer}" without documents_sha256: it doesn\'t count. Answer with the hash of the documents it is for',
        )
        return {"decision": "pending"}
    if not isinstance(answer, dict):
        return {"decision": "pending"}
    decision = answer.get("decision")
    if not isinstance(decision, str) or decision not in ("approved", "refused"):
        return {"decision": "pending"}
    given = answer.get("documents_sha256")
    if not isinstance(given, str) or given != digest:
        warn(
            "approval_answer_not_tied",
            f'an approval answer said "{decision}" for other documents than the ones in this request: it doesn\'t count'
            if isinstance(given, str)
            else f'an approval answer said "{decision}" without documents_sha256: it doesn\'t count. Answer with the hash of the documents it is for',
        )
        return {"decision": "pending"}
    approver = answer.get("approver")
    if isinstance(approver, str) and is_well_formed(approver):
        return {"decision": decision, "documents_sha256": digest, "approver": _approver_name(approver)}
    return {"decision": decision, "documents_sha256": digest}


def webhook_signature(body: str, secret: str, timestamp: int) -> str:
    """The header an approval webhook can check: ``t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>." + body)>``."""
    return f"t={timestamp},v1={hmac_sha256(utf8(secret), utf8(f'{timestamp}.{body}')).hex()}"


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)


class NotifiedMemory(Protocol):
    """What the signer remembers inside one process: which requests it already sent a link for, and when."""

    def has(self, key: str) -> bool: ...

    def add(self, key: str, now_seconds: int) -> None: ...

    def sent_in_the_last_hour(self, now_seconds: int) -> int: ...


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
        links: Optional[Dict[str, Any]],
        secret: Callable[[str], Optional[str]],
        fetch: Fetch,
        warn: Callable[[str, str], None],
        notified: Optional[NotifiedMemory] = None,
    ) -> None:
        self.request = request
        self.digest = digest
        #: the keys this request would be signed with: the first signs tokens, any of them verifies one
        self.keys = keys
        self.now_seconds = now_seconds
        self.timeout_hours = timeout_hours
        self.callback = callback
        self.webhook = webhook
        self.links = links
        #: reads a secret by the name of its environment variable
        self.secret = secret
        self.fetch = fetch
        self.warn = warn
        self.notified = notified

    def __repr__(self) -> str:
        return f"ApprovalContext(request={self.request['id']!r})"


def _ask_webhook(context: ApprovalContext, webhook: Dict[str, str]) -> Dict[str, Any]:
    secret = context.secret(webhook["secret_env"])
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
            _WEBHOOK_TIMEOUT,
            max_bytes=_WEBHOOK_MAX_BYTES,
        )
        if response.status != 200:
            context.warn("approval_webhook_failed", f"the approval webhook answered {response.status}")
            return {"decision": "pending"}
        return _normalise(json.loads(response.body.decode("utf-8")), context.digest, context.warn)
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
            "mode": context.request["mode"],
            "documents_sha256": context.digest,
            "expires_at": context.now_seconds + _LINK_HOURS * 3600,
        },
    )
    return f"{base_url}{'&' if '?' in base_url else '?'}token={quote(token, safe='-_.!~*()' + chr(39))}"


def chat_text(value: str) -> str:
    """Text from Clikgate for a chat message: no control characters, no backtick, and none of the three characters a
    chat tool reads as markup. It is then shown as code, not as a message. Nothing but spaces is shown as a dash."""
    # No invisible character either: the remove ranges of the folding table hold the marks that turn a line around
    visible = "".join(char for char in value if ord(char) < 0x80 or ord(char) not in FOLD_REMOVE) if is_well_formed(value) else ""
    clean = first_code_points(_CHAT_UNSAFE.sub(" ", visible), 120)
    if clean.replace(" ", "") == "":
        return "`-`"
    return "`" + clean.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;") + "`"


def _send_links(context: ApprovalContext, links: Dict[str, Any]) -> bool:
    url = review_url(context, str(links["base_url"]))
    info = context.request["info"]
    name = info["message_name"] if isinstance(info.get("message_name"), str) else context.request["id"]
    publisher = context.request["publisher"]
    who = publisher["email"] if publisher.get("email") is not None else f"API key {publisher.get('api_key_prefix', '')}"
    try:
        slack_env = links.get("slack_webhook_env")
        if slack_env is not None:
            hook = context.secret(slack_env)
            if not hook:
                context.warn("approval_notify_failed", f"{slack_env} isn't set: the approval link can't be sent")
                return False
            if read_service_address(hook)[0] is None:
                context.warn("approval_notify_failed", f"{slack_env} isn't an https address: the approval link can't be sent")
                return False
            text = (
                (
                    f"Taking an in-app message away is waiting for your approval before it is signed: {chat_text(name)} "
                    f"({context.request['mode']}), ended in Clikgate by {chat_text(who)}. Review it: {url}"
                )
                if context.request["purpose"] == "withdraw"
                else (
                    f"The delivery settings of your in-app messages ({context.request['mode']}) are waiting for your approval "
                    f"before they are signed. They were changed in Clikgate by {chat_text(who)}. Review them: {url}"
                )
                if context.request["purpose"] == "settings"
                else (
                    f"An in-app message is waiting for your approval before it is signed: {chat_text(name)} ({context.request['mode']}), "
                    f"published in Clikgate by {chat_text(who)}. Review it: {url}"
                )
            )
            response = context.fetch(
                hook,
                "POST",
                {"Content-Type": "application/json"},
                _dumps({"text": text}).encode("utf-8"),
                _WEBHOOK_TIMEOUT,
                max_bytes=_WEBHOOK_MAX_BYTES,
            )
            if not 200 <= response.status < 300:
                raise RuntimeError(str(response.status))
        notify = links.get("notify_webhook")
        if notify is not None:
            secret_env = links.get("notify_secret_env")
            secret = None if secret_env is None else context.secret(secret_env)
            if not secret:
                context.warn(
                    "approval_notify_failed", f"the notify webhook's secret ({secret_env or ''}) isn't set: the approval link can't be sent"
                )
                return False
            request = view(context.request, context.digest)
            del request["documents"]
            body = _dumps({"type": "clikgate.signing.approval_requested", "request": request, "review_url": url})
            response = context.fetch(
                notify,
                "POST",
                {"Content-Type": "application/json", "Clikgate-Signing-Signature": webhook_signature(body, secret, context.now_seconds)},
                body.encode("utf-8"),
                _WEBHOOK_TIMEOUT,
                max_bytes=_WEBHOOK_MAX_BYTES,
            )
            if not 200 <= response.status < 300:
                raise RuntimeError(str(response.status))
        return True
    except Exception:
        context.warn("approval_notify_failed", "the approval link couldn't be sent; it will be tried again")
        return False


def _mine(token: Optional[Dict[str, Any]], kind: str, request: Dict[str, Any], digest: str) -> bool:
    """A token counts only for this request, this mode and these exact documents."""
    return (
        token is not None
        and token.get("type") == kind
        and token.get("request_id") == request["id"]
        and token.get("mode") == request["mode"]
        and token.get("documents_sha256") == digest
    )


def renews_what_was_signed(request: Dict[str, Any], keys: Sequence[PublicKey], now_seconds: int) -> bool:
    """True when a request is a renewal of what this signer signed: for every document, ``renews`` holds a signed
    document that is the same but for its end, which hasn't passed, and a signature of it by one of ``keys``, the
    keys this request would be signed with. Only ``publish`` and ``settings`` requests renew. Never raises;
    anything that doesn't hold is ``False``, and the request then waits like any other."""
    renews = request.get("renews")
    if not isinstance(renews, dict) or request["purpose"] not in ("publish", "settings"):
        return False
    documents: List[str] = request["documents"]
    if len(renews["documents"]) != len(documents) or len(renews["signatures"]) != len(documents):
        return False
    settings = request["purpose"] == "settings"
    purpose = "inapp-settings" if settings else "inapp-message"
    for index, text in enumerate(documents):
        previous: str = renews["documents"][index]
        # Both read as documents of the kind this request signs, so both are canonical; a preview has no end to renew
        now = read_settings_document(text)[0] if settings else read_message_document(text, "request")[0]
        before = read_settings_document(previous)[0] if settings else read_message_document(previous, "signed")[0]
        if now is None or before is None:
            return False
        if not settings and (now["preview"] is not False or before["preview"] is not False):
            return False
        end = now["not_after"]
        end_before = before["not_after"]
        if end is None or end_before is None:
            return False
        # A signature that has run out renews nothing, and a renewal ends later than what it renews
        if end_before <= now_seconds or end <= end_before:
            return False
        # The same bytes but for the end: nothing added, nothing left out, nothing changed
        try:
            value = parse_canonical(previous)
            if not isinstance(value, dict):
                return False
            same = canonicalize({**value, "not_after": end})
        except (CanonicalError, ValueError):
            return False
        if same != text:
            return False
        # Signed by a key this request would be signed with, for the purpose it would be signed for
        data = utf8(previous)
        signed = False
        for signature in renews["signatures"][index]:
            for key in keys:
                if key.key_id == signature["kid"] and verify_document(key, purpose, data, signature):
                    signed = True
        if not signed:
            return False
    return True


def withdraws_what_was_signed(request: Dict[str, Any], notice: Dict[str, Any], keys: Sequence[PublicKey]) -> bool:
    """True when a withdrawal brings what shows that this signer signed the message it takes away: one signed
    message document that is not a preview, for the notice's organisation, mode and message, of a version not below
    the one the notice names, with a signature of it by one of ``keys``, the keys this request would be signed
    with. Its end plays no part: a message that ended long ago can still be taken away. Never raises."""
    withdraws = request.get("withdraws")
    if request["purpose"] != "withdraw" or not isinstance(withdraws, dict):
        return False
    if len(withdraws["documents"]) != 1 or len(withdraws["signatures"]) != 1:
        return False
    text: str = withdraws["documents"][0]
    d = read_message_document(text, "signed")[0]
    if d is None:
        return False
    if d["preview"] is not False or d["org"] != notice["org"] or d["mode"] != notice["mode"] or d["message_id"] != notice["message_id"]:
        return False
    # Only versions this signer signed: a notice never reaches past them, so a later version can always be published
    if notice["through_version"] > d["version"]:
        return False
    data = utf8(text)
    for signature in withdraws["signatures"][0]:
        for key in keys:
            if key.key_id == signature["kid"] and verify_document(key, "inapp-message", data, signature):
                return True
    return False


def is_held_already(request: Dict[str, Any], digest: str, keys: Sequence[SigningKey]) -> bool:
    """True when a state token of this signer says this request, with these documents, is already on hold."""
    state = request.get("signer_state")
    if state is None:
        return False
    return _mine(read_token(state, [key.public_key for key in keys]), "approval_state", request, digest)


def approval_step(context: ApprovalContext) -> Dict[str, Any]:
    """One pass of the approval step: ``{"outcome": "approved" | "refused", "approver"}``, ``{"outcome":
    "timed_out"}`` or ``{"outcome": "held", "state", "retry_after"}``."""
    public_keys = [key.public_key for key in context.keys]
    request = context.request

    held_since = context.now_seconds
    notified = False
    state = request["signer_state"]
    earlier = None if state is None else read_token(state, public_keys)
    if (
        earlier is not None
        and _mine(earlier, "approval_state", request, context.digest)
        and is_number(earlier.get("held_since"))
        and earlier["held_since"] <= context.now_seconds
    ):
        held_since = earlier["held_since"]
        notified = earlier.get("notified") is True
    if context.now_seconds - held_since > context.timeout_hours * 3600:
        return {"outcome": "timed_out"}

    # A decision made on the organisation's own review page, carried here by Clikgate
    for handed in request["approvals"]:
        token = read_token(handed, public_keys)
        if (
            token is None
            or not _mine(token, "approval", request, context.digest)
            or not is_number(token.get("expires_at"))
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
            asked = ApprovalRequest(view(request, context.digest))
            answer = _normalise(context.callback(asked), context.digest, context.warn)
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
        # One link per request and content from this process, however often Clikgate offers the request
        key = f"{request['id']}:{context.digest}"
        memory = context.notified
        if not notified and memory is not None and memory.has(key):
            notified = True
        if not notified:
            # The approvers' channel gets only so many links an hour; a request over that waits for its link
            if memory is not None and memory.sent_in_the_last_hour(context.now_seconds) >= context.links["max_per_hour"]:
                context.warn(
                    "approval_links_limit",
                    f"more than {context.links['max_per_hour']} approval links in an hour: this request waits for its link (approval.links.max_per_hour)",
                )
            else:
                notified = _send_links(context, context.links)
                if notified and memory is not None:
                    memory.add(key, context.now_seconds)
        # Clikgate offers the request again as soon as a decision is handed in; this is only the fallback
        retry_after = 300 if notified else 60
    made = make_token(
        context.keys[0],
        {
            "v": 1,
            "type": "approval_state",
            "request_id": request["id"],
            "mode": request["mode"],
            "documents_sha256": context.digest,
            "held_since": held_since,
            "notified": notified,
        },
    )
    return {"outcome": "held", "state": made, "retry_after": retry_after}


def decision_token(key: SigningKey, request_id: str, mode: str, digest: str, decision: str, approver: str, now_seconds: int) -> str:
    """A decision made on the review page, as a token for Clikgate to carry back to a signer."""
    return make_token(
        key,
        {
            "v": 1,
            "type": "approval",
            "request_id": request_id,
            "mode": mode,
            "documents_sha256": digest,
            "decision": decision,
            # A name typed into a form: control characters have no place in it
            "approver": _approver_name(approver if is_well_formed(approver) else ""),
            "decided_at": now_seconds,
            "expires_at": now_seconds + 24 * 3600,
        },
    )
