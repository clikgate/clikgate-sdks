"""The creator programme from your server (SPEC section 44), sync and async: read earnings and creators, approve,
reject or hold an earning, confirm an in-app reward you gave (or say you couldn't), link a creator to a user of your
app and add a statement adjustment note.

Clikgate records; you give: nothing here moves money. The SDK never writes external user IDs, customer IDs, emails,
notes or adjustment texts to a log line or to an error message of its own.
"""

from __future__ import annotations

import enum
from typing import Any, AsyncIterator, Dict, Iterator, List, Mapping, Optional, Sequence, cast

from ._core import AsyncCore, Core
from ._errors import local_error
from ._http import ApiRequest, RequestOptions, encode_path_segment, require_id
from ._models import (
    Creator,
    CreatorDecisionSettings,
    CreatorEarning,
    CreatorEarningPage,
    CreatorMilestoneInput,
    CreatorMilestoneList,
    CreatorPage,
    CreatorStatementAdjustment,
    CreatorStatementAdjustmentList,
    CreatorUserLink,
)

__all__ = ["AsyncCreatorProgramme", "CreatorProgramme", "DeliveryFailReason", "RejectReason"]


class RejectReason(str, enum.Enum):
    """Reason codes for ``reject``, ``hold`` and ``reverse``; members compare equal to their strings."""

    DUPLICATE_CUSTOMER = "duplicate_customer"
    REFUNDED = "refunded"
    ACCOUNT_CLOSED = "account_closed"
    TERMS_BROKEN = "terms_broken"
    NOT_ELIGIBLE = "not_eligible"
    OTHER = "other"

    def __str__(self) -> str:
        return str(self.value)


class DeliveryFailReason(str, enum.Enum):
    """Why your server couldn't give an in-app reward (``mark_delivery_failed``)."""

    USER_NOT_FOUND = "user_not_found"
    ACCOUNT_CLOSED = "account_closed"
    NOT_ELIGIBLE = "not_eligible"
    OTHER = "other"

    def __str__(self) -> str:
        return str(self.value)


def _defined(**fields: Any) -> Dict[str, Any]:
    return {k: (v.value if isinstance(v, enum.Enum) else v) for k, v in fields.items() if v is not None}


def _program(program_id: str) -> str:
    return f"/v1/partner-programs/{encode_path_segment(require_id(program_id, 'program_id'))}"


def _earning(program_id: str, earning_id: str, action: str) -> str:
    base = _program(program_id)
    return f"{base}/earnings/{encode_path_segment(require_id(earning_id, 'earning_id'))}/{action}"


def _partner(program_id: str, partner_id: str, suffix: str = "") -> str:
    base = _program(program_id)
    return f"{base}/partners/{encode_path_segment(require_id(partner_id, 'partner_id'))}{suffix}"


def _required(value: Any, param: str) -> None:
    if isinstance(value, enum.Enum):
        value = value.value
    if not isinstance(value, str) or not value:
        raise local_error("invalid_argument", f"{param} is required.", param)


def _decision(program_id: str, earning_id: str, action: str, reason_code: Any, note: Optional[str]) -> ApiRequest:
    path = _earning(program_id, earning_id, action)
    _required(reason_code, "reason_code")
    return ApiRequest("POST", path, body=_defined(reason_code=reason_code, note=note))


def _hold(program_id: str, earning_id: str, days: Any, reason_code: Any, note: Optional[str]) -> ApiRequest:
    path = _earning(program_id, earning_id, "hold")
    if isinstance(days, bool) or not isinstance(days, int):
        raise local_error("invalid_argument", "days is required: 1 to 90.", "days")
    _required(reason_code, "reason_code")
    return ApiRequest("POST", path, body={"days": days, **_defined(reason_code=reason_code, note=note)})


def _delivered(program_id: str, earning_id: str, action: str, reference: Optional[str]) -> ApiRequest:
    return ApiRequest("POST", _earning(program_id, earning_id, action), body=_defined(reference=reference))


def _failed(program_id: str, earning_id: str, reason: Any, note: Optional[str]) -> ApiRequest:
    path = _earning(program_id, earning_id, "delivery-failed")
    _required(reason, "reason")
    return ApiRequest("POST", path, body=_defined(reason=reason, note=note))


