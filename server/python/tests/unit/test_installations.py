from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List

import httpx
import pytest

from clikgate import (
    PUSH_RESULTS_MAX_ITEMS,
    AsyncClikgate,
    CartEventsResult,
    Clikgate,
    Clock,
    EventType,
    InvalidRequestError,
    PrivateModeFieldRejectedError,
    PushResult,
    PushResultOutcome,
    PushResults,
    UninstallCheckRequest,
    installations,
    webhooks,
)

from .conftest import KEY, Recorder

APP = "app_01JCK8Z9V7Q4M2N6P8R0S2T4AP"
INSTALLATION = "6a1f0c2e-0000-4000-8000-00000000secret"
CUSTOMER_ID = "CUS-CART-secret"
NOW = 1_793_016_000.0
OUTCOME: Dict[str, Any] = {
    "object": "push_results",
    "results": [{"index": 0, "installation_id": INSTALLATION, "outcome": "applied"}],
    "livemode": False,
}
CART = {"object": "cart_events", "accepted": 1, "duplicates": 0, "dropped": 0, "not_stored": None, "livemode": False}


class FixedClock(Clock):
    def now(self) -> float:
        return NOW


def client(rec: Recorder, answer: Any = OUTCOME, status: int = 200) -> Clikgate:
    rec.handler = lambda _r: httpx.Response(status, json=answer)
    return Clikgate(
        KEY, http_client=httpx.Client(transport=httpx.MockTransport(rec)), shutdown_hooks=False, max_retries=0, clock=FixedClock()
    )


def test_push_result_from_apns() -> None:
    assert installations.push_result_from_apns(200) == PushResult.DELIVERED == "delivered"
    assert installations.push_result_from_apns(410, '{"reason":"Unregistered","timestamp":1793015880000}') == "unregistered"
    assert installations.push_result_from_apns(410, b'{"reason":"Unregistered"}') == "unregistered"
    assert installations.push_result_from_apns(410, {"reason": "Unregistered"}) == PushResult.UNREGISTERED
    assert installations.push_result_from_apns(410, '{"reason":"ExpiredToken"}') == "other"
    assert installations.push_result_from_apns(410, "Unregistered") == "other"
    assert installations.push_result_from_apns(410, b"\xff\xfe") == "other"
    assert installations.push_result_from_apns(410, None) == "other"
    assert installations.push_result_from_apns(410, "[1]") == "other"
    assert installations.push_result_from_apns(400, '{"reason":"BadDeviceToken"}') == PushResult.OTHER
    assert installations.push_result_from_apns(500, '{"reason":"InternalServerError"}') == "other"


def test_push_result_from_fcm() -> None:
    fcm = installations.push_result_from_fcm
    assert fcm(None) == fcm("") == fcm() == "delivered"
    for code in ("UNREGISTERED", "not_found", "messaging/registration-token-not-registered", "registration-token-not-registered"):
        assert fcm(code) == "unregistered", code
    for code in ("INVALID_ARGUMENT", "QUOTA_EXCEEDED", "UNAVAILABLE", "SENDER_ID_MISMATCH"):
        assert fcm(code) == "other", code
    detail = {"@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", "errorCode": "UNREGISTERED"}
    assert fcm({"error": {"code": 404, "status": "NOT_FOUND", "details": [detail]}}) == "unregistered"
    assert fcm({"error": {"code": 404, "status": "NOT_FOUND"}}) == "unregistered"
    quota = {"error": {"status": "RESOURCE_EXHAUSTED", "details": [{"errorCode": "QUOTA_EXCEEDED"}]}}
    assert fcm(quota) == "other"
    assert fcm({"error": {"code": 500}}) == "other"
    assert fcm({"nothing": 1}) == "other"


def test_helpers_are_on_the_client_too(recorder: Recorder) -> None:
    c = client(recorder)
    assert c.installations.push_result_from_apns(200) == "delivered"
    assert c.installations.push_result_from_fcm("UNREGISTERED") == "unregistered"
    assert PUSH_RESULTS_MAX_ITEMS == 500


