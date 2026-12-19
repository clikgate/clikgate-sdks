"""The text rules on a message's content (conformance/vectors/message-content-cases.json) and filling, next to what the
conformance suite covers."""

from __future__ import annotations

import json
import time
import traceback
from decimal import Decimal
from pathlib import Path
from typing import Any, Dict, List, Optional

import pytest

from clikgate import Clikgate, FillVariable, InvalidRequestError, MissingVariablesError
from clikgate._messages._content import refused_content
from clikgate._messages._fill import fill
from clikgate._messages._request import read_request
from clikgate.signing._core.rules_file import load_rules

_FILE = json.loads((Path(__file__).resolve().parents[4] / "conformance" / "vectors" / "message-content-cases.json").read_text("utf-8"))


def check(item: Dict[str, Any]) -> Optional[str]:
    request = read_request(
        {
            "id": "srq_1",
            "protocol": 1,
            "livemode": False,
            "channel": item["channel"],
            "customer_id": "user_1",
            "expires_at": "2030-01-01T00:00:00Z",
            "variable_style": item["variable_style"],
            "variables": item["variables"],
            item["channel"]: item["content"],
        }
    )
    assert request is not None, f"{item.get('id')} can be read"
    texts, html, deep_link = request.parts()
    return refused_content(load_rules(_FILE["settings"][item["settings"]]), texts, html, deep_link, request.variables, request.style)


def test_the_shared_content_cases() -> None:
    wrong = [f"{item['id']}: {check(item)}, not {item['code']}" for item in _FILE["cases"] if check(item) != item["code"]]
    assert wrong == []
    assert len(_FILE["cases"]) >= 90


def test_the_text_rules_take_a_long_email_in_reasonable_time() -> None:
    row = '<table><tr><td style="color:#333">Hi {{first_name}}, your order number 12 is on its way &amp; will be there soon.</td></tr></table>'
    base: Dict[str, Any] = {"channel": "email", "variable_style": "{{ }}"}
    base["variables"] = [{"name": "first_name", "source": "server", "kind": "text", "fallback": "there"}]
    started = time.monotonic()
    assert check({**base, "settings": "own", "content": {"subject": "Hello", "html": row * 800}}) is None
    assert time.monotonic() - started < 8
    # Markup that is never closed is read once, not again from every place it starts at
    for piece in ("<", "<a ", "<!--", '<a href="', "&#", "{{", "<style>", "\x01", "://", "<a x="):
        started = time.monotonic()
        check({**base, "settings": "built_in", "content": {"subject": "Hello", "html": piece * 20_000}})
        assert time.monotonic() - started < 5, piece


TEXT: FillVariable = {"name": "first_name"}


def one(value: Any, format: str = "text") -> str:
    return fill("{{first_name}}", {"first_name": value}, [{"name": "first_name", "fallback": "-"}], "{{ }}", format)


def test_fill_takes_texts_and_whole_numbers_only() -> None:
    assert one(12) == "12"
    assert one(-3) == "-3"
    assert one(12345678901234567890) == "12345678901234567890"
    for value in (
        1.5,
        float("nan"),
        float("inf"),
        Decimal("12"),
        True,
        False,
        [],
        ["a"],
        {},
        b"a",
        object(),
        lambda: "a",
        10**5000,
        -(10**5000),
    ):
        assert one(value) == "-", type(value).__name__
    assert fill("{{first_name}}", None, [{"name": "first_name", "fallback": ""}], "{{ }}", "text") == ""


class Safe(str):
    """As a template engine's "already safe" text: it changes what the methods of a text give back."""

    def __str__(self) -> str:
        return "<b>other</b>"

    def __html__(self) -> str:
        return "<b>other</b>"

    def replace(self, *_args: Any) -> str:
        return self

    def strip(self, *_args: Any) -> str:
        return self


class Number(int):
    def __repr__(self) -> str:
        return "<b>7</b>"

    __str__ = __repr__


def test_fill_takes_the_plain_text_of_a_text_that_says_it_is_safe() -> None:
    assert one(Safe("<i>Ada</i>"), "html") == "&lt;i&gt;Ada&lt;/i&gt;"
    assert one(Number(7), "html") == "7"
    assert fill("{{a}}", {}, [{"name": "a", "fallback": Safe("<i>")}], "{{ }}", "html") == "&lt;i&gt;"


def test_what_cleaning_removes_must_not_hide_a_link() -> None:
    for value in (
        "www\u202e.bad.example",
        "https:\u2066//bad.example",
        "www\x00.bad.example",
        "http:\x85//bad.example",
        "WWW\x7f.bad.example",
        "www\u2028.bad.example",
    ):
        for format in ("html", "text", "line"):
            assert one(value, format) == "-", repr(value)


