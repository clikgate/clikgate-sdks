from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
from typing import Any, Dict, List, Optional

import httpx
import pytest

from clikgate import (
    AsyncClikgate,
    Clikgate,
    Clock,
    EventType,
    FlowPushResults,
    InvalidRequestError,
    NotFoundError,
    PushCredential,
    PushCredentialList,
    PushProvider,
    PushSendingSettings,
    PushSendingStatus,
    PushTestResult,
    webhooks,
)

from .conftest import KEY, Recorder

APP = "app_01JCK8Z9V7Q4M2N6P8R0S2T4AP"
FLOW = "flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL"
P8 = "-----BEGIN PRIVATE KEY-----\nMIGTAgEAPUSHSECRETP8KEYTEXT000\n-----END PRIVATE KEY-----"
PRIVATE_KEY = "-----BEGIN PRIVATE KEY-----\nSERVICEACCOUNTSECRETKEY000000\n-----END PRIVATE KEY-----\n"
SERVICE_ACCOUNT: Dict[str, Any] = {
    "type": "service_account",
    "project_id": "shop-prod",
    "private_key": PRIVATE_KEY,
    "client_email": "clikgate@shop-prod.iam.gserviceaccount.com",
}
TOKEN = "fcm-test-device-token-7Hq2KxP0aZ"
SECRETS = ("PUSHSECRETP8KEYTEXT", "SERVICEACCOUNTSECRETKEY", TOKEN)

STATUS: Dict[str, Any] = {
    "object": "push_sending_status",
    "app_id": APP,
    "clikgate_sends": False,
    "uninstall_checks": True,
    "credentials": [{"provider": "apns", "status": "valid"}],
    "can_turn_on": True,
    "devices_with_token": 1204,
    "tokens_delete_at": None,
    "last_7_days": {"delivered": 3810, "failed": 22, "pending": 3, "opened": 640},
    "livemode": False,
    "future_field": {"kept": True},
}
CREDENTIAL: Dict[str, Any] = {
    "id": "pcr_1",
    "object": "push_credential",
    "app_id": APP,
    "provider": "apns",
    "status": "untested",
    "apns_key_id": "ABC123DEFG",
    "apns_team_id": "DEF123GHIJ",
    "apns_topic": "com.shop.app",
    "apns_environment": "production",
    "fcm_project_id": None,
    "fcm_client_email": None,
    "last_tested_at": None,
    "last_error": None,
    "created_at": "2026-10-26T11:00:00Z",
    "updated_at": "2026-10-26T11:00:00Z",
    "livemode": False,
}
APP_RESPONSE: Dict[str, Any] = {
    "id": APP,
    "object": "app",
    "sdk_settings": {
        "uninstall_tracking": {"enabled": False, "routes": {"clikgate_push": None}},
        "push_sending": {"clikgate_sends": True, "future_setting": 1},
    },
}


class NoSleep(Clock):
    def sleep(self, seconds: float) -> None:
        pass


def client(rec: Recorder, answer: Any = None, status: int = 200) -> Clikgate:
    if status == 204:
        rec.handler = lambda _r: httpx.Response(204)
    else:
        rec.handler = lambda _r: httpx.Response(status, json=answer)
    return Clikgate(KEY, http_client=httpx.Client(transport=httpx.MockTransport(rec)), shutdown_hooks=False, max_retries=0)


def test_provider_constants() -> None:
    assert (PushProvider.APNS, PushProvider.FCM) == ("apns", "fcm")


def test_get_sending_status_is_a_read_and_keeps_unknown_fields(recorder: Recorder) -> None:
    c = client(recorder, STATUS)
    status: PushSendingStatus = c.push.get_sending_status("app/1")
    assert status == STATUS
    assert status["last_7_days"]["opened"] == 640
    assert status["credentials"][0]["status"] == "valid"
    req = recorder.requests[0]
    assert (req.method, req.url.raw_path) == ("GET", b"/v1/apps/app%2F1/push-sending")
    assert "idempotency-key" not in req.headers
    assert req.content == b""


def test_update_sending_sends_only_the_switch_and_returns_the_stored_settings(recorder: Recorder) -> None:
    c = client(recorder, APP_RESPONSE)
    settings: PushSendingSettings = c.push.update_sending(APP, clikgate_sends=True)
    assert settings == {"clikgate_sends": True, "future_setting": 1}
    c.push.update_sending(APP, clikgate_sends=False)
    assert recorder.bodies() == [{"push_sending": {"clikgate_sends": True}}, {"push_sending": {"clikgate_sends": False}}]
    first, second = recorder.requests
    assert (first.method, first.url.path) == ("PATCH", f"/v1/apps/{APP}/sdk-settings")
    assert len(first.headers["idempotency-key"]) == 36
    assert first.headers["idempotency-key"] != second.headers["idempotency-key"]
    assert len(recorder.requests) == 2  # one call each, no second GET


