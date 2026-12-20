from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
from datetime import date, datetime, timezone
from typing import Any, Callable, Dict, List, Tuple

import httpx
import pytest

from clikgate import (
    AsyncClikgate,
    Clikgate,
    CustomerStatusChange,
    EventType,
    ExportColumn,
    InvalidRequestError,
    NotFoundError,
    SegmentMembership,
    webhooks,
)

from .conftest import KEY, Recorder

CUSTOMER_ID = "CUS-77-secret"
CUSTOMER = {
    "object": "customer",
    "id": "ctm_1",
    "customer_id": CUSTOMER_ID,
    "status": {"key": "repeat", "name": "Repeat", "changed_at": None},
}


def answers(rec: Recorder, items: List[Dict[str, Any]]) -> None:
    it = iter(items)

    def handler(_r: httpx.Request) -> httpx.Response:
        a = next(it)
        if a.get("json") is None:
            return httpx.Response(a["status"])
        return httpx.Response(a["status"], json=a["json"])

    rec.handler = handler


def sync_client(rec: Recorder) -> Clikgate:
    return Clikgate(KEY, http_client=httpx.Client(transport=httpx.MockTransport(rec)), shutdown_hooks=False, max_retries=0)


def test_customer_id_goes_in_the_body_never_the_url(recorder: Recorder) -> None:
    answers(
        recorder,
        [
            {"status": 200, "json": CUSTOMER},
            {
                "status": 200,
                "json": {"object": "customer_timeline", "customer": "ctm_1", "data": [], "has_more": False, "next_cursor": None},
            },
            {"status": 200, "json": CUSTOMER},
            {"status": 201, "json": {"object": "customer_deletion", "id": "ctd_1", "status": "done", "removed": {}}},
        ],
    )
    c = sync_client(recorder)
    assert c.customers.get(CUSTOMER_ID)["status"]["key"] == "repeat"
    c.customers.timeline(CUSTOMER_ID, before=datetime(2026, 10, 26, 11, 0, tzinfo=timezone.utc), limit=20)
    c.customers.set_attributes(CUSTOMER_ID, {"plan": "gold", "trial_source": None})
    assert c.customers.delete(CUSTOMER_ID)["id"] == "ctd_1"
    for r in recorder.requests:
        assert r.method == "POST"
        assert CUSTOMER_ID not in str(r.url)
        assert not r.url.query
        assert json.loads(r.content)["customer_id"] == CUSTOMER_ID
        assert r.headers.get("idempotency-key")
    assert [r.url.path for r in recorder.requests] == [
        "/v1/customers/lookup",
        "/v1/customers/timeline",
        "/v1/customers/attributes",
        "/v1/customer-deletions",
    ]
    bodies = recorder.bodies()
    assert bodies[1] == {"customer_id": CUSTOMER_ID, "before": "2026-10-26T11:00:00Z", "limit": 20}
    assert bodies[2] == {"customer_id": CUSTOMER_ID, "attributes": {"plan": "gold", "trial_source": None}}


def test_local_checks_name_the_argument_not_the_value(recorder: Recorder) -> None:
    c = sync_client(recorder)
    with pytest.raises(InvalidRequestError) as e:
        c.customers.get("")
    assert (e.value.code, e.value.param) == ("invalid_argument", "customer_id")
    with pytest.raises(InvalidRequestError) as e:
        c.customers.set_attributes(CUSTOMER_ID, None)  # type: ignore[arg-type]
    assert e.value.param == "attributes"
    assert CUSTOMER_ID not in str(e.value)
    with pytest.raises(InvalidRequestError) as e:
        c.customers.set_attributes(CUSTOMER_ID, ["a"])  # type: ignore[arg-type]
    assert e.value.param == "attributes"
    with pytest.raises(InvalidRequestError) as e:
        c.customers.get_deletion("")
    assert e.value.param == "deletion_id"
    with pytest.raises(InvalidRequestError) as e:
        c.segments.get("")
    assert e.value.param == "segment_id"
    with pytest.raises(InvalidRequestError) as e:
        c.segments.create(name="", rules={})
    assert e.value.param == "name"
    with pytest.raises(InvalidRequestError) as e:
        c.segments.create(name="A", rules=None)
    assert e.value.param == "rules"
    with pytest.raises(InvalidRequestError) as e:
        c.segments.members("")
    assert e.value.param == "segment_id"
    assert recorder.requests == []


