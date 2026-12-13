"""The Customer Trail and segments (SPEC section 34), sync and async.

Customer IDs are always sent in the request body, never in a URL, and the SDK never writes them to a log line or to an
error message of its own.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any, AsyncIterator, Dict, Iterator, Mapping, Optional, Union, cast

from ._core import AsyncCore, Core
from ._errors import local_error
from ._http import ApiRequest, RequestOptions, encode_path_segment, format_date, require_id
from ._models import (
    Customer,
    CustomerDeletion,
    CustomerFilters,
    CustomerPage,
    CustomerTimeline,
    Segment,
    SegmentList,
    SegmentMember,
    SegmentMemberPage,
    SegmentSummary,
)

__all__ = ["AsyncCustomers", "AsyncSegments", "Customers", "Segments"]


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


def _delete_customer(customer_id: str) -> ApiRequest:
    return ApiRequest("POST", "/v1/customer-deletions", body=_customer_body(customer_id))


def _get_deletion(deletion_id: str) -> ApiRequest:
    return ApiRequest("GET", f"/v1/customer-deletions/{encode_path_segment(require_id(deletion_id, 'deletion_id'))}")


def _segment_path(segment_id: str) -> str:
    return f"/v1/segments/{encode_path_segment(require_id(segment_id, 'segment_id'))}"


def _create_segment(name: Any, rules: Any, description: Optional[str]) -> ApiRequest:
    if not isinstance(name, str) or not name:
        raise local_error("invalid_argument", "name must be a non-empty string.", "name")
    if not isinstance(rules, Mapping):
        raise local_error("invalid_argument", "rules must be a dict ({match, conditions}).", "rules")
    body: Dict[str, Any] = {"name": name, "rules": dict(rules)}
    if description is not None:
        body["description"] = description
    return ApiRequest("POST", "/v1/segments", body=body)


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
        rules: Mapping[str, Any],
        description: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Segment:
        """Create a segment from rules (``{"match": "all" | "any", "conditions": [...]}``).

        Example::

            segment = clikgate.segments.create(
                name="Ready to buy again",
                rules={"match": "all", "conditions": [{"type": "status", "values": ["first_time_buyer"]}]},
            )
        """
        return cast(Segment, self._send(_create_segment(name, rules, description), request_options))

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
        rules: Mapping[str, Any],
        description: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> Segment:
        """Create a segment from rules.

        Example::

            segment = await clikgate.segments.create(name="Repeat", rules={"match": "all", "conditions": []})
        """
        return cast(Segment, await self._send(_create_segment(name, rules, description), request_options))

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

    async def summary(self, segment_id: str, *, request_options: Optional[RequestOptions] = None) -> SegmentSummary:
        """A segment's page: size history, movement, sample members and where it is used.

        Example::

            summary = await clikgate.segments.summary("seg_01J…")
        """
        return cast(SegmentSummary, await self._send(ApiRequest("GET", f"{_segment_path(segment_id)}/summary"), request_options))
