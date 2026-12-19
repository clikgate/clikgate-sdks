"""Flows, website messages, discount code lists and customer imports (SPEC section 36), sync and async.

Customer IDs, discount codes and imported rows are always sent in the request body, never in a URL, and the SDK never
writes them (or a CSV export) to a log line or to an error message of its own.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any, AsyncIterator, Dict, Iterator, Mapping, Optional, Sequence, Union, cast

from ._core import AsyncCore, Core
from ._errors import local_error
from ._http import ApiRequest, RawResponse, RequestOptions, encode_path_segment, format_date, require_id
from ._models import (
    AbTestBreakdown,
    CustomerImport,
    CustomerImportList,
    DiscountCodeList,
    DiscountCodeListList,
    DiscountCodeUpload,
    Flow,
    FlowAbTests,
    FlowBreakdown,
    FlowCheck,
    FlowListItem,
    FlowPage,
    FlowPeopleResult,
    FlowPerformance,
    FlowPushResults,
    FlowResults,
    FlowVersion,
    FlowVersionList,
    WebsiteMessage,
    WebsiteMessageAbBreakdown,
    WebsiteMessageChecks,
    WebsiteMessagePage,
    WebsiteMessageResults,
    WebsiteMessageVersionList,
)

__all__ = [
    "AsyncCustomerImports",
    "AsyncDiscountCodeLists",
    "AsyncFlows",
    "AsyncWebsiteMessages",
    "CustomerImports",
    "DiscountCodeLists",
    "Flows",
    "WebsiteMessages",
]

#: A date (``YYYY-MM-DD``) in the organisation's time zone: a ``date`` or the string.
DateLike = Union[date, str]


class _Unset:
    def __repr__(self) -> str:
        return "UNSET"


#: The default of optional ``update`` arguments, where ``None`` is a value of its own (it clears the field).
_UNSET: Any = _Unset()


def _defined(**fields: Any) -> Dict[str, Any]:
    return {k: v for k, v in fields.items() if v is not None}


def _given(**fields: Any) -> Dict[str, Any]:
    return {k: v for k, v in fields.items() if v is not _UNSET}


def _day(d: Optional[Union[DateLike, datetime]]) -> Optional[str]:
    if d is None or isinstance(d, str):
        return d
    if isinstance(d, datetime):
        return d.date().isoformat()
    return d.isoformat()


def _period(from_: Optional[DateLike], to: Optional[DateLike]) -> Dict[str, Any]:
    return _defined(**{"from": _day(from_), "to": _day(to)})


def _text(value: Any, name: str) -> str:
    if not isinstance(value, str) or not value:
        raise local_error("invalid_argument", f"{name} must be a non-empty string.", name)
    return value


def _ids(customer_ids: Any) -> list[str]:
    if (
        isinstance(customer_ids, (str, bytes))
        or not isinstance(customer_ids, Sequence)
        or len(customer_ids) == 0
        or not all(isinstance(c, str) for c in customer_ids)
    ):
        raise local_error("invalid_argument", "customer_ids must be a non-empty list of customer IDs.", "customer_ids")
    return list(customer_ids)


def _csv(res: RawResponse) -> str:
    """The CSV file's text (UTF-8)."""
    return res.body.decode("utf-8")


# --- flows ---------------------------------------------------------------------------------------------------------


def _flow_path(flow_id: str, suffix: str = "") -> str:
    return f"/v1/flows/{encode_path_segment(require_id(flow_id, 'flow_id'))}{suffix}"


def _flows_list(
    status: Optional[str],
    q: Optional[str],
    from_: Optional[DateLike],
    to: Optional[DateLike],
    limit: Optional[int],
    starting_after: Optional[str],
    ending_before: Optional[str],
) -> ApiRequest:
    query = {
        **_defined(status=status, q=q),
        **_period(from_, to),
        **_defined(limit=limit, starting_after=starting_after, ending_before=ending_before),
    }
    return ApiRequest("GET", "/v1/flows", query=query)


def _flow_create(name: str, description: Optional[str], definition: Optional[Mapping[str, Any]], template_key: Optional[str]) -> ApiRequest:
    body = _defined(
        name=name, description=description, definition=None if definition is None else dict(definition), template_key=template_key
    )
    return ApiRequest("POST", "/v1/flows", body=body)


def _flow_update(flow_id: str, name: Any, description: Any, definition: Any, canvas: Any) -> ApiRequest:
    path = _flow_path(flow_id)
    return ApiRequest("PATCH", path, body=_given(name=name, description=description, definition=definition, canvas=canvas))


def _flow_post(flow_id: str, suffix: str, body: Any = None) -> ApiRequest:
    path = _flow_path(flow_id, suffix)
    return ApiRequest("POST", path) if body is None else ApiRequest("POST", path, body=body)


def _version_path(flow_id: str, version_id: str, suffix: str = "") -> str:
    flow = _flow_path(flow_id)
    return f"{flow}/versions/{encode_path_segment(require_id(version_id, 'version_id'))}{suffix}"


def _people(flow_id: str, body: Dict[str, Any], remove: bool) -> ApiRequest:
    return ApiRequest("POST", _flow_path(flow_id, "/people/remove" if remove else "/people"), body=body)


def _add_people(flow_id: str, customer_ids: Any) -> ApiRequest:
    _flow_path(flow_id)
    return _people(flow_id, {"customer_ids": _ids(customer_ids)}, False)


def _add_segment(flow_id: str, segment_id: str) -> ApiRequest:
    _flow_path(flow_id)
    return _people(flow_id, {"segment_id": require_id(segment_id, "segment_id")}, False)


def _remove_people(flow_id: str, customer_ids: Any) -> ApiRequest:
    _flow_path(flow_id)
    return _people(flow_id, {"customer_ids": _ids(customer_ids)}, True)


def _report(flow_id: str, suffix: str, version_id: Optional[str], from_: Optional[DateLike], to: Optional[DateLike]) -> ApiRequest:
    return ApiRequest("GET", _flow_path(flow_id, suffix), query={**_defined(version_id=version_id), **_period(from_, to)})


def _ab_test_breakdown(flow_id: str, step_id: str, category: str, version_id: Optional[str]) -> ApiRequest:
    flow = _flow_path(flow_id)
    step = encode_path_segment(require_id(step_id, "step_id"))
    query = {"category": _text(category, "category"), **_defined(version_id=version_id)}
    return ApiRequest("GET", f"{flow}/ab-tests/{step}/breakdown", query=query)


def _pick_ab_test_winner(flow_id: str, step_id: str, path_key: str) -> ApiRequest:
    flow = _flow_path(flow_id)
    step = encode_path_segment(require_id(step_id, "step_id"))
    return ApiRequest("POST", f"{flow}/ab-tests/{step}/winner", body={"path_key": _text(path_key, "path_key")})


