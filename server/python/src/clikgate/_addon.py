"""Shared by the framework add-ons (SPEC section 17)."""

from __future__ import annotations

import contextlib
import threading
from typing import Any, Callable, Optional, Union

from ._click_ids import ClickIds, click_ids

Client = Any  # Clikgate | AsyncClikgate (kept loose: the add-ons import no framework at module level)


def helpers_for(client: Optional[Client]) -> ClickIds:
    return client.click_ids if client is not None else click_ids


def warm_config(client: Optional[Client]) -> None:
    """Learn the organisation's ``click_id_param`` in the background; never blocks a request (SPEC 17)."""
    if client is None or getattr(client, "_clikgate_warmed", False):
        return
    try:
        client._clikgate_warmed = True
        config = getattr(client, "config", None)
        if config is None:
            return
        import inspect

        if inspect.iscoroutinefunction(config):
            import asyncio

            with contextlib.suppress(RuntimeError):
                asyncio.get_running_loop().create_task(config())
            return
        threading.Thread(target=_quiet, args=(config,), name="clikgate-config", daemon=True).start()
    except Exception:
        pass


def _quiet(fn: Any) -> None:
    with contextlib.suppress(Exception):
        fn()


Consent = Union[bool, Callable[[Any], bool], None]
"""An add-on's ``consent`` option (SPEC 13.2): a boolean, or a function of the request returning one."""


def consent_for(consent: Consent, request: Any) -> Optional[bool]:
    """The ``consent`` option for one request (``None``: the edge rule)."""
    return bool(consent(request)) if callable(consent) else consent


def capture(helpers: ClickIds, request: Any, consent: Optional[bool] = None) -> tuple[Optional[str], bool]:
    """The click ID from the request, and whether it should be persisted: it came from the query string and the
    cookie may be written (SPEC 13.2)."""
    click_id = helpers.from_request(request, consent=consent)
    from_query = click_id is not None and helpers.from_query(request) == click_id and helpers.cookie_allowed(request, consent)
    return click_id, from_query


CookieDays = Union[int, float]
