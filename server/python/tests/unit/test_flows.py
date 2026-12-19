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
    ConflictError,
    EventType,
    FlowAction,
    FlowConversion,
    FlowEntry,
    FlowStepFailure,
    InvalidRequestError,
    PermissionError,
    WebsiteMessageChecks,
    WebsiteMessageVersionList,
    webhooks,
)

from .conftest import KEY, Recorder

CUSTOMER_ID = "CUS-88-secret"
CODE = "XMAS-SECRET-1"
FLOW = {
    "object": "flow",
    "id": "flw_1",
    "name": "Welcome",
    "status": "live",
    "people_in_flow": None,
    "hidden": {"people_in_flow": "fewer_than_10"},
}
MESSAGE = {"object": "website_message", "id": "iam_1", "name": "Bar", "format": "top_bar", "status": "draft"}
PEOPLE = {"object": "flow_people_request", "accepted": 2, "unknown": 1, "livemode": False}


def answers(rec: Recorder, items: List[Dict[str, Any]]) -> None:
    it = iter(items)

    def handler(_r: httpx.Request) -> httpx.Response:
        a = next(it)
        if "text" in a:
            return httpx.Response(a["status"], text=a["text"], headers={"content-type": "text/csv"})
        if a.get("json") is None:
            return httpx.Response(a["status"])
        return httpx.Response(a["status"], json=a["json"])

    rec.handler = handler


def sync_client(rec: Recorder) -> Clikgate:
    return Clikgate(KEY, http_client=httpx.Client(transport=httpx.MockTransport(rec)), shutdown_hooks=False, max_retries=0)


def page(data: List[Dict[str, Any]], cursor: Any) -> Dict[str, Any]:
    return {"object": "list", "data": data, "has_more": cursor is not None, "next_cursor": cursor}


def test_flows_list_pages_and_sends_dates(recorder: Recorder) -> None:
    answers(recorder, [{"status": 200, "json": page([{"id": "flw_1"}], "c2")}, {"status": 200, "json": page([{"id": "flw_2"}], None)}])
    c = sync_client(recorder)
    ids = [f["id"] for f in c.flows.list(status="live", q="welcome", from_=date(2026, 11, 17), to="2026-12-16", limit=1)]
    assert ids == ["flw_1", "flw_2"]
    assert [dict(r.url.params) for r in recorder.requests] == [
        {"status": "live", "q": "welcome", "from": "2026-11-17", "to": "2026-12-16", "limit": "1"},
        {"status": "live", "q": "welcome", "from": "2026-11-17", "to": "2026-12-16", "limit": "1", "starting_after": "c2"},
    ]
    assert all(r.url.path == "/v1/flows" for r in recorder.requests)


def test_flow_methods_send_the_documented_requests(recorder: Recorder) -> None:
    answers(
        recorder,
        [
            {"status": 201, "json": FLOW},
            {"status": 200, "json": FLOW},
            {"status": 200, "json": {"object": "flow_check", "ok": True, "problems": []}},
            {"status": 200, "json": FLOW},
            {"status": 200, "json": FLOW},
            {"status": 200, "json": FLOW},
            {"status": 200, "json": FLOW},
            {"status": 200, "json": {"object": "flow_results", "flow_id": "flw_1", "totals": {"entered": None}}},
            {"status": 200, "json": {"object": "flow_breakdown", "rows": []}},
            {"status": 200, "json": FLOW},
            {"status": 200, "json": FLOW},
        ],
    )
    c = sync_client(recorder)
    assert c.flows.create(name="Welcome", template_key="welcome")["id"] == "flw_1"
    c.flows.update("flw_1", description=None)
    assert c.flows.check("flw_1")["ok"] is True
    c.flows.publish("flw_1", move_policy="stay", note="Shorter")
    c.flows.approve("flw_1")
    c.flows.reject("flw_1", "Wrong discount")
    c.flows.archive("flw_1")
    results = c.flows.results("flw_1", version_id="flv_1", from_=datetime(2026, 11, 1, 9, tzinfo=timezone.utc))
    assert results["totals"]["entered"] is None
    c.flows.breakdown("flw_1", "country", to=date(2026, 12, 16))
    c.flows.pick_ab_test_winner("flw_1", "stp/1", "b")
    c.flows.restore_version("flw_1", "flv_1")
    got = [
        (r.method, r.url.raw_path.decode().split("?")[0], dict(r.url.params), json.loads(r.content) if r.content else None)
        for r in recorder.requests
    ]
    assert got == [
        ("POST", "/v1/flows", {}, {"name": "Welcome", "template_key": "welcome"}),
        ("PATCH", "/v1/flows/flw_1", {}, {"description": None}),
        ("POST", "/v1/flows/flw_1/check", {}, {}),
        ("POST", "/v1/flows/flw_1/publish", {}, {"move_policy": "stay", "note": "Shorter"}),
        ("POST", "/v1/flows/flw_1/approve", {}, None),
        ("POST", "/v1/flows/flw_1/reject", {}, {"reason": "Wrong discount"}),
        ("DELETE", "/v1/flows/flw_1", {}, None),
        ("GET", "/v1/flows/flw_1/results", {"version_id": "flv_1", "from": "2026-11-01"}, None),
        ("GET", "/v1/flows/flw_1/breakdown", {"category": "country", "to": "2026-12-16"}, None),
        ("POST", "/v1/flows/flw_1/ab-tests/stp%2F1/winner", {}, {"path_key": "b"}),
        ("POST", "/v1/flows/flw_1/versions/flv_1/restore", {}, None),
    ]
    assert all(r.headers.get("idempotency-key") for r in recorder.requests if r.method in ("POST", "PATCH"))


