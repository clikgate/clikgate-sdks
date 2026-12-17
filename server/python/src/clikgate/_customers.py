"""The Customer Trail, segments and question answers (SPEC sections 34 and 35), sync and async.

Customer IDs are always sent in the request body, never in a URL, and the SDK never writes them to a log line or to an
error message of its own.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any, AsyncIterator, Dict, Iterator, Mapping, Optional, Sequence, Union, cast

from ._core import AsyncCore, Core
from ._enums import ExportColumn
from ._errors import local_error
from ._http import ApiRequest, RawResponse, RequestOptions, encode_path_segment, format_date, require_id
from ._models import (
    Customer,
    CustomerDeletion,
    CustomerFilters,
    CustomerPage,
    CustomerTimeline,
    GroupMembersChange,
    QuestionAnswer,
    QuestionAnswerPage,
    QuestionSummary,
    Segment,
    SegmentList,
    SegmentMember,
    SegmentMemberPage,
    SegmentSummary,
    TagList,
)

__all__ = ["AsyncCustomers", "AsyncQuestionAnswers", "AsyncSegments", "Customers", "QuestionAnswers", "Segments"]


class _Unset:
    def __repr__(self) -> str:
        return "UNSET"


#: The default of optional arguments where ``None`` is a value of its own (``segments.update(description=None)``).
_UNSET: Any = _Unset()


def _defined(**fields: Any) -> Dict[str, Any]:
    return {k: v for k, v in fields.items() if v is not None}


def _filters(filters: Optional[Mapping[str, Any]]) -> Optional[Dict[str, Any]]:
    if filters is None:
        return None
    out: Dict[str, Any] = {}
    for k, v in filters.items():
        if v is None:
            continue
        if isinstance(v, datetime):
            out[k] = v.date().isoformat()
        elif isinstance(v, date):
            out[k] = v.isoformat()
        else:
            out[k] = v
    return out


def _customer_body(customer_id: str, **extra: Any) -> Dict[str, Any]:
    return {"customer_id": require_id(customer_id, "customer_id"), **extra}


def _lookup(customer_id: str) -> ApiRequest:
    return ApiRequest("POST", "/v1/customers/lookup", body=_customer_body(customer_id))


def _search(
    customer_id: Optional[str],
    filters: Optional[Mapping[str, Any]],
    view_id: Optional[str],
    sort: Optional[str],
    limit: Optional[int],
    cursor: Optional[str],
) -> ApiRequest:
    body = _defined(customer_id=customer_id, filters=_filters(filters), view_id=view_id, sort=sort, limit=limit, cursor=cursor)
    return ApiRequest("POST", "/v1/customers/search", body=body)


def _timeline(customer_id: str, before: Optional[Union[datetime, str]], limit: Optional[int]) -> ApiRequest:
    body = _customer_body(customer_id, **_defined(before=None if before is None else format_date(before), limit=limit))
    return ApiRequest("POST", "/v1/customers/timeline", body=body)


def _attributes(customer_id: str, attributes: Any) -> ApiRequest:
    require_id(customer_id, "customer_id")
    if not isinstance(attributes, Mapping):
        raise local_error("invalid_argument", "attributes must be a dict of attribute names to values.", "attributes")
    return ApiRequest("POST", "/v1/customers/attributes", body=_customer_body(customer_id, attributes=dict(attributes)))


def _tags(customer_id: str, add: Optional[Sequence[str]], remove: Optional[Sequence[str]]) -> ApiRequest:
    extra = _defined(add=None if add is None else list(add), remove=None if remove is None else list(remove))
    return ApiRequest("POST", "/v1/customers/tags", body=_customer_body(customer_id, **extra))


def _export(
    customer_id: Optional[str],
    filters: Optional[Mapping[str, Any]],
    view_id: Optional[str],
    columns: Optional[Sequence[Union[ExportColumn, str]]],
) -> ApiRequest:
    cols = None if columns is None else [c.value if isinstance(c, ExportColumn) else c for c in columns]
    body = _defined(customer_id=customer_id, filters=_filters(filters), view_id=view_id, columns=cols)
    return ApiRequest("POST", "/v1/customers/export", body=body, raw=True)


def _csv(res: RawResponse) -> str:
    """The CSV file's text (UTF-8)."""
    return res.body.decode("utf-8")


def _delete_customer(customer_id: str) -> ApiRequest:
    return ApiRequest("POST", "/v1/customer-deletions", body=_customer_body(customer_id))


