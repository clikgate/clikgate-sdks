"""``clikgate.messages`` of the asyncio client: what differs from the sync one."""

from __future__ import annotations

import asyncio
import contextlib
import threading
import time
from typing import Any, Awaitable, Callable, Dict, List

import httpx
import pytest

from clikgate import AsyncClikgate, ClikgateError, EmailMessage, SmsMessage, ValuesRequest, outcome

from .helpers import NEVER, PERSONAL, SECRET, Api, Lines, answered, event, leased, signed, sms, until_async


def run(body: Callable[[], Awaitable[None]]) -> None:
    async def whole() -> None:
        problems: List[Dict[str, Any]] = []
        asyncio.get_running_loop().set_exception_handler(lambda _loop, context: problems.append(context))
        await body()
        await asyncio.sleep(0)
        assert problems == []

    asyncio.run(whole())


def test_the_connection_hands_messages_out_side_by_side() -> None:
    async def body() -> None:
        api = Api(lambda _b, poll: leased("srq_a", "srq_b") if poll == 0 else leased("srq_c") if poll == 1 else NEVER)
        clikgate = api.async_client(messages={"concurrency": 3})
        release = asyncio.Event()

        @clikgate.messages.on_send("sms")
        async def send(message: SmsMessage) -> None:
            if message.id != "srq_c":
                await release.wait()

        clikgate.messages.connect()
        clikgate.messages.connect()
        await until_async(lambda: len(api.of("/srq_c/result")) == 1)
        assert [item["max_requests"] for item in api.of("/lease")[:2]] == [3, 1]
        assert api.of("/srq_a/result") == []
        release.set()
        await until_async(lambda: len(api.of("/result")) == 3)
        assert len(api.of("/server")) == 1
        assert await clikgate.close(1) is True

    run(body)


def test_the_connection_waits_for_a_free_place() -> None:
    async def body() -> None:
        api = Api(lambda _b, poll: leased("srq_a") if poll == 0 else NEVER)
        clikgate = api.async_client(messages={"concurrency": 1})
        release = asyncio.Event()
        clikgate.messages.on_send("sms", lambda _m: release.wait())
        clikgate.messages.connect()
        await until_async(lambda: len(api.of("/start")) == 1)
        await asyncio.sleep(0.1)
        assert api.polls == 1
        release.set()
        await until_async(lambda: api.polls == 2)
        await clikgate.close(1)

    run(body)


def test_failed_polls_back_off_and_a_refused_key_is_said_once() -> None:
    async def body() -> None:
        bad = [httpx.Response(200, text="not json"), httpx.Response(200, text='{"x":"' + "x" * 8_388_608 + '"}'), httpx.Response(500)]
        api, lines = Api(lambda _b, poll: bad[poll] if poll < 3 else NEVER), Lines()
        clikgate = api.async_client(logger=lines.logger())
        clikgate.messages.on_send("sms", lambda _m: None)
        clikgate.messages.connect()
        await until_async(lambda: api.polls == 4, 10)
        assert lines.codes == ["messages_connection_failed"]
        await clikgate.close(1)

        refusing, said = Api(lambda _b, _p: httpx.Response(401, json={"error": {"code": "invalid_api_key"}})), Lines()
        other = refusing.async_client(logger=said.logger())
        other.messages.on_send("sms", lambda _m: None)
        other.messages.connect()
        await asyncio.sleep(0.1)
        assert (said.codes, refusing.polls) == (["messages_connection_refused"], 1)
        await other.close(1)

    run(body)


def test_close_waits_for_the_messages_in_hand_or_gives_up() -> None:
    async def body() -> None:
        api = Api(lambda _b, poll: leased("srq_a") if poll == 0 else NEVER)
        clikgate = api.async_client()
        clikgate.messages.on_send("sms", lambda _m: asyncio.sleep(0.15))
        clikgate.messages.connect()
        await until_async(lambda: len(api.of("/start")) == 1)
        assert await clikgate.close(3) is True
        assert len(api.of("/srq_a/result")) == 1
        with pytest.raises(ClikgateError) as closed:
            clikgate.messages.connect()
        assert closed.value.code == "client_closed"

        slow_api = Api(lambda _b, poll: leased("srq_b") if poll == 0 else NEVER)
        slow = slow_api.async_client()
        slow.messages.on_send("sms", lambda _m: asyncio.sleep(0.5))
        slow.messages.connect()
        await until_async(lambda: len(slow_api.of("/start")) == 1)
        started = time.monotonic()
        assert await slow.close(0.1) is False
        assert time.monotonic() - started < 0.4
        await until_async(lambda: len(slow_api.of("/srq_b/result")) == 1)

    run(body)


def test_connect_needs_a_running_loop() -> None:
    clikgate = AsyncClikgate("cg_test_messagesunit00", shutdown_hooks=False)
    clikgate.messages.on_send("sms", lambda _m: None)
    with pytest.raises(ClikgateError) as refused:
        clikgate.messages.connect()
    assert refused.value.code == "no_running_loop"