def test_flow_reports_for_one_version(recorder: Recorder) -> None:
    answers(recorder, [{"status": 200, "json": {"rows": [], "tests": []}}] * 4)
    c = sync_client(recorder)
    c.flows.ab_tests("flw_1", version_id="flv_1")
    c.flows.breakdown("flw_1", "country", version_id="flv_1", from_="2026-11-01")
    c.flows.ab_test_breakdown("flw_1", "stp_1", "platform", version_id="flv_1")
    c.flows.export("flw_1", report="steps", version_id="flv_1")
    assert [(r.url.path.removeprefix("/v1/flows/flw_1/"), dict(r.url.params)) for r in recorder.requests] == [
        ("ab-tests", {"version_id": "flv_1"}),
        ("breakdown", {"category": "country", "version_id": "flv_1", "from": "2026-11-01"}),
        ("ab-tests/stp_1/breakdown", {"category": "platform", "version_id": "flv_1"}),
        ("export", {"report": "steps", "version_id": "flv_1"}),
    ]


def test_people_in_flows_keep_customer_ids_in_the_body_and_out_of_logs(recorder: Recorder, caplog: pytest.LogCaptureFixture) -> None:
    answers(
        recorder,
        [
            {"status": 200, "json": PEOPLE},
            {"status": 200, "json": PEOPLE},
            {"status": 200, "json": PEOPLE},
            {"status": 200, "json": PEOPLE},
            {
                "status": 409,
                "json": {"error": {"type": "conflict_error", "code": "flow_not_manual", "message": "The flow starts by itself."}},
            },
        ],
    )
    c = sync_client(recorder)
    caplog.set_level(logging.DEBUG, logger="clikgate")
    assert c.flows.add_people("flw_1", [CUSTOMER_ID, "CUS-2"])["unknown"] == 1
    c.flows.add_segment("flw_1", "seg_1")
    c.flows.remove_people("flw_1", [CUSTOMER_ID])
    c.flows.remove_everyone("flw_1")
    with pytest.raises(ConflictError) as e:
        c.flows.add_people("flw_1", [CUSTOMER_ID])
    assert e.value.code == "flow_not_manual"
    assert CUSTOMER_ID not in str(e.value)
    for r in recorder.requests:
        assert CUSTOMER_ID not in str(r.url)
        assert not r.url.query
    assert [r.url.path for r in recorder.requests] == [
        "/v1/flows/flw_1/people",
        "/v1/flows/flw_1/people",
        "/v1/flows/flw_1/people/remove",
        "/v1/flows/flw_1/people/remove",
        "/v1/flows/flw_1/people",
    ]
    assert recorder.bodies()[:4] == [
        {"customer_ids": [CUSTOMER_ID, "CUS-2"]},
        {"segment_id": "seg_1"},
        {"customer_ids": [CUSTOMER_ID]},
        {"everyone": True},
    ]
    assert CUSTOMER_ID not in caplog.text