def _breakdown(flow_id: str, category: str, version_id: Optional[str], from_: Optional[DateLike], to: Optional[DateLike]) -> ApiRequest:
    path = _flow_path(flow_id, "/breakdown")
    return ApiRequest("GET", path, query={"category": _text(category, "category"), **_defined(version_id=version_id), **_period(from_, to)})


def _push_results(flow_id: str, step_id: Optional[str]) -> ApiRequest:
    return ApiRequest("GET", _flow_path(flow_id, "/push-results"), query=_defined(step_id=step_id))


def _flow_export(
    flow_id: str, report: Optional[str], version_id: Optional[str], from_: Optional[DateLike], to: Optional[DateLike]
) -> ApiRequest:
    query = {**_defined(report=report, version_id=version_id), **_period(from_, to)}
    return ApiRequest("GET", _flow_path(flow_id, "/export"), query=query, raw=True)


def _reject(path: str, reason: str) -> ApiRequest:
    return ApiRequest("POST", path, body={"reason": _text(reason, "reason")})


def _flow_reject(flow_id: str, reason: str) -> ApiRequest:
    return _reject(_flow_path(flow_id, "/reject"), reason)


# --- website messages ----------------------------------------------------------------------------------------------


def _message_path(message_id: str, suffix: str = "") -> str:
    return f"/v1/website-messages/{encode_path_segment(require_id(message_id, 'message_id'))}{suffix}"


def _messages_list(
    status: Optional[str], q: Optional[str], limit: Optional[int], starting_after: Optional[str], ending_before: Optional[str]
) -> ApiRequest:
    query = _defined(status=status, q=q, limit=limit, starting_after=starting_after, ending_before=ending_before)
    return ApiRequest("GET", "/v1/website-messages", query=query)


def _message_reject(message_id: str, reason: str) -> ApiRequest:
    return _reject(_message_path(message_id, "/reject"), reason)


def _pick_winner(message_id: str, variant: str) -> ApiRequest:
    path = _message_path(message_id, "/winner")
    return ApiRequest("POST", path, body={"variant": _text(variant, "variant")})


def _message_results(message_id: str, from_: Optional[DateLike], to: Optional[DateLike]) -> ApiRequest:
    return ApiRequest("GET", _message_path(message_id, "/results"), query=_period(from_, to))


def _ab_breakdown(message_id: str, category: str, from_: Optional[DateLike], to: Optional[DateLike]) -> ApiRequest:
    path = _message_path(message_id, "/results/breakdown")
    return ApiRequest("GET", path, query={"category": _text(category, "category"), **_period(from_, to)})


# --- discount code lists -------------------------------------------------------------------------------------------


def _list_path(list_id: str, suffix: str = "") -> str:
    return f"/v1/discount-code-lists/{encode_path_segment(require_id(list_id, 'list_id'))}{suffix}"


def _add_codes(list_id: str, codes: Any) -> ApiRequest:
    path = _list_path(list_id, "/codes")
    if isinstance(codes, (str, bytes)) or not isinstance(codes, Sequence) or len(codes) == 0 or not all(isinstance(c, str) for c in codes):
        raise local_error("invalid_argument", "codes must be a non-empty list of discount codes.", "codes")
    return ApiRequest("POST", path, body={"codes": list(codes)})


# --- customer imports ----------------------------------------------------------------------------------------------


def _wire_time(value: Any, name: str) -> Any:
    if isinstance(value, datetime):
        if value.tzinfo is None:
            raise local_error("invalid_argument", f"{name} must be timezone-aware (e.g. datetime.now(timezone.utc)).", name)
        return format_date(value)
    return value


def _import_rows(rows: Any) -> ApiRequest:
    if isinstance(rows, (str, bytes, Mapping)) or not isinstance(rows, Sequence) or len(rows) == 0:
        raise local_error("invalid_argument", "rows must be a non-empty list of rows ({customer_id, ...}).", "rows")
    out = []
    for row in rows:
        if not isinstance(row, Mapping):
            raise local_error("invalid_argument", "Each row must be a dict ({customer_id, customer_since, attributes, payments}).", "rows")
        r = dict(row)
        if "customer_since" in r:
            r["customer_since"] = _wire_time(r["customer_since"], "customer_since")
        payments = r.get("payments")
        if isinstance(payments, Sequence) and not isinstance(payments, (str, bytes)):
            r["payments"] = [
                {**p, "paid_at": _wire_time(p["paid_at"], "paid_at")} if isinstance(p, Mapping) and "paid_at" in p else p for p in payments
            ]
        out.append(r)
    return ApiRequest("POST", "/v1/customer-imports/rows", body={"rows": out})


def _import_path(import_id: str) -> str:
    return f"/v1/customer-imports/{encode_path_segment(require_id(import_id, 'import_id'))}"