def test_report_uninstalled_sends_a_batch_of_one(recorder: Recorder) -> None:
    c = client(recorder)
    outcome: PushResultOutcome = c.installations.report_uninstalled(
        INSTALLATION, app_id=APP, observed_at="2026-10-26T11:58:00+01:00", provider="apns"
    )
    assert outcome == OUTCOME["results"][0]
    req = recorder.requests[0]
    assert (req.method, req.url.path) == ("POST", "/v1/installations/push-results")
    assert len(req.headers["idempotency-key"]) == 36
    assert recorder.bodies()[0] == {
        "results": [
            {
                "app_id": APP,
                "installation_id": INSTALLATION,
                "result": "unregistered",
                "observed_at": "2026-10-26T11:58:00+01:00",
                "provider": "apns",
            }
        ]
    }


def test_single_reports_default_to_the_clock_and_format_datetimes(recorder: Recorder) -> None:
    c = client(recorder)
    c.installations.report_still_installed(INSTALLATION, app_id=APP, check_request_id="ucr_1")
    when = datetime(2026, 10, 26, 13, 58, 0, 250000, tzinfo=timezone(timedelta(hours=2)))
    c.installations.report_no_push_token(INSTALLATION, app_id=APP, observed_at=when)
    bodies = recorder.bodies()
    assert bodies[0]["results"][0] == {
        "app_id": APP,
        "installation_id": INSTALLATION,
        "result": "still_installed",
        "observed_at": "2026-10-26T12:00:00Z",
        "check_request_id": "ucr_1",
    }
    assert bodies[1]["results"][0] == {
        "app_id": APP,
        "installation_id": INSTALLATION,
        "result": "no_push_token",
        "observed_at": "2026-10-26T11:58:00.250Z",
    }


def test_local_checks_send_nothing_and_never_echo_ids(recorder: Recorder) -> None:
    c = client(recorder)
    with pytest.raises(InvalidRequestError) as e1:
        c.installations.report_uninstalled("", app_id=APP)
    assert (e1.value.code, e1.value.param, e1.value.http_status) == ("invalid_argument", "installation_id", None)
    with pytest.raises(InvalidRequestError) as e2:
        c.installations.report_still_installed(INSTALLATION, app_id="")
    assert e2.value.param == "app_id"
    assert INSTALLATION not in str(e2.value)
    with pytest.raises(InvalidRequestError) as e3:
        c.installations.report_uninstalled(INSTALLATION, app_id=APP, observed_at=datetime(2026, 10, 26))
    assert e3.value.param == "observed_at"
    with pytest.raises(InvalidRequestError) as e4:
        c.installations.report_push_results([])
    assert (e4.value.code, e4.value.param) == ("invalid_argument", "items")
    item = {"app_id": APP, "installation_id": INSTALLATION, "result": "unregistered"}
    with pytest.raises(InvalidRequestError) as e5:
        c.installations.report_push_results([item] * (PUSH_RESULTS_MAX_ITEMS + 1))
    assert (e5.value.code, e5.value.param) == ("too_many_items", "items")
    with pytest.raises(InvalidRequestError) as e6:
        c.installations.report_push_results([item, {**item, "installation_id": ""}])
    assert (e6.value.param, e6.value.index) == ("installation_id", 1)
    with pytest.raises(InvalidRequestError) as e7:
        c.installations.report_push_results([item, "nope"])  # type: ignore[list-item]
    assert (e7.value.param, e7.value.index) == ("items", 1)
    with pytest.raises(InvalidRequestError) as e8:
        c.installations.get_check_request("")
    assert e8.value.param == "request_id"
    assert recorder.requests == []


def test_report_push_results_sends_items_as_given(recorder: Recorder, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG, logger="clikgate")
    c = client(recorder)
    items: List[Dict[str, Any]] = [
        {"app_id": APP, "installation_id": INSTALLATION, "result": "unregistered", "provider": "fcm", "observed_at": None},
        {"app_id": APP, "installation_id": "b2", "result": "a_value_added_later", "check_request_id": "ucr_1", "extra": "dropped"},
    ]
    results: PushResults = c.installations.report_push_results([items[0]] * PUSH_RESULTS_MAX_ITEMS)
    assert results["object"] == "push_results"
    c.installations.report_push_results(items)
    assert len(recorder.bodies()[0]["results"]) == 500
    assert recorder.bodies()[1]["results"] == [
        {
            "app_id": APP,
            "installation_id": INSTALLATION,
            "result": "unregistered",
            "observed_at": "2026-10-26T12:00:00Z",
            "provider": "fcm",
        },
        {
            "app_id": APP,
            "installation_id": "b2",
            "result": "a_value_added_later",
            "observed_at": "2026-10-26T12:00:00Z",
            "check_request_id": "ucr_1",
        },
    ]
    assert INSTALLATION not in caplog.text