def test_not_found_never_carries_the_id(recorder: Recorder, caplog: pytest.LogCaptureFixture) -> None:
    body = {
        "error": {
            "type": "not_found",
            "code": "customer_not_found",
            "message": "No customer with this customer ID.",
            "param": "customer_id",
        }
    }
    recorder.handler = lambda _r: httpx.Response(404, json=body)
    c = sync_client(recorder)
    with caplog.at_level(logging.DEBUG, logger="clikgate"), pytest.raises(NotFoundError) as e:
        c.customers.get(CUSTOMER_ID)
    assert e.value.code == "customer_not_found"
    assert CUSTOMER_ID not in str(e.value)
    assert CUSTOMER_ID not in caplog.text


def test_list_pages_with_the_body_cursor_and_formats_dates(recorder: Recorder) -> None:
    answers(
        recorder,
        [
            {
                "status": 200,
                "json": {
                    "object": "list",
                    "data": [{"id": "ctm_1"}],
                    "has_more": True,
                    "next_cursor": "c2",
                    "columns": [],
                    "private_mode": False,
                },
            },
            {
                "status": 200,
                "json": {
                    "object": "list",
                    "data": [{"id": "ctm_2"}],
                    "has_more": False,
                    "next_cursor": None,
                    "columns": [],
                    "private_mode": False,
                },
            },
        ],
    )
    c = sync_client(recorder)
    ids = [x["id"] for x in c.customers.list(filters={"status": ["repeat"], "first_seen_from": date(2026, 9, 1)}, sort="-paid_minor")]
    assert ids == ["ctm_1", "ctm_2"]
    assert recorder.bodies()[1] == {
        "filters": {"status": ["repeat"], "first_seen_from": "2026-09-01"},
        "sort": "-paid_minor",
        "cursor": "c2",
    }
    assert recorder.requests[0].headers["idempotency-key"] != recorder.requests[1].headers["idempotency-key"]


def test_segments(recorder: Recorder) -> None:
    seg = {"object": "segment", "id": "seg_1", "name": "A", "rules": {"match": "all", "conditions": []}}
    answers(
        recorder,
        [
            {"status": 201, "json": seg},
            {"status": 200, "json": {**seg, "description": None}},
            {"status": 200, "json": seg},
            {"status": 204},
            {
                "status": 200,
                "json": {"object": "list", "data": [{"customer": "ctm_1"}], "has_more": True, "next_cursor": "ctm_1", "total": 2},
            },
            {
                "status": 200,
                "json": {"object": "list", "data": [{"customer": "ctm_2"}], "has_more": False, "next_cursor": None, "total": 2},
            },
            {"status": 200, "json": {"object": "segment_page", "segment": seg, "sample": []}},
            {"status": 200, "json": {"object": "list", "data": [seg], "limit": 20, "used": 1}},
        ],
    )
    c = sync_client(recorder)
    c.segments.create(name="A", rules=seg["rules"])  # type: ignore[arg-type]
    c.segments.update("seg_1", description=None)
    c.segments.update("seg_1", name="B")
    c.segments.delete("seg_1")
    assert [m["customer"] for m in c.segments.members("seg_1", limit=1)] == ["ctm_1", "ctm_2"]
    assert c.segments.summary("seg_1")["segment"]["id"] == "seg_1"
    assert c.segments.list()["used"] == 1
    bodies = [json.loads(r.content) if r.content else None for r in recorder.requests]
    assert bodies[0] == {"name": "A", "rules": {"match": "all", "conditions": []}}
    assert bodies[1] == {"description": None}
    assert bodies[2] == {"name": "B"}
    assert recorder.requests[3].method == "DELETE"
    assert recorder.requests[3].content == b""
    assert recorder.requests[5].url.params["starting_after"] == "ctm_1"
    assert recorder.requests[5].url.params["limit"] == "1"


