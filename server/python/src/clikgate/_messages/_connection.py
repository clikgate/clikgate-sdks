"""The outgoing connection for messages (SPEC section 40.6): the shared loop asks Clikgate for send requests, and each is
handed out as soon as it is here. A slow provider holds up its own request only.

The sync client runs the loop and each message on daemon threads; the async client runs them as tasks."""

from __future__ import annotations

import asyncio
import contextlib
import secrets
import threading
import time
from typing import Any, Awaitable, Callable, Dict, List, Optional, Set

import httpx

from clikgate._config import LoggerLike
from clikgate._errors import ClikgateError, NetworkError
from clikgate._http import ApiRequest, AsyncRequester, Clock, RawResponse, Requester, _network_error, _timeout_error
from clikgate.signing._core.api import read_lease_answer
from clikgate.signing._core.http import ResponseTooLarge, httpx_fetch
from clikgate.signing._core.lease import LeaseLoop, LeasePacing

from ._calls import MAX_HUNG, Hung
from ._handle import log

WAIT_SECONDS = 25
#: One deadline for a whole poll: never longer than it asked to wait, and a little more
_LEASE_TIMEOUT = WAIT_SECONDS + 10.0
#: The most a lease answer may hold, in bytes
_MAX_LEASE_BYTES = 8_388_608
#: How often the server says again which variables it fills, in seconds
_DECLARE_EVERY = 12 * 3600.0


class _Turns:
    """What both connections say, declare and log (the loop's ``LeaseTurns``)."""

    def __init__(self, *, clock: Clock, logger: LoggerLike, concurrency: int, channels: Callable[[], List[str]], hung: Hung) -> None:
        #: A random name for this connection, so Clikgate can tell servers apart. Not a secret
        self.worker_id = secrets.token_hex(16)
        self.closed = False
        self._clock = clock
        self._logger = logger
        self._concurrency = concurrency
        self._channels = channels
        self._hung = hung
        self._hung_said = False
        self._declare_due = True
        self._declared_at = 0.0
        self._opened = False
        self._refusal: Optional[str] = None

    def changed(self) -> None:
        """The variables or channels changed: the next turn says so."""
        self._declare_due = True

    def _is_declare_due(self) -> bool:
        due = self._declare_due or self._clock.now() - self._declared_at >= _DECLARE_EVERY
        self._declare_due = False
        return due

    def _declare_failed(self, error: ClikgateError) -> bool:
        """True when the turn failed with it. Any other refusal is said once: messages are still sent."""
        status = error.http_status
        if status is None or status in (401, 403, 429) or status >= 500:
            self._declare_due = True
            return True
        text = f"Clikgate didn't take this server's variables ({error.code}). Messages are still sent; it is tried again in 12 hours"
        log(self._logger, "warning", "messages_declare_failed", text)
        return False

    def _declared(self) -> None:
        self._declared_at = self._clock.now()

    def _has_room(self, in_hand: int) -> bool:
        if self._hung.count >= MAX_HUNG:
            if not self._hung_said:
                self._hung_said = True
                text = f"{MAX_HUNG} of your functions were too slow and still run. No new message is taken until some of them end"
                log(self._logger, "error", "messages_functions_hang", text)
            return False
        self._hung_said = False
        return in_hand < self._concurrency

    def _lease_request(self, free: int) -> ApiRequest:
        body = {
            "protocol": 1,
            "worker_id": self.worker_id,
            "wait_seconds": WAIT_SECONDS,
            "max_requests": free,
            "channels": self._channels(),
        }
        return ApiRequest("POST", "/v1/send-requests/lease", body=body, timeout=_LEASE_TIMEOUT, max_retries=0)

    def _read(self, text: str, free: int) -> List[Dict[str, Any]]:
        answer = read_lease_answer(text, free)
        if answer is None:
            raise NetworkError("The answer could not be read.", code="invalid_response")
        self._refusal = None
        if not self._opened:
            self._opened = True
            log(self._logger, "info", "messages_on", "connected; send requests come in over the outgoing connection")
        # An answer that came after close() isn't used: its requests are offered again
        return [] if self.closed else answer["requests"]

    # What the loop asks for (LeaseTurns)

    def idle(self) -> bool:
        return False

    def status_of(self, error: BaseException) -> Optional[int]:
        return error.http_status if isinstance(error, ClikgateError) else None

    def refused(self, error: BaseException, first: bool) -> None:
        off = isinstance(error, ClikgateError) and error.code == "flows_sending_off"
        refusal = "messages_sending_off" if off else "messages_connection_refused"
        if self._refusal == refusal:
            return
        self._refusal = refusal
        if off:
            text = "sending by flows is switched off for this organisation. The connection waits and asks again once a minute"
            log(self._logger, "warning", refusal, text)
        else:
            text = (
                "Clikgate refused the API key for the messages connection. It needs the scope messages:send. "
                "The connection waits until the key works"
            )
            log(self._logger, "error", refusal, text)

    def unreachable(self) -> None:
        log(self._logger, "warning", "messages_connection_failed", "Clikgate can't be reached. No messages come in; trying again")


def _lease_text(requester: Any, prepared: Any, response: RawResponse) -> str:
    answer, error, _delay = requester.decide(0, prepared, response)
    if answer is None:
        raise error
    text: str = answer.body.decode("utf-8", "replace")
    return text


