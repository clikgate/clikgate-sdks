"""Custom referral codes: codes you make by hand in a referral programme, for a person, a partner or a campaign
(SPEC section 43), sync and async.

An owner who is one of your customers is given by your customer ID (sent as ``customer_user_id``), never by email or
phone. The SDK never writes customer IDs or owner display names to a log line or to an error message of its own.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, AsyncIterator, Dict, Iterator, Mapping, Optional, Sequence, Union, cast

from ._core import AsyncCore, Core
from ._errors import local_error
from ._http import ApiRequest, RequestOptions, encode_path_segment, format_date, require_id
from ._models import ReferralCode, ReferralCodeCheck, ReferralCodeOwner, ReferralCodePage, ReferralCodeSuggestion

__all__ = ["AsyncReferralCodes", "ReferralCodes"]

#: A date-time: a timezone-aware ``datetime`` or an RFC 3339 string.
DateInput = Union[datetime, str]

_BASE = "/v1/referral-codes"

#: The owner keys sent as given (``customer_id`` is sent as ``customer_user_id``).
_OWNER_KEYS = ("type", "display_name", "referrer_id", "partner_id", "name")


class _Unset:
    def __repr__(self) -> str:
        return "UNSET"


#: The default of optional ``update`` arguments, where ``None`` is a value of its own (it clears the field).
_UNSET: Any = _Unset()


def _defined(**fields: Any) -> Dict[str, Any]:
    return {k: v for k, v in fields.items() if v is not None and v is not _UNSET}


def _given(**fields: Any) -> Dict[str, Any]:
    return {k: v for k, v in fields.items() if v is not _UNSET}


def _code_path(code_id: str, suffix: str = "") -> str:
    return f"{_BASE}/{encode_path_segment(require_id(code_id, 'code_id'))}{suffix}"


def _when(value: Any, name: str) -> Any:
    """A date-time as RFC 3339; ``None`` and ``UNSET`` pass through (``None`` clears it in ``update``)."""
    if value is None or value is _UNSET:
        return value
    if isinstance(value, datetime) and value.tzinfo is None:
        raise local_error("invalid_argument", "Datetimes must be timezone-aware (e.g. datetime.now(timezone.utc)).", name)
    return format_date(value)


def _list(value: Any) -> Any:
    if value is None or value is _UNSET or isinstance(value, (str, bytes)) or not isinstance(value, Sequence):
        return value
    return list(value)


def _owner(owner: Any) -> Dict[str, Any]:
    """The owner as the API takes it: ``customer_id`` becomes ``customer_user_id``."""
    if not isinstance(owner, Mapping) or not owner:
        raise local_error("invalid_argument", "owner is required: a person, a partner or a campaign.", "owner")
    wire: Dict[str, Any] = {k: owner[k] for k in _OWNER_KEYS if owner.get(k) is not None}
    if "customer_id" in owner:
        wire["customer_user_id"] = require_id(owner.get("customer_id"), "customer_id")
    return wire


def _create_req(
    program_id: Any,
    owner: Any,
    code: Optional[str],
    generate: Optional[bool],
    valid_from: Optional[DateInput],
    valid_until: Optional[DateInput],
    max_uses: Optional[int],
    platforms: Optional[Sequence[str]],
    countries: Optional[Sequence[str]],
    label: Optional[str],
) -> ApiRequest:
    body = _defined(
        program_id=require_id(program_id, "program_id"),
        owner=_owner(owner),
        code=code,
        generate=generate,
        valid_from=_when(valid_from, "valid_from"),
        valid_until=_when(valid_until, "valid_until"),
        max_uses=max_uses,
        platforms=_list(platforms),
        countries=_list(countries),
        label=label,
    )
    return ApiRequest("POST", _BASE, body=body)


def _update_req(
    code_id: str,
    owner: Any,
    valid_from: Any,
    valid_until: Any,
    max_uses: Any,
    platforms: Any,
    countries: Any,
    label: Any,
    code: Any,
    program_id: Any,
) -> ApiRequest:
    path = _code_path(code_id)
    body = _given(
        owner=owner if owner is _UNSET or owner is None else _owner(owner),
        valid_from=_when(valid_from, "valid_from"),
        valid_until=_when(valid_until, "valid_until"),
        max_uses=max_uses,
        platforms=_list(platforms),
        countries=_list(countries),
        label=label,
        code=code,
        program_id=program_id,
    )
    return ApiRequest("PATCH", path, body=body)


def _list_req(
    program_id: Optional[str],
    origin: Optional[str],
    status: Optional[str],
    owner_type: Optional[str],
    referrer_id: Optional[str],
    partner_id: Optional[str],
    q: Optional[str],
    limit: Optional[int],
    starting_after: Optional[str],
    ending_before: Optional[str],
) -> ApiRequest:
    query = _defined(
        program_id=program_id,
        origin=origin,
        status=status,
        owner_type=owner_type,
        referrer_id=referrer_id,
        partner_id=partner_id,
        q=q,
        limit=limit,
        starting_after=starting_after,
        ending_before=ending_before,
    )
    return ApiRequest("GET", _BASE, query=query)


def _check_req(code: Any) -> ApiRequest:
    if not isinstance(code, str) or not code:
        raise local_error("invalid_argument", "code must be a non-empty string.", "code")
    return ApiRequest("POST", f"{_BASE}/check", body={"code": code})


class ReferralCodes:
    """Custom referral codes: ``create``, ``list``, ``list_page``, ``get``, ``update``, ``disable``, ``enable``, ``check``
    and ``suggest``.

    Every call needs custom referral codes turned on for your organisation (else ``PermissionError``,
    ``custom_referral_codes_unavailable``). The programme's own codes are listed too (``origin="program"``) but are
    read-only here: change them through the referrer.
    """

    def __init__(self, core: Core) -> None:
        self._core = core

    def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return self._core.requester.request(req.with_options(options))[1]

    def create(
        self,
        *,
        program_id: str,
        owner: ReferralCodeOwner,
        code: Optional[str] = None,
        generate: Optional[bool] = None,
        valid_from: Optional[DateInput] = None,
        valid_until: Optional[DateInput] = None,
        max_uses: Optional[int] = None,
        platforms: Optional[Sequence[str]] = None,
        countries: Optional[Sequence[str]] = None,
        label: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> ReferralCode:
        """Make a custom referral code, with its own short link and QR code.

        Args:
            owner: ``{"type": "person", "customer_id": …, "display_name": …}`` (one of your customers, found or made as a
                referrer of the programme), ``{"type": "person", "referrer_id": …}``, ``{"type": "partner",
                "partner_id": …}``, ``{"type": "campaign", "name": …}`` or ``{"type": "campaign", "referrer_id": …}``.
            code: the code (4-20 letters and digits; kept in upper case). Pass it or ``generate=True`` (8 characters).
                A code in use raises ``ConflictError`` (``code_taken``, three free codes in ``raw["suggestions"]``).
            valid_from, valid_until: a timezone-aware ``datetime`` or an RFC 3339 string.
            max_uses: 1 to 10,000,000.
            platforms: ``ios``, ``android``, ``web`` (empty: every platform).
            countries: ISO 3166-1 alpha-2 codes (empty: every country).
            label: up to 80 characters.

        Example::

            code = clikgate.referral_codes.create(
                program_id="rpg_01J…", owner={"type": "person", "customer_id": user.id}, code="LAGOSFAIR", max_uses=500
            )
            print(code["code"], code["url"])
        """
        req = _create_req(program_id, owner, code, generate, valid_from, valid_until, max_uses, platforms, countries, label)
        return cast(ReferralCode, self._send(req, request_options))

    def list_page(
        self,
        *,
        program_id: Optional[str] = None,
        origin: Optional[str] = None,
        status: Optional[str] = None,
        owner_type: Optional[str] = None,
        referrer_id: Optional[str] = None,
        partner_id: Optional[str] = None,
        q: Optional[str] = None,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        ending_before: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> ReferralCodePage:
        """Fetch one page of referral codes (``origin``: ``custom`` or ``program``; ``status``: ``active`` or
        ``disabled``; ``owner_type``: ``person``, ``partner`` or ``campaign``; ``q`` searches the codes).

        Example::

            page = clikgate.referral_codes.list_page(program_id="rpg_01J…", status="active", limit=100)
        """
        req = _list_req(program_id, origin, status, owner_type, referrer_id, partner_id, q, limit, starting_after, ending_before)
        return cast(ReferralCodePage, self._send(req, request_options))

    def list(
        self,
        *,
        program_id: Optional[str] = None,
        origin: Optional[str] = None,
        status: Optional[str] = None,
        owner_type: Optional[str] = None,
        referrer_id: Optional[str] = None,
        partner_id: Optional[str] = None,
        q: Optional[str] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Iterator[ReferralCode]:
        """Iterate over every referral code that matches, fetching pages lazily.

        Example::

            for code in clikgate.referral_codes.list(program_id="rpg_01J…", origin="custom"):
                print(code["code"], code["uses"])
        """
        cursor: Optional[str] = None
        while True:
            page = self.list_page(
                program_id=program_id,
                origin=origin,
                status=status,
                owner_type=owner_type,
                referrer_id=referrer_id,
                partner_id=partner_id,
                q=q,
                limit=limit,
                starting_after=cursor,
                request_options=request_options,
            )
            yield from page.get("data") or []
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    def get(self, code_id: str, *, request_options: Optional[RequestOptions] = None) -> ReferralCode:
        """Fetch a referral code (``stats`` is ``None`` when not sent).

        Example::

            code = clikgate.referral_codes.get("cod_01J…")
        """
        return cast(ReferralCode, self._send(ApiRequest("GET", _code_path(code_id)), request_options))

    def update(
        self,
        code_id: str,
        *,
        owner: ReferralCodeOwner = _UNSET,
        valid_from: Optional[DateInput] = _UNSET,
        valid_until: Optional[DateInput] = _UNSET,
        max_uses: Optional[int] = _UNSET,
        platforms: Sequence[str] = _UNSET,
        countries: Sequence[str] = _UNSET,
        label: Optional[str] = _UNSET,
        code: str = _UNSET,
        program_id: str = _UNSET,
        request_options: Optional[RequestOptions] = None,
    ) -> ReferralCode:
        """Change a custom referral code. Only the arguments given are sent; ``None`` for ``valid_from``,
        ``valid_until``, ``max_uses`` or ``label`` clears it.

        ``code`` and ``program_id`` change only before the code's first use (``ConflictError``, ``code_locked``).

        Example::

            clikgate.referral_codes.update("cod_01J…", max_uses=1000, valid_until=None)
        """
        req = _update_req(code_id, owner, valid_from, valid_until, max_uses, platforms, countries, label, code, program_id)
        return cast(ReferralCode, self._send(req, request_options))

    def disable(self, code_id: str, *, request_options: Optional[RequestOptions] = None) -> ReferralCode:
        """Turn a code off (idempotent). A disabled code answers like an unknown code; it is never given to anyone else.

        Example::

            clikgate.referral_codes.disable("cod_01J…")
        """
        return cast(ReferralCode, self._send(ApiRequest("POST", _code_path(code_id, "/disable")), request_options))

    def enable(self, code_id: str, *, request_options: Optional[RequestOptions] = None) -> ReferralCode:
        """Turn a disabled code back on (idempotent).

        Example::

            clikgate.referral_codes.enable("cod_01J…")
        """
        return cast(ReferralCode, self._send(ApiRequest("POST", _code_path(code_id, "/enable")), request_options))

    def check(self, code: str, *, request_options: Optional[RequestOptions] = None) -> ReferralCodeCheck:
        """Whether a code is free, without making anything (``reason``: ``taken``, ``invalid`` or ``None``; three
        ``suggestions`` when it isn't).

        Example::

            answer = clikgate.referral_codes.check("LAGOSFAIR")
            if not answer["available"]:
                print(answer["message"], answer["suggestions"])
        """
        return cast(ReferralCodeCheck, self._send(_check_req(code), request_options))

    def suggest(self, *, request_options: Optional[RequestOptions] = None) -> ReferralCodeSuggestion:
        """One free 8-character code.

        Example::

            code = clikgate.referral_codes.suggest()["code"]
        """
        return cast(ReferralCodeSuggestion, self._send(ApiRequest("POST", f"{_BASE}/generate"), request_options))


class AsyncReferralCodes:
    """Custom referral codes (async). See :class:`ReferralCodes`."""

    def __init__(self, core: AsyncCore) -> None:
        self._core = core

    async def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return (await self._core.requester.request(req.with_options(options)))[1]

    async def create(
        self,
        *,
        program_id: str,
        owner: ReferralCodeOwner,
        code: Optional[str] = None,
        generate: Optional[bool] = None,
        valid_from: Optional[DateInput] = None,
        valid_until: Optional[DateInput] = None,
        max_uses: Optional[int] = None,
        platforms: Optional[Sequence[str]] = None,
        countries: Optional[Sequence[str]] = None,
        label: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> ReferralCode:
        """Make a custom referral code. See :meth:`ReferralCodes.create`.

        Example::

            code = await clikgate.referral_codes.create(program_id="rpg_01J…", owner={"type": "campaign", "name": "Radio"}, generate=True)
        """
        req = _create_req(program_id, owner, code, generate, valid_from, valid_until, max_uses, platforms, countries, label)
        return cast(ReferralCode, await self._send(req, request_options))

    async def list_page(
        self,
        *,
        program_id: Optional[str] = None,
        origin: Optional[str] = None,
        status: Optional[str] = None,
        owner_type: Optional[str] = None,
        referrer_id: Optional[str] = None,
        partner_id: Optional[str] = None,
        q: Optional[str] = None,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        ending_before: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> ReferralCodePage:
        """Fetch one page of referral codes."""
        req = _list_req(program_id, origin, status, owner_type, referrer_id, partner_id, q, limit, starting_after, ending_before)
        return cast(ReferralCodePage, await self._send(req, request_options))

    async def list(
        self,
        *,
        program_id: Optional[str] = None,
        origin: Optional[str] = None,
        status: Optional[str] = None,
        owner_type: Optional[str] = None,
        referrer_id: Optional[str] = None,
        partner_id: Optional[str] = None,
        q: Optional[str] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> AsyncIterator[ReferralCode]:
        """Iterate over every referral code that matches, fetching pages lazily.

        Example::

            async for code in clikgate.referral_codes.list(origin="custom"):
                print(code["code"])
        """
        cursor: Optional[str] = None
        while True:
            page = await self.list_page(
                program_id=program_id,
                origin=origin,
                status=status,
                owner_type=owner_type,
                referrer_id=referrer_id,
                partner_id=partner_id,
                q=q,
                limit=limit,
                starting_after=cursor,
                request_options=request_options,
            )
            for item in page.get("data") or []:
                yield item
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    async def get(self, code_id: str, *, request_options: Optional[RequestOptions] = None) -> ReferralCode:
        """Fetch a referral code."""
        return cast(ReferralCode, await self._send(ApiRequest("GET", _code_path(code_id)), request_options))

    async def update(
        self,
        code_id: str,
        *,
        owner: ReferralCodeOwner = _UNSET,
        valid_from: Optional[DateInput] = _UNSET,
        valid_until: Optional[DateInput] = _UNSET,
        max_uses: Optional[int] = _UNSET,
        platforms: Sequence[str] = _UNSET,
        countries: Sequence[str] = _UNSET,
        label: Optional[str] = _UNSET,
        code: str = _UNSET,
        program_id: str = _UNSET,
        request_options: Optional[RequestOptions] = None,
    ) -> ReferralCode:
        """Change a custom referral code; only the arguments given are sent, ``None`` clears ``valid_from``,
        ``valid_until``, ``max_uses`` or ``label``.

        Example::

            await clikgate.referral_codes.update("cod_01J…", label=None)
        """
        req = _update_req(code_id, owner, valid_from, valid_until, max_uses, platforms, countries, label, code, program_id)
        return cast(ReferralCode, await self._send(req, request_options))

    async def disable(self, code_id: str, *, request_options: Optional[RequestOptions] = None) -> ReferralCode:
        """Turn a code off (idempotent)."""
        return cast(ReferralCode, await self._send(ApiRequest("POST", _code_path(code_id, "/disable")), request_options))

    async def enable(self, code_id: str, *, request_options: Optional[RequestOptions] = None) -> ReferralCode:
        """Turn a disabled code back on (idempotent)."""
        return cast(ReferralCode, await self._send(ApiRequest("POST", _code_path(code_id, "/enable")), request_options))

    async def check(self, code: str, *, request_options: Optional[RequestOptions] = None) -> ReferralCodeCheck:
        """Whether a code is free, without making anything."""
        return cast(ReferralCodeCheck, await self._send(_check_req(code), request_options))

    async def suggest(self, *, request_options: Optional[RequestOptions] = None) -> ReferralCodeSuggestion:
        """One free 8-character code."""
        return cast(ReferralCodeSuggestion, await self._send(ApiRequest("POST", f"{_BASE}/generate"), request_options))