def _get_deletion(deletion_id: str) -> ApiRequest:
    return ApiRequest("GET", f"/v1/customer-deletions/{encode_path_segment(require_id(deletion_id, 'deletion_id'))}")


def _segment_path(segment_id: str) -> str:
    return f"/v1/segments/{encode_path_segment(require_id(segment_id, 'segment_id'))}"


def _create_segment(name: Any, rules: Any, description: Optional[str], kind: Optional[str] = None) -> ApiRequest:
    if not isinstance(name, str) or not name:
        raise local_error("invalid_argument", "name must be a non-empty string.", "name")
    if not (kind == "manual" and rules is None) and not isinstance(rules, Mapping):
        raise local_error("invalid_argument", "rules must be a dict ({match, conditions}).", "rules")
    body: Dict[str, Any] = {"name": name}
    if rules is not None:
        body["rules"] = dict(rules)
    if description is not None:
        body["description"] = description
    if kind is not None:
        body["kind"] = kind
    return ApiRequest("POST", "/v1/segments", body=body)


def _group_members(segment_id: str, customer_ids: Any, remove: bool) -> ApiRequest:
    path = f"{_segment_path(segment_id)}/members" + ("/remove" if remove else "")
    if (
        isinstance(customer_ids, (str, bytes))
        or not isinstance(customer_ids, Sequence)
        or len(customer_ids) == 0
        or not all(isinstance(c, str) for c in customer_ids)
    ):
        raise local_error("invalid_argument", "customer_ids must be a non-empty list of customer IDs.", "customer_ids")
    return ApiRequest("POST", path, body={"customer_ids": list(customer_ids)})


def _answers(message_id: str, question_id: Optional[str], limit: Optional[int], starting_after: Optional[str]) -> ApiRequest:
    query = _defined(message_id=require_id(message_id, "message_id"), question_id=question_id, limit=limit, starting_after=starting_after)
    return ApiRequest("GET", "/v1/question-answers", query=query)


def _answers_lookup(customer_id: str, message_id: Optional[str], limit: Optional[int], starting_after: Optional[str]) -> ApiRequest:
    body = _customer_body(customer_id, **_defined(message_id=message_id, limit=limit, starting_after=starting_after))
    return ApiRequest("POST", "/v1/question-answers/lookup", body=body)


def _answers_summary(message_id: str) -> ApiRequest:
    return ApiRequest("GET", "/v1/question-answers/summary", query={"message_id": require_id(message_id, "message_id")})


def _answers_export(message_id: str) -> ApiRequest:
    query = {"message_id": require_id(message_id, "message_id")}
    return ApiRequest("GET", "/v1/question-answers/export", query=query, raw=True)


def _update_segment(segment_id: str, name: Any, description: Any, rules: Any) -> ApiRequest:
    path = _segment_path(segment_id)
    body: Dict[str, Any] = {}
    if name is not _UNSET:
        body["name"] = name
    if description is not _UNSET:
        body["description"] = description
    if rules is not _UNSET:
        body["rules"] = None if rules is None else dict(rules)
    return ApiRequest("PATCH", path, body=body)


def _members(segment_id: str, limit: Optional[int], starting_after: Optional[str]) -> ApiRequest:
    return ApiRequest("GET", f"{_segment_path(segment_id)}/members", query=_defined(limit=limit, starting_after=starting_after))