def test_server_errors_never_carry_the_installation_id(recorder: Recorder) -> None:
    err = {
        "error": {
            "type": "invalid_request_error",
            "code": "unknown_field",
            "message": "Unknown field: device_token.",
            "param": "device_token",
        }
    }
    c = client(recorder, err, 422)
    with pytest.raises(InvalidRequestError) as e:
        c.installations.report_uninstalled(INSTALLATION, app_id=APP)
    assert e.value.code == "unknown_field"
    assert INSTALLATION not in str(e.value)


def test_get_check_request(recorder: Recorder) -> None:
    answer = {
        "object": "uninstall_check_request",
        "id": "ucr_1",
        "status": "partly_answered",
        "installations": [{"installation_id": INSTALLATION, "answered": True, "result": "unregistered"}],
        "future_field": 1,
    }
    c = client(recorder, answer)
    request: UninstallCheckRequest = c.installations.get_check_request("ucr/1")
    assert request == answer
    req = recorder.requests[0]
    assert (req.method, req.url.raw_path) == ("GET", b"/v1/uninstall-check-requests/ucr%2F1")
    assert "idempotency-key" not in req.headers
    assert req.content == b""


def test_report_cart_events(recorder: Recorder, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG, logger="clikgate")
    c = client(recorder, CART)
    result: CartEventsResult = c.carts.report_events(
        customer_id=CUSTOMER_ID,
        events=[
            {
                "event_id": "cart-7f3a9c21",
                "type": "add_to_cart",
                "product_id": "sku_123",
                "quantity": 2,
                "unit_amount_minor": 450000,
                "currency": "NGN",
                "occurred_at": datetime(2026, 10, 26, 11, 30, tzinfo=timezone.utc),
            },
            {"event_id": "cart-7f3a9c22", "type": "checkout_started", "product_id": None},
        ],
    )
    assert result == CART
    req = recorder.requests[0]
    assert (req.method, req.url.path) == ("POST", "/v1/carts/events")
    assert len(req.headers["idempotency-key"]) == 36
    assert recorder.bodies()[0] == {
        "customer_id": CUSTOMER_ID,
        "events": [
            {
                "event_id": "cart-7f3a9c21",
                "type": "add_to_cart",
                "product_id": "sku_123",
                "quantity": 2,
                "unit_amount_minor": 450000,
                "currency": "NGN",
                "occurred_at": "2026-10-26T11:30:00Z",
            },
            {"event_id": "cart-7f3a9c22", "type": "checkout_started", "occurred_at": "2026-10-26T12:00:00Z"},
        ],
    }
    consent = {"analytics": "granted", "attribution": "granted", "ad_user_data": "denied", "ad_personalization": "denied"}
    c.carts.report_events(click_id="clk_1", consent=consent, events=[{"event_id": "cart-viewed-001", "type": "cart_viewed"}])
    assert recorder.bodies()[1] == {
        "click_id": "clk_1",
        "consent": consent,
        "events": [{"event_id": "cart-viewed-001", "type": "cart_viewed", "occurred_at": "2026-10-26T12:00:00Z"}],
    }
    assert CUSTOMER_ID not in caplog.text


def test_cart_local_checks_and_private_mode_refusal(recorder: Recorder) -> None:
    c = client(recorder, CART)
    with pytest.raises(InvalidRequestError) as e1:
        c.carts.report_events(customer_id=CUSTOMER_ID, events=[])
    assert (e1.value.code, e1.value.param, e1.value.http_status) == ("invalid_argument", "events", None)
    assert CUSTOMER_ID not in str(e1.value)
    with pytest.raises(InvalidRequestError) as e2:
        c.carts.report_events(customer_id=CUSTOMER_ID, events=[{"event_id": "e-12345678", "type": "cart_viewed", "occurred_at": 5}])
    assert (e2.value.param, e2.value.index) == ("occurred_at", 0)
    assert recorder.requests == []
    refused = {
        "error": {
            "type": "invalid_request_error",
            "code": "private_mode_field_rejected",
            "message": "Private mode is on: customer_id isn't accepted.",
            "param": "customer_id",
        }
    }
    c2 = client(recorder, refused, 422)
    with pytest.raises(PrivateModeFieldRejectedError) as e3:
        c2.carts.report_events(customer_id=CUSTOMER_ID, events=[{"event_id": "e-12345678", "type": "cart_viewed"}])
    assert e3.value.param == "customer_id"
    assert CUSTOMER_ID not in str(e3.value)


