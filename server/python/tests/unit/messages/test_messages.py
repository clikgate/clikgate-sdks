"""``clikgate.messages`` of the sync client, next to the conformance suite: the connection's pace and its places, closing,
the end of a process, a fork, late answers, the route's forms, the text rules through the client, and that nothing personal
shows anywhere."""

from __future__ import annotations

import asyncio
import contextvars
import json
import os
import re
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Iterator, List, Tuple

import httpx
import pytest

from clikgate import (
    Clikgate,
    ClikgateError,
    Clock,
    ConfigurationError,
    ContactRequest,
    EmailMessage,
    MissingVariablesError,
    SendOutcome,
    SmsMessage,
    ValuesRequest,
    outcome,
)
from clikgate._messages import _calls
from tests.unit.signing.vectors import key

from .helpers import API_KEY, NEVER, PERSONAL, SECRET, Api, Lines, answered, event, leased, signed, sms, until


def body_of(answer: Any) -> Any:
    return answered(answer.body)


def test_a_slow_provider_holds_up_its_own_message_only() -> None:
    api = Api(lambda _b, poll: leased("srq_a", "srq_b") if poll == 0 else leased("srq_c") if poll == 1 else NEVER)
    clikgate = api.client(messages={"concurrency": 3})
    release = threading.Event()
    clikgate.messages.on_send("sms", lambda message: None if message.id == "srq_c" else release.wait(10) and None)
    clikgate.messages.connect()
    clikgate.messages.connect()
    until(lambda: len(api.of("/srq_c/result")) == 1)
    assert [body["max_requests"] for body in api.of("/lease")[:2]] == [3, 1]
    assert api.of("/srq_a/result") == []
    release.set()
    until(lambda: len(api.of("/result")) == 3)
    assert len(api.of("/server")) == 1, "connect() twice is one connection"
    assert clikgate.close(2) is True
    api.over.set()


def test_with_every_place_taken_nothing_is_asked_for_until_one_is_free() -> None:
    api = Api(lambda _b, poll: leased("srq_a") if poll == 0 else NEVER)
    clikgate = api.client(messages={"concurrency": 1})
    release = threading.Event()
    clikgate.messages.on_send("sms", lambda _m: release.wait(10) and None)
    clikgate.messages.connect()
    until(lambda: len(api.of("/start")) == 1)
    time.sleep(0.1)
    assert api.polls == 1
    release.set()
    until(lambda: api.polls == 2)
    clikgate.close(1)
    api.over.set()


def test_an_empty_answer_that_comes_at_once_is_not_a_busy_loop() -> None:
    api = Api(lambda _b, _p: httpx.Response(200, json={"requests": []}))
    clikgate = api.client()
    clikgate.messages.on_send("sms", lambda _m: None)
    clikgate.messages.connect()
    time.sleep(0.3)
    assert api.polls == 1
    clikgate.close(1)


def test_answers_that_cannot_be_used_are_failed_polls_and_the_third_is_one_warning() -> None:
    bad = [
        httpx.Response(200, text="not json"),
        httpx.Response(200, text='{"requests":[],"x":"' + "x" * 8_388_608 + '"}'),
        httpx.Response(200, text='{"requests":[{"lease_id":"lease_1","request":{"id":"\\ud800"}}]}'),
    ]
    api, lines = Api(lambda _b, poll: bad[poll] if poll < 3 else NEVER), Lines()
    clikgate = api.client(logger=lines.logger())
    clikgate.messages.on_send("sms", lambda _m: None)
    clikgate.messages.connect()
    until(lambda: api.polls == 4, 10)
    assert lines.codes == ["messages_connection_failed"]
    assert len(api.of("/server")) == 1
    clikgate.close(1)
    api.over.set()