def test_local_checks_name_the_argument(recorder: Recorder) -> None:
    c = sync_client(recorder)
    checks: List[Tuple[Callable[[], Any], str]] = [
        (lambda: c.flows.get(""), "flow_id"),
        (lambda: c.flows.update("", name="x"), "flow_id"),
        (lambda: c.flows.get_version("flw_1", ""), "version_id"),
        (lambda: c.flows.add_people("flw_1", []), "customer_ids"),
        (lambda: c.flows.add_people("flw_1", CUSTOMER_ID), "customer_ids"),
        (lambda: c.flows.add_people("flw_1", [1]), "customer_ids"),  # type: ignore[list-item]
        (lambda: c.flows.add_people("", [CUSTOMER_ID]), "flow_id"),
        (lambda: c.flows.add_segment("flw_1", ""), "segment_id"),
        (lambda: c.flows.remove_people("flw_1", []), "customer_ids"),
        (lambda: c.flows.reject("flw_1", ""), "reason"),
        (lambda: c.flows.ab_test_breakdown("flw_1", "", "platform"), "step_id"),
        (lambda: c.flows.ab_test_breakdown("flw_1", "stp_1", ""), "category"),
        (lambda: c.flows.pick_ab_test_winner("flw_1", "stp_1", ""), "path_key"),
        (lambda: c.flows.breakdown("flw_1", ""), "category"),
        (lambda: c.flows.export(""), "flow_id"),
        (lambda: c.website_messages.get(""), "message_id"),
        (lambda: c.website_messages.reject("iam_1", ""), "reason"),
        (lambda: c.website_messages.pick_winner("iam_1", ""), "variant"),
        (lambda: c.website_messages.ab_breakdown("iam_1", ""), "category"),
        (lambda: c.discount_code_lists.get(""), "list_id"),
        (lambda: c.discount_code_lists.add_codes("dcl_1", []), "codes"),
        (lambda: c.customer_imports.import_rows([]), "rows"),
        (lambda: c.customer_imports.import_rows([{"customer_id": "x", "customer_since": datetime(2024, 1, 1)}]), "customer_since"),
        (lambda: c.customer_imports.get(""), "import_id"),
    ]
    for call, param in checks:
        with pytest.raises(InvalidRequestError) as e:
            call()
        assert (e.value.code, e.value.param, e.value.http_status) == ("invalid_argument", param, None)
        assert CUSTOMER_ID not in str(e.value)
    assert recorder.requests == []


def test_export_returns_the_csv_text_and_never_logs_it(recorder: Recorder, caplog: pytest.LogCaptureFixture) -> None:
    csv = "day,entered\r\n2026-12-15,Fewer than 10\r\n"
    answers(recorder, [{"status": 200, "text": csv}])
    caplog.set_level(logging.DEBUG, logger="clikgate")
    c = sync_client(recorder)
    assert c.flows.export("flw_1", report="steps", from_=date(2026, 12, 1)) == csv
    assert dict(recorder.requests[0].url.params) == {"report": "steps", "from": "2026-12-01"}
    assert "2026-12-15,Fewer" not in caplog.text


def test_website_messages(recorder: Recorder) -> None:
    answers(
        recorder,
        [
            {"status": 200, "json": page([MESSAGE], "c2")},
            {"status": 200, "json": page([{**MESSAGE, "id": "iam_2"}], None)},
            {"status": 201, "json": MESSAGE},
            {"status": 200, "json": MESSAGE},
            {"status": 200, "json": MESSAGE},
            {"status": 201, "json": {**MESSAGE, "id": "iam_3"}},
            {"status": 200, "json": MESSAGE},
            {"status": 200, "json": {"object": "website_message_results", "totals": {"views": None}}},
            {"status": 200, "json": {"object": "website_message_checks", "ready": True}},
            {"status": 403, "json": {"error": {"type": "permission_error", "code": "website_messages_unavailable", "message": "Off."}}},
        ],
    )
    c = sync_client(recorder)
    assert [m["id"] for m in c.website_messages.list(status="live", limit=1)] == ["iam_1", "iam_2"]
    c.website_messages.create(name="Bar", format="top_bar", content={"blocks": []}, domains=("shop.example.ng",))
    c.website_messages.update("iam_1", show_on_checkout=True, place_key=None)
    c.website_messages.end("iam_1")
    assert c.website_messages.duplicate("iam_1")["id"] == "iam_3"
    c.website_messages.pick_winner("iam_1", "b")
    assert c.website_messages.results("iam_1", from_=date(2026, 11, 17))["totals"]["views"] is None
    assert c.website_messages.checks("iam_1")["ready"] is True
    with pytest.raises(PermissionError) as e:
        c.website_messages.get("iam_1")
    assert e.value.code == "website_messages_unavailable"
    got = [(r.method, r.url.path, dict(r.url.params), json.loads(r.content) if r.content else None) for r in recorder.requests]
    assert got[1][2] == {"status": "live", "limit": "1", "starting_after": "c2"}
    assert got[2:8] == [
        (
            "POST",
            "/v1/website-messages",
            {},
            {"name": "Bar", "format": "top_bar", "content": {"blocks": []}, "domains": ["shop.example.ng"]},
        ),
        ("PATCH", "/v1/website-messages/iam_1", {}, {"place_key": None, "show_on_checkout": True}),
        ("POST", "/v1/website-messages/iam_1/end", {}, None),
        ("POST", "/v1/website-messages/iam_1/duplicate", {}, None),
        ("POST", "/v1/website-messages/iam_1/winner", {}, {"variant": "b"}),
        ("GET", "/v1/website-messages/iam_1/results", {"from": "2026-11-17"}, None),
    ]


