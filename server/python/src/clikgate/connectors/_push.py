"""Push through Firebase Cloud Messaging and the Apple Push Notification service."""

from __future__ import annotations

import base64
import contextlib
import json
import math
import re
import threading
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Mapping, NoReturn, Optional, Pattern, Union
from urllib.parse import urlencode

from clikgate._errors import ConfigurationError
from clikgate._messages._outcomes import SendOutcome, outcome
from clikgate._messages._rich import rich_push_data
from clikgate._messages._types import PushMessage

from ._common import (
    Options,
    Result,
    Seams,
    as_json,
    at,
    body_of,
    by_status,
    call,
    device_tokens,
    epoch,
    result,
    retry_after,
    seconds_until,
    taken,
    told,
    uuid_of,
)
from ._http import Answer, Ask, NoAnswer

PushSender = Callable[[PushMessage], SendOutcome]
_LAST_START = 30.0


@dataclass(frozen=True)
class InvalidToken:
    """A device token that is gone for good: the app was removed from that device. Printed, it shows nothing."""

    token: str = field(repr=False)
    customer_id: str = field(repr=False)
    app_id: Optional[str] = field(repr=False)


def needs(package: str) -> NoReturn:
    raise ConfigurationError(
        f"Push connectors need the {package} package: pip install 'clikgate[push]'", code="missing_package", param=package
    )


def _encode(value: Any) -> str:
    data = value if isinstance(value, bytes) else as_json(value)
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _signer(pem: Any, algorithm: str) -> Optional[Callable[[bytes], bytes]]:
    """Signs for a JWT with the key: RS256, or ES256 in its raw form. None when it isn't such a key."""
    try:
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa, utils
    except ImportError:  # pragma: no cover - depends on the environment
        needs("cryptography")
    if not isinstance(pem, str):
        return None
    try:
        key = serialization.load_pem_private_key(pem.encode("utf-8"), password=None)
    except Exception:
        return None
    if algorithm == "RS256" and isinstance(key, rsa.RSAPrivateKey):
        private = key
        return lambda data: private.sign(data, padding.PKCS1v15(), hashes.SHA256())
    if algorithm == "ES256" and isinstance(key, ec.EllipticCurvePrivateKey) and isinstance(key.curve, ec.SECP256R1):
        curve = key

        def sign(data: bytes) -> bytes:
            r, s = utils.decode_dss_signature(curve.sign(data, ec.ECDSA(hashes.SHA256())))
            return r.to_bytes(32, "big") + s.to_bytes(32, "big")

        return sign
    return None


def _jwt(header: Mapping[str, Any], claims: Mapping[str, Any], sign: Callable[[bytes], bytes]) -> str:
    text = f"{_encode(header)}.{_encode(claims)}"
    return f"{text}.{_encode(sign(text.encode('ascii')))}"


def _together(results: List[Result]) -> Result:
    """One outcome for all the devices of a person: a device that has the message never gets it again."""
    live = [item for item in results if not item.gone]
    for test in (
        lambda value: value.status == "accepted",
        lambda value: value.status == "failed" and value.code == "internal",
        lambda value: value.status == "retry",
        lambda value: True,
    ):
        for item in live:
            if test(item.outcome):
                return item
    return results[-1]


def _gone(status: int, code: Any) -> Result:
    return result(outcome.skipped("no_contact"), status, code, gone=True)


def _connector(
    name: str,
    token: Pattern[str],
    on_invalid_token: Optional[Callable[..., Any]],
    now: Callable[[], float],
    send_one: Callable[[str, PushMessage], Result],
) -> PushSender:
    def send(message: PushMessage) -> SendOutcome:
        devices = device_tokens(message.contact, token)
        if devices is None:
            return told(name, result(outcome.failed("not_configured"), "contact_missing"))
        if not devices:
            return told(name, result(outcome.skipped("no_contact"), "contact_unusable"))
        started = now()
        results: List[Result] = []
        for device in devices:
            if results and now() - started >= _LAST_START:
                break
            sent = send_one(device, message)
            results.append(sent)
            if sent.last:
                break
            if sent.gone and on_invalid_token is not None:
                # The application's own: what it raises changes nothing about the message
                with contextlib.suppress(Exception):
                    on_invalid_token(InvalidToken(device, message.customer_id, message.push.app_id))
        return told(name, _together(results))

    send.__name__ = send.__qualname__ = name
    return send


_TOKEN_URL = "https://oauth2.googleapis.com/token"  # noqa: S105 - an address
_TOKEN_MARGIN = 300.0