def test_functions_that_raise_or_are_slow() -> None:
    async def body() -> None:
        api, lines = Api(), Lines()
        clikgate = api.async_client(logger=lines.logger(), messages={"send_timeout": 0.05, "values_timeout": 0.05})
        ended: List[str] = []

        class MailerError(Exception):
            pass

        async def raises(_request: Any) -> Any:
            raise MailerError("secret detail about user_8841")

        async def slow(_request: Any) -> Any:
            try:
                await asyncio.sleep(5)
            finally:
                ended.append("cancelled")

        async def leaves(_request: Any) -> Any:
            raise SystemExit("secret detail")

        async def cancels(_request: Any) -> Any:
            raise asyncio.CancelledError

        def blocks(_request: Any) -> Any:
            time.sleep(0.2)

        failed = {"status": "failed", "code": "internal"}
        for i, send in enumerate((raises, slow, leaves, cancels, blocks)):
            clikgate.messages.on_values(raises if i % 2 else slow)
            clikgate.messages.on_send("sms", send)
            answer = await clikgate.messages.handle_event(event(f"srq_{i}"))
            assert answered(answer.body) == failed, send.__name__
        assert lines.codes == ["messages_values_failed", "messages_send_failed"] * 5
        assert len(ended) == 4
        for item in PERSONAL:
            assert item not in lines.text, item
        await until_async(lambda: clikgate.messages._hung.count == 0)
        await clikgate.close(1)

    run(body)


def test_plain_functions_run_on_a_thread_and_what_they_return_is_awaited() -> None:
    async def body() -> None:
        clikgate = Api().async_client()
        names: List[str] = []

        def values(_request: ValuesRequest) -> Dict[str, Any]:
            names.append(threading.current_thread().name)
            return {"first_name": "Ada"}

        async def later(message: SmsMessage) -> Any:
            names.append(message.sms.text)
            return outcome.retry("rate_limited")

        clikgate.messages.on_values(values)
        clikgate.messages.on_send("sms", lambda message: later(message))  # noqa: PLW0108
        answer = await clikgate.messages.handle_event(event("srq_a"))
        assert answered(answer.body) == {"status": "retry", "code": "rate_limited"}
        assert names == ["clikgate-messages-call", "Hi Ada"]
        await clikgate.close(1)

    run(body)


def test_a_route_that_is_cancelled_does_not_stop_a_message_that_is_being_sent() -> None:
    async def body() -> None:
        clikgate = Api().async_client()
        sent: List[str] = []

        @clikgate.messages.on_send("sms")
        async def send(message: SmsMessage) -> None:
            await asyncio.sleep(0.1)
            sent.append(message.id)

        waiting = asyncio.ensure_future(clikgate.messages.handle_event(event("srq_a")))
        await asyncio.sleep(0.03)
        waiting.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await waiting
        assert await clikgate.close(2) is True
        assert sent == ["srq_a"]

    run(body)


def test_two_deliveries_at_the_same_time_are_one_message() -> None:
    async def body() -> None:
        clikgate = Api().async_client()
        clikgate.messages.on_send("sms", lambda _m: asyncio.sleep(0.02))
        answers = await asyncio.gather(*(clikgate.messages.handle_event(event("srq_a")) for _ in range(3)))
        assert sorted(answer.status for answer in answers) == [200, 202, 202]
        await clikgate.close(1)

    run(body)


@pytest.mark.parametrize("kind", ["async", "sync"])
def test_the_route_in_starlette(kind: str) -> None:
    pytest.importorskip("starlette")
    from starlette.applications import Starlette
    from starlette.routing import Route
    from starlette.testclient import TestClient

    from clikgate.fastapi import messages_endpoint

    api = Api()
    clikgate: Any = api.async_client() if kind == "async" else api.client()
    clikgate.messages.on_send("sms", lambda _m: None)
    app = Starlette(routes=[Route("/clikgate/messages", messages_endpoint(clikgate, secret=SECRET), methods=["POST"])])
    body, headers = signed({**sms("srq_starlette"), "lease_id": "lease_1"})
    tc = TestClient(app)
    response = tc.post("/clikgate/messages", content=body, headers=headers)
    assert (response.status_code, answered(response.content), response.headers["cache-control"]) == (
        200,
        {"status": "accepted"},
        "no-store",
    )
    assert tc.post("/clikgate/messages", content=body, headers=headers).status_code == 202
    assert tc.post("/clikgate/messages", content=body + b" ", headers=headers).status_code == 401
    assert tc.post("/clikgate/messages", content=b"x" * 4_194_305, headers=headers).status_code == 413


def test_the_calls_of_the_async_client() -> None:
    async def body() -> None:
        api = Api(other=lambda path: httpx.Response(200, json={"accepted": 1, "rejected": []}) if path.endswith("opt-outs") else None)
        clikgate = api.async_client()
        seen: List[EmailMessage] = []
        clikgate.messages.on_send("email", seen.append)
        await clikgate.messages.opt_out("user_42", "email")
        await clikgate.messages.opt_in("user_42", "sms")
        await clikgate.messages.declare()
        assert [item["opt_outs"][0]["opted_out"] for item in api.of("/message-opt-outs")] == [True, False]
        assert api.of("/server")[0]["channels"] == ["email"]
        await clikgate.close(1)

    run(body)