def _link(program_id: str, partner_id: str, external_user_id: Any, person_id: Optional[str]) -> ApiRequest:
    path = _partner(program_id, partner_id, "/external-user")
    _required(external_user_id, "external_user_id")
    return ApiRequest("PUT", path, body=_defined(external_user_id=external_user_id, person_id=person_id))


def _adjustment(program_id: str, partner_id: str, month: Any, text: Any, amount_minor: Optional[int]) -> ApiRequest:
    base = _program(program_id)
    partner = encode_path_segment(require_id(partner_id, "partner_id"))
    _required(month, "month")
    _required(text, "text")
    path = f"{base}/statements/{encode_path_segment(month)}/partners/{partner}/adjustments"
    return ApiRequest("POST", path, body=_defined(text=text, amount_minor=amount_minor))


def _adjustments_req(program_id: str, partner_id: str, month: Any) -> ApiRequest:
    base = _program(program_id)
    partner = encode_path_segment(require_id(partner_id, "partner_id"))
    _required(month, "month")
    return ApiRequest("GET", f"{base}/statements/{encode_path_segment(month)}/partners/{partner}/adjustments")


def _settings_req(
    program_id: str,
    decision_mode: Any,
    decision_timeout_days: Optional[int],
    decision_timeout_action: Any,
    delivery_overdue_hours: Optional[int],
) -> ApiRequest:
    body = _defined(
        decision_mode=decision_mode,
        decision_timeout_days=decision_timeout_days,
        decision_timeout_action=decision_timeout_action,
        delivery_overdue_hours=delivery_overdue_hours,
    )
    return ApiRequest("PUT", f"{_program(program_id)}/decision-settings", body=body)


def _milestones_req(program_id: str, milestones: Any) -> ApiRequest:
    path = f"{_program(program_id)}/milestones"
    if isinstance(milestones, (str, bytes, Mapping)) or not isinstance(milestones, Sequence):
        raise local_error("invalid_argument", "milestones is required (a list; [] removes them all).", "milestones")
    body: Dict[str, List[Any]] = {"milestones": [dict(m) for m in milestones]}
    return ApiRequest("PUT", path, body=body)


def _earnings_req(
    program_id: str, status: Any, partner_id: Any, reward_type: Any, limit: Any, starting_after: Any, ending_before: Any
) -> ApiRequest:
    path = f"{_program(program_id)}/earnings"
    query = _defined(
        status=status,
        partner_id=partner_id,
        reward_type=reward_type,
        limit=limit,
        starting_after=starting_after,
        ending_before=ending_before,
    )
    return ApiRequest("GET", path, query=query)


def _creators_req(
    program_id: str, status: Any, search: Any, group_id: Any, limit: Any, starting_after: Any, ending_before: Any
) -> ApiRequest:
    path = f"{_program(program_id)}/partners"
    query = _defined(
        status=status, search=search, group_id=group_id, limit=limit, starting_after=starting_after, ending_before=ending_before
    )
    return ApiRequest("GET", path, query=query)


def _add_req(
    program_id: str, display_name: Any, email: Any, handles: Any, code: Any, send_invitation: Any, group_id: Any, external_user_id: Any
) -> ApiRequest:
    path = f"{_program(program_id)}/partners"
    body = _defined(
        display_name=display_name,
        email=email,
        handles=None if handles is None else list(handles),
        code=code,
        send_invitation=send_invitation,
        group_id=group_id,
        external_user_id=external_user_id,
    )
    return ApiRequest("POST", path, body=body)