def test_discount_codes_and_customer_imports_keep_values_out_of_urls_and_logs(recorder: Recorder, caplog: pytest.LogCaptureFixture) -> None:
    lst = {"object": "discount_code_list", "id": "dcl_1", "name": "Dec", "available": 2}
    answers(
        recorder,
        [
            {"status": 201, "json": lst},
            {"status": 200, "json": lst},
            {"status": 200, "json": {"object": "discount_code_upload", "added": 1, "duplicates": 1, "list": lst}},
            {"status": 204},
            {"status": 200, "json": {"object": "customer_import", "id": "cim_1", "status": "queued", "total_rows": 1}},
            {"status": 200, "json": {"object": "list", "data": []}},
        ],
    )
    caplog.set_level(logging.DEBUG, logger="clikgate")
    c = sync_client(recorder)
    c.discount_code_lists.create(name="Dec", low_codes_alert=50)
    c.discount_code_lists.update("dcl_1", low_codes_alert=None)
    assert c.discount_code_lists.add_codes("dcl_1", [CODE, CODE])["duplicates"] == 1
    c.discount_code_lists.delete("dcl_1")
    imp = c.customer_imports.import_rows(
        [
            {
                "customer_id": CUSTOMER_ID,
                "customer_since": datetime(2024, 3, 1, tzinfo=timezone.utc),
                "attributes": {"plan": "gold"},
                "payments": [{"amount_minor": 250000, "currency": "NGN", "paid_at": datetime(2026, 11, 2, 10, tzinfo=timezone.utc)}],
            }
        ]
    )
    assert imp["status"] == "queued"
    assert c.customer_imports.list()["data"] == []
    bodies = recorder.bodies()
    assert bodies[:3] == [{"name": "Dec", "low_codes_alert": 50}, {"low_codes_alert": None}, {"codes": [CODE, CODE]}]
    assert bodies[3] == {
        "rows": [
            {
                "customer_id": CUSTOMER_ID,
                "customer_since": "2024-03-01T00:00:00Z",
                "attributes": {"plan": "gold"},
                "payments": [{"amount_minor": 250000, "currency": "NGN", "paid_at": "2026-11-02T10:00:00Z"}],
            }
        ]
    }
    for r in recorder.requests:
        assert CUSTOMER_ID not in str(r.url)
        assert CODE not in str(r.url)
    assert CUSTOMER_ID not in caplog.text
    assert CODE not in caplog.text


VERSIONS = {
    "object": "list",
    "data": [
        {
            "object": "website_message_version",
            "id": "iav_1",
            "message_id": "iam_1",
            "version": 3,
            "snapshot": {"format": "top_bar", "content": {"headline": "Spring sale"}},
            "published_by": "usr_1",
            "approved_by": None,
            "created_at": "2026-12-05T10:00:00Z",
            "livemode": False,
            "future_field": 1,
        }
    ],
}
CHECKS = {
    "object": "website_message_checks",
    "ready": False,
    "approval_required": True,
    "problems": [
        {"path": "content.en.headline", "code": "placeholder_unfilled", "severity": "error", "message": "Fill in {{amount}}."},
        {"path": "translations.fr", "code": "translation_missing", "severity": "warning", "message": "French has no headline."},
    ],
    "language_summary": "English, French",
    "livemode": False,
}