def make_fcm(given: Mapping[str, Any], seams: Seams) -> PushSender:
    options = Options("fcm", given)
    account = options.raw("service_account")
    on_invalid_token = options.function("on_invalid_token")
    timeout = options.timeout()
    options.done()
    if isinstance(account, str):
        try:
            account = json.loads(account)
        except (ValueError, RecursionError):
            account = None
    account = dict(account) if isinstance(account, Mapping) else {}
    project, email = account.get("project_id"), account.get("client_email")
    sign = _signer(account.get("private_key"), "RS256")
    if (
        sign is None
        or not isinstance(project, str)
        or not re.fullmatch("[A-Za-z0-9.:-]{1,100}", project)
        or not isinstance(email, str)
        or not email
    ):
        options.refuse(
            "service_account",
            "service_account must be the JSON file of a service account, with its project_id, client_email and private_key.",
        )
    url = f"https://fcm.googleapis.com/v1/projects/{project}/messages:send"
    lock = threading.Lock()
    access: Dict[str, Any] = {"token": "", "until": 0.0}

    def ask_for_token() -> Union[str, Result]:
        now = int(seams.now())
        claims = {
            "iss": email,
            "scope": "https://www.googleapis.com/auth/firebase.messaging",
            "aud": _TOKEN_URL,
            "iat": now,
            "exp": now + 3600,
        }
        fields = {
            "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
            "assertion": _jwt({"alg": "RS256", "typ": "JWT"}, claims, sign),
        }
        unavailable = outcome.retry("provider_unavailable")  # nothing was sent: this call only asks for a token
        try:
            answer = seams.exchange(
                Ask(_TOKEN_URL, {"content-type": "application/x-www-form-urlencoded"}, urlencode(fields).encode("ascii"), timeout)
            )
        except NoAnswer as error:
            return result(unavailable, f"token {error.kind}")
        said, status = body_of(answer), answer.status
        if status == 429:
            return result(outcome.retry("rate_limited", retry_after(answer)), f"token {status}")
        if 300 <= status < 500 and status != 408:
            return result(outcome.failed("not_configured"), f"token {status}", at(said, "error"))
        if status != 200:
            return result(unavailable, f"token {status}")
        token, seconds = at(said, "access_token"), at(said, "expires_in")
        if not isinstance(token, str) or not re.fullmatch("[!-~]+", token):
            return result(unavailable, "token unreadable")
        access.update(token=token, until=seams.now() + (seconds if type(seconds) is int else 0) - _TOKEN_MARGIN)
        return token

    def sign_in() -> Union[str, Result]:
        """The access token, or why there is none."""
        with lock:
            return str(access["token"]) if access["token"] and seams.now() < access["until"] else ask_for_token()

    def send_one(device: str, message: PushMessage) -> Result:
        # Before every device: a refused token was dropped, perhaps by another message
        used = sign_in()
        if isinstance(used, Result):
            return used._replace(last=True)
        push, image = message.push, message.push.image_url
        expires = epoch(message.expires_at)
        rich = rich_push_data(message)
        apple: Dict[str, Any] = {
            "headers": {"apns-priority": "10", "apns-expiration": str(expires), "apns-collapse-id": message.id},
            "payload": {"aps": {"sound": "default", **({"mutable-content": 1} if image else {})}},
            **({"fcm_options": {"image": image}} if image else {}),
        }
        body = {
            "token": device,
            "notification": {"title": push.title, "body": push.body, **({"image": image} if image else {})},
            "data": {"clikgate_message_id": message.id, **({"deep_link": push.deep_link} if push.deep_link else {})},
            "android": {
                "priority": "high",
                "ttl": f"{seconds_until(message.expires_at, seams.now())}s",
                "notification": {"tag": message.id},
            },
            "apns": apple,
        }
        if rich is not None:
            body = _fcm_rich(device, message, rich, seams.now())
        headers = {"content-type": "application/json", "authorization": f"Bearer {used}"}

        def read(answer: Answer) -> Result:
            status = answer.status
            if taken(answer):
                return by_status(answer)
            error = at(body_of(answer), "error")
            details = at(error, "details")
            codes = [at(item, "errorCode") for item in details] if isinstance(details, list) else []
            code = next((item for item in codes if isinstance(item, str)), at(error, "status"))
            if status == 401:
                with lock:
                    if access["token"] == used:
                        access["token"] = ""
            if code == "UNREGISTERED":
                return _gone(status, code)
            if status == 429 or code == "QUOTA_EXCEEDED":
                after = retry_after(answer)
                return result(outcome.retry("rate_limited", 60 if after is None else after), status, code)
            if status == 503 or code == "UNAVAILABLE":
                return result(outcome.retry("provider_unavailable", retry_after(answer)), status, code)
            return by_status(answer, code)

        return call(seams.exchange, Ask(url, headers, as_json({"message": body}), timeout), read)

    return _connector("fcm", re.compile("[!-~]{1,4096}"), on_invalid_token, seams.now, send_one)


def _rich_end(expires: int, rich: Mapping[str, Any]) -> int:
    """When a rich push is too late: the earlier of the message's end and the design's."""
    return min(expires, rich["expires_at"]) if rich["expires_at"] else expires