class CreatorProgramme:
    """The creator programme: ``list_earnings``, ``list_earnings_page``, ``list_creators``, ``list_creators_page``,
    ``get_creator``, ``add_creator``, ``approve``, ``reject``, ``hold``, ``reverse``, ``mark_delivered``,
    ``mark_delivery_failed``, ``retry_delivery``, ``mark_given``, ``link_user``, ``unlink_user``,
    ``add_statement_adjustment`` and ``create_test_reward``.

    API keys need the ``partners`` scope, plus ``partners:decide`` for decisions, delivery, links and adjustments.

    Example::

        reward = event.as_creator_reward()
        if reward is not None and event.type == EventType.PARTNER_REWARD_DELIVERY_REQUESTED:
            grant = grant_once(reward["idempotency_key"], reward["external_user_id"], reward["reward_key"])
            clikgate.creator_programme.mark_delivered(reward["program_id"], reward["earning_id"], reference=grant.id)
    """

    def __init__(self, core: Core) -> None:
        self._core = core

    def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return self._core.requester.request(req.with_options(options))[1]

    def list_earnings_page(
        self,
        program_id: str,
        *,
        status: Optional[str] = None,
        partner_id: Optional[str] = None,
        reward_type: Optional[str] = None,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        ending_before: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorEarningPage:
        """One page of earnings. ``status`` is an earning status or a work list (``awaiting_decision``,
        ``waiting_for_link``, ``delivery_failed``, ``delivery_overdue``); ``reward_type`` is ``money``, ``credit``,
        ``gift`` or ``in_app``."""
        req = _earnings_req(program_id, status, partner_id, reward_type, limit, starting_after, ending_before)
        return cast(CreatorEarningPage, self._send(req, request_options))

    def list_earnings(
        self,
        program_id: str,
        *,
        status: Optional[str] = None,
        partner_id: Optional[str] = None,
        reward_type: Optional[str] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Iterator[CreatorEarning]:
        """Every earning that matches, fetching pages lazily.

        Example::

            for earning in clikgate.creator_programme.list_earnings(program_id, status="awaiting_decision"):
                print(earning["id"], earning["decision_due_at"])
        """
        _program(program_id)
        return self._iter_earnings(program_id, status, partner_id, reward_type, limit, request_options)

    def _iter_earnings(
        self, program_id: str, status: Any, partner_id: Any, reward_type: Any, limit: Any, options: Any
    ) -> Iterator[CreatorEarning]:
        cursor: Optional[str] = None
        while True:
            page = self.list_earnings_page(
                program_id,
                status=status,
                partner_id=partner_id,
                reward_type=reward_type,
                limit=limit,
                starting_after=cursor,
                request_options=options,
            )
            yield from page.get("data") or []
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    def list_creators_page(
        self,
        program_id: str,
        *,
        status: Optional[str] = None,
        search: Optional[str] = None,
        group_id: Optional[str] = None,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        ending_before: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorPage:
        """One page of creators (``status``: ``invited``, ``applied``, ``active``, ``paused`` or ``removed``)."""
        req = _creators_req(program_id, status, search, group_id, limit, starting_after, ending_before)
        return cast(CreatorPage, self._send(req, request_options))

    def list_creators(
        self,
        program_id: str,
        *,
        status: Optional[str] = None,
        search: Optional[str] = None,
        group_id: Optional[str] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Iterator[Creator]:
        """Every creator that matches, fetching pages lazily."""
        _program(program_id)
        return self._iter_creators(program_id, status, search, group_id, limit, request_options)

    def _iter_creators(self, program_id: str, status: Any, search: Any, group_id: Any, limit: Any, options: Any) -> Iterator[Creator]:
        cursor: Optional[str] = None
        while True:
            page = self.list_creators_page(
                program_id, status=status, search=search, group_id=group_id, limit=limit, starting_after=cursor, request_options=options
            )
            yield from page.get("data") or []
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    def get_creator(self, program_id: str, partner_id: str, *, request_options: Optional[RequestOptions] = None) -> Creator:
        """A creator (``external_user_id`` is the linked user of your app, or ``None``)."""
        return cast(Creator, self._send(ApiRequest("GET", _partner(program_id, partner_id)), request_options))

    def add_creator(
        self,
        program_id: str,
        *,
        display_name: str,
        email: str,
        handles: Optional[Sequence[str]] = None,
        code: Optional[str] = None,
        send_invitation: Optional[bool] = None,
        group_id: Optional[str] = None,
        external_user_id: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Creator:
        """Add a creator, optionally linked to your own user ID (``external_user_id``, never an email or phone)."""
        req = _add_req(program_id, display_name, email, handles, code, send_invitation, group_id, external_user_id)
        return cast(Creator, self._send(req, request_options))

    def approve(self, program_id: str, earning_id: str, *, request_options: Optional[RequestOptions] = None) -> CreatorEarning:
        """Approve an earning now. Clikgate's own checks still apply (``ConflictError``, ``clikgate_checks_flagged``)."""
        return cast(CreatorEarning, self._send(ApiRequest("POST", _earning(program_id, earning_id, "approve")), request_options))

    def reject(
        self,
        program_id: str,
        earning_id: str,
        *,
        reason_code: str,
        note: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorEarning:
        """Reject an earning with a :class:`RejectReason` and an optional note (up to 300 characters; creators never see it).

        Example::

            clikgate.creator_programme.reject(program_id, earning_id, reason_code=RejectReason.NOT_ELIGIBLE, note="KYC not passed")
        """
        return cast(CreatorEarning, self._send(_decision(program_id, earning_id, "reject", reason_code, note), request_options))

    def hold(
        self,
        program_id: str,
        earning_id: str,
        *,
        days: int,
        reason_code: str,
        note: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorEarning:
        """Hold an earning for 1 to 90 more days (at most 90 extra in all, else ``InvalidRequestError``, ``hold_extension_limit``)."""
        return cast(CreatorEarning, self._send(_hold(program_id, earning_id, days, reason_code, note), request_options))

    def reverse(
        self,
        program_id: str,
        earning_id: str,
        *,
        reason_code: str,
        note: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorEarning:
        """Reverse an earning before it is paid or given; after that ``ConflictError`` (``settled_use_adjustment``):
        add a statement adjustment instead."""
        return cast(CreatorEarning, self._send(_decision(program_id, earning_id, "reverse", reason_code, note), request_options))

    def mark_delivered(
        self, program_id: str, earning_id: str, *, reference: Optional[str] = None, request_options: Optional[RequestOptions] = None
    ) -> CreatorEarning:
        """Confirm you gave an in-app reward (idempotent); ``reference`` is your own grant ID."""
        return cast(CreatorEarning, self._send(_delivered(program_id, earning_id, "delivered", reference), request_options))

    def mark_delivery_failed(
        self, program_id: str, earning_id: str, *, reason: str, note: Optional[str] = None, request_options: Optional[RequestOptions] = None
    ) -> CreatorEarning:
        """Say you couldn't give an in-app reward (a :class:`DeliveryFailReason`)."""
        return cast(CreatorEarning, self._send(_failed(program_id, earning_id, reason, note), request_options))

    def retry_delivery(self, program_id: str, earning_id: str, *, request_options: Optional[RequestOptions] = None) -> CreatorEarning:
        """Ask Clikgate to send the delivery request again, with the same ``idempotency_key``."""
        return cast(CreatorEarning, self._send(ApiRequest("POST", _earning(program_id, earning_id, "retry-delivery")), request_options))

    def mark_given(
        self, program_id: str, earning_id: str, *, reference: Optional[str] = None, request_options: Optional[RequestOptions] = None
    ) -> CreatorEarning:
        """Record a reward you gave by hand."""
        return cast(CreatorEarning, self._send(_delivered(program_id, earning_id, "mark-given", reference), request_options))

    def link_user(
        self,
        program_id: str,
        partner_id: str,
        *,
        external_user_id: str,
        person_id: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorUserLink:
        """Link a creator to a user of your app (replaces an earlier link)."""
        return cast(CreatorUserLink, self._send(_link(program_id, partner_id, external_user_id, person_id), request_options))

    def unlink_user(self, program_id: str, partner_id: str, *, request_options: Optional[RequestOptions] = None) -> CreatorUserLink:
        """Remove a creator's link to a user of your app."""
        return cast(CreatorUserLink, self._send(ApiRequest("DELETE", _partner(program_id, partner_id, "/external-user")), request_options))

    def add_statement_adjustment(
        self,
        program_id: str,
        partner_id: str,
        *,
        month: str,
        text: str,
        amount_minor: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorStatementAdjustment:
        """Add an adjustment note to a creator's statement (``month`` ``YYYY-MM``). Nothing is collected or paid."""
        return cast(CreatorStatementAdjustment, self._send(_adjustment(program_id, partner_id, month, text, amount_minor), request_options))

    def create_test_reward(self, program_id: str, *, request_options: Optional[RequestOptions] = None) -> CreatorEarning:
        """Make a test in-app reward to approve and confirm (test keys only; never counted)."""
        return cast(CreatorEarning, self._send(ApiRequest("POST", f"{_program(program_id)}/test-reward"), request_options))

    def get_linked_user(self, program_id: str, partner_id: str, *, request_options: Optional[RequestOptions] = None) -> CreatorUserLink:
        """The user of your app a creator is linked to (``linked`` is ``False`` when none). Never log ``external_user_id``."""
        return cast(CreatorUserLink, self._send(ApiRequest("GET", _partner(program_id, partner_id, "/external-user")), request_options))

    def list_statement_adjustments(
        self, program_id: str, partner_id: str, month: str, *, request_options: Optional[RequestOptions] = None
    ) -> CreatorStatementAdjustmentList:
        """The adjustment notes on a creator's statement for one month (``YYYY-MM``)."""
        return cast(CreatorStatementAdjustmentList, self._send(_adjustments_req(program_id, partner_id, month), request_options))

    def get_decision_settings(self, program_id: str, *, request_options: Optional[RequestOptions] = None) -> CreatorDecisionSettings:
        """The programme's decision settings."""
        return cast(CreatorDecisionSettings, self._send(ApiRequest("GET", f"{_program(program_id)}/decision-settings"), request_options))

    def update_decision_settings(
        self,
        program_id: str,
        *,
        decision_mode: Optional[str] = None,
        decision_timeout_days: Optional[int] = None,
        decision_timeout_action: Optional[str] = None,
        delivery_overdue_hours: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorDecisionSettings:
        """Change the decision settings (live keys only); only the fields given are sent."""
        req = _settings_req(program_id, decision_mode, decision_timeout_days, decision_timeout_action, delivery_overdue_hours)
        return cast(CreatorDecisionSettings, self._send(req, request_options))

    def get_milestones(self, program_id: str, *, request_options: Optional[RequestOptions] = None) -> CreatorMilestoneList:
        """The programme's milestones."""
        return cast(CreatorMilestoneList, self._send(ApiRequest("GET", f"{_program(program_id)}/milestones"), request_options))

    def update_milestones(
        self, program_id: str, milestones: Sequence[CreatorMilestoneInput], *, request_options: Optional[RequestOptions] = None
    ) -> CreatorMilestoneList:
        """Replace the programme's milestones (live keys only; up to 20; ``[]`` removes them all). Each milestone is a
        dict in wire form: ``trigger``, ``count``, ``goal_key`` (goal trigger), and ``amount_minor`` or ``reward``."""
        return cast(CreatorMilestoneList, self._send(_milestones_req(program_id, milestones), request_options))


class AsyncCreatorProgramme:
    """The creator programme (async). See :class:`CreatorProgramme`."""

    def __init__(self, core: AsyncCore) -> None:
        self._core = core

    async def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return (await self._core.requester.request(req.with_options(options)))[1]

    async def list_earnings_page(
        self,
        program_id: str,
        *,
        status: Optional[str] = None,
        partner_id: Optional[str] = None,
        reward_type: Optional[str] = None,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        ending_before: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorEarningPage:
        """One page of earnings."""
        req = _earnings_req(program_id, status, partner_id, reward_type, limit, starting_after, ending_before)
        return cast(CreatorEarningPage, await self._send(req, request_options))

    def list_earnings(
        self,
        program_id: str,
        *,
        status: Optional[str] = None,
        partner_id: Optional[str] = None,
        reward_type: Optional[str] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> AsyncIterator[CreatorEarning]:
        """Every earning that matches, fetching pages lazily (``async for``)."""
        _program(program_id)
        return self._iter_earnings(program_id, status, partner_id, reward_type, limit, request_options)

    async def _iter_earnings(
        self, program_id: str, status: Any, partner_id: Any, reward_type: Any, limit: Any, options: Any
    ) -> AsyncIterator[CreatorEarning]:
        cursor: Optional[str] = None
        while True:
            page = await self.list_earnings_page(
                program_id,
                status=status,
                partner_id=partner_id,
                reward_type=reward_type,
                limit=limit,
                starting_after=cursor,
                request_options=options,
            )
            for item in page.get("data") or []:
                yield item
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    async def list_creators_page(
        self,
        program_id: str,
        *,
        status: Optional[str] = None,
        search: Optional[str] = None,
        group_id: Optional[str] = None,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        ending_before: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorPage:
        """One page of creators."""
        req = _creators_req(program_id, status, search, group_id, limit, starting_after, ending_before)
        return cast(CreatorPage, await self._send(req, request_options))

    def list_creators(
        self,
        program_id: str,
        *,
        status: Optional[str] = None,
        search: Optional[str] = None,
        group_id: Optional[str] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> AsyncIterator[Creator]:
        """Every creator that matches, fetching pages lazily (``async for``)."""
        _program(program_id)
        return self._iter_creators(program_id, status, search, group_id, limit, request_options)

    async def _iter_creators(
        self, program_id: str, status: Any, search: Any, group_id: Any, limit: Any, options: Any
    ) -> AsyncIterator[Creator]:
        cursor: Optional[str] = None
        while True:
            page = await self.list_creators_page(
                program_id, status=status, search=search, group_id=group_id, limit=limit, starting_after=cursor, request_options=options
            )
            for item in page.get("data") or []:
                yield item
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    async def get_creator(self, program_id: str, partner_id: str, *, request_options: Optional[RequestOptions] = None) -> Creator:
        """A creator."""
        return cast(Creator, await self._send(ApiRequest("GET", _partner(program_id, partner_id)), request_options))

    async def add_creator(
        self,
        program_id: str,
        *,
        display_name: str,
        email: str,
        handles: Optional[Sequence[str]] = None,
        code: Optional[str] = None,
        send_invitation: Optional[bool] = None,
        group_id: Optional[str] = None,
        external_user_id: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Creator:
        """Add a creator, optionally linked to your own user ID."""
        req = _add_req(program_id, display_name, email, handles, code, send_invitation, group_id, external_user_id)
        return cast(Creator, await self._send(req, request_options))

    async def approve(self, program_id: str, earning_id: str, *, request_options: Optional[RequestOptions] = None) -> CreatorEarning:
        """Approve an earning now."""
        return cast(CreatorEarning, await self._send(ApiRequest("POST", _earning(program_id, earning_id, "approve")), request_options))

    async def reject(
        self,
        program_id: str,
        earning_id: str,
        *,
        reason_code: str,
        note: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorEarning:
        """Reject an earning with a reason code and an optional note."""
        return cast(CreatorEarning, await self._send(_decision(program_id, earning_id, "reject", reason_code, note), request_options))

    async def hold(
        self,
        program_id: str,
        earning_id: str,
        *,
        days: int,
        reason_code: str,
        note: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorEarning:
        """Hold an earning for 1 to 90 more days."""
        return cast(CreatorEarning, await self._send(_hold(program_id, earning_id, days, reason_code, note), request_options))

    async def reverse(
        self,
        program_id: str,
        earning_id: str,
        *,
        reason_code: str,
        note: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorEarning:
        """Reverse an earning before it is paid or given."""
        return cast(CreatorEarning, await self._send(_decision(program_id, earning_id, "reverse", reason_code, note), request_options))

    async def mark_delivered(
        self, program_id: str, earning_id: str, *, reference: Optional[str] = None, request_options: Optional[RequestOptions] = None
    ) -> CreatorEarning:
        """Confirm you gave an in-app reward (idempotent)."""
        return cast(CreatorEarning, await self._send(_delivered(program_id, earning_id, "delivered", reference), request_options))

    async def mark_delivery_failed(
        self, program_id: str, earning_id: str, *, reason: str, note: Optional[str] = None, request_options: Optional[RequestOptions] = None
    ) -> CreatorEarning:
        """Say you couldn't give an in-app reward."""
        return cast(CreatorEarning, await self._send(_failed(program_id, earning_id, reason, note), request_options))

    async def retry_delivery(self, program_id: str, earning_id: str, *, request_options: Optional[RequestOptions] = None) -> CreatorEarning:
        """Ask Clikgate to send the delivery request again."""
        return cast(
            CreatorEarning, await self._send(ApiRequest("POST", _earning(program_id, earning_id, "retry-delivery")), request_options)
        )

    async def mark_given(
        self, program_id: str, earning_id: str, *, reference: Optional[str] = None, request_options: Optional[RequestOptions] = None
    ) -> CreatorEarning:
        """Record a reward you gave by hand."""
        return cast(CreatorEarning, await self._send(_delivered(program_id, earning_id, "mark-given", reference), request_options))

    async def link_user(
        self,
        program_id: str,
        partner_id: str,
        *,
        external_user_id: str,
        person_id: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorUserLink:
        """Link a creator to a user of your app."""
        return cast(CreatorUserLink, await self._send(_link(program_id, partner_id, external_user_id, person_id), request_options))

    async def unlink_user(self, program_id: str, partner_id: str, *, request_options: Optional[RequestOptions] = None) -> CreatorUserLink:
        """Remove a creator's link to a user of your app."""
        return cast(
            CreatorUserLink, await self._send(ApiRequest("DELETE", _partner(program_id, partner_id, "/external-user")), request_options)
        )

    async def add_statement_adjustment(
        self,
        program_id: str,
        partner_id: str,
        *,
        month: str,
        text: str,
        amount_minor: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorStatementAdjustment:
        """Add an adjustment note to a creator's statement."""
        return cast(
            CreatorStatementAdjustment, await self._send(_adjustment(program_id, partner_id, month, text, amount_minor), request_options)
        )

    async def create_test_reward(self, program_id: str, *, request_options: Optional[RequestOptions] = None) -> CreatorEarning:
        """Make a test in-app reward (test keys only)."""
        return cast(CreatorEarning, await self._send(ApiRequest("POST", f"{_program(program_id)}/test-reward"), request_options))

    async def get_linked_user(
        self, program_id: str, partner_id: str, *, request_options: Optional[RequestOptions] = None
    ) -> CreatorUserLink:
        """The user of your app a creator is linked to (``linked`` is ``False`` when none). Never log ``external_user_id``."""
        return cast(
            CreatorUserLink, await self._send(ApiRequest("GET", _partner(program_id, partner_id, "/external-user")), request_options)
        )

    async def list_statement_adjustments(
        self, program_id: str, partner_id: str, month: str, *, request_options: Optional[RequestOptions] = None
    ) -> CreatorStatementAdjustmentList:
        """The adjustment notes on a creator's statement for one month (``YYYY-MM``)."""
        return cast(CreatorStatementAdjustmentList, await self._send(_adjustments_req(program_id, partner_id, month), request_options))

    async def get_decision_settings(self, program_id: str, *, request_options: Optional[RequestOptions] = None) -> CreatorDecisionSettings:
        """The programme's decision settings."""
        return cast(
            CreatorDecisionSettings, await self._send(ApiRequest("GET", f"{_program(program_id)}/decision-settings"), request_options)
        )

    async def update_decision_settings(
        self,
        program_id: str,
        *,
        decision_mode: Optional[str] = None,
        decision_timeout_days: Optional[int] = None,
        decision_timeout_action: Optional[str] = None,
        delivery_overdue_hours: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CreatorDecisionSettings:
        """Change the decision settings (live keys only); only the fields given are sent."""
        req = _settings_req(program_id, decision_mode, decision_timeout_days, decision_timeout_action, delivery_overdue_hours)
        return cast(CreatorDecisionSettings, await self._send(req, request_options))

    async def get_milestones(self, program_id: str, *, request_options: Optional[RequestOptions] = None) -> CreatorMilestoneList:
        """The programme's milestones."""
        return cast(CreatorMilestoneList, await self._send(ApiRequest("GET", f"{_program(program_id)}/milestones"), request_options))

    async def update_milestones(
        self, program_id: str, milestones: Sequence[CreatorMilestoneInput], *, request_options: Optional[RequestOptions] = None
    ) -> CreatorMilestoneList:
        """Replace the programme's milestones (live keys only; up to 20; ``[]`` removes them all). Each milestone is a
        dict in wire form: ``trigger``, ``count``, ``goal_key`` (goal trigger), and ``amount_minor`` or ``reward``."""
        return cast(CreatorMilestoneList, await self._send(_milestones_req(program_id, milestones), request_options))
