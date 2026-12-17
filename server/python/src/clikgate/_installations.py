"""Uninstalls reported by your server: ``clikgate.installations`` (SPEC section 37), sync and async.

Clikgate never receives a device token here, and no method takes one. Installation IDs are sent in the request body
only, and the SDK never writes them to a log line or to an error message of its own.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Callable, Dict, Mapping, Optional, Sequence, Union, cast

from ._core import AsyncCore, Core
from ._errors import InvalidRequestError, local_error
from ._http import ApiRequest, RequestOptions, encode_path_segment, format_date, require_id
from ._models import PushResultOutcome, PushResults, UninstallCheckRequest
from .installations import PUSH_RESULTS_MAX_ITEMS, push_result_from_apns, push_result_from_fcm

__all__ = ["AsyncInstallations", "Installations", "TimeLike"]

#: A time: a timezone-aware ``datetime`` (sent in UTC) or an RFC 3339 string (sent as given).
TimeLike = Union[datetime, str]

_PATH = "/v1/installations/push-results"


def wire_time(value: Any, now: float, param: str) -> str:
    """A time as SPEC section 4 sends it: a ``datetime`` in UTC, a string as given; unset is the SDK clock's now."""
    if value is None:
        ms = round(now * 1000)
        return format_date(datetime.fromtimestamp(ms // 1000, tz=timezone.utc).replace(microsecond=(ms % 1000) * 1000))
    if isinstance(value, datetime):
        if value.tzinfo is None:
            raise local_error("invalid_argument", f"{param} must be timezone-aware (e.g. datetime.now(timezone.utc)).", param)
        return format_date(value)
    if isinstance(value, str):
        return value  # strings go as given: the API checks them
    raise local_error("invalid_argument", f"{param} must be a datetime or an RFC 3339 string.", param)


def defined(**fields: Any) -> Dict[str, Any]:
    return {k: v for k, v in fields.items() if v is not None}


def at_index(index: int, fn: Callable[[], Dict[str, Any]]) -> Dict[str, Any]:
    """Run ``fn``, setting the item's index on a local error."""
    try:
        return fn()
    except InvalidRequestError as err:
        err.index = index
        raise


def _text(value: Any, param: str) -> str:
    # The message never contains the value: installation IDs stay out of error messages
    if not isinstance(value, str) or not value:
        raise local_error("invalid_argument", f"{param} must be a non-empty string.", param)
    return value


def _item(
    app_id: Any, installation_id: Any, result: Any, observed_at: Any, provider: Any, check_request_id: Any, now: float
) -> Dict[str, Any]:
    installation = _text(installation_id, "installation_id")
    return defined(
        app_id=_text(app_id, "app_id"),
        installation_id=installation,
        result=_text(result, "result"),
        observed_at=wire_time(observed_at, now, "observed_at"),
        provider=provider,
        check_request_id=check_request_id,
    )


def _single(item: Dict[str, Any]) -> ApiRequest:
    return ApiRequest("POST", _PATH, body={"results": [item]})


def _batch(items: Any, now: float) -> ApiRequest:
    if isinstance(items, (str, bytes, Mapping)) or not isinstance(items, Sequence) or len(items) == 0:
        raise local_error("invalid_argument", "Send at least one push result.", "items")
    if len(items) > PUSH_RESULTS_MAX_ITEMS:
        raise local_error("too_many_items", f"Send at most {PUSH_RESULTS_MAX_ITEMS} push results per call.", "items")

    def one(item: Any) -> Callable[[], Dict[str, Any]]:
        def build() -> Dict[str, Any]:
            if not isinstance(item, Mapping):
                raise local_error("invalid_argument", "Each push result must be a dict.", "items")
            return _item(
                item.get("app_id"),
                item.get("installation_id"),
                item.get("result"),
                item.get("observed_at"),
                item.get("provider"),
                item.get("check_request_id"),
                now,
            )

        return build

    return ApiRequest("POST", _PATH, body={"results": [at_index(i, one(item)) for i, item in enumerate(items)]})


def _check_request_path(request_id: str) -> str:
    return f"/v1/uninstall-check-requests/{encode_path_segment(require_id(request_id, 'request_id'))}"


def _first(data: Any) -> PushResultOutcome:
    return cast(PushResults, data)["results"][0]


class Installations:
    """Report what your own pushes tell you (scope ``installs:write``). Your server needs the installation ID next to
    each device token: read it with ``installation_from_request`` where your app registers its push token.

    ``push_result_from_apns`` and ``push_result_from_fcm`` read the provider's answer (also in the module
    ``clikgate.installations``, without a client)."""

    #: Read Apple's answer to one push (``unregistered``, ``delivered`` or ``other``).
    push_result_from_apns = staticmethod(push_result_from_apns)
    #: Read Firebase's answer to one push (``unregistered``, ``delivered`` or ``other``).
    push_result_from_fcm = staticmethod(push_result_from_fcm)

    def __init__(self, core: Core) -> None:
        self._core = core

    def _now(self) -> float:
        return self._core.requester.s.clock.now()

    def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return self._core.requester.request(req.with_options(options))[1]

    def report_uninstalled(
        self,
        installation_id: str,
        *,
        app_id: str,
        observed_at: Optional[TimeLike] = None,
        provider: Optional[str] = None,
        check_request_id: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> PushResultOutcome:
        """Report that the app was uninstalled: Apple or Firebase answered that the device is gone (``result:
        "unregistered"``). The same uninstall reported again is ``duplicate``, never a second uninstall.

        Example::

            outcome = clikgate.installations.report_uninstalled(installation_id, app_id=app_id, provider="apns")
            print(outcome["outcome"])   # applied, duplicate, stale, unknown_installation or route_off
        """
        item = _item(app_id, installation_id, "unregistered", observed_at, provider, check_request_id, self._now())
        return _first(self._send(_single(item), request_options))

    def report_still_installed(
        self,
        installation_id: str,
        *,
        app_id: str,
        observed_at: Optional[TimeLike] = None,
        provider: Optional[str] = None,
        check_request_id: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> PushResultOutcome:
        """Report that a push was delivered, so the app is still installed (``result: "still_installed"``).

        Example::

            clikgate.installations.report_still_installed(installation_id, app_id=app_id, provider="fcm", check_request_id=request["id"])
        """
        item = _item(app_id, installation_id, "still_installed", observed_at, provider, check_request_id, self._now())
        return _first(self._send(_single(item), request_options))

    def report_no_push_token(
        self,
        installation_id: str,
        *,
        app_id: str,
        observed_at: Optional[TimeLike] = None,
        check_request_id: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> PushResultOutcome:
        """Report that your server has no push token for this installation, so it can't check it
        (``result: "no_push_token"``).

        Example::

            clikgate.installations.report_no_push_token(installation_id, app_id=app_id, check_request_id=request["id"])
        """
        item = _item(app_id, installation_id, "no_push_token", observed_at, None, check_request_id, self._now())
        return _first(self._send(_single(item), request_options))

    def report_push_results(self, items: Sequence[Mapping[str, Any]], *, request_options: Optional[RequestOptions] = None) -> PushResults:
        """Report up to 500 push results in one call. An item is ``{app_id, installation_id, result, observed_at?,
        provider?, check_request_id?}``; ``result`` is ``unregistered``, ``still_installed`` or ``no_push_token``. One
        bad item never fails the batch: each outcome says what happened, in order. The SDK never splits a batch.

        Example::

            results = clikgate.installations.report_push_results([
                {"app_id": app_id, "installation_id": "a1…", "result": "unregistered", "provider": "apns"},
                {"app_id": app_id, "installation_id": "b2…", "result": "still_installed", "check_request_id": request["id"]},
            ])["results"]
        """
        return cast(PushResults, self._send(_batch(items, self._now()), request_options))

    def get_check_request(self, request_id: str, *, request_options: Optional[RequestOptions] = None) -> UninstallCheckRequest:
        """An uninstall check request, with its ``status`` and the answers so far.

        Example::

            request = clikgate.installations.get_check_request("ucr_01J…")
            print(request["status"], request["answered_count"], request["installations_count"])
        """
        return cast(UninstallCheckRequest, self._send(ApiRequest("GET", _check_request_path(request_id)), request_options))


class AsyncInstallations:
    """Report what your own pushes tell you (async). See :class:`Installations`."""

    push_result_from_apns = staticmethod(push_result_from_apns)
    push_result_from_fcm = staticmethod(push_result_from_fcm)

    def __init__(self, core: AsyncCore) -> None:
        self._core = core

    def _now(self) -> float:
        return self._core.requester.s.clock.now()

    async def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return (await self._core.requester.request(req.with_options(options)))[1]

    async def report_uninstalled(
        self,
        installation_id: str,
        *,
        app_id: str,
        observed_at: Optional[TimeLike] = None,
        provider: Optional[str] = None,
        check_request_id: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> PushResultOutcome:
        """Report that the app was uninstalled (``result: "unregistered"``).

        Example::

            outcome = await clikgate.installations.report_uninstalled(installation_id, app_id=app_id, provider="apns")
        """
        item = _item(app_id, installation_id, "unregistered", observed_at, provider, check_request_id, self._now())
        return _first(await self._send(_single(item), request_options))

    async def report_still_installed(
        self,
        installation_id: str,
        *,
        app_id: str,
        observed_at: Optional[TimeLike] = None,
        provider: Optional[str] = None,
        check_request_id: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> PushResultOutcome:
        """Report that a push was delivered (``result: "still_installed"``)."""
        item = _item(app_id, installation_id, "still_installed", observed_at, provider, check_request_id, self._now())
        return _first(await self._send(_single(item), request_options))

    async def report_no_push_token(
        self,
        installation_id: str,
        *,
        app_id: str,
        observed_at: Optional[TimeLike] = None,
        check_request_id: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> PushResultOutcome:
        """Report that your server has no push token for this installation (``result: "no_push_token"``)."""
        item = _item(app_id, installation_id, "no_push_token", observed_at, None, check_request_id, self._now())
        return _first(await self._send(_single(item), request_options))

    async def report_push_results(
        self, items: Sequence[Mapping[str, Any]], *, request_options: Optional[RequestOptions] = None
    ) -> PushResults:
        """Report up to 500 push results in one call. See :meth:`Installations.report_push_results`."""
        return cast(PushResults, await self._send(_batch(items, self._now()), request_options))

    async def get_check_request(self, request_id: str, *, request_options: Optional[RequestOptions] = None) -> UninstallCheckRequest:
        """An uninstall check request, with its ``status`` and the answers so far."""
        req = ApiRequest("GET", _check_request_path(request_id))
        return cast(UninstallCheckRequest, await self._send(req, request_options))
