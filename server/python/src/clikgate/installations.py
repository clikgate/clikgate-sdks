"""Read Apple's and Firebase's answers to your own pushes (SPEC section 37). No API key or client needed.

Your server sends pushes with its own Apple push key and Firebase service account. When Apple or Firebase answers that
a device is gone, the app was uninstalled: report it with ``clikgate.installations.report_uninstalled``. These helpers
never take a device token.

Example::

    from clikgate import installations

    if installations.push_result_from_apns(res.status_code, res.content) == installations.PushResult.UNREGISTERED:
        clikgate.installations.report_uninstalled(installation_id, app_id=app_id, provider="apns")
"""

from __future__ import annotations

import json
from typing import Any, Final, Mapping, Optional, Union

__all__ = ["PUSH_RESULTS_MAX_ITEMS", "PushResult", "push_result_from_apns", "push_result_from_fcm"]

#: The most items ``report_push_results`` takes in one call. The SDK never splits a batch on its own.
PUSH_RESULTS_MAX_ITEMS: Final = 500


class PushResult:
    """What a provider's answer to one push says (plain strings)."""

    #: The app was uninstalled: report it with ``report_uninstalled``.
    UNREGISTERED: Final = "unregistered"
    #: The push was delivered: report it with ``report_still_installed``.
    DELIVERED: Final = "delivered"
    #: Says nothing about the app (a bad token, a quota, a network problem): never report it.
    OTHER: Final = "other"


#: Apple's response body: text, bytes, a parsed dict, or ``None``.
ApnsBody = Union[str, bytes, bytearray, memoryview, Mapping[str, Any], None]
#: Firebase's error: a code (``"UNREGISTERED"``, ``"messaging/registration-token-not-registered"``), the FCM HTTP v1
#: error body as a dict, or ``None`` / ``""`` for a success.
FcmError = Union[str, Mapping[str, Any], None]

_FCM_UNREGISTERED = frozenset({"unregistered", "not_found", "registration-token-not-registered"})


def push_result_from_apns(status: int, body: ApnsBody = None) -> str:
    """Read Apple's answer to one push: ``status`` is the HTTP status, ``body`` the response body. ``200`` is
    ``delivered``; ``410`` with reason ``Unregistered`` is ``unregistered``; anything else (another reason, another
    status, a body that isn't JSON) is ``other``. Never raises.

    Example::

        if installations.push_result_from_apns(res.status_code, res.content) == "unregistered":
            clikgate.installations.report_uninstalled(installation_id, app_id=app_id, provider="apns")
    """
    if status == 200:
        return PushResult.DELIVERED
    if status != 410:
        return PushResult.OTHER
    parsed: Any = body
    try:
        if isinstance(body, (bytes, bytearray, memoryview)):
            parsed = json.loads(bytes(body).decode("utf-8"))
        elif isinstance(body, str):
            parsed = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return PushResult.OTHER
    if isinstance(parsed, Mapping) and parsed.get("reason") == "Unregistered":
        return PushResult.UNREGISTERED
    return PushResult.OTHER


def _fcm_code(code: str) -> str:
    c = code.strip().lower()
    if c.startswith("messaging/"):
        c = c[len("messaging/") :]
    return PushResult.UNREGISTERED if c in _FCM_UNREGISTERED else PushResult.OTHER


def push_result_from_fcm(error: FcmError = None) -> str:
    """Read Firebase's answer to one push. ``None`` or ``""`` is a success (``delivered``). A string is an error code:
    ``UNREGISTERED``, ``NOT_FOUND`` (any case) or ``messaging/registration-token-not-registered`` (with or without the
    prefix) is ``unregistered``; any other code is ``other``. A dict is the FCM HTTP v1 error body
    (``{"error": {"status", "details"}}``): the first ``details[].errorCode``, else ``status``. Never raises.

    Example::

        try:
            messaging.send(message)
            clikgate.installations.report_still_installed(installation_id, app_id=app_id, provider="fcm")
        except firebase_admin.exceptions.FirebaseError as err:
            if installations.push_result_from_fcm(err.code) == "unregistered":
                clikgate.installations.report_uninstalled(installation_id, app_id=app_id, provider="fcm")
    """
    if error is None or error == "":
        return PushResult.DELIVERED
    if isinstance(error, str):
        return _fcm_code(error)
    inner = error.get("error") if isinstance(error, Mapping) else None
    if not isinstance(inner, Mapping):
        return PushResult.OTHER
    details = inner.get("details")
    if isinstance(details, (list, tuple)):
        for d in details:
            code = d.get("errorCode") if isinstance(d, Mapping) else None
            if isinstance(code, str):
                return _fcm_code(code)
    status: Optional[Any] = inner.get("status")
    return _fcm_code(status) if isinstance(status, str) else PushResult.OTHER
