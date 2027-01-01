from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List

import httpx
import pytest

from clikgate import (
    AsyncClikgate,
    Clikgate,
    ConflictError,
    InvalidRequestError,
    PermissionError,
    ReferralCode,
    ReferralCodeCheck,
    ReferralCodeOwner,
    ReferralCodeSuggestion,
)

from .conftest import KEY, Recorder

CUSTOMER_ID = "CUS-88-secret"
DISPLAY_NAME = "Ada Secret-Name"
CODE: Dict[str, Any] = {
    "object": "referral_code",
    "id": "cod_1",
    "code": "LAGOSFAIR",
    "origin": "custom",
    "status": "active",
    "owner": {"type": "person", "referrer_id": "rfr_1", "partner_id": None, "display_name": DISPLAY_NAME},
    "stats": {"uses": 3, "confirmed_revenue": [{"currency": "NGN", "amount_minor": 250000}]},
    "future_field": {"kept": True},
}


def answers(rec: Recorder, items: List[Dict[str, Any]]) -> None:
    it = iter(items)

    def handler(_r: httpx.Request) -> httpx.Response:
        a = next(it)
        return httpx.Response(a["status"], json=a.get("json"))

    rec.handler = handler


def sync_client(rec: Recorder) -> Clikgate:
    return Clikgate(KEY, http_client=httpx.Client(transport=httpx.MockTransport(rec)), shutdown_hooks=False, max_retries=0)


def page(data: List[Dict[str, Any]], cursor: Any) -> Dict[str, Any]:
    return {"object": "list", "data": data, "has_more": cursor is not None, "next_cursor": cursor}


def sent(rec: Recorder) -> List[Any]:
    return [
        (r.method, r.url.raw_path.decode().split("?")[0], dict(r.url.params), json.loads(r.content) if r.content else None)
        for r in rec.requests
    ]


def test_create_sends_the_owner_customer_id_as_customer_user_id_and_dates_as_rfc3339(recorder: Recorder) -> None:
    answers(recorder, [{"status": 201, "json": CODE}, {"status": 201, "json": CODE}, {"status": 201, "json": CODE}])
    c = sync_client(recorder)
    owner: ReferralCodeOwner = {"type": "person", "customer_id": CUSTOMER_ID, "display_name": DISPLAY_NAME}
    code: ReferralCode = c.referral_codes.create(
        program_id="rpg_1",
        owner=owner,
        code="lagosfair",
        valid_from=datetime(2026, 12, 24, tzinfo=timezone.utc),
        valid_until="2027-02-01T00:00:00Z",
        max_uses=500,
        platforms=("ios", "android"),
        countries=["NG"],
        label="Lagos trade fair",
    )
    assert code["code"] == "LAGOSFAIR"
    assert code["stats"] is not None
    assert code["stats"]["confirmed_revenue"][0]["amount_minor"] == 250000
    assert code["future_field"] == {"kept": True}  # type: ignore[typeddict-item]
    c.referral_codes.create(program_id="rpg_1", owner={"type": "partner", "partner_id": "prt_1"}, generate=True)
    c.referral_codes.create(program_id="rpg_1", owner={"type": "campaign", "name": "Radio Lagos"}, code="RADIOLAGOS")
    assert sent(recorder) == [
        (
            "POST",
            "/v1/referral-codes",
            {},
            {
                "program_id": "rpg_1",
                "owner": {"type": "person", "customer_user_id": CUSTOMER_ID, "display_name": DISPLAY_NAME},
                "code": "lagosfair",
                "valid_from": "2026-12-24T00:00:00Z",
                "valid_until": "2027-02-01T00:00:00Z",
                "max_uses": 500,
                "platforms": ["ios", "android"],
                "countries": ["NG"],
                "label": "Lagos trade fair",
            },
        ),
        ("POST", "/v1/referral-codes", {}, {"program_id": "rpg_1", "owner": {"type": "partner", "partner_id": "prt_1"}, "generate": True}),
        (
            "POST",
            "/v1/referral-codes",
            {},
            {"program_id": "rpg_1", "owner": {"type": "campaign", "name": "Radio Lagos"}, "code": "RADIOLAGOS"},
        ),
    ]
    assert all(r.headers.get("idempotency-key") for r in recorder.requests)


