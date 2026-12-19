"""The loop under every outgoing connection: ask with a long poll, hand out what came back, pace the next turn. It knows
nothing of what is asked for: a connection says what one turn does, what a failure was and what to log.

The loop runs on a daemon thread, so it never keeps a process alive."""

from __future__ import annotations

import contextlib
import math
import random as _random
import threading
import time
from typing import Callable, Optional, Protocol

MIN_POLL_INTERVAL_MS = 1000
MAX_BACKOFF_MS = 30_000
AUTH_BACKOFF_MS = 60_000


def backoff_ms(failures: int, random: float) -> int:
    """Full jitter: a random wait up to 500 ms doubled for each failure in a row, capped at 30 s."""
    return math.floor(random * min(MAX_BACKOFF_MS, 500 << min(failures, 16)))


class LeaseTurns(Protocol):
    """What a connection does in the loop."""

    def turn(self) -> int:
        """One turn. Returns how many requests it was given; raises when Clikgate can't be reached or refuses the call."""

    def idle(self) -> bool:
        """True when there is nothing to ask for now: the loop looks again after a minute."""

    def status_of(self, error: BaseException) -> Optional[int]:
        """The HTTP status Clikgate refused a turn with, or None when it never answered."""

    def refused(self, error: BaseException, first: bool) -> None:
        """A turn was refused with 401 or 403; ``first`` until a turn works again."""

    def unreachable(self) -> None:
        """The third turn in a row failed."""


class LeasePacing:
    """How long to wait after each turn. The thread loop below and an asyncio loop share it."""

    def __init__(self, turns: LeaseTurns, random: Optional[Callable[[], float]] = None) -> None:
        self._turns = turns
        self._random = random or _random.random
        self._failures = 0
        self._refused = False

    def after_turn(self, given: int, elapsed: float) -> int:
        """The wait in milliseconds after a turn that worked and took ``elapsed`` seconds."""
        self._failures = 0
        self._refused = False
        if self._turns.idle():
            return AUTH_BACKOFF_MS
        # An empty answer that came back at once must not turn into a busy loop
        return MIN_POLL_INTERVAL_MS if given == 0 and elapsed * 1000 < MIN_POLL_INTERVAL_MS else 0

    def after_failure(self, error: BaseException) -> int:
        """The wait in milliseconds after a turn that failed."""
        if self._turns.status_of(error) in (401, 403):
            first, self._refused = not self._refused, True
            self._turns.refused(error, first)
            return AUTH_BACKOFF_MS
        self._failures += 1
        if self._failures == 3:
            self._turns.unreachable()
        return backoff_ms(self._failures, self._random())


class LeaseLoop:
    """The turns of one connection, on a daemon thread."""

    def __init__(
        self,
        turns: LeaseTurns,
        name: str,
        sleep: Optional[Callable[[float], None]] = None,
        random: Optional[Callable[[], float]] = None,
        on_exit: Optional[Callable[[], None]] = None,
    ) -> None:
        self._turns = turns
        self._name = name
        self._sleep = sleep
        self._random = random
        self._on_exit = on_exit
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    @property
    def started(self) -> bool:
        return self._thread is not None

    @property
    def stopped(self) -> bool:
        return self._stop.is_set()

    def _wait(self, ms: float) -> None:
        if self._sleep is not None:
            self._sleep(ms / 1000)
        else:
            self._stop.wait(ms / 1000)

    def run(self) -> None:
        """The loop, until :meth:`stop`. Never raises."""
        try:
            self._run()
        finally:
            if self._on_exit is not None:
                with contextlib.suppress(Exception):
                    self._on_exit()

    def _run(self) -> None:
        pacing = LeasePacing(self._turns, self._random)
        while not self._stop.is_set():
            try:
                started = time.monotonic()
                given = self._turns.turn()
                wait = pacing.after_turn(given, time.monotonic() - started)
            except Exception as error:
                if self._stop.is_set():
                    break
                wait = pacing.after_failure(error)
            if wait:
                self._wait(wait)

    def start(self) -> None:
        """Starts the turns on a daemon thread: it never keeps the process alive."""
        if self._thread is not None:
            return
        self._thread = threading.Thread(target=self.run, name=self._name, daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 0.1) -> None:
        """Stops the turns. A poll that is waiting ends by itself; its answer is no longer used."""
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout)