def _fcm_rich(device: str, message: PushMessage, rich: Mapping[str, Any], now: float) -> Dict[str, Any]:
    """A rich push (SPEC 42.3): a data message on Android when every Android device can draw it, else the plain alert
    there; on an iPhone always the alert with the add-on's keys."""
    push = message.push
    expires = _rich_end(epoch(message.expires_at), rich)
    ttl = f"{min(2_419_200, max(0, math.floor(expires - now)))}s"
    aps: Dict[str, Any] = {"sound": "default", **rich["apns"]["aps"]}
    data = {"clikgate_message_id": message.id, **({"deep_link": push.deep_link} if push.deep_link else {})}
    body: Dict[str, Any] = {"token": device}
    if rich["data_only"]:
        body["data"] = {**data, **rich["data"]}
        body["android"] = {"priority": "high", "ttl": ttl}
        aps = {"alert": {"title": push.title, "body": push.body}, **aps}
    else:
        body["notification"] = {"title": push.title, "body": push.body, **({"image": push.image_url} if push.image_url else {})}
        body["data"] = data
        body["android"] = {"priority": "high", "ttl": ttl, "notification": {"tag": message.id}}
    body["apns"] = {
        "headers": {
            "apns-push-type": "alert",
            "apns-priority": "10",
            "apns-expiration": str(expires),
            "apns-collapse-id": rich["collapse_id"],
        },
        "payload": {"aps": aps, "cg": rich["apns"]["cg"]},
    }
    return body


_APPLE_TOKEN = 50 * 60.0
_APPLE_SETUP = ("DeviceTokenNotForTopic", "BadTopic", "MissingTopic", "TopicDisallowed")
_APPLE_ID = re.compile("[A-Za-z0-9]{1,20}")


def make_apns(given: Mapping[str, Any], seams: Seams) -> PushSender:
    """``seams.exchange`` speaks HTTP/2."""
    options = Options("apns", given)
    key_id, team_id = options.text("key_id", _APPLE_ID), options.text("team_id", _APPLE_ID)
    p8 = options.raw("p8")
    topic = options.text("topic", re.compile("[A-Za-z0-9.-]{1,255}"))
    sandbox = options.one_of("environment", "production", "sandbox") == "sandbox"
    host = "api.sandbox.push.apple.com" if sandbox else "api.push.apple.com"
    on_invalid_token = options.function("on_invalid_token")
    timeout = options.timeout()
    options.done()
    sign = _signer(p8, "ES256")
    if sign is None:
        options.refuse("p8", "p8 must be the text of the key file from Apple (AuthKey_….p8).")
    signer = sign
    lock = threading.Lock()
    kept: Dict[str, Any] = {"token": "", "made_at": 0.0}

    def bearer(refused: str = "") -> str:
        with lock:
            if not kept["token"] or kept["token"] == refused or seams.now() - kept["made_at"] >= _APPLE_TOKEN:
                token = _jwt({"alg": "ES256", "kid": key_id}, {"iss": team_id, "iat": int(seams.now())}, signer)
                kept.update(token=token, made_at=seams.now())
            return str(kept["token"])

    def read(answer: Answer) -> Result:
        status = answer.status
        if status == 200:
            return by_status(answer)
        reason = at(body_of(answer), "reason")
        if status == 410:
            return _gone(status, reason)
        if status == 429:
            after = 1200 if reason == "TooManyProviderTokenUpdates" else retry_after(answer)
            return result(outcome.retry("rate_limited", after), status, reason)
        if status >= 500:
            return result(outcome.retry("provider_unavailable", 900), status, reason)
        if reason in _APPLE_SETUP:
            return result(outcome.failed("not_configured"), status, reason)
        return by_status(answer, reason)

    def send_one(device: str, message: PushMessage) -> Result:
        push, rich = message.push, rich_push_data(message)
        body: Dict[str, Any] = {
            "aps": {
                "alert": {"title": push.title, "body": push.body},
                "sound": "default",
                **({"mutable-content": 1} if push.image_url and rich is None else {}),
            },
            "clikgate_message_id": message.id,
        }
        expires, collapse = epoch(message.expires_at), message.id
        if rich is not None:
            # A rich push (SPEC 42.4): the add-on's keys, the group as the collapse ID, no image
            body["aps"].update(rich["apns"]["aps"])
            body["cg"] = rich["apns"]["cg"]
            expires, collapse = _rich_end(expires, rich), rich["collapse_id"]
        if push.deep_link:
            body["deep_link"] = push.deep_link
        if push.image_url and rich is None:
            body["image_url"] = push.image_url

        def ask(token: str) -> Ask:
            headers = {
                "content-type": "application/json",
                "authorization": f"bearer {token}",
                "apns-push-type": "alert",
                "apns-topic": topic,
                "apns-priority": "10",
                "apns-expiration": str(expires),
                "apns-collapse-id": collapse,
                "apns-id": uuid_of(f"{message.id}\n{device}"),
            }
            return Ask(f"https://{host}/3/device/{device}", headers, as_json(body), timeout)

        used = bearer()
        sent = call(seams.exchange, ask(used), read)
        if not sent.note.endswith(" ExpiredProviderToken"):
            return sent
        # Apple didn't look at the message, only at the token's age: the one answer after which the same call is made again
        return call(seams.exchange, ask(bearer(refused=used)), read)

    return _connector("apns", re.compile("(?:[0-9A-Fa-f]{2}){1,100}"), on_invalid_token, seams.now, send_one)