def test_website_messages_q_versions_and_checks(recorder: Recorder) -> None:
    answers(
        recorder,
        [
            {"status": 200, "json": page([MESSAGE], "c2")},
            {"status": 200, "json": page([{**MESSAGE, "id": "iam_2"}], None)},
            {"status": 200, "json": page([], None)},
            {"status": 200, "json": VERSIONS},
            {"status": 200, "json": CHECKS},
        ],
    )
    c = sync_client(recorder)
    assert [m["id"] for m in c.website_messages.list(q="50%_off", limit=1)] == ["iam_1", "iam_2"]
    c.website_messages.list_page(status="draft", q="Spring")
    versions: WebsiteMessageVersionList = c.website_messages.versions("iam_1")
    checks: WebsiteMessageChecks = c.website_messages.checks("iam_1")
    assert versions["data"][0]["object"] == "website_message_version"
    assert versions["data"][0]["snapshot"] == {"format": "top_bar", "content": {"headline": "Spring sale"}}
    assert versions["data"][0]["approved_by"] is None
    assert versions["data"][0]["future_field"] == 1  # type: ignore[typeddict-item]
    assert checks["object"] == "website_message_checks"
    assert [(p["path"], p["code"], p["severity"]) for p in checks["problems"]] == [
        ("content.en.headline", "placeholder_unfilled", "error"),
        ("translations.fr", "translation_missing", "warning"),
    ]
    assert "admin_can_override" not in checks
    got = [(r.method, r.url.path, dict(r.url.params)) for r in recorder.requests]
    assert got == [
        ("GET", "/v1/website-messages", {"q": "50%_off", "limit": "1"}),
        ("GET", "/v1/website-messages", {"q": "50%_off", "limit": "1", "starting_after": "c2"}),
        ("GET", "/v1/website-messages", {"status": "draft", "q": "Spring"}),
        ("GET", "/v1/website-messages/iam_1/versions", {}),
        ("GET", "/v1/website-messages/iam_1/checks", {}),
    ]


def test_async_website_messages_q_versions_and_checks(recorder: Recorder) -> None:
    answers(
        recorder,
        [
            {"status": 200, "json": page([MESSAGE], None)},
            {"status": 200, "json": page([], None)},
            {"status": 200, "json": VERSIONS},
            {"status": 200, "json": CHECKS},
        ],
    )

    async def main() -> List[Any]:
        c = AsyncClikgate(KEY, http_client=httpx.AsyncClient(transport=httpx.MockTransport(recorder)), shutdown_hooks=False, max_retries=0)
        ids = [m["id"] async for m in c.website_messages.list(q="sale")]
        await c.website_messages.list_page(q="sale", starting_after="c2")
        versions = await c.website_messages.versions("iam_1")
        checks = await c.website_messages.checks("iam_1")
        await c.close(1)
        return [ids, versions["data"][0]["version"], checks["problems"][1]["severity"]]

    assert asyncio.run(main()) == [["iam_1"], 3, "warning"]
    assert [dict(r.url.params) for r in recorder.requests[:2]] == [{"q": "sale"}, {"q": "sale", "starting_after": "c2"}]


def test_async_flows_and_friends(recorder: Recorder) -> None:
    answers(
        recorder,
        [
            {"status": 200, "json": page([{"id": "flw_1"}], "c2")},
            {"status": 200, "json": page([{"id": "flw_2"}], None)},
            {"status": 200, "json": PEOPLE},
            {"status": 200, "text": "a,b\r\n1,2\r\n"},
            {"status": 200, "json": page([MESSAGE], None)},
            {"status": 204},
            {"status": 200, "json": {"object": "customer_import", "id": "cim_1"}},
        ],
    )

    async def main() -> List[Any]:
        c = AsyncClikgate(KEY, http_client=httpx.AsyncClient(transport=httpx.MockTransport(recorder)), shutdown_hooks=False, max_retries=0)
        ids = [f["id"] async for f in c.flows.list(from_=date(2026, 11, 1))]
        people = await c.flows.add_people("flw_1", [CUSTOMER_ID])
        csv = await c.flows.export("flw_1")
        messages = [m["id"] async for m in c.website_messages.list()]
        await c.discount_code_lists.delete("dcl_1")
        deleted = None
        imp = await c.customer_imports.get("cim_1")
        with pytest.raises(InvalidRequestError):
            await c.flows.remove_people("flw_1", [])
        with pytest.raises(InvalidRequestError):
            await c.discount_code_lists.add_codes("dcl_1", [])
        await c.close(1)
        return [ids, people["accepted"], csv, messages, deleted, imp["id"]]

    assert asyncio.run(main()) == [["flw_1", "flw_2"], 2, "a,b\r\n1,2\r\n", ["iam_1"], None, "cim_1"]
    assert dict(recorder.requests[1].url.params) == {"from": "2026-11-01", "starting_after": "c2"}
    assert recorder.bodies()[0] == {"customer_ids": [CUSTOMER_ID]}
    assert len(recorder.requests) == 7