class MessagesConnection(_Turns):
    """The connection of :class:`clikgate.Clikgate`."""

    def __init__(
        self,
        *,
        requester: Requester,
        declare: Callable[[str], Any],
        handle: Callable[[str, Any], Callable[[], None]],
        released: Callable[[], None],
        **turns: Any,
    ) -> None:
        super().__init__(**turns)
        self._requester = requester
        self._declare = declare
        #: Takes a request in hand and gives what a thread has to run
        self._handle = handle
        #: Nothing more will be asked over the connection's HTTP client
        self._released = released
        self._places = threading.Condition()
        self._taken = 0
        self._ended = False
        self._loop = LeaseLoop(self, "clikgate-messages", on_exit=self._loop_ended)

    def start(self) -> None:
        self._loop.start()

    def stop(self) -> None:
        """Stops asking. Requests in hand go on."""
        self.closed = True
        with self._places:
            self._places.notify_all()
        self._loop.stop(0.0)
        if not self._loop.started:
            self._loop_ended()

    def _loop_ended(self) -> None:
        with self._places:
            self._ended = True
            idle = self._taken == 0
        if idle:
            self._released()

    def _lease(self, free: int) -> str:
        prepared = self._requester.prepare(self._lease_request(free))
        try:
            fetch = httpx_fetch(self._requester.client)
            response = fetch(prepared.url, "POST", prepared.headers, prepared.body, prepared.timeout, max_bytes=_MAX_LEASE_BYTES)
        except (httpx.TimeoutException, TimeoutError):
            raise _timeout_error(prepared.timeout) from None
        except (httpx.HTTPError, OSError, ResponseTooLarge) as error:
            raise _network_error(error) from None
        return _lease_text(self._requester, prepared, RawResponse(response.status, response.headers, response.body))

    def turn(self) -> int:
        """One turn: declares when it is due, waits for a free place, asks, and hands out what came back."""
        if self._is_declare_due():
            try:
                self._declare(self.worker_id)
            except ClikgateError as error:
                if self._declare_failed(error):
                    raise
            except Exception:
                self._declare_due = True
                raise
            self._declared()
        with self._places:
            while not self.closed and not self._has_room(self._taken):
                self._places.wait(1.0)
            free = self._concurrency - self._taken
        if self.closed:
            return 0
        requests = self._read(self._lease(free), free)
        for leased in requests:
            work = self._handle(leased["lease_id"], leased.get("request"))
            with self._places:
                self._taken += 1
            try:
                threading.Thread(target=self._one, args=(work,), name="clikgate-message", daemon=True).start()
            except RuntimeError:  # no thread can be made: one after another, then
                self._one(work)
        return len(requests)

    def _one(self, work: Callable[[], None]) -> None:
        try:
            work()
        finally:
            with self._places:
                self._taken -= 1
                last = self._ended and self._taken == 0
                self._places.notify_all()
            if last:
                self._released()


class AsyncMessagesConnection(_Turns):
    """The connection of :class:`clikgate.AsyncClikgate`: tasks of the event loop that ``connect()`` was called on."""

    def __init__(
        self,
        *,
        requester: AsyncRequester,
        declare: Callable[[str], Awaitable[Any]],
        handle: Callable[[str, Any], asyncio.Task[Any]],
        random: Callable[[], float],
        **turns: Any,
    ) -> None:
        super().__init__(**turns)
        self._requester = requester
        self._declare = declare
        self._handle = handle
        self._random = random
        self._places: Set[asyncio.Task[Any]] = set()
        self._task: Optional[asyncio.Task[None]] = None

    def start(self) -> None:
        self._task = asyncio.get_running_loop().create_task(self._run(), name="clikgate-messages")

    def stop(self) -> None:
        """Stops asking. Requests in hand go on."""
        self.closed = True
        if self._task is not None and not self._task.done():
            with contextlib.suppress(RuntimeError):  # its loop is closed
                self._task.cancel()

    async def _run(self) -> None:
        pacing = LeasePacing(self, self._random)  # type: ignore[arg-type]  # its turn is awaited here, not there
        while not self.closed:
            try:
                started = time.monotonic()
                wait = pacing.after_turn(await self.turn(), time.monotonic() - started)
            except Exception as error:
                wait = pacing.after_failure(error)
            if wait:
                await asyncio.sleep(wait / 1000)

    async def _lease(self, free: int) -> str:
        prepared = self._requester.prepare(self._lease_request(free))

        async def read() -> RawResponse:
            timeout = httpx.Timeout(prepared.timeout)
            async with self._requester.client.stream(
                "POST", prepared.url, headers=prepared.headers, content=prepared.body, timeout=timeout, follow_redirects=False
            ) as response:
                chunks: List[bytes] = []
                size = 0
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > _MAX_LEASE_BYTES:
                        raise ResponseTooLarge("response too large")
                    chunks.append(chunk)
                return RawResponse(response.status_code, {k.lower(): v for k, v in response.headers.items()}, b"".join(chunks))

        try:
            response = await asyncio.wait_for(read(), prepared.timeout)
        except (httpx.TimeoutException, asyncio.TimeoutError):
            raise _timeout_error(prepared.timeout) from None
        except (httpx.HTTPError, OSError, ResponseTooLarge) as error:
            raise _network_error(error) from None
        return _lease_text(self._requester, prepared, response)

    async def turn(self) -> int:
        """One turn: declares when it is due, waits for a free place, asks, and hands out what came back."""
        if self._is_declare_due():
            try:
                await self._declare(self.worker_id)
            except ClikgateError as error:
                if self._declare_failed(error):
                    raise
            except BaseException:
                self._declare_due = True
                raise
            self._declared()
        while not self._has_room(len(self._places)):
            if self._places:
                await asyncio.wait(self._places, timeout=1.0, return_when=asyncio.FIRST_COMPLETED)
            else:
                await asyncio.sleep(1.0)
        free = self._concurrency - len(self._places)
        requests = self._read(await self._lease(free), free)
        for leased in requests:
            place = self._handle(leased["lease_id"], leased.get("request"))
            self._places.add(place)
            place.add_done_callback(self._places.discard)
        return len(requests)