def test_async_customers_and_segments(recorder: Recorder) -> None:
    answers(
        recorder,
        [
            {"status": 200, "json": CUSTOMER},
            {
                "status": 200,
                "json": {
                    "object": "list",
                    "data": [{"id": "ctm_1"}],
                    "has_more": True,
                    "next_cursor": "c2",
                    "columns": [],
                    "private_mode": False,
                },
            },
            {
                "status": 200,
                "json": {
                    "object": "list",
                    "data": [{"id": "ctm_2"}],
                    "has_more": False,
                    "next_cursor": None,
                    "columns": [],
                    "private_mode": False,
                },
            },
            {"status": 200, "json": {"object": "segment", "id": "seg_1", "description": None}},
            {
                "status": 200,
                "json": {"object": "list", "data": [{"customer": "ctm_1"}], "has_more": False, "next_cursor": None, "total": 1},
            },
            {"status": 204},
        ],
    )

    async def main() -> List[Any]:
        c = AsyncClikgate(KEY, http_client=httpx.AsyncClient(transport=httpx.MockTransport(recorder)), shutdown_hooks=False, max_retries=0)
        got = await c.customers.get(CUSTOMER_ID)
        ids = [x["id"] async for x in c.customers.list(filters={"status": ["repeat"]})]
        await c.segments.update("seg_1", description=None)
        members = [m["customer"] async for m in c.segments.members("seg_1")]
        await c.segments.delete("seg_1")
        deleted = None
        with pytest.raises(InvalidRequestError):
            await c.customers.timeline("")
        await c.close(1)
        return [got["id"], ids, members, deleted]

    assert asyncio.run(main()) == ["ctm_1", ["ctm_1", "ctm_2"], ["ctm_1"], None]
    assert recorder.bodies()[0] == {"customer_id": CUSTOMER_ID}
    assert recorder.bodies()[2] == {"filters": {"status": ["repeat"]}, "cursor": "c2"}
    assert recorder.bodies()[3] == {"description": None}


def test_webhooks_customer_status_and_segment_membership() -> None:
    secret = "whsec_unit_customers"
    t = 1_793_016_000

    def verify(type_: str, obj: Any) -> Any:
        body = json.dumps(
            {
                "id": "evt_1",
                "object": "event",
                "type": type_,
                "api_version": "2026-10-01",
                "created_at": "2026-10-26T12:00:00Z",
                "organization_id": "org_1",
                "livemode": False,
                "data": {"object": obj},
            }
        )
        sig = hmac.new(secret.encode(), f"{t}.{body}".encode(), hashlib.sha256).hexdigest()
        return webhooks.verify(body, f"t={t},v1={sig}", secret, now=t)

    change = verify(
        EventType.CUSTOMER_STATUS_CHANGED,
        {"object": "customer_status_change", "customer_id": None, "status": "inactive", "previous_status": "repeat"},
    )
    status: CustomerStatusChange | None = change.as_customer_status_change()
    assert status is not None
    assert status["status"] == "inactive"
    assert status["customer_id"] is None
    assert change.as_segment_membership() is None
    for type_ in (EventType.SEGMENT_ENTERED, EventType.SEGMENT_LEFT):
        event = verify(type_, {"object": "segment_membership", "customer_id": "CUS-1", "segment_id": "seg_1"})
        membership: SegmentMembership | None = event.as_segment_membership()
        assert membership is not None
        assert membership["segment_id"] == "seg_1"
        assert event.as_customer_status_change() is None
    assert verify("segment.recounted", {"object": "segment", "id": "seg_1"}).as_segment_membership() is None
    assert verify("customer.status_changed", "nope").as_customer_status_change() is None
    assert EventType.INAPP_MESSAGE_PUBLISHED.value == "inapp_message.published"


CSV = 'customer_id,status\r\nCUS-1,repeat\r\n"Ọjà, ₦",new\r\n'


def test_tags_groups_and_answers_keep_customer_ids_in_bodies_and_return_csv_text(recorder: Recorder) -> None:
    replies = iter(
        [
            httpx.Response(200, json={**CUSTOMER, "tags": ["vip"]}),
            httpx.Response(200, content=CSV.encode("utf-8"), headers={"content-type": "text/csv; charset=utf-8"}),
            httpx.Response(201, json={"object": "segment", "id": "seg_1", "kind": "manual", "rules": {}}),
            httpx.Response(200, json={"object": "group_members_change", "changed": 1, "unchanged": 0, "not_found": 0, "size": 3}),
            httpx.Response(200, json={"object": "list", "data": [], "has_more": False, "next_cursor": None}),
            httpx.Response(200, content=CSV.encode("utf-8"), headers={"content-type": "text/csv"}),
        ]
    )
    recorder.handler = lambda _r: next(replies)
    c = sync_client(recorder)
    assert c.customers.set_tags(CUSTOMER_ID, add=["vip"])["tags"] == ["vip"]
    assert c.customers.export(columns=["customer_id", "status"]) == CSV
    assert c.segments.create(name="Beta testers", kind="manual")["kind"] == "manual"
    change = c.segments.add_members("seg_1", [CUSTOMER_ID])
    assert (change["changed"], change["size"]) == (1, 3)
    c.question_answers.lookup_page(CUSTOMER_ID)
    assert c.question_answers.export("iam_1") == CSV
    for r in recorder.requests:
        assert CUSTOMER_ID not in str(r.url)
    assert json.loads(recorder.requests[0].content) == {"customer_id": CUSTOMER_ID, "add": ["vip"]}
    assert json.loads(recorder.requests[2].content) == {"name": "Beta testers", "kind": "manual"}
    assert json.loads(recorder.requests[3].content) == {"customer_ids": [CUSTOMER_ID]}
    assert recorder.requests[5].url.query == b"message_id=iam_1"


