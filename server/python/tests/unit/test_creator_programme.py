from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
from typing import Any, Callable, Dict, List, Tuple

import httpx
import pytest

from clikgate import (
    AsyncClikgate,
    Clikgate,
    ConflictError,
    CreatorEarning,
    DeliveryFailReason,
    EventType,
    InvalidRequestError,
    PermissionError,
    RejectReason,
    webhooks,
)

from .conftest import KEY, Recorder

PROGRAM = "ppg_1"
EARNING = "pen_1"
PARTNER = "prt_1"
USER_ID = "app-user-secret-77"
NOTE = "Secret KYC note"
EARNING_WIRE: Dict[str, Any] = {
    "object": "partner_earning",
    "id": EARNING,
    "program_id": PROGRAM,
    "status": "approved",
    "reward_type": "in_app",
    "livemode": True,
}


def answers(rec: Recorder, items: List[Dict[str, Any]]) -> None:
    it = iter(items)

    def handler(_r: httpx.Request) -> httpx.Response:
        a: Dict[str, Any] = next(it, {"status": 200, "json": EARNING_WIRE})
        return httpx.Response(a["status"], json=a.get("json"))

    rec.handler = handler


def sync_client(rec: Recorder, **extra: Any) -> Clikgate:
    return Clikgate(KEY, http_client=httpx.Client(transport=httpx.MockTransport(rec)), shutdown_hooks=False, max_retries=0, **extra)


def sent(rec: Recorder) -> List[Any]:
    return [(r.method, r.url.raw_path.decode().split("?")[0], json.loads(r.content) if r.content else None) for r in rec.requests]


BASE = f"/v1/partner-programs/{PROGRAM}"
EP = f"{BASE}/earnings/{EARNING}"


def test_decisions_and_delivery_send_the_documented_paths_and_bodies(recorder: Recorder) -> None:
    answers(recorder, [])
    c = sync_client(recorder)
    cp = c.creator_programme
    approved: CreatorEarning = cp.approve(PROGRAM, EARNING)
    assert approved["status"] == "approved"
    cp.reject(PROGRAM, EARNING, reason_code=RejectReason.NOT_ELIGIBLE, note=NOTE)
    cp.hold(PROGRAM, EARNING, days=30, reason_code="other")
    cp.reverse(PROGRAM, EARNING, reason_code=RejectReason.REFUNDED)
    cp.mark_delivered(PROGRAM, EARNING)
    cp.mark_delivered(PROGRAM, EARNING, reference="GRANT-1")
    cp.mark_delivery_failed(PROGRAM, EARNING, reason=DeliveryFailReason.USER_NOT_FOUND)
    cp.retry_delivery(PROGRAM, EARNING)
    cp.mark_given(PROGRAM, EARNING)
    cp.create_test_reward(PROGRAM)
    assert sent(recorder) == [
        ("POST", f"{EP}/approve", None),
        ("POST", f"{EP}/reject", {"reason_code": "not_eligible", "note": NOTE}),
        ("POST", f"{EP}/hold", {"days": 30, "reason_code": "other"}),
        ("POST", f"{EP}/reverse", {"reason_code": "refunded"}),
        ("POST", f"{EP}/delivered", {}),
        ("POST", f"{EP}/delivered", {"reference": "GRANT-1"}),
        ("POST", f"{EP}/delivery-failed", {"reason": "user_not_found"}),
        ("POST", f"{EP}/retry-delivery", None),
        ("POST", f"{EP}/mark-given", {}),
        ("POST", f"{BASE}/test-reward", None),
    ]
    assert all(r.headers.get("idempotency-key") for r in recorder.requests)


def test_links_adjustments_and_reads(recorder: Recorder) -> None:
    link = {"object": "partner_user_link", "partner_id": PARTNER, "linked": True, "external_user_id": USER_ID}
    answers(
        recorder,
        [
            {"status": 200, "json": link},
            {"status": 200, "json": {**link, "linked": False, "external_user_id": None}},
            {"status": 201, "json": {"object": "partner_statement_adjustment", "id": "psa_1"}},
            {"status": 200, "json": {"object": "list", "data": [EARNING_WIRE], "has_more": True, "next_cursor": EARNING}},
            {"status": 200, "json": {"object": "list", "data": [{**EARNING_WIRE, "id": "pen_2"}], "has_more": False, "next_cursor": None}},
            {"status": 201, "json": {"object": "partner", "id": PARTNER, "external_user_id": USER_ID}},
        ],
    )
    cp = sync_client(recorder).creator_programme
    assert cp.link_user(PROGRAM, PARTNER, external_user_id=USER_ID)["linked"] is True
    assert cp.unlink_user(PROGRAM, PARTNER)["linked"] is False
    assert cp.add_statement_adjustment(PROGRAM, PARTNER, month="2026-12", text="Counted twice", amount_minor=-500)["id"] == "psa_1"
    assert [e["id"] for e in cp.list_earnings(PROGRAM, status="awaiting_decision", reward_type="in_app")] == [EARNING, "pen_2"]
    creator = cp.add_creator(PROGRAM, display_name="Tola", email="tola@example.com", handles=("@tola",), external_user_id=USER_ID)
    assert creator["external_user_id"] == USER_ID
    reqs = sent(recorder)
    assert reqs[0] == ("PUT", f"{BASE}/partners/{PARTNER}/external-user", {"external_user_id": USER_ID})
    assert reqs[1] == ("DELETE", f"{BASE}/partners/{PARTNER}/external-user", None)
    assert reqs[2] == ("POST", f"{BASE}/statements/2026-12/partners/{PARTNER}/adjustments", {"text": "Counted twice", "amount_minor": -500})
    assert dict(recorder.requests[4].url.params) == {"status": "awaiting_decision", "reward_type": "in_app", "starting_after": EARNING}
    assert reqs[5][2] == {"display_name": "Tola", "email": "tola@example.com", "handles": ["@tola"], "external_user_id": USER_ID}
    assert "idempotency-key" not in recorder.requests[1].headers


