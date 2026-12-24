from __future__ import annotations

import contextlib
import copy
import pickle
from typing import Any, List, Set

import httpx
import pytest

from clikgate import AsyncClikgate, Clikgate, InvalidRequestError

from .conftest import Recorder

API_KEY = "cg_test_leakcheck000000"
IDENTITY_SECRET = "cgis_leakcheck_secret_000000000000"
OTHER_SECRET = "cgis_leakcheck_other_0000000000000"
SECRETS = (API_KEY, IDENTITY_SECRET, OTHER_SECRET)


def _dump(value: Any, seen: Set[int], out: List[str], depth: int = 0) -> None:
    """Every repr, str and attribute value reachable from ``value`` through ``vars()``, slots and containers."""
    if id(value) in seen or depth > 12:
        return
    seen.add(id(value))
    for text in (repr, str):
        with contextlib.suppress(Exception):  # an object that can't be printed can't leak this way
            out.append(text(value))
    if isinstance(value, (str, bytes, int, float, bool, type(None), type)):
        return
    if isinstance(value, dict):
        children: List[Any] = [*value.keys(), *value.values()]
    elif isinstance(value, (list, tuple, set, frozenset)):
        children = list(value)
    else:
        children = list(getattr(value, "__dict__", {}).values())
        for cls in type(value).__mro__:
            for slot in getattr(cls, "__slots__", ()):
                if isinstance(slot, str) and hasattr(value, slot):
                    children.append(getattr(value, slot))
    if type(value).__module__.split(".")[0] != "clikgate" and not isinstance(value, (dict, list, tuple, set, frozenset)):
        return  # the HTTP library's and the standard library's own objects are not walked
    for child in children:
        _dump(child, seen, out, depth + 1)


def _assert_clean(client: Any) -> None:
    out: List[str] = []
    _dump(client, set(), out)
    assert len(out) > 20  # the walk did go below the top level
    for text in out:
        for secret in SECRETS:
            assert secret not in text


def test_dumping_the_whole_client_never_shows_a_secret() -> None:
    rec = Recorder()
    clikgate = Clikgate(
        API_KEY,
        identity_secret=IDENTITY_SECRET,
        identity_secrets={"app_1": OTHER_SECRET},
        http_client=httpx.Client(transport=httpx.MockTransport(rec)),
        shutdown_hooks=False,
    )
    try:
        _assert_clean(clikgate)
        # The secrets still work
        assert clikgate.create_identity_token("user-1")
        assert clikgate.create_identity_token("user-1", app_id="app_1")
        with pytest.raises(Exception):
            pickle.dumps(clikgate)
        with pytest.raises(Exception):
            copy.deepcopy(clikgate)
    finally:
        clikgate.close()


def test_dumping_the_whole_async_client_never_shows_a_secret() -> None:
    rec = Recorder()
    clikgate = AsyncClikgate(
        API_KEY,
        identity_secret=IDENTITY_SECRET,
        identity_secrets={"app_1": OTHER_SECRET},
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(rec)),
        shutdown_hooks=False,
    )
    _assert_clean(clikgate)
    assert clikgate.create_identity_token("user-1", app_id="app_1")


def _client(rec: Recorder) -> Clikgate:
    return Clikgate(API_KEY, http_client=httpx.Client(transport=httpx.MockTransport(rec)), shutdown_hooks=False, private_mode=False)


@pytest.mark.parametrize("key", ["", "two words", "line\r\nbreak", "tab\there", "nul\x00", "del\x7f", "café", "k" * 256])
def test_a_bad_idempotency_key_is_refused_before_anything_is_sent(key: str) -> None:
    rec = Recorder()
    clikgate = _client(rec)
    try:
        with pytest.raises(InvalidRequestError) as caught:
            clikgate.links.create({"destination_url": "https://example.com/a"}, request_options={"idempotency_key": key})
        assert caught.value.code == "invalid_argument"
        assert caught.value.param == "idempotency_key"
        assert caught.value.http_status is None
        assert rec.requests == []
    finally:
        clikgate.close()


def test_the_longest_idempotency_key_is_sent_as_given() -> None:
    rec = Recorder(lambda _r: httpx.Response(201, json={"object": "link", "id": "lnk_1"}))
    clikgate = _client(rec)
    try:
        clikgate.links.create({"destination_url": "https://example.com/a"}, request_options={"idempotency_key": "k" * 255})
        assert rec.requests[0].headers["idempotency-key"] == "k" * 255
    finally:
        clikgate.close()


@pytest.mark.parametrize("dots", [".", ".."])
def test_a_dot_path_id_is_refused_before_anything_is_sent(dots: str) -> None:
    rec = Recorder(lambda _r: httpx.Response(200, json={"object": "link", "id": "lnk_1"}))
    clikgate = _client(rec)
    try:
        with pytest.raises(InvalidRequestError) as caught:
            clikgate.links.get(dots)
        assert caught.value.code == "invalid_argument"
        with pytest.raises(InvalidRequestError):
            clikgate.api.ad_connections.delete_ad_connection(dots)
        assert rec.requests == []
        clikgate.links.get("...")
        assert len(rec.requests) == 1
    finally:
        clikgate.close()


def test_starlette_joins_a_header_sent_on_several_lines() -> None:
    from starlette.requests import Request

    from clikgate.starlette import _joined_headers

    scope = {
        "type": "http",
        "method": "POST",
        "path": "/",
        "headers": [
            (b"x-forwarded-for", b"198.51.100.7"),
            (b"content-type", b"application/json"),
            (b"x-forwarded-for", b"203.0.113.9, 10.0.0.1"),
        ],
    }
    headers = _joined_headers(Request(scope))
    assert headers["x-forwarded-for"] == "198.51.100.7, 203.0.113.9, 10.0.0.1"
    assert headers["content-type"] == "application/json"