def test_update_sending_without_sdk_settings_gives_an_empty_dict(recorder: Recorder) -> None:
    c = client(recorder, {"id": APP, "object": "app"})
    assert c.push.update_sending(APP, clikgate_sends=True) == {}


def test_update_sending_local_checks(recorder: Recorder) -> None:
    c = client(recorder, APP_RESPONSE)
    with pytest.raises(InvalidRequestError) as e1:
        c.push.update_sending(APP)
    assert (e1.value.code, e1.value.param, e1.value.http_status) == ("invalid_argument", "settings", None)
    with pytest.raises(InvalidRequestError) as e2:
        c.push.update_sending(APP, clikgate_sends="yes")  # type: ignore[arg-type]
    assert (e2.value.code, e2.value.param) == ("invalid_argument", "clikgate_sends")
    with pytest.raises(InvalidRequestError) as e3:
        c.push.update_sending("", clikgate_sends=True)
    assert e3.value.param == "app_id"
    assert recorder.requests == []


def test_set_apns_credentials(recorder: Recorder, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG, logger="clikgate")
    c = client(recorder, CREDENTIAL)
    credential: PushCredential = c.push.set_apns_credentials(APP, key_id="ABC123DEFG", team_id="DEF123GHIJ", topic="com.shop.app", p8=P8)
    assert credential == CREDENTIAL
    c.push.set_apns_credentials(APP, key_id="ABC123DEFG", team_id="DEF123GHIJ", topic="com.shop.app", p8=P8, environment="sandbox")
    first, second = recorder.bodies()
    assert first == {"key_id": "ABC123DEFG", "team_id": "DEF123GHIJ", "topic": "com.shop.app", "p8": P8}
    assert second == {**first, "environment": "sandbox"}
    req = recorder.requests[0]
    assert (req.method, req.url.path) == ("PUT", f"/v1/apps/{APP}/push-credentials/apns")
    assert "idempotency-key" not in req.headers  # a PUT sends no key
    assert "PUSHSECRETP8KEYTEXT" not in caplog.text


def test_set_fcm_credentials_sends_the_service_account_as_given(recorder: Recorder, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG, logger="clikgate")
    fcm = {**CREDENTIAL, "provider": "fcm", "fcm_project_id": "shop-prod"}
    c = client(recorder, fcm)
    assert c.push.set_fcm_credentials(APP, project_id="shop-prod", service_account_json=SERVICE_ACCOUNT)["provider"] == "fcm"
    text = json.dumps(SERVICE_ACCOUNT)
    c.push.set_fcm_credentials(APP, project_id="shop-prod", service_account_json=text)
    assert recorder.bodies() == [
        {"project_id": "shop-prod", "service_account_json": SERVICE_ACCOUNT},
        {"project_id": "shop-prod", "service_account_json": text},
    ]
    req = recorder.requests[0]
    assert (req.method, req.url.path) == ("PUT", f"/v1/apps/{APP}/push-credentials/fcm")
    assert "idempotency-key" not in req.headers  # a PUT sends no key
    assert "SERVICEACCOUNTSECRETKEY" not in caplog.text


def test_credential_local_checks_never_echo_secrets(recorder: Recorder) -> None:
    c = client(recorder, CREDENTIAL)
    apns: Dict[str, Any] = {"key_id": "ABC123DEFG", "team_id": "DEF123GHIJ", "topic": "com.shop.app", "p8": P8}
    errors: List[InvalidRequestError] = []
    for name in ("key_id", "team_id", "topic", "p8"):
        with pytest.raises(InvalidRequestError) as e:
            c.push.set_apns_credentials(APP, **{**apns, name: ""})
        assert (e.value.code, e.value.param, e.value.http_status) == ("invalid_argument", name, None)
        errors.append(e.value)
    with pytest.raises(InvalidRequestError) as e1:
        c.push.set_apns_credentials("", **apns)
    assert e1.value.param == "app_id"
    bad: Any
    for bad in ("", {}, None, 42):
        with pytest.raises(InvalidRequestError) as e2:
            c.push.set_fcm_credentials(APP, project_id="shop-prod", service_account_json=bad)
        assert e2.value.param == "service_account_json"
    with pytest.raises(InvalidRequestError) as e3:
        c.push.set_fcm_credentials(APP, project_id="", service_account_json=SERVICE_ACCOUNT)
    assert e3.value.param == "project_id"
    errors += [e1.value, e3.value]
    with pytest.raises(InvalidRequestError) as e4:
        c.push.test_credentials(APP, provider="fcm", token="")
    assert e4.value.param == "token"
    with pytest.raises(InvalidRequestError) as e5:
        c.push.test_credentials(APP, provider="", token=TOKEN)
    assert e5.value.param == "provider"
    with pytest.raises(InvalidRequestError) as e6:
        c.push.delete_credentials(APP, "")
    assert e6.value.param == "provider"
    errors += [e4.value, e5.value, e6.value]
    for err in errors:
        for secret in SECRETS:
            assert secret not in str(err)
            assert secret not in repr(err)
    assert recorder.requests == []