def test_settings_milestones_linked_user_and_adjustment_list(recorder: Recorder) -> None:
    settings = {"object": "partner_decision_settings", "program_id": PROGRAM, "decision_mode": "business", "decision_timeout_days": 14}
    answers(
        recorder,
        [
            {"status": 200, "json": settings},
            {"status": 200, "json": settings},
            {"status": 200, "json": {"object": "list", "data": []}},
            {"status": 200, "json": {"object": "list", "data": []}},
            {"status": 200, "json": {"object": "partner_user_link", "partner_id": PARTNER, "linked": False, "external_user_id": None}},
            {"status": 200, "json": {"object": "list", "data": [{"object": "partner_statement_adjustment", "id": "psa_1"}]}},
        ],
    )
    cp = sync_client(recorder).creator_programme
    assert cp.get_decision_settings(PROGRAM)["decision_mode"] == "business"
    cp.update_decision_settings(PROGRAM, decision_mode="business", decision_timeout_days=14)
    cp.get_milestones(PROGRAM)
    cp.update_milestones(PROGRAM, [{"trigger": "paid_order", "count": 10, "amount_minor": 1000000}])
    assert cp.get_linked_user(PROGRAM, PARTNER)["linked"] is False
    assert cp.list_statement_adjustments(PROGRAM, PARTNER, "2026-12")["data"][0]["id"] == "psa_1"
    reqs = sent(recorder)
    assert [(r[0], r[1]) for r in reqs] == [
        ("GET", f"{BASE}/decision-settings"),
        ("PUT", f"{BASE}/decision-settings"),
        ("GET", f"{BASE}/milestones"),
        ("PUT", f"{BASE}/milestones"),
        ("GET", f"{BASE}/partners/{PARTNER}/external-user"),
        ("GET", f"{BASE}/statements/2026-12/partners/{PARTNER}/adjustments"),
    ]
    assert reqs[1][2] == {"decision_mode": "business", "decision_timeout_days": 14}
    assert reqs[3][2] == {"milestones": [{"trigger": "paid_order", "count": 10, "amount_minor": 1000000}]}
    with pytest.raises(InvalidRequestError) as e:
        cp.update_milestones(PROGRAM, None)  # type: ignore[arg-type]
    assert e.value.param == "milestones"
    with pytest.raises(InvalidRequestError) as e:
        cp.list_statement_adjustments(PROGRAM, PARTNER, "")
    assert e.value.param == "month"
    assert len(recorder.requests) == 6


def test_local_checks_send_nothing(recorder: Recorder) -> None:
    cp = sync_client(recorder).creator_programme
    checks: List[Tuple[Callable[[], object], str]] = [
        (lambda: cp.approve("", EARNING), "program_id"),
        (lambda: cp.approve(PROGRAM, ""), "earning_id"),
        (lambda: cp.reject(PROGRAM, EARNING, reason_code=""), "reason_code"),
        (lambda: cp.hold(PROGRAM, EARNING, days=None, reason_code="other"), "days"),  # type: ignore[arg-type]
        (lambda: cp.hold(PROGRAM, EARNING, days=30, reason_code=None), "reason_code"),  # type: ignore[arg-type]
        (lambda: cp.mark_delivery_failed(PROGRAM, EARNING, reason=""), "reason"),
        (lambda: cp.link_user(PROGRAM, PARTNER, external_user_id=""), "external_user_id"),
        (lambda: cp.unlink_user(PROGRAM, ""), "partner_id"),
        (lambda: cp.add_statement_adjustment(PROGRAM, PARTNER, month="", text="x"), "month"),
        (lambda: cp.add_statement_adjustment(PROGRAM, PARTNER, month="2026-12", text=""), "text"),
        (lambda: cp.list_earnings(""), "program_id"),
    ]
    for call, param in checks:
        with pytest.raises(InvalidRequestError) as e:
            call()
        assert e.value.param == param
        assert e.value.http_status is None
    assert recorder.requests == []