def test_tags_groups_and_answers_local_checks(recorder: Recorder) -> None:
    c = sync_client(recorder)
    checks: List[Tuple[Callable[[], object], str]] = [
        (lambda: c.customers.set_tags("", add=["vip"]), "customer_id"),
        (lambda: c.segments.create(name="Rules without rules"), "rules"),
        (lambda: c.segments.add_members("seg_1", []), "customer_ids"),
        (lambda: c.segments.remove_members("seg_1", None), "customer_ids"),  # type: ignore[arg-type]
        (lambda: c.segments.add_members("seg_1", "CUS-1"), "customer_ids"),
        (lambda: c.segments.add_members("", ["CUS-1"]), "segment_id"),
        (lambda: c.question_answers.list_page(""), "message_id"),
        (lambda: c.question_answers.list(""), "message_id"),
        (lambda: c.question_answers.summary(""), "message_id"),
        (lambda: c.question_answers.export(""), "message_id"),
        (lambda: c.question_answers.lookup_page(""), "customer_id"),
        (lambda: c.question_answers.lookup(""), "customer_id"),
    ]
    for fn, param in checks:
        with pytest.raises(InvalidRequestError) as info:
            fn()
        assert info.value.code == "invalid_argument"
        assert info.value.param == param
    assert recorder.requests == []


def test_async_question_answers_page_lazily(recorder: Recorder) -> None:
    pages = iter(
        [
            httpx.Response(200, json={"object": "list", "data": [{"id": "qan_1"}], "has_more": True, "next_cursor": "cur_1"}),
            httpx.Response(200, json={"object": "list", "data": [{"id": "qan_2"}], "has_more": False, "next_cursor": None}),
            httpx.Response(200, content=CSV.encode("utf-8"), headers={"content-type": "text/csv"}),
        ]
    )
    recorder.handler = lambda _r: next(pages)

    async def main() -> None:
        c = AsyncClikgate(KEY, http_client=httpx.AsyncClient(transport=httpx.MockTransport(recorder)), shutdown_hooks=False, max_retries=0)
        try:
            ids = [a["id"] async for a in c.question_answers.list("iam_1", limit=1)]
            assert ids == ["qan_1", "qan_2"]
            assert await c.question_answers.export("iam_1") == CSV
        finally:
            await c.close(1)

    asyncio.run(main())
    assert recorder.requests[1].url.params["starting_after"] == "cur_1"


def test_tags_in_use_tag_filter_export_columns_and_paged_answer_lookups(recorder: Recorder) -> None:
    replies = iter(
        [
            httpx.Response(200, json={"object": "list", "data": [{"tag": "vip", "customers": None, "customers_text": "Fewer than 10"}]}),
            httpx.Response(200, content=b"customer_id\r\n", headers={"content-type": "text/csv"}),
            httpx.Response(
                200,
                json={"object": "list", "data": [{"object": "question_answer", "id": "qan_1"}], "has_more": True, "next_cursor": "cur_1"},
            ),
            httpx.Response(
                200, json={"object": "list", "data": [{"object": "question_answer", "id": "qan_2"}], "has_more": False, "next_cursor": None}
            ),
        ]
    )
    recorder.handler = lambda _r: next(replies)
    c = sync_client(recorder)
    assert c.customers.list_tags()["data"][0]["customers"] is None
    c.customers.export(filters={"tag": ["vip"]}, columns=[ExportColumn.CUSTOMER_ID, "last_activity_at"])
    assert [a["id"] for a in c.question_answers.lookup(CUSTOMER_ID, limit=1)] == ["qan_1", "qan_2"]
    assert recorder.requests[0].method == "GET"
    assert recorder.requests[0].url.path == "/v1/customers/tags"
    assert json.loads(recorder.requests[1].content) == {"filters": {"tag": ["vip"]}, "columns": ["customer_id", "last_activity_at"]}
    assert json.loads(recorder.requests[3].content) == {"customer_id": CUSTOMER_ID, "limit": 1, "starting_after": "cur_1"}
    assert recorder.requests[2].headers["idempotency-key"] != recorder.requests[3].headers["idempotency-key"]
    for r in recorder.requests:
        assert CUSTOMER_ID not in str(r.url)