def test_list_pages_with_the_cursor_and_keeps_the_filters(recorder: Recorder) -> None:
    answers(
        recorder,
        [
            {"status": 200, "json": page([CODE], "cod_1")},
            {"status": 200, "json": page([{**CODE, "id": "cod_2"}], None)},
            {"status": 200, "json": page([CODE], "cod_1")},
        ],
    )
    c = sync_client(recorder)
    ids = [x["id"] for x in c.referral_codes.list(program_id="rpg_1", status="active", owner_type="person", q="lagos", limit=1)]
    assert ids == ["cod_1", "cod_2"]
    one = c.referral_codes.list_page(
        origin="custom", referrer_id="rfr_1", partner_id="prt_1", starting_after="cod_0", ending_before="cod_9"
    )
    assert one["has_more"] is True
    assert [q for _m, _p, q, _b in sent(recorder)] == [
        {"program_id": "rpg_1", "status": "active", "owner_type": "person", "q": "lagos", "limit": "1"},
        {"program_id": "rpg_1", "status": "active", "owner_type": "person", "q": "lagos", "limit": "1", "starting_after": "cod_1"},
        {"origin": "custom", "referrer_id": "rfr_1", "partner_id": "prt_1", "starting_after": "cod_0", "ending_before": "cod_9"},
    ]
    assert all(r.url.path == "/v1/referral-codes" and not r.content for r in recorder.requests)


def test_list_is_lazy(recorder: Recorder) -> None:
    answers(recorder, [{"status": 200, "json": page([CODE, CODE], "cod_1")}])
    c = sync_client(recorder)
    assert next(iter(c.referral_codes.list()))["id"] == "cod_1"
    assert len(recorder.requests) == 1


def test_get_update_disable_enable_check_and_suggest(recorder: Recorder) -> None:
    check = {"object": "referral_code_check", "code": "LAGOSFAIR", "available": False, "reason": "taken", "suggestions": ["A1", "B2", "C3"]}
    answers(
        recorder,
        [
            {"status": 200, "json": CODE},
            {"status": 200, "json": CODE},
            {"status": 200, "json": CODE},
            {"status": 200, "json": {**CODE, "status": "disabled"}},
            {"status": 200, "json": CODE},
            {"status": 200, "json": check},
            {"status": 200, "json": {"object": "referral_code_suggestion", "code": "K7M2QX9A", "livemode": False}},
        ],
    )
    c = sync_client(recorder)
    c.referral_codes.get("cod_1")
    c.referral_codes.update("cod_1", max_uses=1000, valid_until=None, label=None, valid_from=None)
    c.referral_codes.update(
        "cod_1",
        owner={"type": "person", "customer_id": CUSTOMER_ID},
        code="LAGOS2027",
        platforms=["web"],
        countries=[],
        program_id="rpg_2",
        valid_from=datetime(2027, 1, 1, tzinfo=timezone.utc),
    )
    assert c.referral_codes.disable("cod_1")["status"] == "disabled"
    c.referral_codes.enable("cod_1")
    answer: ReferralCodeCheck = c.referral_codes.check("lagosfair")
    assert answer["available"] is False
    assert answer["suggestions"] == ["A1", "B2", "C3"]
    suggestion: ReferralCodeSuggestion = c.referral_codes.suggest()
    assert suggestion["code"] == "K7M2QX9A"
    assert sent(recorder) == [
        ("GET", "/v1/referral-codes/cod_1", {}, None),
        ("PATCH", "/v1/referral-codes/cod_1", {}, {"max_uses": 1000, "valid_until": None, "label": None, "valid_from": None}),
        (
            "PATCH",
            "/v1/referral-codes/cod_1",
            {},
            {
                "owner": {"type": "person", "customer_user_id": CUSTOMER_ID},
                "code": "LAGOS2027",
                "platforms": ["web"],
                "countries": [],
                "program_id": "rpg_2",
                "valid_from": "2027-01-01T00:00:00Z",
            },
        ),
        ("POST", "/v1/referral-codes/cod_1/disable", {}, None),
        ("POST", "/v1/referral-codes/cod_1/enable", {}, None),
        ("POST", "/v1/referral-codes/check", {}, {"code": "lagosfair"}),
        ("POST", "/v1/referral-codes/generate", {}, None),
    ]


def test_code_ids_are_one_path_segment(recorder: Recorder) -> None:
    answers(recorder, [{"status": 200, "json": CODE}])
    sync_client(recorder).referral_codes.get("cod/1")
    assert recorder.requests[0].url.raw_path.decode() == "/v1/referral-codes/cod%2F1"


