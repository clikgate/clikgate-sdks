"""FastAPI add-on: the Starlette middleware and the ``click_id`` and ``installation`` dependencies (see
:mod:`clikgate.starlette`).

Example::

    from clikgate.fastapi import ClikgateMiddleware, click_id
    app.add_middleware(ClikgateMiddleware, client=clikgate)
"""

from .starlette import (
    ClikgateMiddleware,
    approvals_endpoint,
    click_id,
    click_id_with,
    installation,
    keep_endpoint,
    messages_endpoint,
    signing_endpoint,
)

__all__ = [
    "ClikgateMiddleware",
    "approvals_endpoint",
    "click_id",
    "click_id_with",
    "installation",
    "keep_endpoint",
    "messages_endpoint",
    "signing_endpoint",
]