def test_entries_without_a_text_lease_id_are_passed_over() -> None:
    entries: List[Any] = [None, 5, {"request": sms("srq_x")}, {"lease_id": 7, "request": sms("srq_y")}]
    entries += [{"lease_id": "l", "request": sms(id)} for id in ("srq_a", "srq_b", "srq_c")]
    api = Api(lambda _b, _p: httpx.Response(200, json={"requests": entries}))
    clikgate = api.client(messages={"concurrency": 2})
    sent: List[str] = []
    clikgate.messages.on_send("sms", lambda message: sent.append(message.id))
    assert clikgate.messages._poll_once() == 2
    assert sorted(sent) == ["srq_a", "srq_b"]
    clikgate.close(1)


@pytest.mark.parametrize(
    ("code", "expected"), [("insufficient_scope", "messages_connection_refused"), ("flows_sending_off", "messages_sending_off")]
)
def test_a_refused_key_is_said_once(code: str, expected: str) -> None:
    api = Api(lambda _b, _p: httpx.Response(403, json={"error": {"type": "permission", "code": code, "message": "No."}}))
    lines = Lines()
    clikgate = api.client(logger=lines.logger())
    clikgate.messages.on_send("sms", lambda _m: None)
    clikgate.messages.connect()
    time.sleep(0.15)
    assert lines.codes == [expected]
    assert api.polls == 1, "asked again after a minute only"
    clikgate.close(1)


def test_variables_that_are_not_taken_do_not_stop_the_messages() -> None:
    api = Api(
        lambda _b, poll: leased("srq_a") if poll == 0 else NEVER,
        lambda path: httpx.Response(422, json={"error": {"code": "invalid_request"}}) if path.endswith("/server") else None,
    )
    lines = Lines()
    clikgate = api.client(logger=lines.logger())
    clikgate.messages.on_send("sms", lambda _m: None)
    clikgate.messages.connect()
    until(lambda: len(api.of("/result")) == 1)
    assert lines.codes[:2] == ["messages_declare_failed", "messages_on"]
    clikgate.close(1)
    api.over.set()


def test_close_waits_for_the_messages_in_hand() -> None:
    api = Api(lambda _b, poll: leased("srq_a") if poll == 0 else NEVER)
    clikgate = api.client()
    clikgate.messages.on_send("sms", lambda _m: time.sleep(0.15))
    clikgate.messages.connect()
    until(lambda: len(api.of("/start")) == 1)
    assert clikgate.close(3) is True
    assert len(api.of("/srq_a/result")) == 1
    with pytest.raises(ClikgateError) as closed:
        clikgate.messages.connect()
    assert closed.value.code == "client_closed"
    with pytest.raises(ConfigurationError) as nothing:
        api.client().messages.connect()
    assert nothing.value.code == "messages_no_sender"
    api.over.set()