def test_local_checks_send_nothing(recorder: Recorder) -> None:
    c = sync_client(recorder)
    checks: List[tuple[Callable[[], Any], str]] = [
        (lambda: c.referral_codes.get(""), "code_id"),
        (lambda: c.referral_codes.update("", label="x"), "code_id"),
        (lambda: c.referral_codes.disable(""), "code_id"),
        (lambda: c.referral_codes.enable(""), "code_id"),
        (lambda: c.referral_codes.create(program_id="", owner={"type": "person", "referrer_id": "rfr_1"}, generate=True), "program_id"),
        (lambda: c.referral_codes.create(program_id="rpg_1", owner=None, generate=True), "owner"),  # type: ignore[arg-type]
        (lambda: c.referral_codes.create(program_id="rpg_1", owner={}, generate=True), "owner"),
        (lambda: c.referral_codes.create(program_id="rpg_1", owner={"type": "person", "customer_id": ""}, generate=True), "customer_id"),
        (lambda: c.referral_codes.update("cod_1", owner={"type": "person", "customer_id": ""}), "customer_id"),
        (
            lambda: c.referral_codes.create(
                program_id="rpg_1", owner={"type": "partner", "partner_id": "p"}, valid_until=datetime(2027, 1, 1)
            ),
            "valid_until",
        ),
        (lambda: c.referral_codes.check(""), "code"),
    ]
    for call, param in checks:
        with pytest.raises(InvalidRequestError) as e:
            call()
        assert (e.value.code, e.value.param, e.value.http_status) == ("invalid_argument", param, None)
        assert CUSTOMER_ID not in str(e.value)
    assert recorder.requests == []


def test_refusals_map_to_typed_errors_and_keep_suggestions_in_raw(recorder: Recorder) -> None:
    taken = {
        "type": "conflict",
        "code": "code_taken",
        "message": "This code is already in use",
        "param": "code",
        "suggestions": ["A", "B", "C"],
    }
    answers(
        recorder,
        [
            {"status": 409, "json": {"error": taken}},
            {"status": 403, "json": {"error": {"type": "permission", "code": "custom_referral_codes_unavailable", "message": "Off."}}},
        ],
    )
    c = sync_client(recorder)
    with pytest.raises(ConflictError) as e:
        c.referral_codes.create(program_id="rpg_1", owner={"type": "campaign", "name": "Radio"}, code="LAGOSFAIR")
    assert (e.value.code, e.value.param) == ("code_taken", "code")
    assert e.value.raw is not None
    assert e.value.raw["suggestions"] == ["A", "B", "C"]
    with pytest.raises(PermissionError) as p:
        c.referral_codes.suggest()
    assert p.value.code == "custom_referral_codes_unavailable"


def test_customer_ids_and_owner_names_never_logged(recorder: Recorder, caplog: pytest.LogCaptureFixture) -> None:
    answers(
        recorder,
        [
            {"status": 409, "json": {"error": {"type": "conflict", "code": "owner_code_limit", "message": "Too many.", "param": "owner"}}},
            {"status": 200, "json": CODE},
        ],
    )
    caplog.set_level(logging.DEBUG, logger="clikgate")
    c = sync_client(recorder)
    with pytest.raises(ConflictError):
        c.referral_codes.create(
            program_id="rpg_1", owner={"type": "person", "customer_id": CUSTOMER_ID, "display_name": DISPLAY_NAME}, generate=True
        )
    c.referral_codes.update("cod_1", owner={"type": "person", "customer_id": CUSTOMER_ID})
    for r in recorder.requests:
        assert CUSTOMER_ID not in str(r.url)
    assert CUSTOMER_ID not in caplog.text
    assert DISPLAY_NAME not in caplog.text


def test_async_client(recorder: Recorder) -> None:
    answers(
        recorder,
        [
            {"status": 201, "json": CODE},
            {"status": 200, "json": page([CODE], "cod_1")},
            {"status": 200, "json": page([{**CODE, "id": "cod_2"}], None)},
            {"status": 200, "json": {**CODE, "label": None}},
            {"status": 200, "json": {**CODE, "status": "disabled"}},
            {"status": 200, "json": {"object": "referral_code_check", "available": True, "reason": None, "suggestions": []}},
            {"status": 200, "json": {"object": "referral_code_suggestion", "code": "K7M2QX9A"}},
        ],
    )

    async def main() -> List[Any]:
        c = AsyncClikgate(KEY, http_client=httpx.AsyncClient(transport=httpx.MockTransport(recorder)), shutdown_hooks=False, max_retries=0)
        made = await c.referral_codes.create(program_id="rpg_1", owner={"type": "person", "customer_id": CUSTOMER_ID}, generate=True)
        ids = [x["id"] async for x in c.referral_codes.list(origin="custom")]
        updated = await c.referral_codes.update("cod_1", label=None)
        disabled = await c.referral_codes.disable("cod_1")
        check = await c.referral_codes.check("NEWCODE")
        suggestion = await c.referral_codes.suggest()
        with pytest.raises(InvalidRequestError):
            await c.referral_codes.get("")
        await c.close(1)
        return [made["id"], ids, updated["label"], disabled["status"], check["available"], suggestion["code"]]

    assert asyncio.run(main()) == ["cod_1", ["cod_1", "cod_2"], None, "disabled", True, "K7M2QX9A"]
    assert recorder.bodies()[0] == {"program_id": "rpg_1", "owner": {"type": "person", "customer_user_id": CUSTOMER_ID}, "generate": True}
    assert recorder.bodies()[1] == {"label": None}