def test_write_keys_are_reused_across_retries_and_can_be_overridden(recorder: Recorder) -> None:
    answer = {"object": "push_test_result", "provider": "fcm", "result": "accepted"}
    answers = iter([httpx.Response(503, json={"error": {"type": "api_error", "code": "unavailable"}}), httpx.Response(200, json=answer)])
    recorder.handler = lambda _r: next(answers)
    c = Clikgate(
        KEY, http_client=httpx.Client(transport=httpx.MockTransport(recorder)), shutdown_hooks=False, max_retries=1, clock=NoSleep()
    )
    c.push.test_credentials(APP, provider="fcm", token=TOKEN)
    first, second = recorder.requests
    assert first.headers["idempotency-key"] == second.headers["idempotency-key"]
    recorder.handler = lambda _r: httpx.Response(200, json=APP_RESPONSE)
    c.push.update_sending(APP, clikgate_sends=True, request_options={"idempotency_key": "mine-1"})
    assert recorder.requests[-1].headers["idempotency-key"] == "mine-1"


def test_list_credentials(recorder: Recorder) -> None:
    answer = {"object": "list", "data": [CREDENTIAL, {**CREDENTIAL, "provider": "huawei", "status": "new_status"}]}
    c = client(recorder, answer)
    credentials: PushCredentialList = c.push.list_credentials(APP)
    assert [x["provider"] for x in credentials["data"]] == ["apns", "huawei"]
    req = recorder.requests[0]
    assert (req.method, req.url.path) == ("GET", f"/v1/apps/{APP}/push-credentials")
    assert "idempotency-key" not in req.headers


def test_delete_credentials_returns_none_and_sends_no_key(recorder: Recorder) -> None:
    c = client(recorder, status=204)
    assert c.push.delete_credentials(APP, PushProvider.FCM) is None  # type: ignore[func-returns-value]
    c.push.delete_credentials(APP, "fcm/x")
    first, second = recorder.requests
    assert (first.method, first.url.path) == ("DELETE", f"/v1/apps/{APP}/push-credentials/fcm")
    assert second.url.raw_path == f"/v1/apps/{APP}/push-credentials/fcm%2Fx".encode()
    assert first.content == b""
    assert "idempotency-key" not in first.headers  # a DELETE sends no key


def test_delete_credentials_not_found(recorder: Recorder) -> None:
    err = {"error": {"type": "not_found", "code": "resource_missing", "message": "No such push_credential.", "param": "provider"}}
    c = client(recorder, err, 404)
    with pytest.raises(NotFoundError) as e:
        c.push.delete_credentials(APP, "apns")
    assert (e.value.code, e.value.http_status) == ("resource_missing", 404)


def test_test_credentials(recorder: Recorder, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG, logger="clikgate")
    answer = {"object": "push_test_result", "provider": "fcm", "result": "quota_exceeded", "http_status": 429, "latency_ms": 95}
    c = client(recorder, answer)
    result: PushTestResult = c.push.test_credentials(APP, provider="fcm", token=TOKEN)
    assert result["result"] == "quota_exceeded"  # a value added later passes through as a string
    c.push.test_credentials(APP, provider="fcm", token=TOKEN, validate_only=True)
    assert recorder.bodies() == [{"provider": "fcm", "token": TOKEN}, {"provider": "fcm", "token": TOKEN, "validate_only": True}]
    req = recorder.requests[0]
    assert (req.method, req.url.path) == ("POST", f"/v1/apps/{APP}/push-credentials/test")
    assert len(req.headers["idempotency-key"]) == 36
    assert TOKEN not in caplog.text


@pytest.mark.parametrize(
    ("status", "code", "param"),
    [
        (400, "push_credentials_missing", "push_sending.clikgate_sends"),
        (400, "validate_only_not_supported", "validate_only"),
        (422, "invalid_apns_key", "p8"),
        (422, "topic_mismatch", "topic"),
        (422, "invalid_service_account", "service_account_json"),
    ],
)
def test_api_errors_are_invalid_request_errors(recorder: Recorder, status: int, code: str, param: str) -> None:
    err = {"error": {"type": "invalid_request", "code": code, "message": "Refused.", "param": param}}
    c = client(recorder, err, status)
    with pytest.raises(InvalidRequestError) as e:
        c.push.set_apns_credentials(APP, key_id="ABC123DEFG", team_id="DEF123GHIJ", topic="com.shop.app", p8=P8)
    assert (e.value.code, e.value.param, e.value.http_status) == (code, param, status)
    assert "PUSHSECRETP8KEYTEXT" not in str(e.value)