class Customers:
    """The Customer Trail: each customer's first arrival, everything they did since and what they have paid so far, by
    your own customer ID. Growth plan and above."""

    def __init__(self, core: Core) -> None:
        self._core = core

    def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return self._core.requester.request(req.with_options(options))[1]

    def get(self, customer_id: str, *, request_options: Optional[RequestOptions] = None) -> Customer:
        """Look a customer up by your own customer ID (sent in the body): first arrival, status, payments so far, segments
        and attributes. Raises ``NotFoundError`` (``customer_not_found``) for an ID nobody identified.

        Example::

            customer = clikgate.customers.get(user.id)
            print(customer["status"]["name"], customer["paid_so_far"]["amount_minor"])
        """
        return cast(Customer, self._send(_lookup(customer_id), request_options))

    def list_page(
        self,
        *,
        customer_id: Optional[str] = None,
        filters: Optional[Union[CustomerFilters, Mapping[str, Any]]] = None,
        view_id: Optional[str] = None,
        sort: Optional[str] = None,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CustomerPage:
        """One page of customers, filtered and sorted; the next page: ``cursor=page["next_cursor"]``.

        Example::

            page = clikgate.customers.list_page(filters={"status": ["repeat"]}, sort="-paid_minor", limit=50)
        """
        return cast(CustomerPage, self._send(_search(customer_id, filters, view_id, sort, limit, cursor), request_options))

    def list(
        self,
        *,
        customer_id: Optional[str] = None,
        filters: Optional[Union[CustomerFilters, Mapping[str, Any]]] = None,
        view_id: Optional[str] = None,
        sort: Optional[str] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Iterator[Customer]:
        """Iterate over every customer matching the filters, fetching pages lazily.

        Example::

            for customer in clikgate.customers.list(filters={"segment_id": "seg_01J…"}):
                print(customer["customer_id"], customer["status"]["key"])
        """
        cursor: Optional[str] = None
        while True:
            page = self.list_page(
                customer_id=customer_id,
                filters=filters,
                view_id=view_id,
                sort=sort,
                limit=limit,
                cursor=cursor,
                request_options=request_options,
            )
            yield from page.get("data") or []
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    def timeline(
        self,
        customer_id: str,
        *,
        before: Optional[Union[datetime, str]] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CustomerTimeline:
        """One page of a customer's timeline, newest first; the next page: ``before=page["next_cursor"]``.

        Example::

            timeline = clikgate.customers.timeline(user.id, limit=50)
            for entry in timeline["data"]:
                print(entry["day"], entry["type"], entry["source"])
        """
        return cast(CustomerTimeline, self._send(_timeline(customer_id, before, limit), request_options))

    def set_attributes(
        self, customer_id: str, attributes: Mapping[str, Any], *, request_options: Optional[RequestOptions] = None
    ) -> Customer:
        """Set up to 50 custom attributes on a customer; ``None`` removes one (sent as null). Names are short code names;
        values are text up to 100 characters, numbers or true/false. The API refuses (``InvalidRequestError``,
        ``attribute_not_allowed``) values that look like an email address, a phone number, a BVN or NIN, a card or bank
        account number, and names such as ``name``, ``email`` or ``phone``. Never store names or contact details.

        Example::

            clikgate.customers.set_attributes(user.id, {"plan": "gold", "orders_this_year": 3, "trial_source": None})
        """
        return cast(Customer, self._send(_attributes(customer_id, attributes), request_options))

    def set_tags(
        self,
        customer_id: str,
        *,
        add: Optional[Sequence[str]] = None,
        remove: Optional[Sequence[str]] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Customer:
        """Add and remove a customer's tags in one call (up to 50 per customer; 40 characters each). The API refuses
        (``InvalidRequestError``, ``tag_not_allowed``) tags that look like an email address, a phone number or another
        contact detail. Never store names or contact details as tags.

        Example::

            customer = clikgate.customers.set_tags(user.id, add=["vip"], remove=["trial"])
            print(customer["tags"])
        """
        return cast(Customer, self._send(_tags(customer_id, add, remove), request_options))

    def list_tags(self, *, request_options: Optional[RequestOptions] = None) -> TagList:
        """The tags your customers have, most used first (up to 200), with how many customers have each (``None`` when
        fewer than 10). No customer IDs. Find the customers with a tag with ``filters={"tag": [...]}`` in ``list`` and
        ``export``.

        Example::

            for t in clikgate.customers.list_tags()["data"]:
                print(t["tag"], t["customers_text"])
        """
        return cast(TagList, self._send(ApiRequest("GET", "/v1/customers/tags"), request_options))

    def export(
        self,
        *,
        customer_id: Optional[str] = None,
        filters: Optional[Mapping[str, Any]] = None,
        view_id: Optional[str] = None,
        columns: Optional[Sequence[Union[ExportColumn, str]]] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> str:
        """The Customer Trail as a CSV file (the file's text): a saved view's filters with ``filters`` on top, the
        customer ID search if any, and ``columns`` in order. Recorded in your organisation's audit log.

        Example::

            csv = clikgate.customers.export(
                filters={"status": ["repeat"], "tag": ["vip"]},
                columns=[ExportColumn.CUSTOMER_ID, ExportColumn.STATUS, ExportColumn.PAID_SO_FAR_MINOR],
            )
            Path("repeat-customers.csv").write_text(csv, encoding="utf-8")
        """
        req = _export(customer_id, filters, view_id, columns).with_options(request_options)
        return _csv(self._core.requester.send(req))

    def delete(self, customer_id: str, *, request_options: Optional[RequestOptions] = None) -> CustomerDeletion:
        """Delete a customer from the Customer Trail (trail, attributes, segment memberships); a confirmation record
        without the ID is kept. To erase clicks, installs and goal events too, use ``privacy.create_request``.

        Example::

            deletion = clikgate.customers.delete(user.id)
        """
        return cast(CustomerDeletion, self._send(_delete_customer(customer_id), request_options))

    def get_deletion(self, deletion_id: str, *, request_options: Optional[RequestOptions] = None) -> CustomerDeletion:
        """Fetch a deletion's confirmation record.

        Example::

            deletion = clikgate.customers.get_deletion("ctd_01J…")
        """
        return cast(CustomerDeletion, self._send(_get_deletion(deletion_id), request_options))


class Segments:
    """Segments: named groups of customers defined by rules, whose membership updates by itself. Growth plan and above."""

    def __init__(self, core: Core) -> None:
        self._core = core

    def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return self._core.requester.request(req.with_options(options))[1]

    def list(self, *, request_options: Optional[RequestOptions] = None) -> SegmentList:
        """Every segment, with the plan's limit and how many are used.

        Example::

            segments = clikgate.segments.list()
            print(segments["used"], segments["limit"])
        """
        return cast(SegmentList, self._send(ApiRequest("GET", "/v1/segments"), request_options))

    def get(self, segment_id: str, *, request_options: Optional[RequestOptions] = None) -> Segment:
        """Fetch a segment. ``size`` is ``None`` when fewer than 10 customers are in it.

        Example::

            segment = clikgate.segments.get("seg_01J…")
        """
        return cast(Segment, self._send(ApiRequest("GET", _segment_path(segment_id)), request_options))

    def create(
        self,
        *,
        name: str,
        rules: Optional[Mapping[str, Any]] = None,
        description: Optional[str] = None,
        kind: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Segment:
        """Create a segment from rules (``{"match": "all" | "any", "conditions": [...]}``), or a manual group
        (``kind="manual"``, no rules) that you add people to with ``add_members``.

        Example::

            group = clikgate.segments.create(name="Beta testers", kind="manual")

            segment = clikgate.segments.create(
                name="Ready to buy again",
                rules={"match": "all", "conditions": [{"type": "status", "values": ["first_time_buyer"]}]},
            )
        """
        return cast(Segment, self._send(_create_segment(name, rules, description, kind), request_options))

    def update(
        self,
        segment_id: str,
        *,
        name: str = _UNSET,
        description: Optional[str] = _UNSET,
        rules: Mapping[str, Any] = _UNSET,
        request_options: Optional[RequestOptions] = None,
    ) -> Segment:
        """Change a segment's name, description or rules. Only the arguments given are sent; ``description=None`` clears it.

        Example::

            clikgate.segments.update("seg_01J…", name="Buying again soon")
        """
        return cast(Segment, self._send(_update_segment(segment_id, name, description, rules), request_options))

    def delete(self, segment_id: str, *, request_options: Optional[RequestOptions] = None) -> None:
        """Delete a segment. One that another segment uses can't be deleted (``ConflictError``, ``segment_in_use``).

        Example::

            clikgate.segments.delete("seg_01J…")
        """
        self._send(ApiRequest("DELETE", _segment_path(segment_id)), request_options)

    def members_page(
        self,
        segment_id: str,
        *,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> SegmentMemberPage:
        """One page of a segment's members, newest first, with the exact ``total``.

        Example::

            page = clikgate.segments.members_page("seg_01J…", limit=100)
        """
        return cast(SegmentMemberPage, self._send(_members(segment_id, limit, starting_after), request_options))

    def members(
        self, segment_id: str, *, limit: Optional[int] = None, request_options: Optional[RequestOptions] = None
    ) -> Iterator[SegmentMember]:
        """Iterate over every member of a segment, fetching pages lazily.

        Example::

            for member in clikgate.segments.members("seg_01J…"):
                print(member["customer_id"], member["joined_at"])
        """
        _segment_path(segment_id)
        return self._iterate_members(segment_id, limit, request_options)

    def _iterate_members(self, segment_id: str, limit: Optional[int], request_options: Optional[RequestOptions]) -> Iterator[SegmentMember]:
        cursor: Optional[str] = None
        while True:
            page = self.members_page(segment_id, limit=limit, starting_after=cursor, request_options=request_options)
            yield from page.get("data") or []
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    def add_members(
        self, segment_id: str, customer_ids: Sequence[str], *, request_options: Optional[RequestOptions] = None
    ) -> GroupMembersChange:
        """Add people to a manual group by your own customer IDs (1 to 1000 per call). IDs not in the Customer Trail
        are counted in ``not_found``. A rules segment answers ``ConflictError`` (``not_a_manual_group``).

        Example::

            change = clikgate.segments.add_members("seg_01J…", [user.id])
            print(change["changed"], change["not_found"], change["size_text"])
        """
        return cast(GroupMembersChange, self._send(_group_members(segment_id, customer_ids, False), request_options))

    def remove_members(
        self, segment_id: str, customer_ids: Sequence[str], *, request_options: Optional[RequestOptions] = None
    ) -> GroupMembersChange:
        """Remove people from a manual group by your own customer IDs (1 to 1000 per call).

        Example::

            clikgate.segments.remove_members("seg_01J…", [user.id])
        """
        return cast(GroupMembersChange, self._send(_group_members(segment_id, customer_ids, True), request_options))

    def summary(self, segment_id: str, *, request_options: Optional[RequestOptions] = None) -> SegmentSummary:
        """A segment's page: size history, joined and left in the last 7 and 30 days, sample members and where it is used.

        Example::

            summary = clikgate.segments.summary("seg_01J…")
        """
        return cast(SegmentSummary, self._send(ApiRequest("GET", f"{_segment_path(segment_id)}/summary"), request_options))


class AsyncCustomers:
    """The Customer Trail (async). See :class:`Customers`."""

    def __init__(self, core: AsyncCore) -> None:
        self._core = core

    async def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return (await self._core.requester.request(req.with_options(options)))[1]

    async def get(self, customer_id: str, *, request_options: Optional[RequestOptions] = None) -> Customer:
        """Look a customer up by your own customer ID.

        Example::

            customer = await clikgate.customers.get(user.id)
        """
        return cast(Customer, await self._send(_lookup(customer_id), request_options))

    async def list_page(
        self,
        *,
        customer_id: Optional[str] = None,
        filters: Optional[Union[CustomerFilters, Mapping[str, Any]]] = None,
        view_id: Optional[str] = None,
        sort: Optional[str] = None,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CustomerPage:
        """One page of customers.

        Example::

            page = await clikgate.customers.list_page(filters={"status": ["repeat"]})
        """
        return cast(CustomerPage, await self._send(_search(customer_id, filters, view_id, sort, limit, cursor), request_options))

    async def list(
        self,
        *,
        customer_id: Optional[str] = None,
        filters: Optional[Union[CustomerFilters, Mapping[str, Any]]] = None,
        view_id: Optional[str] = None,
        sort: Optional[str] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> AsyncIterator[Customer]:
        """Iterate over every customer matching the filters, fetching pages lazily.

        Example::

            async for customer in clikgate.customers.list(filters={"status": ["repeat"]}):
                print(customer["customer_id"])
        """
        cursor: Optional[str] = None
        while True:
            page = await self.list_page(
                customer_id=customer_id,
                filters=filters,
                view_id=view_id,
                sort=sort,
                limit=limit,
                cursor=cursor,
                request_options=request_options,
            )
            for item in page.get("data") or []:
                yield item
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    async def timeline(
        self,
        customer_id: str,
        *,
        before: Optional[Union[datetime, str]] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> CustomerTimeline:
        """One page of a customer's timeline, newest first.

        Example::

            timeline = await clikgate.customers.timeline(user.id, limit=50)
        """
        return cast(CustomerTimeline, await self._send(_timeline(customer_id, before, limit), request_options))

    async def set_attributes(
        self, customer_id: str, attributes: Mapping[str, Any], *, request_options: Optional[RequestOptions] = None
    ) -> Customer:
        """Set up to 50 custom attributes on a customer; ``None`` removes one.

        Example::

            await clikgate.customers.set_attributes(user.id, {"plan": "gold"})
        """
        return cast(Customer, await self._send(_attributes(customer_id, attributes), request_options))

    async def set_tags(
        self,
        customer_id: str,
        *,
        add: Optional[Sequence[str]] = None,
        remove: Optional[Sequence[str]] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Customer:
        """Add and remove a customer's tags in one call.

        Example::

            customer = await clikgate.customers.set_tags(user.id, add=["vip"])
        """
        return cast(Customer, await self._send(_tags(customer_id, add, remove), request_options))

    async def list_tags(self, *, request_options: Optional[RequestOptions] = None) -> TagList:
        """The tags your customers have, most used first (up to 200).

        Example::

            tags = await clikgate.customers.list_tags()
        """
        return cast(TagList, await self._send(ApiRequest("GET", "/v1/customers/tags"), request_options))

    async def export(
        self,
        *,
        customer_id: Optional[str] = None,
        filters: Optional[Mapping[str, Any]] = None,
        view_id: Optional[str] = None,
        columns: Optional[Sequence[Union[ExportColumn, str]]] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> str:
        """The Customer Trail as a CSV file (the file's text).

        Example::

            csv = await clikgate.customers.export(filters={"status": ["repeat"]})
        """
        req = _export(customer_id, filters, view_id, columns).with_options(request_options)
        return _csv(await self._core.requester.send(req))

    async def delete(self, customer_id: str, *, request_options: Optional[RequestOptions] = None) -> CustomerDeletion:
        """Delete a customer from the Customer Trail.

        Example::

            deletion = await clikgate.customers.delete(user.id)
        """
        return cast(CustomerDeletion, await self._send(_delete_customer(customer_id), request_options))

    async def get_deletion(self, deletion_id: str, *, request_options: Optional[RequestOptions] = None) -> CustomerDeletion:
        """Fetch a deletion's confirmation record.

        Example::

            deletion = await clikgate.customers.get_deletion("ctd_01J…")
        """
        return cast(CustomerDeletion, await self._send(_get_deletion(deletion_id), request_options))


class AsyncSegments:
    """Segments (async). See :class:`Segments`."""

    def __init__(self, core: AsyncCore) -> None:
        self._core = core

    async def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return (await self._core.requester.request(req.with_options(options)))[1]

    async def list(self, *, request_options: Optional[RequestOptions] = None) -> SegmentList:
        """Every segment, with the plan's limit.

        Example::

            segments = await clikgate.segments.list()
        """
        return cast(SegmentList, await self._send(ApiRequest("GET", "/v1/segments"), request_options))

    async def get(self, segment_id: str, *, request_options: Optional[RequestOptions] = None) -> Segment:
        """Fetch a segment.

        Example::

            segment = await clikgate.segments.get("seg_01J…")
        """
        return cast(Segment, await self._send(ApiRequest("GET", _segment_path(segment_id)), request_options))

    async def create(
        self,
        *,
        name: str,
        rules: Optional[Mapping[str, Any]] = None,
        description: Optional[str] = None,
        kind: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Segment:
        """Create a segment from rules, or a manual group (``kind="manual"``, no rules).

        Example::

            segment = await clikgate.segments.create(name="Repeat", rules={"match": "all", "conditions": []})
        """
        return cast(Segment, await self._send(_create_segment(name, rules, description, kind), request_options))

    async def update(
        self,
        segment_id: str,
        *,
        name: str = _UNSET,
        description: Optional[str] = _UNSET,
        rules: Mapping[str, Any] = _UNSET,
        request_options: Optional[RequestOptions] = None,
    ) -> Segment:
        """Change a segment; ``description=None`` clears it.

        Example::

            await clikgate.segments.update("seg_01J…", name="Buying again soon")
        """
        return cast(Segment, await self._send(_update_segment(segment_id, name, description, rules), request_options))

    async def delete(self, segment_id: str, *, request_options: Optional[RequestOptions] = None) -> None:
        """Delete a segment.

        Example::

            await clikgate.segments.delete("seg_01J…")
        """
        await self._send(ApiRequest("DELETE", _segment_path(segment_id)), request_options)

    async def members_page(
        self,
        segment_id: str,
        *,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> SegmentMemberPage:
        """One page of a segment's members.

        Example::

            page = await clikgate.segments.members_page("seg_01J…", limit=100)
        """
        return cast(SegmentMemberPage, await self._send(_members(segment_id, limit, starting_after), request_options))

    def members(
        self, segment_id: str, *, limit: Optional[int] = None, request_options: Optional[RequestOptions] = None
    ) -> AsyncIterator[SegmentMember]:
        """Iterate over every member of a segment, fetching pages lazily.

        Example::

            async for member in clikgate.segments.members("seg_01J…"):
                print(member["customer_id"])
        """
        _segment_path(segment_id)
        return self._iterate_members(segment_id, limit, request_options)

    async def _iterate_members(
        self, segment_id: str, limit: Optional[int], request_options: Optional[RequestOptions]
    ) -> AsyncIterator[SegmentMember]:
        cursor: Optional[str] = None
        while True:
            page = await self.members_page(segment_id, limit=limit, starting_after=cursor, request_options=request_options)
            for item in page.get("data") or []:
                yield item
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    async def add_members(
        self, segment_id: str, customer_ids: Sequence[str], *, request_options: Optional[RequestOptions] = None
    ) -> GroupMembersChange:
        """Add people to a manual group by your own customer IDs (1 to 1000 per call).

        Example::

            change = await clikgate.segments.add_members("seg_01J…", [user.id])
        """
        return cast(GroupMembersChange, await self._send(_group_members(segment_id, customer_ids, False), request_options))

    async def remove_members(
        self, segment_id: str, customer_ids: Sequence[str], *, request_options: Optional[RequestOptions] = None
    ) -> GroupMembersChange:
        """Remove people from a manual group by your own customer IDs (1 to 1000 per call).

        Example::

            await clikgate.segments.remove_members("seg_01J…", [user.id])
        """
        return cast(GroupMembersChange, await self._send(_group_members(segment_id, customer_ids, True), request_options))

    async def summary(self, segment_id: str, *, request_options: Optional[RequestOptions] = None) -> SegmentSummary:
        """A segment's page: size history, movement, sample members and where it is used.

        Example::

            summary = await clikgate.segments.summary("seg_01J…")
        """
        return cast(SegmentSummary, await self._send(ApiRequest("GET", f"{_segment_path(segment_id)}/summary"), request_options))


class QuestionAnswers:
    """Answers to the question blocks of your in-app messages: choices, ratings, short text (masked) and skips, by
    message or by your own customer ID, and the results per question. Groups of 1 to 9 people are never numbers."""

    def __init__(self, core: Core) -> None:
        self._core = core

    def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return self._core.requester.request(req.with_options(options))[1]

    def list_page(
        self,
        message_id: str,
        *,
        question_id: Optional[str] = None,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> QuestionAnswerPage:
        """One page of a message's answers, newest first; the next page: ``starting_after=page["next_cursor"]``.

        Example::

            page = clikgate.question_answers.list_page("iam_01J…", question_id="q_size", limit=200)
        """
        return cast(QuestionAnswerPage, self._send(_answers(message_id, question_id, limit, starting_after), request_options))

    def list(
        self,
        message_id: str,
        *,
        question_id: Optional[str] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Iterator[QuestionAnswer]:
        """Iterate over every answer to a message, newest first, fetching pages lazily.

        Example::

            for answer in clikgate.question_answers.list("iam_01J…"):
                print(answer["question_id"], answer["option_ids"], answer["rating"], answer["customer_id"])
        """
        require_id(message_id, "message_id")
        return self._iterate(message_id, question_id, limit, request_options)

    def _iterate(
        self, message_id: str, question_id: Optional[str], limit: Optional[int], request_options: Optional[RequestOptions]
    ) -> Iterator[QuestionAnswer]:
        cursor: Optional[str] = None
        while True:
            page = self.list_page(message_id, question_id=question_id, limit=limit, starting_after=cursor, request_options=request_options)
            yield from page.get("data") or []
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    def lookup_page(
        self,
        customer_id: str,
        *,
        message_id: Optional[str] = None,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> QuestionAnswerPage:
        """One page of a customer's answers by your own customer ID (sent in the body, never in a URL), newest first.
        The next page: ``starting_after=page["next_cursor"]``.

        Example::

            page = clikgate.question_answers.lookup_page(user.id, message_id="iam_01J…")
        """
        req = _answers_lookup(customer_id, message_id, limit, starting_after)
        return cast(QuestionAnswerPage, self._send(req, request_options))

    def lookup(
        self,
        customer_id: str,
        *,
        message_id: Optional[str] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Iterator[QuestionAnswer]:
        """Iterate over every answer of one customer, newest first, fetching pages lazily (each page is a POST with the
        previous page's cursor in the body).

        Example::

            for answer in clikgate.question_answers.lookup(user.id):
                print(answer["message_id"], answer["option_ids"])
        """
        require_id(customer_id, "customer_id")
        return self._iterate_lookup(customer_id, message_id, limit, request_options)

    def _iterate_lookup(
        self, customer_id: str, message_id: Optional[str], limit: Optional[int], request_options: Optional[RequestOptions]
    ) -> Iterator[QuestionAnswer]:
        cursor: Optional[str] = None
        while True:
            page = self.lookup_page(customer_id, message_id=message_id, limit=limit, starting_after=cursor, request_options=request_options)
            yield from page.get("data") or []
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    def summary(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> QuestionSummary:
        """The results of a message's questions: responses, count and share per option, average rating, and the
        anonymous totals. Groups of 1 to 9 are ``None`` ("Fewer than 10").

        Example::

            summary = clikgate.question_answers.summary("iam_01J…")
            for q in summary["questions"]:
                print(q["question_id"], q["responses_text"], [o["count_text"] for o in q["options"]])
        """
        return cast(QuestionSummary, self._send(_answers_summary(message_id), request_options))

    def export(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> str:
        """A message's answers as a CSV file (the file's text). The ``text`` column is filled only for Owners and
        Admins. Recorded in your organisation's audit log.

        Example::

            Path("answers.csv").write_text(clikgate.question_answers.export("iam_01J…"), encoding="utf-8")
        """
        return _csv(self._core.requester.send(_answers_export(message_id).with_options(request_options)))


class AsyncQuestionAnswers:
    """Answers to the question blocks of your in-app messages (async)."""

    def __init__(self, core: AsyncCore) -> None:
        self._core = core

    async def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return (await self._core.requester.request(req.with_options(options)))[1]

    async def list_page(
        self,
        message_id: str,
        *,
        question_id: Optional[str] = None,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> QuestionAnswerPage:
        """One page of a message's answers, newest first.

        Example::

            page = await clikgate.question_answers.list_page("iam_01J…", limit=200)
        """
        return cast(QuestionAnswerPage, await self._send(_answers(message_id, question_id, limit, starting_after), request_options))

    def list(
        self,
        message_id: str,
        *,
        question_id: Optional[str] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> AsyncIterator[QuestionAnswer]:
        """Iterate over every answer to a message, fetching pages lazily.

        Example::

            async for answer in clikgate.question_answers.list("iam_01J…"):
                print(answer["option_ids"])
        """
        require_id(message_id, "message_id")
        return self._iterate(message_id, question_id, limit, request_options)

    async def _iterate(
        self, message_id: str, question_id: Optional[str], limit: Optional[int], request_options: Optional[RequestOptions]
    ) -> AsyncIterator[QuestionAnswer]:
        cursor: Optional[str] = None
        while True:
            page = await self.list_page(
                message_id, question_id=question_id, limit=limit, starting_after=cursor, request_options=request_options
            )
            for item in page.get("data") or []:
                yield item
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    async def lookup_page(
        self,
        customer_id: str,
        *,
        message_id: Optional[str] = None,
        limit: Optional[int] = None,
        starting_after: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> QuestionAnswerPage:
        """One page of a customer's answers by your own customer ID, newest first.

        Example::

            page = await clikgate.question_answers.lookup_page(user.id)
        """
        req = _answers_lookup(customer_id, message_id, limit, starting_after)
        return cast(QuestionAnswerPage, await self._send(req, request_options))

    def lookup(
        self,
        customer_id: str,
        *,
        message_id: Optional[str] = None,
        limit: Optional[int] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> AsyncIterator[QuestionAnswer]:
        """Iterate over every answer of one customer, fetching pages lazily.

        Example::

            async for answer in clikgate.question_answers.lookup(user.id):
                print(answer["message_id"])
        """
        require_id(customer_id, "customer_id")
        return self._iterate_lookup(customer_id, message_id, limit, request_options)

    async def _iterate_lookup(
        self, customer_id: str, message_id: Optional[str], limit: Optional[int], request_options: Optional[RequestOptions]
    ) -> AsyncIterator[QuestionAnswer]:
        cursor: Optional[str] = None
        while True:
            page = await self.lookup_page(
                customer_id, message_id=message_id, limit=limit, starting_after=cursor, request_options=request_options
            )
            for item in page.get("data") or []:
                yield item
            if not page.get("has_more") or not page.get("next_cursor"):
                return
            cursor = page["next_cursor"]

    async def summary(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> QuestionSummary:
        """The results of a message's questions.

        Example::

            summary = await clikgate.question_answers.summary("iam_01J…")
        """
        return cast(QuestionSummary, await self._send(_answers_summary(message_id), request_options))

    async def export(self, message_id: str, *, request_options: Optional[RequestOptions] = None) -> str:
        """A message's answers as a CSV file (the file's text).

        Example::

            csv = await clikgate.question_answers.export("iam_01J…")
        """
        return _csv(await self._core.requester.send(_answers_export(message_id).with_options(request_options)))