def test_a_value_that_looks_like_a_variable_or_like_a_pattern_is_text() -> None:
    variables = [{"name": "a"}, {"name": "b"}]
    assert fill("{{a}}{{b}}", {"a": "{{b}}", "b": r"\1\g<0>$&{{a}}"}, variables, "{{ }}", "text") == r"{{b}}\1\g<0>$&{{a}}"
    assert fill("{{a}}b}}", {"a": "{{", "b": "x"}, variables, "{{ }}", "text") == "{{b}}"
    assert fill("%a%b%", {"a": "%", "b": "x"}, variables, "% %", "text") == "%b%"


def test_the_errors_of_fill_hold_names_only() -> None:
    content = "Dear {{first_name}}, your balance is {{balance}} and {{first_name}}"
    with pytest.raises(MissingVariablesError) as caught:
        fill(content, {"first_name": "https://secret.example", "balance": 1.5}, [TEXT, {"name": "balance"}], "{{ }}", "html")
    error = caught.value
    assert error.names == ["first_name", "balance"]
    assert (error.code, error.http_status) == ("missing_variable", None)
    for shown in (str(error), repr(error), "".join(traceback.format_exception_only(type(error), error))):
        assert "secret.example" not in shown
        assert "Dear" not in shown
        assert "1.5" not in shown
    bad: List[Any] = [
        ("format", ("x", {}, [], "{{ }}", None)),
        ("style", ("x", {}, [], "<>", "text")),
        ("content", (5, {}, [], "{{ }}", "text")),
        ("variables", ("x", {}, [{"name": "a", "kind": "html"}], "{{ }}", "text")),
        ("variables", ("x", {}, "ab", "{{ }}", "text")),
    ]
    for param, args in bad:
        with pytest.raises(InvalidRequestError) as refused:
            fill(*args)
        assert (refused.value.code, refused.value.param) == ("invalid_argument", param)


def test_looking_for_links_that_values_make_takes_a_long_content_in_reasonable_time() -> None:
    names = [f"v{i}" for i in range(200)]
    variables = [{"name": name, "fallback": "-"} for name in names]
    every = [f"{{{{{name}}}}}" for name in names]

    def timed(content: str, format: str, values: Dict[str, str]) -> str:
        started = time.monotonic()
        out = fill(content, values, variables, "{{ }}", format)
        took = time.monotonic() - started
        assert took < 10, f"took {took} s"
        return out

    values = {name: ".com" if i % 2 else "bad" for i, name in enumerate(names)}
    assert timed("".join(every) * 40, "html", values) == "-" * 8000
    pieces = " ".join(f"{every[i % 200]}{every[(i * 7 + 1) % 200]}/{i}" for i in range(20_000))
    assert "bad.com" not in timed(pieces, "text", values)
    timed("".join(every), "text", dict.fromkeys(names, "a.b@" * 250))
    timed("<b {{v0}}" * 20_000, "html", values)
    timed("\u3002".join(every), "text", dict.fromkeys(names, "\u05d0\u3002" * 500))


def test_long_runs_of_spaces_take_no_time() -> None:
    started = time.monotonic()
    assert one(f"a{' ' * 2_000_000}b") == "-"
    fill("{{" + " " * 2_000_000, {}, [TEXT], "{{ }}", "text")
    fill("{{ " * 500_000, {}, [TEXT], "{{ }}", "text")
    assert time.monotonic() - started < 3


def test_fill_of_a_client_uses_its_style_and_its_variables() -> None:
    clikgate = Clikgate("cg_test_messagesunit00", shutdown_hooks=False, messages={"variable_style": "*| |*"})
    clikgate.messages.set_variables([{"name": "first_name", "description": "The first name"}])
    link = "https://shop.example/stop?a=1&b=2"
    filled = clikgate.messages.fill(
        "*|first_name|* *|unsubscribe_url|* *|other|*", {"first_name": "A&B", "unsubscribe_url": link}, format="html"
    )
    assert filled == "A&amp;B https://shop.example/stop?a=1&amp;b=2 *|other|*"
    clikgate.close()


def test_a_request_with_half_a_character_cannot_be_read() -> None:
    from .helpers import sms

    assert read_request(sms("srq_1")) is not None
    assert read_request(sms("srq_1", sms={"text": "Hi \ud800"})) is None
    assert read_request(sms("srq_1", expires_at="2099-01-01T00:00:00")) is None
    assert read_request(sms("srq_1", expires_at="2099-02-30T00:00:00Z")) is None
    offset = read_request(sms("srq_1", expires_at="2026-10-26T14:30:00.5+02:30"))
    assert offset is not None
    assert offset.expires == 1793016000.5
