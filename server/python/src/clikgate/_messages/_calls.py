"""Calling the application's functions, each within a time limit. A function that is too slow is left behind: it may go on,
what it returns is no longer used. What a function raises never leaves here, only the name of its class: the message of an
exception can hold an address."""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import inspect
import queue
import re
import sys
import threading
from typing import Any, Awaitable, Callable, NamedTuple, Optional, Set

from clikgate._errors import local_error

#: Functions that were left behind and still run. At this many, the connection takes nothing new in
MAX_HUNG = 50
_CLASS_NAME = re.compile("[A-Za-z0-9_]{1,60}")


class Called(NamedTuple):
    """What became of a call: its value, or why there is none."""

    ok: bool
    value: Any = None
    why: str = ""


def _raised(error: BaseException) -> Called:
    name = type(error).__name__
    return Called(False, why=f"raised {name if _CLASS_NAME.fullmatch(name) else 'an exception'}")


def _slow(limit: float) -> Called:
    return Called(False, why=f"took longer than {limit:g} s")


def is_async(fn: Any) -> bool:
    return inspect.iscoroutinefunction(fn) or inspect.iscoroutinefunction(getattr(fn, "__call__", None))  # noqa: B004


def check_function(fn: Any, allow_async: bool) -> None:
    if not callable(fn):
        raise local_error("invalid_argument", "Give a function.", "fn")
    if not allow_async and is_async(fn):
        raise local_error("invalid_argument", "Clikgate takes plain functions here. Use AsyncClikgate for async functions.", "fn")


def _close_database_connections() -> None:
    """Django opens a database connection for each thread, and closes it at the end of a web request only."""
    database = sys.modules.get("django.db")
    if database is not None:
        with contextlib.suppress(Exception):
            database.connections.close_all()


class _Job:
    __slots__ = ("abandoned", "args", "context", "fn", "notify", "result")

    def __init__(self, fn: Callable[..., Any], args: Any, notify: Callable[[], None]) -> None:
        self.fn = fn
        self.args = args
        self.notify = notify
        self.context = contextvars.copy_context()
        self.result: Optional[Called] = None
        self.abandoned = False


class Hung:
    """How many functions were left behind and still run."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.count = 0


class Caller:
    """A helper thread that runs the functions for one message, one after another. A daemon: it never keeps a process
    alive."""

    def __init__(self, hung: Hung) -> None:
        self._hung = hung
        self._jobs: Optional[queue.SimpleQueue[Optional[_Job]]] = None

    def ready(self) -> None:
        """Starts the thread. Raises ``RuntimeError`` when there can't be one (the interpreter is going away)."""
        if self._jobs is not None:
            return
        jobs: queue.SimpleQueue[Optional[_Job]] = queue.SimpleQueue()
        threading.Thread(target=self._run, args=(jobs,), name="clikgate-messages-call", daemon=True).start()
        self._jobs = jobs

    def _run(self, jobs: queue.SimpleQueue[Optional[_Job]]) -> None:
        ran = False
        while True:
            job = jobs.get()
            if job is None:
                break
            ran = True
            try:
                result = Called(True, job.context.run(job.fn, *job.args))
            except BaseException as error:
                result = _raised(error)
            with self._hung.lock:
                job.result = result
                if job.abandoned:
                    self._hung.count -= 1
            job.notify()
            # Nothing of a message stays here while the thread waits for the next one
            del job, result
        if ran:
            _close_database_connections()

    def post(self, fn: Callable[..., Any], args: Any, notify: Callable[[], None]) -> _Job:
        self.ready()
        assert self._jobs is not None
        job = _Job(fn, args, notify)
        self._jobs.put(job)
        return job

    def leave(self, job: _Job) -> Optional[Called]:
        """The time is up: the function is left behind with its thread, unless it just finished."""
        with self._hung.lock:
            if job.result is not None:
                return job.result
            job.abandoned = True
            self._hung.count += 1
        self.close()
        return None

    def close(self) -> None:
        """The thread ends after what it is doing."""
        jobs, self._jobs = self._jobs, None
        if jobs is not None:
            jobs.put(None)

    def call(self, fn: Callable[..., Any], args: Any, limit: float) -> Called:
        """Calls a function, and waits at most ``limit`` seconds for it. Never raises."""
        done = threading.Event()
        try:
            job = self.post(fn, args, done.set)
        except RuntimeError:
            return Called(False, why="could not be called")
        result = job.result if done.wait(limit) else self.leave(job)
        if result is None:
            return _slow(limit)
        if result.ok and inspect.isawaitable(result.value):
            if inspect.iscoroutine(result.value):
                result.value.close()
            return Called(False, why="returned an awaitable, which needs AsyncClikgate")
        return result


_tasks: Set[asyncio.Task[Any]] = set()


def keep(task: asyncio.Task[Any]) -> None:
    """asyncio itself holds a task by a weak reference only."""
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def _guarded(awaitable: Awaitable[Any]) -> Called:
    try:
        return Called(True, await awaitable)
    except (Exception, SystemExit) as error:
        return _raised(error)


async def _await(awaitable: Awaitable[Any], limit: float, shown: float) -> Called:
    task = asyncio.ensure_future(_guarded(awaitable))
    keep(task)
    try:
        await asyncio.wait({task}, timeout=max(0.0, limit))
    finally:
        # Asked to stop, and not waited for: a function may refuse to
        if not task.done():
            task.cancel()
    if not task.done():
        return _slow(shown)
    return Called(False, why="was cancelled") if task.cancelled() else task.result()


async def call_async(caller: Caller, fn: Callable[..., Any], args: Any, limit: float) -> Called:
    """Calls an async function on the loop, and a plain one on the helper thread, so that it doesn't hold the loop up.
    Never raises, but for the caller's own cancellation."""
    loop = asyncio.get_running_loop()
    until = loop.time() + limit
    if is_async(fn):
        try:
            made = fn(*args)
        except Exception as error:
            return _raised(error)
        return await _await(made, limit, limit)

    done = asyncio.Event()

    def notify() -> None:
        with contextlib.suppress(RuntimeError):  # the loop is closed
            loop.call_soon_threadsafe(done.set)

    try:
        job = caller.post(fn, args, notify)
    except RuntimeError:
        return Called(False, why="could not be called")
    try:
        await asyncio.wait_for(done.wait(), limit)
        result = job.result
    except asyncio.TimeoutError:
        result = caller.leave(job)
    if result is None:
        return _slow(limit)
    if result.ok and inspect.isawaitable(result.value):
        return await _await(result.value, until - loop.time(), limit)
    return result