def test_flows_push_results(recorder: Recorder) -> None:
    answer = {
        "object": "list",
        "flow_id": FLOW,
        "data": [
            {"step_id": "stp_push_1", "delivered": 912, "failed": 14, "pending": 2, "opened": 180, "failed_by_reason": {"unregistered": 11}}
        ],
    }
    c = client(recorder, answer)
    results: FlowPushResults = c.flows.push_results(FLOW)
    assert results["data"][0]["failed_by_reason"] == {"unregistered": 11}
    c.flows.push_results(FLOW, step_id="stp_push_2")
    first, second = recorder.requests
    assert (first.method, first.url.path, dict(first.url.params)) == ("GET", f"/v1/flows/{FLOW}/push-results", {})
    assert dict(second.url.params) == {"step_id": "stp_push_2"}
    assert "idempotency-key" not in first.headers
    with pytest.raises(InvalidRequestError) as e:
        c.flows.push_results("")
    assert (e.value.code, e.value.param) == ("invalid_argument", "flow_id")
    assert len(recorder.requests) == 2


def test_async_push(recorder: Recorder) -> None:
    fcm_result = {"object": "push_test_result", "provider": "fcm", "result": "accepted"}
    flow_results = {"object": "list", "flow_id": FLOW, "data": []}
    answers = iter([STATUS, APP_RESPONSE, CREDENTIAL, CREDENTIAL, {"object": "list", "data": []}, None, fcm_result, flow_results])

    def handler(_r: httpx.Request) -> httpx.Response:
        answer = next(answers)
        return httpx.Response(204) if answer is None else httpx.Response(200, json=answer)

    recorder.handler = handler

    async def main() -> List[Any]:
        c = AsyncClikgate(KEY, http_client=httpx.AsyncClient(transport=httpx.MockTransport(recorder)), shutdown_hooks=False, max_retries=0)
        out: List[Any] = [
            (await c.push.get_sending_status(APP))["devices_with_token"],
            (await c.push.update_sending(APP, clikgate_sends=True))["clikgate_sends"],
            (await c.push.set_apns_credentials(APP, key_id="K", team_id="T", topic="com.shop.app", p8=P8))["id"],
            (await c.push.set_fcm_credentials(APP, project_id="shop-prod", service_account_json=SERVICE_ACCOUNT))["id"],
            (await c.push.list_credentials(APP))["data"],
            await c.push.delete_credentials(APP, "apns"),  # type: ignore[func-returns-value]
            (await c.push.test_credentials(APP, provider="fcm", token=TOKEN, validate_only=True))["result"],
            (await c.flows.push_results(FLOW, step_id="stp_1"))["flow_id"],
        ]
        with pytest.raises(InvalidRequestError):
            await c.push.update_sending(APP)
        await c.close(1)
        return out

    assert asyncio.run(main()) == [1204, True, "pcr_1", "pcr_1", [], None, "accepted", FLOW]
    assert [(r.method, "idempotency-key" in r.headers) for r in recorder.requests] == [
        ("GET", False),
        ("PATCH", True),
        ("PUT", False),
        ("PUT", False),
        ("GET", False),
        ("DELETE", False),
        ("POST", True),
        ("GET", False),
    ]


def test_webhook_push_credential() -> None:
    secret = "whsec_unit_push"
    t = 1_793_016_000

    def verify(type_: str, obj: Any, extra: Optional[Dict[str, Any]] = None) -> Any:
        body = json.dumps(
            {
                "id": "evt_4",
                "object": "event",
                "type": type_,
                "api_version": "2026-10-01",
                "created_at": "2026-10-26T12:00:00Z",
                "organization_id": "org_1",
                "livemode": False,
                "data": {"object": obj, "previous_attributes": None, **(extra or {})},
            }
        )
        sig = hmac.new(secret.encode(), f"{t}.{body}".encode(), hashlib.sha256).hexdigest()
        return webhooks.verify(body, f"t={t},v1={sig}", secret, now=t)

    obj = {**CREDENTIAL, "status": "invalid", "last_error": "InvalidProviderToken", "future_field": "kept"}
    event = verify(EventType.APP_PUSH_CREDENTIALS_INVALID, obj, {"provider_reason": "InvalidProviderToken", "http_status": 403})
    credential: PushCredential | None = event.as_push_credential()
    assert credential == obj
    assert event.data["provider_reason"] == "InvalidProviderToken"
    assert event.data["http_status"] == 403
    typed = event.typed()
    assert typed["type"] == "app.push_credentials_invalid"
    assert event.as_install() is None
    assert verify("app.reengaged", {"object": "install", "id": "ins_1"}).as_push_credential() is None
    assert verify("app.push_credentials_invalid", "nope").as_push_credential() is None
