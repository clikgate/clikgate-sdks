"""The connectors' own HTTP and HTTP/2 calls, against servers on this machine: above all, when it is certain that nothing was
sent and when it isn't. Then a connector's note in the log of a whole client."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import socket
import threading
from typing import Any, Callable, Iterator, List, Optional, Set

import httpx
import pytest

from clikgate import AsyncClikgate, Clikgate, ConfigurationError, connectors
from clikgate.connectors import _push, _smtp
from clikgate.connectors._common import Seams
from clikgate.connectors._http import Answer, Ask, NoAnswer, http2_exchange, http_exchange
from clikgate.connectors._sms import make_twilio
from tests.unit.messages.helpers import answered


def ask(url: str, timeout: float = 2) -> Ask:
    return Ask(f"{url}/x?y=1", {"content-type": "application/json"}, '{"a":"é"}'.encode(), timeout)


def fails_as(kind: str, exchange: Callable[[Ask], Answer], asked: Ask) -> None:
    with pytest.raises(NoAnswer) as caught:
        exchange(asked)
    assert caught.value.kind == kind
    assert caught.value.__cause__ is None
    assert caught.value.__context__ is None


@contextlib.contextmanager
def serving(handle: Callable[[socket.socket], None]) -> Iterator[str]:
    """A TCP server of the test's own, with a thread for each connection."""
    listener = socket.create_server(("127.0.0.1", 0))
    open_sockets: List[socket.socket] = []

    def run(connection: socket.socket) -> None:
        with contextlib.suppress(OSError):
            handle(connection)

    def accept() -> None:
        while True:
            try:
                connection, _ = listener.accept()
            except OSError:
                return
            open_sockets.append(connection)
            threading.Thread(target=run, args=(connection,), daemon=True).start()

    threading.Thread(target=accept, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{listener.getsockname()[1]}"
    finally:
        listener.close()
        for item in open_sockets:
            item.close()


def closed_port() -> str:
    with socket.create_server(("127.0.0.1", 0)) as server:
        return f"http://127.0.0.1:{server.getsockname()[1]}"


def test_http_each_call_has_a_connection_of_its_own_and_the_answer_is_read_whole() -> None:
    seen: List[bytes] = []
    connections: Set[int] = set()

    def handle(connection: socket.socket) -> None:
        connections.add(connection.getpeername()[1])
        while True:
            data = b""
            while not data.endswith('{"a":"é"}'.encode()):
                more = connection.recv(4096)
                if not more:
                    return
                data += more
            seen.append(data)
            body = "ok é".encode()
            head = f"HTTP/1.1 302 Found\r\nRetry-After: 7\r\nLocation: http://127.0.0.1:1/\r\nContent-Length: {len(body)}\r\n\r\n"
            connection.sendall(head.encode() + body)

    exchange = http_exchange()
    with serving(handle) as url:
        for _ in range(2):
            answer = exchange(ask(url))
            assert (answer.status, answer.headers["retry-after"], answer.text) == (302, "7", "ok é")
    assert len(seen) == 2
    assert len(connections) == 2
    assert seen[0].startswith(b"POST /x?y=1 HTTP/1.1\r\n")


def test_http_not_connected_lost_and_timeout_are_told_apart() -> None:
    exchange = http_exchange()
    fails_as("not_connected", exchange, ask(closed_port()))
    fails_as("not_connected", exchange, ask("http://no-such-host.invalid"))
    drop = threading.Event()
    drop.set()

    def handle(connection: socket.socket) -> None:
        connection.recv(4096)
        if drop.is_set():
            connection.close()

    with serving(handle) as url:
        secure = url.replace("http:", "https:")
        fails_as("lost", exchange, ask(url))
        # TLS that never comes about: nothing was written
        fails_as("not_connected", exchange, ask(secure))
        drop.clear()
        fails_as("timeout", exchange, ask(url, 0.1))
        fails_as("not_connected", exchange, ask(secure, 0.1))


def test_http_an_answer_without_an_end_is_not_read_for_ever() -> None:
    def endless(connection: socket.socket) -> None:
        connection.recv(4096)
        connection.sendall(b"HTTP/1.1 200 OK\r\n\r\n")
        while True:
            connection.sendall(b"x" * 65_536)

    def slow(connection: socket.socket) -> None:
        connection.recv(4096)
        connection.sendall(b"HTTP/1.1 200 OK\r\n\r\n")
        while not stop.wait(0.05):
            connection.sendall(b"x")

    stop = threading.Event()
    with serving(endless) as url:
        fails_as("lost", http_exchange(), ask(url, 10))
    with serving(slow) as url:
        fails_as("timeout", http_exchange(), ask(url, 0.4))
    stop.set()


def apple(how: List[str], connections: List[int]) -> Callable[[socket.socket], None]:
    """A small HTTP/2 server that answers every stream as ``how[0]`` says."""
    from h2.config import H2Configuration
    from h2.connection import H2Connection
    from h2.events import StreamEnded

    def handle(connection: socket.socket) -> None:
        connections.append(1)
        talk = H2Connection(H2Configuration(client_side=False))
        talk.initiate_connection()
        connection.sendall(talk.data_to_send())
        while True:
            data = connection.recv(65_536)
            if not data:
                return
            for event in talk.receive_data(data):
                if not isinstance(event, StreamEnded) or event.stream_id is None:
                    continue
                if how[0] == "drop":
                    connection.close()
                    return
                if how[0] == "refuse":
                    talk.reset_stream(event.stream_id, 7)
                elif how[0] == "reset":
                    talk.reset_stream(event.stream_id, 2)
                elif how[0] == "answer":
                    talk.send_headers(event.stream_id, [(":status", "410")])
                    talk.send_data(event.stream_id, b'{"reason":"Unregistered"}', end_stream=True)
            connection.sendall(talk.data_to_send())

    return handle


def test_http2_one_connection_is_kept() -> None:
    pytest.importorskip("h2")
    connections: List[int] = []
    exchange = http2_exchange()
    with serving(apple(["answer"], connections)) as url:
        for _ in range(3):
            answer = exchange(ask(url))
            assert (answer.status, answer.text) == (410, '{"reason":"Unregistered"}')
    assert len(connections) == 1


def test_http2_not_connected_refused_lost_and_timeout_are_told_apart() -> None:
    pytest.importorskip("h2")
    fails_as("not_connected", http2_exchange(), ask(closed_port()))
    how = ["refuse"]
    with serving(apple(how, [])) as url:
        for word, kind in (("refuse", "not_connected"), ("reset", "lost"), ("drop", "lost")):
            how[0] = word
            fails_as(kind, http2_exchange(), ask(url))
        how[0] = "hang"
        fails_as("timeout", http2_exchange(), ask(url, 0.2))


def test_smtp_says_nothing_to_a_server_whose_certificate_it_cannot_check() -> None:
    said: List[bytes] = []

    def handle(connection: socket.socket) -> None:
        connection.sendall(b"220 hello\r\n")
        for answer in (b"250-mail\r\n250 STARTTLS\r\n", b"220 go\r\n250 AUTH PLAIN\r\n"):
            said.append(connection.recv(4096))
            connection.sendall(answer)
        said.append(connection.recv(4096))

    with serving(handle) as url:
        options = {"host": "127.0.0.1", "port": int(url.rsplit(":", 1)[1]), "from_email": "a@shop.example"}
        send = _smtp.make_smtp({**options, "username": "u", "password": "made-up", "timeout": 2})
        got = send(_email_message())
    assert (got.status, got.code) == ("retry", "provider_unavailable")
    assert said[1] == b"STARTTLS\r\n"
    assert not [data for data in said if b"AUTH" in data or b"MAIL" in data]


def _email_message() -> Any:
    from clikgate._messages._types import EmailContent, EmailMessage

    content = EmailContent(
        subject="Hi", from_name=None, html="<p>Hi</p>", text="Hi", provider_template_id=None, template_data=None, headers={}
    )
    return EmailMessage(
        id="srq_1",
        customer_id="user_8841",
        livemode=False,
        flow_id=None,
        step_id=None,
        purpose="marketing",
        expires_at="2099-01-01T00:00:00Z",
        contact="ada@shop.example",
        channel="email",
        email=content,
    )


ANSWER = Answer(400, {}, json.dumps({"code": 21610, "message": "blocked +2348030000000"}))
REQUEST = {
    "id": "srq_1",
    "protocol": 1,
    "livemode": False,
    "channel": "sms",
    "customer_id": "user_8841",
    "expires_at": "2099-01-01T00:00:00Z",
    "variable_style": "{{ }}",
    "variables": [],
    "sms": {"text": "Hi Ada"},
    "lease_id": "lease_1",
}
EVENT = {"type": "send_request.created", "data": {"object": REQUEST}}


def _twilio(threads: Optional[List[int]] = None) -> Any:
    def exchange(_ask: Ask) -> Answer:
        if threads is not None:
            threads.append(threading.get_ident())
        return ANSWER

    return make_twilio({"account_sid": "AC1", "auth_token": "made-up", "sender": "Shop"}, Seams(exchange))


def _check_log(caplog: pytest.LogCaptureFixture) -> None:
    lines = [record.getMessage() for record in caplog.records if "twilio" in record.getMessage()]
    assert len(lines) == 1
    assert "skipped, opted_out (twilio: 400 21610)" in lines[0]
    everything = " ".join(record.getMessage() for record in caplog.records)
    assert not [text for text in ("234803", "user_8841", "Ada", "blocked", "made-up") if text in everything]


def _started(_request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json={"id": "srq_1", "status": "started"})


def test_a_connectors_answer_is_one_line_of_the_log(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    http = httpx.Client(transport=httpx.MockTransport(_started))
    with Clikgate(api_key="cg_test_connectorsunit", http_client=http) as clikgate:
        clikgate.messages.on_contact(lambda _request: "+2348030000000")
        clikgate.messages.on_send("sms", _twilio())
        reply = clikgate.messages.handle_event(EVENT)
    assert answered(reply.body) == {"status": "skipped", "code": "opted_out"}
    _check_log(caplog)


def test_a_connector_never_holds_up_the_event_loop(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    threads: List[int] = []

    async def run() -> Any:
        http = httpx.AsyncClient(transport=httpx.MockTransport(_started))
        async with AsyncClikgate(api_key="cg_test_connectorsunit", http_client=http) as clikgate:
            clikgate.messages.on_contact(lambda _request: "+2348030000000")
            clikgate.messages.on_send("sms", _twilio(threads))
            return await clikgate.messages.handle_event(EVENT)

    assert answered(asyncio.run(run()).body) == {"status": "skipped", "code": "opted_out"}
    assert threads
    assert threads[0] != threading.get_ident()
    _check_log(caplog)


def test_the_public_functions_take_their_options_by_name(monkeypatch: pytest.MonkeyPatch) -> None:
    assert callable(connectors.sendgrid(api_key="made-up", from_email="hello@shop.example"))
    assert callable(connectors.smtp(host="localhost", from_email="hello@shop.example"))
    with pytest.raises(ConfigurationError) as caught:
        connectors.termii(api_key="made-up", sender="Shop")  # type: ignore[call-arg]
    assert (caught.value.code, caught.value.param) == ("invalid_option", "base_url")
    # Without the extra, what to install is said at once
    monkeypatch.setattr(connectors, "find_spec", lambda _name: None)
    with pytest.raises(ConfigurationError, match=r"clikgate\[push\]"):
        connectors.apns(key_id="K", team_id="T", p8="made-up", topic="shop.example")
    assert _push.InvalidToken.__name__ in connectors.__all__