def test_errors_map_and_nothing_private_is_logged(recorder: Recorder, caplog: pytest.LogCaptureFixture) -> None:
    def err(status: int, type_: str, code: str) -> Dict[str, Any]:
        return {"status": status, "json": {"error": {"type": type_, "code": code, "message": "No."}}}

    answers(
        recorder,
        [
            err(403, "permission", "creator_rewards_automation_unavailable"),
            err(409, "conflict", "settled_use_adjustment"),
            err(500, "server", "boom"),
        ],
    )
    cp = sync_client(recorder).creator_programme
    caplog.set_level(logging.DEBUG, logger="clikgate")
    with pytest.raises(PermissionError) as p:
        cp.link_user(PROGRAM, PARTNER, external_user_id=USER_ID)
    assert p.value.code == "creator_rewards_automation_unavailable"
    with pytest.raises(ConflictError) as c:
        cp.reverse(PROGRAM, EARNING, reason_code="refunded", note=NOTE)
    assert c.value.code == "settled_use_adjustment"
    with pytest.raises(Exception):
        cp.reject(PROGRAM, EARNING, reason_code="other", note=NOTE)
    assert USER_ID not in caplog.text
    assert NOTE not in caplog.text


def test_async_client(recorder: Recorder) -> None:
    answers(
        recorder,
        [
            {"status": 200, "json": EARNING_WIRE},
            {
                "status": 200,
                "json": {"object": "list", "data": [{"object": "partner", "id": PARTNER}], "has_more": False, "next_cursor": None},
            },
        ],
    )

    async def main() -> List[Any]:
        c = AsyncClikgate(KEY, http_client=httpx.AsyncClient(transport=httpx.MockTransport(recorder)), shutdown_hooks=False, max_retries=0)
        delivered = await c.creator_programme.mark_delivered(PROGRAM, EARNING, reference="G-1")
        ids = [x["id"] async for x in c.creator_programme.list_creators(PROGRAM, status="active")]
        with pytest.raises(InvalidRequestError):
            await c.creator_programme.reject(PROGRAM, EARNING, reason_code="")
        await c.close(1)
        return [delivered["id"], ids]

    assert asyncio.run(main()) == [EARNING, [PARTNER]]
    assert sent(recorder)[0] == ("POST", f"{EP}/delivered", {"reference": "G-1"})


def test_typed_reward_events() -> None:
    secret, now = "whsec_unit", 1_800_000_000

    def verify(type_: str, obj: Any) -> Any:
        body = json.dumps(
            {
                "id": "evt_1",
                "object": "event",
                "type": type_,
                "api_version": "2026-10-01",
                "created_at": "x",
                "organization_id": "org_1",
                "livemode": True,
                "data": {"object": obj},
            }
        )
        sig = hmac.new(secret.encode(), f"{now}.{body}".encode(), hashlib.sha256).hexdigest()
        return webhooks.verify(body, f"t={now},v1={sig}", secret, now=now)

    reward = verify(
        EventType.PARTNER_REWARD_DELIVERY_REQUESTED.value,
        {"object": "partner_reward", "earning_id": EARNING, "idempotency_key": EARNING, "reward_key": "premium_1m"},
    )
    r = reward.as_creator_reward()
    assert r is not None
    assert r["reward_key"] == "premium_1m"
    assert reward.as_creator_commission() is None
    assert reward.as_creator() is None
    decision = verify(
        "partner_earning.decision_needed",
        {"object": "partner_commission", "earning_id": EARNING, "decision_due_at": "2027-02-09T00:00:00Z"},
    )
    d = decision.as_creator_commission()
    assert d is not None
    assert d["decision_due_at"] == "2027-02-09T00:00:00Z"
    assert d["earning_id"] == EARNING
    linked_event = verify(
        "partner.user_linked",
        {"object": "partner_user_link", "partner_id": PARTNER, "program_id": "ppg_1", "external_user_id": USER_ID, "livemode": True},
    )
    link = linked_event.as_creator_user_link()
    assert link is not None
    assert link["external_user_id"] == USER_ID
    assert linked_event.as_creator() is None
    assert verify("partner.approved", {"object": "partner", "id": PARTNER}).as_creator_user_link() is None
    milestone = verify(
        "partner_milestone.reached",
        {
            "object": "partner_milestone_award",
            "id": "pma_1",
            "milestone_id": "pml_1",
            "trigger": "goal",
            "goal_key": None,
            "count": 10,
            "earning_id": "pen_m1",
            "reached_at": "2027-01-02T09:00:00Z",
        },
    ).as_creator_milestone()
    assert milestone is not None
    assert milestone["count"] == 10
    assert milestone["id"] == "pma_1"
    assert milestone["milestone_id"] == "pml_1"
    assert milestone["reached_at"] == "2027-01-02T09:00:00Z"
    assert EventType.PARTNER_EARNING_HOLD_EXTENDED.value == "partner_earning.hold_extended"
    assert RejectReason.NOT_ELIGIBLE.value == "not_eligible"
    assert str(DeliveryFailReason.USER_NOT_FOUND) == "user_not_found"
