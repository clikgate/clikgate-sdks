"""Rich push from your own server (SPEC 42): the shared vectors, the helper and the printed form."""

from __future__ import annotations

import json
from dataclasses import asdict
from pathlib import Path
from typing import Any, Dict

import pytest

import clikgate
from clikgate._messages._fill import Filler
from clikgate._messages._request import filled_content, read_request, to_message
from clikgate._messages._rich import values_json
from clikgate._messages._types import PushContent, PushMessage, RichPush

VECTORS = json.loads((Path(__file__).parents[4] / "conformance" / "vectors" / "rich-push-cases.json").read_text("utf-8"))


def test_there_are_cases() -> None:
    assert len(VECTORS["cases"]) >= 30


@pytest.mark.parametrize("case", VECTORS["cases"], ids=[c["id"] for c in VECTORS["cases"]])
def test_vector(case: Dict[str, Any]) -> None:
    request = read_request(case["request"])
    assert request is not None
    filler = Filler(request.variables, case["values"], request.style)
    content = filled_content(request, filler)
    assert filler.missing == []
    assert isinstance(content, PushContent)
    assert (None if content.rich is None else asdict(content.rich)) == case["rich"]
    message = to_message(request, None, content)
    assert clikgate.rich_push_data(message) == case["helper"]


def test_values_json_is_written_by_hand() -> None:
    assert values_json({"reward_amount": 'a"b\\c é <&/>', "ends_at": 5}) == '{"ends_at":5,"reward_amount":"a\\"b\\\\c é <&/>"}'


def test_a_plain_push_has_no_rich_data() -> None:
    plain = PushMessage(
        id="srq_1",
        channel="push",
        customer_id="c",
        livemode=False,
        flow_id=None,
        step_id=None,
        purpose=None,
        expires_at="2026-10-27T11:59:00Z",
        contact=None,
        push=PushContent(app_id=None, title="Hi", body="Hi", image_url=None, deep_link=None),
    )
    assert plain.push.rich is None
    assert clikgate.rich_push_data(plain) is None


def test_values_are_never_printed() -> None:
    rich = RichPush(
        design_id="iam_1",
        version=1,
        variant=None,
        group="pug_1",
        template="countdown",
        android_data=True,
        values={"reward_amount": "secret amount"},
        expires_at=None,
    )
    push = PushContent(app_id=None, title="Hi", body="Hi", image_url=None, deep_link=None, rich=rich)
    for shown in (repr(rich), str(rich), str(push), repr(push)):
        assert "secret" not in shown
