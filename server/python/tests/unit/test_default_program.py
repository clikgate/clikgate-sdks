from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
from typing import Any, Dict, Optional

import httpx
import pytest

from clikgate import (
    AsyncClikgate,
    Clikgate,
    ConflictError,
    EventType,
    InvalidRequestError,
    ReferralAlreadyReferred,
    ReferralProgram,
    webhooks,
)

from .conftest import KEY, Recorder

REFERRER = {"object": "referrer", "id": "rfr_1", "program_id": "rpg_default", "customer_user_id": "user-42", "code": "ADA42"}
PROGRAM: Dict[str, Any] = {
    "object": "referral_program",
    "id": "rpg_1",
    "status": "active",
    "is_default": True,
    "default_for_app_id": None,
    "locked": False,
    "archived_at": None,
    "qualification": None,
    "reward": {"referrer": {"amount_minor": 50000, "currency": "NGN"}},
}


def _client(rec: Recorder) -> Clikgate:
    return Clikgate(KEY, http_client=httpx.Client(transport=httpx.MockTransport(rec)), shutdown_hooks=False, max_retries=0)


def test_default_referrer_posts_to_the_default_programme() -> None:
    rec = Recorder(lambda _r: httpx.Response(201, json=REFERRER))
    c = _client(rec)
    referrer = c.referrals.get_or_create_default_referrer(customer_id="user-42", display_name="Ada")
    assert rec.requests[0].url.path == "/v1/referral-programs/default/referrers"
    assert rec.bodies()[0] == {"customer_user_id": "user-42", "display_name": "Ada"}
    assert referrer["created"] is True
    c.referrals.get_or_create_default_referrer(customer_id="user-42", app_id="app_1")
    assert rec.bodies()[1] == {"customer_user_id": "user-42", "app_id": "app_1"}


def test_empty_app_id_is_refused_locally_and_no_destination_is_a_conflict() -> None:
    body = {"error": {"type": "conflict", "code": "no_destination", "message": "Add your website or app.", "param": "program_id"}}
    rec = Recorder(lambda _r: httpx.Response(409, json=body))
    c = _client(rec)
    with pytest.raises(InvalidRequestError) as local:
        c.referrals.get_or_create_default_referrer(customer_id="user-42", app_id="")
    assert local.value.param == "app_id"
    assert local.value.http_status is None
    assert rec.requests == []
    with pytest.raises(ConflictError) as info:
        c.referrals.get_or_create_default_referrer(customer_id="user-42")
    assert info.value.code == "no_destination"


def test_programme_methods() -> None:
    rec = Recorder(lambda _r: httpx.Response(200, json=PROGRAM))
    c = _client(rec)
    archived: ReferralProgram = c.referrals.archive_program("rpg_1")
    assert (archived.get("reward") or {}).get("referrer", {}).get("amount") == "500.00"
    assert archived["qualification"] is None
    c.referrals.restore_program("rpg_1")
    c.referrals.pause_program("rpg_1")
    c.referrals.resume_program("rpg_1")
    assert [(r.method, r.url.path, r.content) for r in rec.requests] == [
        ("DELETE", "/v1/referral-programs/rpg_1", b""),
        ("POST", "/v1/referral-programs/rpg_1/restore", b""),
        ("POST", "/v1/referral-programs/rpg_1/pause", b""),
        ("POST", "/v1/referral-programs/rpg_1/resume", b""),
    ]
    assert c.referrals.make_default_program("rpg_1")["is_default"] is True
    c.referrals.make_default_program("rpg_1", app_id="app_1")
    assert rec.bodies() == [{}, {"app_id": "app_1"}]


def test_async_default_referrer_and_make_default() -> None:
    rec = Recorder(lambda r: httpx.Response(200, json=PROGRAM if "make-default" in r.url.path else REFERRER))

    async def run() -> None:
        c = AsyncClikgate(KEY, http_client=httpx.AsyncClient(transport=httpx.MockTransport(rec)), shutdown_hooks=False, max_retries=0)
        referrer = await c.referrals.get_or_create_default_referrer(customer_id="user-42", app_id="app_1")
        assert referrer["created"] is False
        program = await c.referrals.make_default_program("rpg_1", app_id="app_1")
        assert program["is_default"] is True
        await c.close(1.0)

    asyncio.run(run())
    assert rec.bodies() == [{"customer_user_id": "user-42", "app_id": "app_1"}, {"app_id": "app_1"}]


def _event(type_: str) -> Any:
    secret = "whsec_unit_default"
    obj = {
        "id": "ref_2",
        "object": "referral",
        "program_id": "rpg_2",
        "referrer_id": "rfr_1",
        "status": "already_referred",
        "reason": "already_referred",
        "winning_referral_id": "ref_1",
        "winning_program_id": "rpg_1",
        "created_at": "2026-11-24T09:00:00Z",
    }
    body = json.dumps(
        {
            "id": "evt_1",
            "object": "event",
            "type": type_,
            "api_version": "2026-10-01",
            "created_at": "x",
            "organization_id": "org_1",
            "livemode": False,
            "data": {"object": obj},
        }
    )
    t = 1_793_016_000
    sig = hmac.new(secret.encode(), f"{t}.{body}".encode(), hashlib.sha256).hexdigest()
    return webhooks.verify(body, f"t={t},v1={sig}", secret, now=t)


def test_as_already_referred() -> None:
    event = _event(EventType.REFERRAL_ALREADY_REFERRED)
    attempt: Optional[ReferralAlreadyReferred] = event.as_already_referred()
    assert attempt is not None
    assert attempt["winning_program_id"] == "rpg_1"
    referral = event.as_referral()
    assert referral is not None
    assert referral["status"] == "already_referred"
    assert _event(EventType.REFERRAL_QUALIFIED).as_already_referred() is None