def test_async_installations_and_carts(recorder: Recorder) -> None:
    answers = iter([OUTCOME, OUTCOME, OUTCOME, OUTCOME, {"object": "uninstall_check_request", "id": "ucr_1"}, CART])
    recorder.handler = lambda _r: httpx.Response(200, json=next(answers))

    async def main() -> List[Any]:
        c = AsyncClikgate(
            KEY,
            http_client=httpx.AsyncClient(transport=httpx.MockTransport(recorder)),
            shutdown_hooks=False,
            max_retries=0,
            clock=FixedClock(),
        )
        out = [
            (await c.installations.report_uninstalled(INSTALLATION, app_id=APP, provider="apns"))["outcome"],
            (await c.installations.report_still_installed(INSTALLATION, app_id=APP))["outcome"],
            (await c.installations.report_no_push_token(INSTALLATION, app_id=APP))["outcome"],
            len(
                (await c.installations.report_push_results([{"app_id": APP, "installation_id": INSTALLATION, "result": "unregistered"}]))[
                    "results"
                ]
            ),
            (await c.installations.get_check_request("ucr_1"))["id"],
            (await c.carts.report_events(click_id="clk_1", events=[{"event_id": "cart-viewed-001", "type": "cart_viewed"}]))["accepted"],
            c.installations.push_result_from_fcm("NOT_FOUND"),
        ]
        with pytest.raises(InvalidRequestError):
            await c.carts.report_events(events=[])
        with pytest.raises(InvalidRequestError):
            await c.installations.report_push_results([])
        await c.close(1)
        return out

    assert asyncio.run(main()) == ["applied", "applied", "applied", 1, "ucr_1", 1, "unregistered"]
    assert [b["results"][0]["result"] for b in recorder.bodies()[:4]] == [
        "unregistered",
        "still_installed",
        "no_push_token",
        "unregistered",
    ]
    assert recorder.bodies()[0]["results"][0]["observed_at"] == "2026-10-26T12:00:00Z"
    assert len(recorder.requests) == 6


def test_webhook_uninstall_check_request() -> None:
    secret = "whsec_unit_uninstalls"
    t = 1_793_016_000

    def verify(type_: str, obj: Any) -> Any:
        body = json.dumps(
            {
                "id": "evt_3",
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

    obj = {
        "object": "uninstall_check_request",
        "id": "ucr_1",
        "app_id": APP,
        "platform": "android",
        "respond_by": "2026-10-27T12:00:00Z",
        "installations": [{"installation_id": INSTALLATION}],
        "livemode": False,
        "future_field": "kept",
    }
    event = verify(EventType.INSTALLATION_UNINSTALL_CHECK_REQUESTED, obj)
    request: UninstallCheckRequest | None = event.as_uninstall_check_request()
    assert request is not None
    assert request == {**obj, "status": None, "reason": None, "sent_at": None, "installations_count": None, "answered_count": None}
    assert event["data"]["object"] == obj  # the raw event is unchanged
    assert event.as_install() is None
    assert event.typed()["type"] == "installation.uninstall_check_requested"
    assert verify(EventType.INSTALL_UNINSTALLED, {"id": "ins_1"}).as_uninstall_check_request() is None
    assert verify("installation.uninstall_check_requested", "nope").as_uninstall_check_request() is None
    install = verify(EventType.INSTALL_UNINSTALLED, {"id": "ins_1", "uninstall_source": "server_report"}).as_install()
    assert install is not None
    assert install.get("uninstall_source") == "server_report"
    assert EventType.INSTALLATION_UNINSTALL_CHECK_REQUESTED.value == "installation.uninstall_check_requested"