def test_webhooks_flow_events() -> None:
    secret = "whsec_unit_flows"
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

    for type_ in (EventType.FLOW_ENTERED, EventType.FLOW_EXITED):
        event = verify(type_, {"object": "flow_entry", "flow_id": "flw_1", "entry_id": "fle_1", "customer_id": None})
        entry: FlowEntry | None = event.as_flow_entry()
        assert entry is not None
        assert entry["entry_id"] == "fle_1"
        assert event.as_flow_conversion() is None
        assert event.as_flow_step_failure() is None
    converted = verify(EventType.FLOW_CONVERTED, {"object": "flow_conversion", "conversion_id": "gev_1", "amount_minor": 750000})
    conversion: FlowConversion | None = converted.as_flow_conversion()
    assert conversion is not None
    assert conversion["amount_minor"] == 750000
    assert converted.as_flow_entry() is None
    failed = verify(EventType.FLOW_STEP_FAILED, {"object": "flow_step_result", "step_id": "stp_1", "attempts": 3})
    failure: FlowStepFailure | None = failed.as_flow_step_failure()
    assert failure is not None
    assert failure["attempts"] == 3
    assert verify("flow.something_new", {"object": "flow_entry"}).as_flow_entry() is None
    assert verify("flow.entered", "nope").as_flow_entry() is None
    assert EventType.FLOW_STEP_FAILED.value == "flow.step_failed"
    assert EventType.FLOW_ACTION.value == "flow.action"
    unsent = verify(
        EventType.SEND_REQUEST_FAILED, {"object": "send_request", "id": "srq_1", "channel": "sms", "code": "no_contact"}
    ).as_send_request_failure()
    assert unsent is not None
    assert unsent["code"] == "no_contact"
    assert unsent["customer_id"] is None
    assert verify(EventType.SEND_REQUEST_CREATED, {"object": "send_request"}).as_send_request_failure() is None
    assert len(EventType) == 112


def test_webhooks_flow_action(caplog: pytest.LogCaptureFixture) -> None:
    secret = "whsec_unit_flow_action"
    t = 1_793_016_000

    def verify(type_: str, obj: Any) -> Any:
        body = json.dumps(
            {
                "id": "evt_2",
                "object": "event",
                "type": type_,
                "api_version": "2026-10-01",
                "created_at": "2026-12-16T09:00:00Z",
                "organization_id": "org_1",
                "livemode": True,
                "data": {"object": obj},
            }
        )
        sig = hmac.new(secret.encode(), f"{t}.{body}".encode(), hashlib.sha256).hexdigest()
        return webhooks.verify(body, f"t={t},v1={sig}", secret, now=t)

    caplog.set_level(logging.DEBUG, logger="clikgate")
    obj = {
        "object": "flow_action",
        "event_name": "loan_due",
        "flow_id": "flw_1",
        "step_id": "stp_tell_1",
        "entry_id": "fle_1",
        "details": {"amount": "5000", "code": CODE},
        "in_quiet_hours": False,
        "test": False,
        "customer_id": CUSTOMER_ID,
        "livemode": True,
        "future_field": "kept",
    }
    event = verify(EventType.FLOW_ACTION, obj)
    action: FlowAction | None = event.as_flow_action()
    assert action is not None
    assert action == obj
    assert action["details"] == {"amount": "5000", "code": CODE}
    assert event.as_flow_entry() is None
    assert event.as_flow_step_failure() is None
    assert event.typed()["type"] == "flow.action"
    failed = verify(EventType.FLOW_STEP_FAILED, {"object": "flow_step_result", "step_id": "stp_1", "attempts": 3})
    assert failed.as_flow_action() is None
    assert verify("flow.action", "nope").as_flow_action() is None
    bare = verify(EventType.FLOW_ACTION, {"object": "flow_action", "flow_id": "flw_1", "details": {}, "test": True}).as_flow_action()
    assert bare is not None
    assert bare["event_name"] is None
    assert bare["customer_id"] is None
    assert bare["test"] is True
    assert CUSTOMER_ID not in caplog.text
    assert CODE not in caplog.text