class Flows:
    """Flows: journeys people move through (waits, messages, splits, actions). Needs the plan that includes them.

    Counts of people are ``None`` when 1 to 9 ("Fewer than 10") or held back ("Hidden"); ``hidden`` says which and why.
    """

    def __init__(self, core: Core) -> None:
        self._core = core

    def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return self._core.requester.request(req.with_options(options))[1]

    def list_page(
        self,
        *,
        status: Optional[str] = None,
        q: Optional[str] = None,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        ending_before: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> FlowPage:
        """One page of flows, with the period's totals; the next page: ``starting_after=page["next_cursor"]``.

        Example::

            page = clikgate.flows.list_page(status="live", from_=date(2026, 11, 1), to=date(2026, 11, 30))
            print(page["live_flows"], page["conversions_text"])
        """
        req = _flows_list(status, q, from_, to, limit, starting_after, ending_before)
        return cast(FlowPage, self._send(req, request_options))

    def list(
        self,
        *,
        status: Optional[str] = None,
        q: Optional[str] = None,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Iterator[FlowListItem]:
        """Iterate over every flow, fetching pages lazily.

        Example::

            for flow in clikgate.flows.list(status="live"):
                print(flow["name"], flow["people_in_flow_text"])
        """
        cursor: Optional[str] = None
        while True:
            page = self.list_page(
                status=status, q=q, from_=from_, to=to, limit=limit, starting_after=cursor, request_options=request_options
            )
            yield from page.get("data") or []
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    def get(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Fetch a flow.

        Example::

            flow = clikgate.flows.get("flw_01J…")
        """
        return cast(Flow, self._send(ApiRequest("GET", _flow_path(flow_id)), request_options))

    def create(
        self,
        *,
        name: str,
        description: Optional[str] = None,
        definition: Optional[Mapping[str, Any]] = None,
        template_key: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Flow:
        """Create a draft flow, empty, from a definition or from a template.

        Example::

            flow = clikgate.flows.create(name="Welcome series", template_key="welcome")
        """
        return cast(Flow, self._send(_flow_create(name, description, definition, template_key), request_options))

    def update(
        self,
        flow_id: str,
        *,
        name: str = _UNSET,
        description: Optional[str] = _UNSET,
        definition: Mapping[str, Any] = _UNSET,
        canvas: Mapping[str, Any] = _UNSET,
        request_options: Optional[RequestOptions] = None,
    ) -> Flow:
        """Change a flow's draft. Only the arguments given are sent; ``description=None`` clears it.

        Example::

            clikgate.flows.update("flw_01J…", name="Welcome, shorter")
        """
        return cast(Flow, self._send(_flow_update(flow_id, name, description, definition, canvas), request_options))

    def archive(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Archive a flow (``status: "archived"``).

        Example::

            clikgate.flows.archive("flw_01J…")
        """
        return cast(Flow, self._send(ApiRequest("DELETE", _flow_path(flow_id)), request_options))

    def check(
        self,
        flow_id: str,
        *,
        move_policy: Optional[str] = None,
        note: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> FlowCheck:
        """Check the draft before publishing it: problems, whether it needs approval, people at removed steps.

        Example::

            check = clikgate.flows.check("flw_01J…")
            for p in check["problems"]:
                print(p["severity"], p["message"])
        """
        req = _flow_post(flow_id, "/check", _defined(move_policy=move_policy, note=note))
        return cast(FlowCheck, self._send(req, request_options))

    def publish(
        self,
        flow_id: str,
        *,
        move_policy: Optional[str] = None,
        note: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Flow:
        """Publish the draft (or send it for approval). ``move_policy``: ``stay`` or ``move_at_next_step``.

        Example::

            clikgate.flows.publish("flw_01J…", move_policy="stay", note="Shorter wait")
        """
        req = _flow_post(flow_id, "/publish", _defined(move_policy=move_policy, note=note))
        return cast(Flow, self._send(req, request_options))

    def approve(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Approve a flow waiting for approval.

        Example::

            clikgate.flows.approve("flw_01J…")
        """
        return cast(Flow, self._send(_flow_post(flow_id, "/approve"), request_options))

    def reject(self, flow_id: str, reason: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Send a flow waiting for approval back, with the reason.

        Example::

            clikgate.flows.reject("flw_01J…", "Wrong discount")
        """
        return cast(Flow, self._send(_flow_reject(flow_id, reason), request_options))

    def pause(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Pause a live flow.

        Example::

            clikgate.flows.pause("flw_01J…")
        """
        return cast(Flow, self._send(_flow_post(flow_id, "/pause"), request_options))

    def resume(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Resume a paused flow.

        Example::

            clikgate.flows.resume("flw_01J…")
        """
        return cast(Flow, self._send(_flow_post(flow_id, "/resume"), request_options))

    def duplicate(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Copy a flow; returns the copy (a draft).

        Example::

            copy = clikgate.flows.duplicate("flw_01J…")
        """
        return cast(Flow, self._send(_flow_post(flow_id, "/duplicate"), request_options))

    def versions(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> FlowVersionList:
        """Every version of a flow.

        Example::

            for v in clikgate.flows.versions("flw_01J…")["data"]:
                print(v["version"], v["status"])
        """
        return cast(FlowVersionList, self._send(ApiRequest("GET", _flow_path(flow_id, "/versions")), request_options))

    def get_version(self, flow_id: str, version_id: str, *, request_options: Optional[RequestOptions] = None) -> FlowVersion:
        """Fetch one version of a flow.

        Example::

            version = clikgate.flows.get_version("flw_01J…", "flv_01J…")
        """
        return cast(FlowVersion, self._send(ApiRequest("GET", _version_path(flow_id, version_id)), request_options))

    def restore_version(self, flow_id: str, version_id: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Make an earlier version the flow's draft.

        Example::

            clikgate.flows.restore_version("flw_01J…", "flv_01J…")
        """
        return cast(Flow, self._send(ApiRequest("POST", _version_path(flow_id, version_id, "/restore")), request_options))

    def add_people(
        self, flow_id: str, customer_ids: Sequence[str], *, request_options: Optional[RequestOptions] = None
    ) -> FlowPeopleResult:
        """Add people to a live flow that starts by hand, by your own customer IDs (1 to 10,000 per call, sent in the
        body). The flow's entry checks still apply. ``unknown`` counts the IDs Clikgate doesn't know.

        Example::

            result = clikgate.flows.add_people("flw_01J…", [user.id])
            print(result["accepted"], result["unknown"])
        """
        return cast(FlowPeopleResult, self._send(_add_people(flow_id, customer_ids), request_options))

    def add_segment(self, flow_id: str, segment_id: str, *, request_options: Optional[RequestOptions] = None) -> FlowPeopleResult:
        """Add the members of a segment (``seg_…``) to a live flow that starts by hand.

        Example::

            clikgate.flows.add_segment("flw_01J…", "seg_01J…")
        """
        return cast(FlowPeopleResult, self._send(_add_segment(flow_id, segment_id), request_options))

    def remove_people(
        self, flow_id: str, customer_ids: Sequence[str], *, request_options: Optional[RequestOptions] = None
    ) -> FlowPeopleResult:
        """Take people out of a flow by your own customer IDs (1 to 10,000 per call).

        Example::

            clikgate.flows.remove_people("flw_01J…", [user.id])
        """
        return cast(FlowPeopleResult, self._send(_remove_people(flow_id, customer_ids), request_options))

    def remove_everyone(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> FlowPeopleResult:
        """Take everyone out of a flow.

        Example::

            clikgate.flows.remove_everyone("flw_01J…")
        """
        return cast(FlowPeopleResult, self._send(_people(flow_id, {"everyone": True}, True), request_options))

    def results(
        self,
        flow_id: str,
        *,
        version_id: Optional[str] = None,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> FlowResults:
        """A flow's results over a period (default: the last 30 days, in your organisation's time zone).

        Example::

            results = clikgate.flows.results("flw_01J…", from_=date(2026, 11, 1), to="2026-11-30")
            print(results["totals"]["converted"], results["lift"]["verdict"])
        """
        return cast(FlowResults, self._send(_report(flow_id, "/results", version_id, from_, to), request_options))

    def performance(
        self,
        flow_id: str,
        *,
        version_id: Optional[str] = None,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> FlowPerformance:
        """The flow map: people per step and per arrow over a period.

        Example::

            perf = clikgate.flows.performance("flw_01J…")
            print(perf["biggest_drop_step_id"])
        """
        return cast(FlowPerformance, self._send(_report(flow_id, "/performance", version_id, from_, to), request_options))

    def ab_tests(
        self,
        flow_id: str,
        *,
        version_id: Optional[str] = None,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> FlowAbTests:
        """The A/B tests of a flow's split and variant steps (``version_id``: one version of the flow).

        Example::

            for test in clikgate.flows.ab_tests("flw_01J…")["tests"]:
                print(test["step_id"], test["verdict"])
        """
        return cast(FlowAbTests, self._send(_report(flow_id, "/ab-tests", version_id, from_, to), request_options))

    def ab_test_breakdown(
        self,
        flow_id: str,
        step_id: str,
        category: str,
        *,
        version_id: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> AbTestBreakdown:
        """An A/B test's paths per value of a category (``platform``, ``country``, ``source``, …).

        Example::

            breakdown = clikgate.flows.ab_test_breakdown("flw_01J…", "stp_split_1", "platform")
        """
        return cast(AbTestBreakdown, self._send(_ab_test_breakdown(flow_id, step_id, category, version_id), request_options))

    def pick_ab_test_winner(self, flow_id: str, step_id: str, path_key: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Send everyone down one path of an A/B test from now on.

        Example::

            clikgate.flows.pick_ab_test_winner("flw_01J…", "stp_split_1", "b")
        """
        return cast(Flow, self._send(_pick_ab_test_winner(flow_id, step_id, path_key), request_options))

    def breakdown(
        self,
        flow_id: str,
        category: str,
        *,
        version_id: Optional[str] = None,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> FlowBreakdown:
        """A flow's results per value of a category (``version_id``: one version of the flow).

        Example::

            for row in clikgate.flows.breakdown("flw_01J…", "country")["rows"]:
                print(row["label"], row["entered"], row["rate"])
        """
        return cast(FlowBreakdown, self._send(_breakdown(flow_id, category, version_id, from_, to), request_options))

    def push_results(
        self, flow_id: str, *, step_id: Optional[str] = None, request_options: Optional[RequestOptions] = None
    ) -> FlowPushResults:
        """Delivery counts per push step of the flow (``delivered``, ``failed``, ``pending``, ``opened`` and
        ``failed_by_reason``), newest data included; ``step_id`` narrows it to one step (scope ``flows:read``).

        Example::

            for step in clikgate.flows.push_results("flw_01J…")["data"]:
                print(step["step_id"], step["delivered"], step["failed_by_reason"])
        """
        return cast(FlowPushResults, self._send(_push_results(flow_id, step_id), request_options))

    def export(
        self,
        flow_id: str,
        *,
        version_id: Optional[str] = None,
        report: Optional[str] = None,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> str:
        """A flow report as a CSV file (the file's text): ``results`` (default), ``steps`` or ``ab_tests``.

        Example::

            Path("flow-steps.csv").write_text(clikgate.flows.export("flw_01J…", report="steps"), encoding="utf-8")
        """
        req = _flow_export(flow_id, report, version_id, from_, to).with_options(request_options)
        return _csv(self._core.requester.send(req))


class AsyncFlows:
    """Flows (async). See :class:`Flows`."""

    def __init__(self, core: AsyncCore) -> None:
        self._core = core

    async def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return (await self._core.requester.request(req.with_options(options)))[1]

    async def list_page(
        self,
        *,
        status: Optional[str] = None,
        q: Optional[str] = None,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        ending_before: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> FlowPage:
        """One page of flows, with the period's totals.

        Example::

            page = await clikgate.flows.list_page(status="live")
        """
        req = _flows_list(status, q, from_, to, limit, starting_after, ending_before)
        return cast(FlowPage, await self._send(req, request_options))

    async def list(
        self,
        *,
        status: Optional[str] = None,
        q: Optional[str] = None,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> AsyncIterator[FlowListItem]:
        """Iterate over every flow, fetching pages lazily.

        Example::

            async for flow in clikgate.flows.list(status="live"):
                print(flow["name"])
        """
        cursor: Optional[str] = None
        while True:
            page = await self.list_page(
                status=status, q=q, from_=from_, to=to, limit=limit, starting_after=cursor, request_options=request_options
            )
            for item in page.get("data") or []:
                yield item
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    async def get(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Fetch a flow."""
        return cast(Flow, await self._send(ApiRequest("GET", _flow_path(flow_id)), request_options))

    async def create(
        self,
        *,
        name: str,
        description: Optional[str] = None,
        definition: Optional[Mapping[str, Any]] = None,
        template_key: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Flow:
        """Create a draft flow."""
        return cast(Flow, await self._send(_flow_create(name, description, definition, template_key), request_options))

    async def update(
        self,
        flow_id: str,
        *,
        name: str = _UNSET,
        description: Optional[str] = _UNSET,
        definition: Mapping[str, Any] = _UNSET,
        canvas: Mapping[str, Any] = _UNSET,
        request_options: Optional[RequestOptions] = None,
    ) -> Flow:
        """Change a flow's draft; only the arguments given are sent."""
        return cast(Flow, await self._send(_flow_update(flow_id, name, description, definition, canvas), request_options))

    async def archive(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Archive a flow."""
        return cast(Flow, await self._send(ApiRequest("DELETE", _flow_path(flow_id)), request_options))

    async def check(
        self,
        flow_id: str,
        *,
        move_policy: Optional[str] = None,
        note: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> FlowCheck:
        """Check the draft before publishing it."""
        req = _flow_post(flow_id, "/check", _defined(move_policy=move_policy, note=note))
        return cast(FlowCheck, await self._send(req, request_options))

    async def publish(
        self,
        flow_id: str,
        *,
        move_policy: Optional[str] = None,
        note: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Flow:
        """Publish the draft (or send it for approval)."""
        req = _flow_post(flow_id, "/publish", _defined(move_policy=move_policy, note=note))
        return cast(Flow, await self._send(req, request_options))

    async def approve(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Approve a flow waiting for approval."""
        return cast(Flow, await self._send(_flow_post(flow_id, "/approve"), request_options))

    async def reject(self, flow_id: str, reason: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Send a flow waiting for approval back, with the reason."""
        return cast(Flow, await self._send(_flow_reject(flow_id, reason), request_options))

    async def pause(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Pause a live flow."""
        return cast(Flow, await self._send(_flow_post(flow_id, "/pause"), request_options))

    async def resume(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Resume a paused flow."""
        return cast(Flow, await self._send(_flow_post(flow_id, "/resume"), request_options))

    async def duplicate(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Copy a flow; returns the copy."""
        return cast(Flow, await self._send(_flow_post(flow_id, "/duplicate"), request_options))

    async def versions(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> FlowVersionList:
        """Every version of a flow."""
        return cast(FlowVersionList, await self._send(ApiRequest("GET", _flow_path(flow_id, "/versions")), request_options))

    async def get_version(self, flow_id: str, version_id: str, *, request_options: Optional[RequestOptions] = None) -> FlowVersion:
        """Fetch one version of a flow."""
        return cast(FlowVersion, await self._send(ApiRequest("GET", _version_path(flow_id, version_id)), request_options))

    async def restore_version(self, flow_id: str, version_id: str, *, request_options: Optional[RequestOptions] = None) -> Flow:
        """Make an earlier version the flow's draft."""
        return cast(Flow, await self._send(ApiRequest("POST", _version_path(flow_id, version_id, "/restore")), request_options))

    async def add_people(
        self, flow_id: str, customer_ids: Sequence[str], *, request_options: Optional[RequestOptions] = None
    ) -> FlowPeopleResult:
        """Add people to a live flow that starts by hand, by your own customer IDs.

        Example::

            result = await clikgate.flows.add_people("flw_01J…", [user.id])
        """
        return cast(FlowPeopleResult, await self._send(_add_people(flow_id, customer_ids), request_options))

    async def add_segment(self, flow_id: str, segment_id: str, *, request_options: Optional[RequestOptions] = None) -> FlowPeopleResult:
        """Add the members of a segment to a live flow that starts by hand."""
        return cast(FlowPeopleResult, await self._send(_add_segment(flow_id, segment_id), request_options))

    async def remove_people(
        self, flow_id: str, customer_ids: Sequence[str], *, request_options: Optional[RequestOptions] = None
    ) -> FlowPeopleResult:
        """Take people out of a flow by your own customer IDs."""
        return cast(FlowPeopleResult, await self._send(_remove_people(flow_id, customer_ids), request_options))

    async def remove_everyone(self, flow_id: str, *, request_options: Optional[RequestOptions] = None) -> FlowPeopleResult:
        """Take everyone out of a flow."""
        return cast(FlowPeopleResult, await self._send(_people(flow_id, {"everyone": True}, True), request_options))

    async def results(
        self,
        flow_id: str,
        *,
        version_id: Optional[str] = None,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> FlowResults:
        """A flow's results over a period."""
        return cast(FlowResults, await self._send(_report(flow_id, "/results", version_id, from_, to), request_options))

    async def performance(
        self,
        flow_id: str,
        *,
        version_id: Optional[str] = None,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> FlowPerformance:
        """The flow map: people per step and per arrow."""
        return cast(FlowPerformance, await self._send(_report(flow_id, "/performance", version_id, from_, to), request_options))

    async def ab_tests(
        self,
        flow_id: str,
        *,
        version_id: Optional[str] = None,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> FlowAbTests:
        """The A/B tests of a flow's split and variant steps."""
        return cast(FlowAbTests, await self._send(_report(flow_id, "/ab-tests", version_id, from_, to), request_options))

    async def ab_test_breakdown(
        self,
        flow_id: str,
        step_id: str,
        category: str,
        *,
        version_id: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> AbTestBreakdown:
        """An A/B test's paths per value of a category."""
        return cast(AbTestBreakdown, await self._send(_ab_test_breakdown(flow_id, step_id, category, version_id), request_options))

    async def pick_ab_test_winner(
        self, flow_id: str, step_id: str, path_key: str, *, request_options: Optional[RequestOptions] = None
    ) -> Flow:
        """Send everyone down one path of an A/B test from now on."""
        return cast(Flow, await self._send(_pick_ab_test_winner(flow_id, step_id, path_key), request_options))

    async def breakdown(
        self,
        flow_id: str,
        category: str,
        *,
        version_id: Optional[str] = None,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> FlowBreakdown:
        """A flow's results per value of a category."""
        return cast(FlowBreakdown, await self._send(_breakdown(flow_id, category, version_id, from_, to), request_options))

    async def push_results(
        self, flow_id: str, *, step_id: Optional[str] = None, request_options: Optional[RequestOptions] = None
    ) -> FlowPushResults:
        """Delivery counts per push step of the flow. See :meth:`Flows.push_results`."""
        return cast(FlowPushResults, await self._send(_push_results(flow_id, step_id), request_options))

    async def export(
        self,
        flow_id: str,
        *,
        version_id: Optional[str] = None,
        report: Optional[str] = None,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> str:
        """A flow report as a CSV file (the file's text).

        Example::

            csv = await clikgate.flows.export("flw_01J…", report="ab_tests")
        """
        req = _flow_export(flow_id, report, version_id, from_, to).with_options(request_options)
        return _csv(await self._core.requester.send(req))


def _message_create(fields: Dict[str, Any]) -> ApiRequest:
    return ApiRequest("POST", "/v1/website-messages", body=_defined(**fields))


def _message_update(message_id: str, fields: Dict[str, Any]) -> ApiRequest:
    return ApiRequest("PATCH", _message_path(message_id), body=_given(**fields))


class WebsiteMessages:
    """Website messages: bars, pop-ups, corners and inline messages the web script shows on your website. Needs the
    plan that includes them. ``content``, ``trigger``, ``audience``, ``schedule``, ``limits`` and ``experiment`` are
    dicts sent as given."""

    def __init__(self, core: Core) -> None:
        self._core = core

    def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return self._core.requester.request(req.with_options(options))[1]

    def list_page(
        self,
        *,
        status: Optional[str] = None,
        q: Optional[str] = None,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        ending_before: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> WebsiteMessagePage:
        """One page of website messages; the next page: ``starting_after=page["next_cursor"]``.

        Example::

            page = clikgate.website_messages.list_page(status="live", q="welcome")
        """
        return cast(WebsiteMessagePage, self._send(_messages_list(status, q, limit, starting_after, ending_before), request_options))

    def list(
        self,
        *,
        status: Optional[str] = None,
        q: Optional[str] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Iterator[WebsiteMessage]:
        """Iterate over every website message, fetching pages lazily.

        Example::

            for message in clikgate.website_messages.list(status="live"):
                print(message["name"], message["format"])
        """
        cursor: Optional[str] = None
        while True:
            page = self.list_page(status=status, q=q, limit=limit, starting_after=cursor, request_options=request_options)
            yield from page.get("data") or []
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    def get(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Fetch a website message.

        Example::

            message = clikgate.website_messages.get("iam_01J…")
        """
        return cast(WebsiteMessage, self._send(ApiRequest("GET", _message_path(message_id)), request_options))

    def create(
        self,
        *,
        name: str,
        format: str,
        place_key: Optional[str] = None,
        content: Optional[Mapping[str, Any]] = None,
        translations: Optional[Mapping[str, Any]] = None,
        default_language: Optional[str] = None,
        placeholder_fallbacks: Optional[Mapping[str, Any]] = None,
        trigger: Optional[Mapping[str, Any]] = None,
        audience: Optional[Mapping[str, Any]] = None,
        schedule: Optional[Mapping[str, Any]] = None,
        limits: Optional[Mapping[str, Any]] = None,
        experiment: Optional[Mapping[str, Any]] = None,
        show_on_checkout: Optional[bool] = None,
        domains: Optional[Sequence[str]] = None,
        template_id: Optional[str] = None,
        design_mode: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> WebsiteMessage:
        """Create a draft website message. ``format``: ``top_bar``, ``bottom_bar``, ``popup``, ``corner``, ``inline`` or
        ``inline_carousel``; ``design_mode``: ``match_site``, ``custom`` or ``image_banner``. Unset arguments are omitted.

        Example::

            message = clikgate.website_messages.create(
                name="Free delivery bar",
                format="top_bar",
                content={"blocks": [{"type": "text", "text": "Free delivery over {{amount}}"}]},
                trigger={"type": "page_load"},
                domains=["shop.example.ng"],
            )
        """
        fields = {
            "name": name,
            "format": format,
            "place_key": place_key,
            "content": content,
            "translations": translations,
            "default_language": default_language,
            "placeholder_fallbacks": placeholder_fallbacks,
            "trigger": trigger,
            "audience": audience,
            "schedule": schedule,
            "limits": limits,
            "experiment": experiment,
            "show_on_checkout": show_on_checkout,
            "domains": None if domains is None else list(domains),
            "template_id": template_id,
            "design_mode": design_mode,
        }
        return cast(WebsiteMessage, self._send(_message_create(fields), request_options))

    def update(
        self,
        message_id: str,
        *,
        name: str = _UNSET,
        format: str = _UNSET,
        place_key: Optional[str] = _UNSET,
        content: Mapping[str, Any] = _UNSET,
        translations: Optional[Mapping[str, Any]] = _UNSET,
        default_language: Optional[str] = _UNSET,
        placeholder_fallbacks: Optional[Mapping[str, Any]] = _UNSET,
        trigger: Mapping[str, Any] = _UNSET,
        audience: Optional[Mapping[str, Any]] = _UNSET,
        schedule: Optional[Mapping[str, Any]] = _UNSET,
        limits: Optional[Mapping[str, Any]] = _UNSET,
        experiment: Optional[Mapping[str, Any]] = _UNSET,
        show_on_checkout: bool = _UNSET,
        domains: Sequence[str] = _UNSET,
        request_options: Optional[RequestOptions] = None,
    ) -> WebsiteMessage:
        """Change a website message's draft. Only the arguments given are sent (``None`` is sent as null).

        Example::

            clikgate.website_messages.update("iam_01J…", show_on_checkout=True)
        """
        fields = {
            "name": name,
            "format": format,
            "place_key": place_key,
            "content": content,
            "translations": translations,
            "default_language": default_language,
            "placeholder_fallbacks": placeholder_fallbacks,
            "trigger": trigger,
            "audience": audience,
            "schedule": schedule,
            "limits": limits,
            "experiment": experiment,
            "show_on_checkout": show_on_checkout,
            "domains": domains if domains is _UNSET or domains is None else list(domains),
        }
        return cast(WebsiteMessage, self._send(_message_update(message_id, fields), request_options))

    def archive(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Archive a website message.

        Example::

            clikgate.website_messages.archive("iam_01J…")
        """
        return cast(WebsiteMessage, self._send(ApiRequest("DELETE", _message_path(message_id)), request_options))

    def versions(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessageVersionList:
        """A website message's versions.

        Example::

            versions = clikgate.website_messages.versions("iam_01J…")["data"]
        """
        return cast(WebsiteMessageVersionList, self._send(ApiRequest("GET", _message_path(message_id, "/versions")), request_options))

    def checks(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessageChecks:
        """What stands between a website message and publishing it.

        Example::

            checks = clikgate.website_messages.checks("iam_01J…")
            print(checks["ready"], checks["problems"])
        """
        return cast(WebsiteMessageChecks, self._send(ApiRequest("GET", _message_path(message_id, "/checks")), request_options))

    def _action(self, message_id: str, action: str, options: Optional[RequestOptions]) -> WebsiteMessage:
        return cast(WebsiteMessage, self._send(ApiRequest("POST", _message_path(message_id, action)), options))

    def publish(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Publish a website message (or send it for approval).

        Example::

            clikgate.website_messages.publish("iam_01J…")
        """
        return self._action(message_id, "/publish", request_options)

    def approve(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Approve a website message waiting for approval."""
        return self._action(message_id, "/approve", request_options)

    def pause(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Pause a live website message."""
        return self._action(message_id, "/pause", request_options)

    def end(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """End a website message for good."""
        return self._action(message_id, "/end", request_options)

    def duplicate(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Copy a website message; returns the copy (a draft)."""
        return self._action(message_id, "/duplicate", request_options)

    def reject(self, message_id: str, reason: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Send a website message waiting for approval back, with the reason.

        Example::

            clikgate.website_messages.reject("iam_01J…", "Typo in the headline")
        """
        return cast(WebsiteMessage, self._send(_message_reject(message_id, reason), request_options))

    def pick_winner(self, message_id: str, variant: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Show one variant of a website message's experiment to everyone from now on.

        Example::

            clikgate.website_messages.pick_winner("iam_01J…", "b")
        """
        return cast(WebsiteMessage, self._send(_pick_winner(message_id, variant), request_options))

    def results(
        self,
        message_id: str,
        *,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> WebsiteMessageResults:
        """A website message's results over a period (default: the last 30 days).

        Example::

            results = clikgate.website_messages.results("iam_01J…")
            print(results["totals"]["views"], results["totals"]["click_rate"])
        """
        return cast(WebsiteMessageResults, self._send(_message_results(message_id, from_, to), request_options))

    def ab_breakdown(
        self,
        message_id: str,
        category: str,
        *,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> WebsiteMessageAbBreakdown:
        """A website message's variants per value of a category.

        Example::

            breakdown = clikgate.website_messages.ab_breakdown("iam_01J…", "source")
        """
        return cast(WebsiteMessageAbBreakdown, self._send(_ab_breakdown(message_id, category, from_, to), request_options))


class AsyncWebsiteMessages:
    """Website messages (async). See :class:`WebsiteMessages`."""

    def __init__(self, core: AsyncCore) -> None:
        self._core = core

    async def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return (await self._core.requester.request(req.with_options(options)))[1]

    async def list_page(
        self,
        *,
        status: Optional[str] = None,
        q: Optional[str] = None,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        ending_before: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> WebsiteMessagePage:
        """One page of website messages."""
        req = _messages_list(status, q, limit, starting_after, ending_before)
        return cast(WebsiteMessagePage, await self._send(req, request_options))

    async def list(
        self,
        *,
        status: Optional[str] = None,
        q: Optional[str] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> AsyncIterator[WebsiteMessage]:
        """Iterate over every website message, fetching pages lazily.

        Example::

            async for message in clikgate.website_messages.list():
                print(message["name"])
        """
        cursor: Optional[str] = None
        while True:
            page = await self.list_page(status=status, q=q, limit=limit, starting_after=cursor, request_options=request_options)
            for item in page.get("data") or []:
                yield item
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    async def get(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Fetch a website message."""
        return cast(WebsiteMessage, await self._send(ApiRequest("GET", _message_path(message_id)), request_options))

    async def create(
        self,
        *,
        name: str,
        format: str,
        place_key: Optional[str] = None,
        content: Optional[Mapping[str, Any]] = None,
        translations: Optional[Mapping[str, Any]] = None,
        default_language: Optional[str] = None,
        placeholder_fallbacks: Optional[Mapping[str, Any]] = None,
        trigger: Optional[Mapping[str, Any]] = None,
        audience: Optional[Mapping[str, Any]] = None,
        schedule: Optional[Mapping[str, Any]] = None,
        limits: Optional[Mapping[str, Any]] = None,
        experiment: Optional[Mapping[str, Any]] = None,
        show_on_checkout: Optional[bool] = None,
        domains: Optional[Sequence[str]] = None,
        template_id: Optional[str] = None,
        design_mode: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> WebsiteMessage:
        """Create a draft website message. Unset arguments are omitted."""
        fields = {
            "name": name,
            "format": format,
            "place_key": place_key,
            "content": content,
            "translations": translations,
            "default_language": default_language,
            "placeholder_fallbacks": placeholder_fallbacks,
            "trigger": trigger,
            "audience": audience,
            "schedule": schedule,
            "limits": limits,
            "experiment": experiment,
            "show_on_checkout": show_on_checkout,
            "domains": None if domains is None else list(domains),
            "template_id": template_id,
            "design_mode": design_mode,
        }
        return cast(WebsiteMessage, await self._send(_message_create(fields), request_options))

    async def update(
        self,
        message_id: str,
        *,
        name: str = _UNSET,
        format: str = _UNSET,
        place_key: Optional[str] = _UNSET,
        content: Mapping[str, Any] = _UNSET,
        translations: Optional[Mapping[str, Any]] = _UNSET,
        default_language: Optional[str] = _UNSET,
        placeholder_fallbacks: Optional[Mapping[str, Any]] = _UNSET,
        trigger: Mapping[str, Any] = _UNSET,
        audience: Optional[Mapping[str, Any]] = _UNSET,
        schedule: Optional[Mapping[str, Any]] = _UNSET,
        limits: Optional[Mapping[str, Any]] = _UNSET,
        experiment: Optional[Mapping[str, Any]] = _UNSET,
        show_on_checkout: bool = _UNSET,
        domains: Sequence[str] = _UNSET,
        request_options: Optional[RequestOptions] = None,
    ) -> WebsiteMessage:
        """Change a website message's draft; only the arguments given are sent."""
        fields = {
            "name": name,
            "format": format,
            "place_key": place_key,
            "content": content,
            "translations": translations,
            "default_language": default_language,
            "placeholder_fallbacks": placeholder_fallbacks,
            "trigger": trigger,
            "audience": audience,
            "schedule": schedule,
            "limits": limits,
            "experiment": experiment,
            "show_on_checkout": show_on_checkout,
            "domains": domains if domains is _UNSET or domains is None else list(domains),
        }
        return cast(WebsiteMessage, await self._send(_message_update(message_id, fields), request_options))

    async def archive(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Archive a website message."""
        return cast(WebsiteMessage, await self._send(ApiRequest("DELETE", _message_path(message_id)), request_options))

    async def versions(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessageVersionList:
        """A website message's versions."""
        req = ApiRequest("GET", _message_path(message_id, "/versions"))
        return cast(WebsiteMessageVersionList, await self._send(req, request_options))

    async def checks(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessageChecks:
        """What stands between a website message and publishing it."""
        return cast(WebsiteMessageChecks, await self._send(ApiRequest("GET", _message_path(message_id, "/checks")), request_options))

    async def _action(self, message_id: str, action: str, options: Optional[RequestOptions]) -> WebsiteMessage:
        return cast(WebsiteMessage, await self._send(ApiRequest("POST", _message_path(message_id, action)), options))

    async def publish(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Publish a website message (or send it for approval)."""
        return await self._action(message_id, "/publish", request_options)

    async def approve(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Approve a website message waiting for approval."""
        return await self._action(message_id, "/approve", request_options)

    async def pause(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Pause a live website message."""
        return await self._action(message_id, "/pause", request_options)

    async def end(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """End a website message for good."""
        return await self._action(message_id, "/end", request_options)

    async def duplicate(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Copy a website message; returns the copy."""
        return await self._action(message_id, "/duplicate", request_options)

    async def reject(self, message_id: str, reason: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Send a website message waiting for approval back, with the reason."""
        return cast(WebsiteMessage, await self._send(_message_reject(message_id, reason), request_options))

    async def pick_winner(self, message_id: str, variant: str, *, request_options: Optional[RequestOptions] = None) -> WebsiteMessage:
        """Show one variant to everyone from now on."""
        return cast(WebsiteMessage, await self._send(_pick_winner(message_id, variant), request_options))

    async def results(
        self,
        message_id: str,
        *,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> WebsiteMessageResults:
        """A website message's results over a period."""
        return cast(WebsiteMessageResults, await self._send(_message_results(message_id, from_, to), request_options))

    async def ab_breakdown(
        self,
        message_id: str,
        category: str,
        *,
        from_: Optional[DateLike] = None,
        to: Optional[DateLike] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> WebsiteMessageAbBreakdown:
        """A website message's variants per value of a category."""
        return cast(WebsiteMessageAbBreakdown, await self._send(_ab_breakdown(message_id, category, from_, to), request_options))


class DiscountCodeLists:
    """Discount code lists: codes a flow step gives out, each once. The SDK never logs codes."""

    def __init__(self, core: Core) -> None:
        self._core = core

    def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return self._core.requester.request(req.with_options(options))[1]

    def list(self, *, request_options: Optional[RequestOptions] = None) -> DiscountCodeListList:
        """Every discount code list.

        Example::

            for lst in clikgate.discount_code_lists.list()["data"]:
                print(lst["name"], lst["available"], lst["status"])
        """
        return cast(DiscountCodeListList, self._send(ApiRequest("GET", "/v1/discount-code-lists"), request_options))

    def get(self, list_id: str, *, request_options: Optional[RequestOptions] = None) -> DiscountCodeList:
        """Fetch a discount code list.

        Example::

            lst = clikgate.discount_code_lists.get("dcl_01J…")
        """
        return cast(DiscountCodeList, self._send(ApiRequest("GET", _list_path(list_id)), request_options))

    def create(
        self, *, name: str, low_codes_alert: Optional[int] = None, request_options: Optional[RequestOptions] = None
    ) -> DiscountCodeList:
        """Create a discount code list; ``low_codes_alert``: warn when this few codes are left.

        Example::

            lst = clikgate.discount_code_lists.create(name="December 10% off", low_codes_alert=50)
        """
        req = ApiRequest("POST", "/v1/discount-code-lists", body=_defined(name=name, low_codes_alert=low_codes_alert))
        return cast(DiscountCodeList, self._send(req, request_options))

    def update(
        self,
        list_id: str,
        *,
        name: str = _UNSET,
        low_codes_alert: Optional[int] = _UNSET,
        request_options: Optional[RequestOptions] = None,
    ) -> DiscountCodeList:
        """Rename a list or change its alert; only the arguments given are sent.

        Example::

            clikgate.discount_code_lists.update("dcl_01J…", low_codes_alert=20)
        """
        req = ApiRequest("PATCH", _list_path(list_id), body=_given(name=name, low_codes_alert=low_codes_alert))
        return cast(DiscountCodeList, self._send(req, request_options))

    def delete(self, list_id: str, *, request_options: Optional[RequestOptions] = None) -> None:
        """Delete a discount code list.

        Example::

            clikgate.discount_code_lists.delete("dcl_01J…")
        """
        self._send(ApiRequest("DELETE", _list_path(list_id)), request_options)

    def add_codes(self, list_id: str, codes: Sequence[str], *, request_options: Optional[RequestOptions] = None) -> DiscountCodeUpload:
        """Add codes to a list (1 to 10,000 per call; 1 to 64 letters, digits, ``-``, ``_`` or ``.`` each). Duplicates are
        skipped and counted; codes that look like an email address or a phone number are refused. The answer gives
        row numbers, never codes.

        Example::

            upload = clikgate.discount_code_lists.add_codes("dcl_01J…", ["XMAS-7Q2A", "XMAS-9KD3"])
            print(upload["added"], upload["duplicates"], upload["refused_by_reason"])
        """
        return cast(DiscountCodeUpload, self._send(_add_codes(list_id, codes), request_options))


class AsyncDiscountCodeLists:
    """Discount code lists (async). See :class:`DiscountCodeLists`."""

    def __init__(self, core: AsyncCore) -> None:
        self._core = core

    async def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return (await self._core.requester.request(req.with_options(options)))[1]

    async def list(self, *, request_options: Optional[RequestOptions] = None) -> DiscountCodeListList:
        """Every discount code list."""
        return cast(DiscountCodeListList, await self._send(ApiRequest("GET", "/v1/discount-code-lists"), request_options))

    async def get(self, list_id: str, *, request_options: Optional[RequestOptions] = None) -> DiscountCodeList:
        """Fetch a discount code list."""
        return cast(DiscountCodeList, await self._send(ApiRequest("GET", _list_path(list_id)), request_options))

    async def create(
        self, *, name: str, low_codes_alert: Optional[int] = None, request_options: Optional[RequestOptions] = None
    ) -> DiscountCodeList:
        """Create a discount code list."""
        req = ApiRequest("POST", "/v1/discount-code-lists", body=_defined(name=name, low_codes_alert=low_codes_alert))
        return cast(DiscountCodeList, await self._send(req, request_options))

    async def update(
        self,
        list_id: str,
        *,
        name: str = _UNSET,
        low_codes_alert: Optional[int] = _UNSET,
        request_options: Optional[RequestOptions] = None,
    ) -> DiscountCodeList:
        """Rename a list or change its alert; only the arguments given are sent."""
        req = ApiRequest("PATCH", _list_path(list_id), body=_given(name=name, low_codes_alert=low_codes_alert))
        return cast(DiscountCodeList, await self._send(req, request_options))

    async def delete(self, list_id: str, *, request_options: Optional[RequestOptions] = None) -> None:
        """Delete a discount code list."""
        await self._send(ApiRequest("DELETE", _list_path(list_id)), request_options)

    async def add_codes(
        self, list_id: str, codes: Sequence[str], *, request_options: Optional[RequestOptions] = None
    ) -> DiscountCodeUpload:
        """Add codes to a list (1 to 10,000 per call).

        Example::

            upload = await clikgate.discount_code_lists.add_codes("dcl_01J…", codes)
        """
        return cast(DiscountCodeUpload, await self._send(_add_codes(list_id, codes), request_options))


class CustomerImports:
    """Customer imports: your existing customers and their past payments, sent from your server. A row is
    ``{customer_id, customer_since?, attributes?, payments?}``; a payment is ``{amount_minor, currency, paid_at}``.
    ``customer_since`` and ``paid_at`` take a timezone-aware ``datetime`` or an RFC 3339 string. Nothing in the rows is
    ever logged."""

    def __init__(self, core: Core) -> None:
        self._core = core

    def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return self._core.requester.request(req.with_options(options))[1]

    def import_rows(self, rows: Sequence[Mapping[str, Any]], *, request_options: Optional[RequestOptions] = None) -> CustomerImport:
        """Import 1 to 10,000 rows; the import runs in the background (``get`` gives its progress). Attributes follow
        the Customer Trail rules: no names or contact details (``InvalidRequestError``, ``attribute_not_allowed``).

        Example::

            imp = clikgate.customer_imports.import_rows([
                {
                    "customer_id": user.id,
                    "customer_since": user.created_at,
                    "payments": [{"amount_minor": 250000, "currency": "NGN", "paid_at": "2026-11-02T10:00:00Z"}],
                },
            ])
            print(imp["id"], imp["status"])
        """
        return cast(CustomerImport, self._send(_import_rows(rows), request_options))

    def list(self, *, request_options: Optional[RequestOptions] = None) -> CustomerImportList:
        """The 20 newest customer imports.

        Example::

            for imp in clikgate.customer_imports.list()["data"]:
                print(imp["id"], imp["status"], imp["processed_rows"])
        """
        return cast(CustomerImportList, self._send(ApiRequest("GET", "/v1/customer-imports"), request_options))

    def get(self, import_id: str, *, request_options: Optional[RequestOptions] = None) -> CustomerImport:
        """Fetch an import and its progress.

        Example::

            imp = clikgate.customer_imports.get("cim_01J…")
        """
        return cast(CustomerImport, self._send(ApiRequest("GET", _import_path(import_id)), request_options))


class AsyncCustomerImports:
    """Customer imports (async). See :class:`CustomerImports`."""

    def __init__(self, core: AsyncCore) -> None:
        self._core = core

    async def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return (await self._core.requester.request(req.with_options(options)))[1]

    async def import_rows(self, rows: Sequence[Mapping[str, Any]], *, request_options: Optional[RequestOptions] = None) -> CustomerImport:
        """Import 1 to 10,000 rows; the import runs in the background.

        Example::

            imp = await clikgate.customer_imports.import_rows([{"customer_id": user.id}])
        """
        return cast(CustomerImport, await self._send(_import_rows(rows), request_options))

    async def list(self, *, request_options: Optional[RequestOptions] = None) -> CustomerImportList:
        """The 20 newest customer imports."""
        return cast(CustomerImportList, await self._send(ApiRequest("GET", "/v1/customer-imports"), request_options))

    async def get(self, import_id: str, *, request_options: Optional[RequestOptions] = None) -> CustomerImport:
        """Fetch an import and its progress."""
        return cast(CustomerImport, await self._send(ApiRequest("GET", _import_path(import_id)), request_options))