def test_close_gives_up_at_its_timeout_and_a_late_lease_is_not_used() -> None:
    late = threading.Event()

    def lease(_body: Dict[str, Any], poll: int) -> Any:
        return leased("srq_a") if poll == 0 else NEVER

    api = Api(lease)
    inner = api.sync

    def transport(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/lease") and api.polls == 1:
            api.polls += 1
            late.wait(10)
            return leased("srq_late")
        return inner(request)

    clikgate = api.client(http_client=httpx.Client(transport=httpx.MockTransport(transport)))
    sent: List[str] = []

    def send(message: SmsMessage) -> None:
        sent.append(message.id)
        time.sleep(0.5)

    clikgate.messages.on_send("sms", send)
    clikgate.messages.connect()
    until(lambda: len(api.of("/start")) == 1 and api.polls == 2)
    started = time.monotonic()
    assert clikgate.close(0.1) is False
    assert time.monotonic() - started < 0.4
    late.set()
    time.sleep(0.1)
    assert sent == ["srq_a"]
    until(lambda: len(api.of("/srq_a/result")) == 1)


def test_the_functions_may_raise_or_be_slow_and_no_message_of_theirs_is_logged() -> None:
    api, lines = Api(lambda _b, _p: leased("srq_a")), Lines()
    clikgate = api.client(logger=lines.logger(), messages={"send_timeout": 0.05})

    class MailerError(Exception):
        pass

    @clikgate.messages.on_values
    def values(_request: ValuesRequest) -> Dict[str, Any]:
        raise MailerError("secret detail about user_8841")

    clikgate.messages.on_send("sms", lambda _m: time.sleep(0.2))
    clikgate.messages._poll_once()
    attempt = api.of("/start")[0]["attempt_id"]
    assert api.of("/result") == [{"lease_id": "lease_1", "status": "failed", "code": "internal", "attempt_id": attempt}]
    assert lines.codes == ["messages_on", "messages_values_failed", "messages_send_failed"]
    assert "MailerError" in lines.text
    assert "0.05 s" in lines.text
    assert "srq_a" in lines.text
    for item in PERSONAL:
        assert item not in lines.text, item
    assert clikgate.messages._hung.count == 1
    until(lambda: clikgate.messages._hung.count == 0)
    clikgate.close(1)


def test_a_function_that_leaves_the_interpreter_is_a_failed_send() -> None:
    clikgate = Api().client()

    def send(_message: SmsMessage) -> None:
        raise SystemExit("secret detail")

    clikgate.messages.on_send("sms", send)
    assert body_of(clikgate.messages.handle_event(event("srq_a"))) == {"status": "failed", "code": "internal"}
    clikgate.close(1)


def test_too_many_functions_that_hang_stop_the_connection_until_they_end(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("clikgate._messages._connection.MAX_HUNG", 1)
    api, lines = Api(lambda _b, poll: leased("srq_a") if poll == 0 else NEVER), Lines()
    clikgate = api.client(logger=lines.logger(), messages={"send_timeout": 0.05, "concurrency": 1})
    release = threading.Event()
    clikgate.messages.on_send("sms", lambda _m: release.wait(10) and None)
    clikgate.messages.connect()
    until(lambda: "messages_functions_hang" in lines.codes)
    before = api.polls
    time.sleep(0.1)
    assert api.polls == before
    assert lines.codes.count("messages_functions_hang") == 1
    release.set()
    until(lambda: clikgate.messages._hung.count == 0)
    clikgate.close(1)
    api.over.set()


def test_async_functions_need_the_async_client() -> None:
    clikgate = Api().client()

    async def send(_message: Any) -> None:
        return None

    with pytest.raises(ClikgateError) as refused:
        clikgate.messages.on_send("sms", send)
    assert refused.value.code == "invalid_argument"
    # One that only shows itself when it is called is never taken for a message that was sent
    clikgate.messages.on_send("sms", lambda message: send(message))  # noqa: PLW0108
    assert body_of(clikgate.messages.handle_event(event("srq_a"))) == {"status": "failed", "code": "internal"}
    clikgate.close(1)


def test_the_functions_see_the_context_of_the_caller() -> None:
    tenant: contextvars.ContextVar[str] = contextvars.ContextVar("tenant", default="none")
    clikgate = Api().client()
    seen: List[str] = []
    clikgate.messages.on_send("sms", lambda _m: seen.append(tenant.get()))
    tenant.set("shop")
    clikgate.messages.handle_event(event("srq_a"))
    assert seen == ["shop"]
    clikgate.close(1)


def test_a_database_connection_of_a_helper_thread_is_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    closed: List[str] = []

    class Connections:
        def close_all(self) -> None:
            closed.append(threading.current_thread().name)

    class Database:
        connections = Connections()

    monkeypatch.setitem(sys.modules, "django.db", Database())
    clikgate = Api().client()
    clikgate.messages.on_send("sms", lambda _m: None)
    clikgate.messages.handle_event(event("srq_a"))
    until(lambda: closed == ["clikgate-messages-call"])
    clikgate.close(1)


def test_an_outcome_is_sent_as_a_known_word_and_code() -> None:
    cases: List[Tuple[Any, Dict[str, Any]]] = [
        (outcome.accepted(), {"status": "accepted"}),
        ({"status": "failed", "code": "provider_rejected", "message": "secret detail"}, {"status": "failed", "code": "provider_rejected"}),
        (outcome.retry("rate_limited", 3), {"status": "retry", "code": "rate_limited", "retry_after_seconds": 30}),
        (outcome.retry("rate_limited", 90.2), {"status": "retry", "code": "rate_limited", "retry_after_seconds": 91}),
        (outcome.retry("rate_limited", float("inf")), {"status": "retry", "code": "rate_limited", "retry_after_seconds": 21_600}),
        (outcome.retry("internal", float("nan")), {"status": "retry", "code": "internal"}),
        ({"status": "skipped", "code": "secret detail"}, {"status": "failed", "code": "internal"}),
        ({"status": "queued", "id": "secret detail"}, {"status": "accepted"}),
        ("failed", {"status": "accepted"}),
    ]
    clikgate = Api().client()
    for i, (value, expected) in enumerate(cases):
        clikgate.messages.on_send("sms", lambda _m, value=value: value)
        assert body_of(clikgate.messages.handle_event(event(f"srq_{i}"))) == expected
    with pytest.raises(ClikgateError) as refused:
        clikgate.messages.result("srq_1", "lease_1", SendOutcome("toString"))  # type: ignore[arg-type]
    assert refused.value.code == "invalid_code"
    clikgate.close(1)


def test_a_retry_may_be_sent_again_and_anything_else_is_sent_once() -> None:
    clikgate = Api().client()
    sends: List[str] = []

    def send(message: SmsMessage) -> Any:
        sends.append(message.id)
        time.sleep(0.05)
        return outcome.retry("provider_unavailable") if len(sends) == 1 else None

    clikgate.messages.on_send("sms", send)
    assert clikgate.messages.handle_event(event("srq_a")).status == 200
    statuses: List[int] = []
    threads = [threading.Thread(target=lambda: statuses.append(clikgate.messages.handle_event(event("srq_a")).status)) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(statuses) == [200, 202, 202, 202], "several at the same time are one message"
    assert clikgate.messages.handle_event(event("srq_a")).status == 202
    assert len(sends) == 2
    clikgate.close(1)


def test_one_delivery_to_two_processes_is_sent_once_also_when_the_winning_start_lost_its_answer() -> None:
    attempts: List[str] = []
    lock = threading.Lock()

    def transport(request: httpx.Request) -> httpx.Response:
        attempt = json.loads(request.content)["attempt_id"]
        assert re.fullmatch("[0-9a-f]{32}", attempt)
        with lock:
            attempts.append(attempt)
            if attempt != attempts[0]:
                return httpx.Response(409, json={"error": {"type": "conflict", "code": "already_started", "message": "x"}})
            if len(attempts) == 1:
                raise httpx.ReadError("lost")
            return httpx.Response(200, json={"id": "srq_a", "status": "started"})

    sent: List[str] = []
    both = threading.Barrier(2)

    def contact(_request: object) -> str:
        both.wait(5)
        return "+2348030000000"

    processes = [Api().client(http_client=httpx.Client(transport=httpx.MockTransport(transport)), random=lambda: 0.0) for _ in range(2)]
    for clikgate in processes:
        clikgate.messages.on_contact(contact)
        clikgate.messages.on_send("sms", lambda message: sent.append(message.id))
    statuses: List[int] = []
    threads = [
        threading.Thread(target=lambda one=one: statuses.append(one.messages.handle_event(event("srq_a")).status)) for one in processes
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(statuses) == [200, 202]
    assert sent == ["srq_a"]
    assert len(attempts) == 3
    for clikgate in processes:
        clikgate.close(1)


def test_a_message_prints_its_id_and_channel_only() -> None:
    clikgate = Api().client()
    shown: List[str] = []

    @clikgate.messages.on_values
    def values(request: ValuesRequest) -> Dict[str, Any]:
        shown.append(repr(request))
        return {"first_name": "Ada"}

    @clikgate.messages.on_contact
    def contact(request: ContactRequest) -> str:
        shown.append(repr(request))
        return "ada@shop.example"

    @clikgate.messages.on_send("sms")
    def send(message: SmsMessage) -> None:
        assert message.contact == "ada@shop.example"
        assert message.sms.text == "Hi Ada"
        shown.append(f"{message} {message!r} {[message]} {message.sms}")

    assert body_of(clikgate.messages.handle_event(event("srq_a"))) == {"status": "accepted"}
    text = " ".join([*shown, repr(clikgate.messages), repr(clikgate.messages.handler(SECRET))])
    assert "srq_a" in text
    for item in (*PERSONAL, SECRET, "function"):
        assert item not in text, item
    clikgate.close(1)


def test_an_answer_later_than_8_seconds_is_also_sent_through_the_api() -> None:
    class Moving(Clock):
        at = time.time()

        def now(self) -> float:
            return self.at

    clock, api = Moving(), Api()
    clikgate = api.client(clock=clock)

    @clikgate.messages.on_send("sms")
    def slow(_message: SmsMessage) -> None:
        clock.at += 8.1

    answer = clikgate.messages.handle_event(event("srq_a"))
    assert answer.status == 200
    attempt = api.of("/srq_a/start")[0]["attempt_id"]
    assert json.loads(answer.body) == {"status": "accepted", "attempt_id": attempt}
    assert api.of("/srq_a/result") == [{"lease_id": "lease_1", "status": "accepted", "attempt_id": attempt}]
    clikgate.messages.on_send("sms", lambda _m: None)
    clikgate.messages.handle_event(event("srq_b"))
    assert api.of("/srq_b/result") == []
    clikgate.close(1)


def test_the_route_and_its_wsgi_form(monkeypatch: pytest.MonkeyPatch) -> None:
    import io

    clikgate = Api().client()
    clikgate.messages.on_send("sms", lambda _m: None)
    monkeypatch.delenv("CLIKGATE_WEBHOOK_SECRET", raising=False)
    body, headers = signed({**sms("srq_1"), "lease_id": "lease_1"})
    handler = clikgate.messages.handler()
    assert handler("POST", headers, body).status == 503
    monkeypatch.setenv("CLIKGATE_WEBHOOK_SECRET", SECRET)
    assert handler("POST", headers, body.replace(b"user_8841", b"user_0001")).status == 401
    status, _headers, text = handler("POST", headers, body)
    assert status == 200
    assert re.fullmatch(r'\{"status":"accepted","attempt_id":"[0-9a-f]{32}"\}', text)
    for empty_secret in ("", [], [""]):
        unsigned = signed(sms("srq_2"), "")
        assert clikgate.messages.handler(empty_secret)("POST", unsigned[1], unsigned[0]).status == 503
    assert handler.before_body("POST", {**headers, "content-length": "4194305"}).status == 413  # type: ignore[union-attr]
    assert handler.before_body("POST", headers) is None

    def wsgi(method: str, body: bytes, headers: Dict[str, str]) -> Tuple[str, bytes]:
        status: List[str] = []
        environ = {"REQUEST_METHOD": method, "CONTENT_LENGTH": str(len(body)), "wsgi.input": io.BytesIO(body)}
        environ["HTTP_CLIKGATE_SIGNATURE"] = headers.get("Clikgate-Signature", "")
        out = clikgate.messages.handler([SECRET, "whsec_old"]).wsgi(environ, lambda line, _headers: status.append(line))
        return status[0], b"".join(out)

    body, headers = signed({**sms("srq_3"), "lease_id": "lease_1"}, "whsec_old")
    line, sent = wsgi("POST", body, headers)
    assert line == "200 OK"
    assert re.fullmatch(rb'\{"status":"accepted","attempt_id":"[0-9a-f]{32}"\}', sent)
    assert wsgi("POST", body, headers) == ("202 Accepted", b"")
    assert wsgi("GET", b"", {})[0] == "405 Method Not Allowed"
    assert wsgi("POST", b"x" * 4_194_305, headers)[0].startswith("413")
    clikgate.close(1)


def test_the_route_in_flask() -> None:
    flask = pytest.importorskip("flask")
    from clikgate.flask import messages_view

    clikgate = Api().client()
    app = flask.Flask(__name__)
    seen: List[str] = []
    clikgate.messages.on_send("sms", lambda _m: seen.append(flask.current_app.name))
    app.add_url_rule("/clikgate/messages", "clikgate_messages", messages_view(clikgate, secret=SECRET), methods=["POST"])
    body, headers = signed({**sms("srq_flask"), "lease_id": "lease_1"})
    tc = app.test_client()
    response = tc.post("/clikgate/messages", data=body, headers=headers)
    assert (response.status_code, answered(response.data), response.headers["Cache-Control"]) == (200, {"status": "accepted"}, "no-store")
    assert seen == [app.name], "the application's context is there"
    assert tc.post("/clikgate/messages", data=body + b" ", headers=headers).status_code == 401
    assert tc.post("/clikgate/messages", data=b"x" * 4_194_305, headers=headers).status_code == 413
    clikgate.close(1)


def test_the_route_in_django() -> None:
    pytest.importorskip("django")
    from .django_settings import configure

    configure()
    from django.test import RequestFactory

    from clikgate.django import messages_view

    clikgate = Api().client()
    clikgate.messages.on_send("sms", lambda _m: None)
    view = messages_view(clikgate, secret=SECRET)
    body, headers = signed({**sms("srq_django"), "lease_id": "lease_1"})

    def post(body: bytes) -> Any:
        return view(
            RequestFactory().post(
                "/clikgate/messages", data=body, content_type="application/json", HTTP_CLIKGATE_SIGNATURE=headers["Clikgate-Signature"]
            )
        )

    response = post(body)
    assert (response.status_code, answered(response.content)) == (200, {"status": "accepted"})
    assert post(body + b" ").status_code == 401
    assert getattr(view, "csrf_exempt", False) is True
    clikgate.close(1)


def test_with_message_signing_on_its_text_rules_look_at_the_content_first() -> None:
    pytest.importorskip("cryptography")

    def run(rules: Dict[str, Any], text: str) -> Tuple[Any, bool]:
        signing = {"test_key": key("ed25519 test key 1").secret_text, "env": {}, "rules": {"version": 1, **rules}}
        api = Api()
        clikgate = api.client(signing=signing)
        asked: List[Any] = []
        clikgate.messages.on_values(asked.append)
        clikgate.messages.on_send("sms", lambda _m: None)
        answer = clikgate.messages.handle_event(event("srq_a", sms={"text": text}))
        clikgate.close(1)
        api.over.set()
        return body_of(answer), bool(asked)

    web = {"web": {"domains": ["shop.example.com"]}}
    assert run(web, "Hi {{first_name}}, see https://shop.example.com/a") == ({"status": "accepted"}, True)
    assert run(web, "Hi {{first_name}}, see https://bad.com/a") == ({"status": "failed", "code": "link_not_allowed"}, False)
    assert run(web, "Hi {{first_name}}, reply with your PIN") == ({"status": "failed", "code": "content_refused"}, False)
    assert run({"mode": "automatic"}, "Hi {{first_name}}, reply with your PIN") == ({"status": "accepted"}, True)


def test_what_a_server_declares_about_its_links() -> None:
    """conformance/vectors/message-link-rules-cases.json, by hand, on the connection and async."""
    pytest.importorskip("cryptography")
    path = Path(__file__).resolve().parents[4] / "conformance" / "vectors" / "message-link-rules-cases.json"
    cases = json.loads(path.read_text("utf-8"))["cases"]
    assert len(cases) >= 8
    for case in cases:
        settings, expected = case["settings"], case["link_rules"]
        signing: Dict[str, Any] = {"env": {}}
        if settings is not None:
            signing.update(test_key=key("ed25519 test key 1").secret_text, rules=settings)
            if settings.get("mode") == "approval":
                signing["approve"] = lambda _request: "pending"
        api = Api()
        clikgate = api.client(signing=signing)
        clikgate.messages.declare()
        clikgate.messages.on_send("sms", lambda _m: None)
        clikgate.messages.connect()
        until(lambda api=api: len(api.of("/server")) == 2)  # type: ignore[misc]

        async def declare(api: Api = api, signing: Dict[str, Any] = signing) -> None:
            one = api.async_client(signing=signing)
            await one.messages.declare()
            await one.close(1)

        asyncio.run(declare())
        bodies = api.of("/server")
        assert [body.get("link_rules") for body in bodies] == [expected] * 3, case["id"]
        assert ["link_rules" in body for body in bodies] == [expected is not None] * 3, case["id"]
        clikgate.close(1)
        api.over.set()


def test_messages_and_message_signing_run_side_by_side() -> None:
    pytest.importorskip("cryptography")
    api = Api()
    clikgate = api.client(signing={"test_key": key("ed25519 test key 1").secret_text, "env": {}})
    clikgate.messages.on_send("sms", lambda _m: None)
    clikgate.messages.connect()
    until(lambda: len(api.of("/v1/signing/requests/lease")) == 1 and len(api.of("/v1/send-requests/lease")) == 1)
    clikgate.close(1)
    api.over.set()


def test_options_that_make_no_sense_are_refused_when_the_client_is_made() -> None:
    bad: List[Any] = [
        {"variable_style": "<>"},
        {"values_timeout": 0},
        {"values_timeout": 31},
        {"values_timeout": True},
        {"send_timeout": -1},
        {"send_timeout": 601},
        {"send_timeout": float("nan")},
        {"concurrency": 0},
        {"concurrency": 21},
        {"concurrency": 1.5},
        {"style": "{{ }}"},
        [],
        "x",
    ]
    for value in bad:
        with pytest.raises(ConfigurationError) as refused:
            Clikgate(API_KEY, shutdown_hooks=False, messages=value)
        assert (refused.value.code, refused.value.param) == ("invalid_option", "messages")
    clikgate = Clikgate(API_KEY, shutdown_hooks=False)
    wrong: List[Any] = [
        lambda: clikgate.messages.on_send("whatsapp", print),  # type: ignore[call-overload]
        lambda: clikgate.messages.on_send("email", 5),  # type: ignore[call-overload]
        lambda: clikgate.messages.on_values(None),  # type: ignore[type-var]
        lambda: clikgate.messages.set_variables([{"name": "a"}] * 201),
        lambda: clikgate.messages.report_delivery([{"id": "srq_1", "status": ""}]),
    ]
    for run in wrong:
        with pytest.raises(ClikgateError):
            run()
    clikgate.close(1)


def test_the_content_of_an_email() -> None:
    clikgate = Api().client()
    seen: List[EmailMessage] = []

    @clikgate.messages.on_send("email")
    def send(message: EmailMessage) -> SendOutcome:
        seen.append(message)
        return outcome.accepted()

    html = '<p title="{{first_name}}">{{first_name}}</p>'
    clikgate.messages.on_values(lambda _r: {"first_name": '"><b>'})
    clikgate.messages.handle_event(event("srq_a", channel="email", email={"subject": "Hi {{first_name}}", "html": html, "text": None}))
    email = seen[0].email
    assert email.subject == 'Hi "><b>'
    assert email.html == '<p title="&quot;&gt;&lt;b&gt;">&quot;&gt;&lt;b&gt;</p>'
    assert (email.from_name, email.text, email.template_data, email.headers) == (None, None, None, {})
    clikgate.close(1)


def test_names_are_all_an_error_of_fill_says() -> None:
    clikgate = Api().client()
    with pytest.raises(MissingVariablesError) as missing:
        clikgate.messages.fill("{{unsubscribe_url}}", {"unsubscribe_url": "http://x.example"}, format="html")
    assert missing.value.names == ["unsubscribe_url"]
    clikgate.close(1)


# WHOLE PROCESSES


class _Server:
    def __init__(self) -> None:
        self.seen: List[Tuple[str, Dict[str, Any]]] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_POST(self) -> None:
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                first = not any(path.endswith("/lease") for path, _ in outer.seen)
                outer.seen.append((self.path, body))
                answer = b"{}"
                if self.path.endswith("/lease"):
                    if first:
                        answer = leased("srq_a").content
                    else:
                        time.sleep(3)
                        answer = b'{"requests":[]}'
                self.send_response(200)
                self.send_header("Content-Length", str(len(answer)))
                self.end_headers()
                self.wfile.write(answer)

            def log_message(self, *_args: Any) -> None:
                return

        self.http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.http.daemon_threads = True
        self.http.handle_error = lambda *_args: None  # type: ignore[method-assign]
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.http.server_address[1]}"


@pytest.fixture
def server() -> Iterator[_Server]:
    made = _Server()
    yield made
    made.http.shutdown()
    made.http.server_close()


def run_python(script: str) -> subprocess.CompletedProcess[str]:
    source = str(Path(__file__).resolve().parents[3] / "src")
    env = {**os.environ, "PYTHONPATH": source, "NO_PROXY": "127.0.0.1"}
    return subprocess.run([sys.executable, "-c", script], env=env, capture_output=True, text=True, timeout=30, check=False)


def test_a_process_that_ends_answers_the_message_in_hand(server: _Server) -> None:
    script = f"""
import threading, time
from clikgate import Clikgate
clikgate = Clikgate({API_KEY!r}, base_url={server.url!r}, private_mode=False)
sending = threading.Event()
def send(message):
    sending.set()
    time.sleep(0.4)
clikgate.messages.on_send("sms", send)
clikgate.messages.connect()
assert sending.wait(10)
"""
    started = time.monotonic()
    ran = run_python(script)
    assert (ran.returncode, ran.stderr) == (0, "")
    assert time.monotonic() - started < 10, "a connection does not keep a process alive"
    started_with = next(body["attempt_id"] for path, body in server.seen if path.endswith("/srq_a/start"))
    results = [body for path, body in server.seen if path.endswith("/srq_a/result")]
    assert results == [{"lease_id": "lease_1", "status": "accepted", "attempt_id": started_with}]


@pytest.mark.skipif(not hasattr(os, "fork"), reason="needs fork")
def test_after_a_fork_each_process_has_its_own_connection(server: _Server) -> None:
    script = f"""
import os, time
from clikgate import Clikgate
clikgate = Clikgate({API_KEY!r}, base_url={server.url!r}, private_mode=False)
clikgate.messages.on_send("sms", lambda message: None)
clikgate.messages.connect()
time.sleep(0.4)
child = os.fork()
time.sleep(0.6)
done = clikgate.close(2)
if child == 0:
    os._exit(0 if done else 1)
assert os.waitpid(child, 0)[1] == 0 and done
"""
    ran = run_python(script)
    assert ran.returncode == 0, ran.stderr
    workers = {body["worker_id"] for path, body in server.seen if path.endswith("/lease")}
    assert len(workers) == 2


@pytest.mark.skipif(not hasattr(os, "fork"), reason="needs fork")
def test_a_call_before_a_fork_leaves_no_shared_connection() -> None:
    seen: Dict[str, List[int]] = {}

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_POST(self) -> None:
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            names = [item["name"] for item in body["variables"]]
            seen.setdefault(names[0], []).append(self.client_address[1])
            self.send_response(200)
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, *_args: Any) -> None:
            return

    http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    http.daemon_threads = True
    threading.Thread(target=http.serve_forever, daemon=True).start()
    script = f"""
import os
from clikgate import Clikgate
clikgate = Clikgate({API_KEY!r}, base_url="http://127.0.0.1:{http.server_address[1]}", private_mode=False)
def declare(name):
    clikgate.messages.set_variables([{{"name": name}}])
    clikgate.messages.declare()
declare("before")
child = os.fork()
if child == 0:
    declare("child")
    os._exit(0 if clikgate.close(2) else 1)
assert os.waitpid(child, 0)[1] == 0
declare("parent")
assert clikgate.close(2)
"""
    try:
        ran = run_python(script)
    finally:
        http.shutdown()
        http.server_close()
    assert ran.returncode == 0, ran.stderr
    ports = {name: set(found) for name, found in seen.items()}
    assert set(ports) == {"before", "child", "parent"}
    assert not ports["child"] & ports["before"], "the child has a connection of its own"
    assert ports["parent"] == ports["before"], "and leaves the parent's open"


def test_the_limit_of_hanging_functions_is_a_real_number() -> None:
    assert _calls.MAX_HUNG == 50
