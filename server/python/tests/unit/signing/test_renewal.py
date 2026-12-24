"""Renewing what was approved: in approval mode a renewal of what this signer signed, with nothing changed but its
end, is signed without a second approval. Anything else about it waits for a person like any request."""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

import pytest

pytest.importorskip("cryptography")

from clikgate.signing._core.approval import renews_what_was_signed
from clikgate.signing._core.canonical import canonicalize
from clikgate.signing._core.engine import SigningConfigurationError, SigningLogger, create_signer
from clikgate.signing._core.request import read_renews, read_request
from clikgate.signing._core.signature import sign_document

from .vectors import key, vectors

LIVE = key("ed25519 live key 1")
NOW: int = vectors("requests.json")["now"]
ORG = "org_01JE0000000000000000000000"
DAY = 86400


class Lines(SigningLogger):
    def __init__(self) -> None:
        self.lines: List[Tuple[str, str, str]] = []

    def info(self, message: str, code: str) -> None:
        self.lines.append(("info", message, code))

    def warn(self, message: str, code: str) -> None:
        self.lines.append(("warn", message, code))

    def error(self, message: str, code: str) -> None:
        self.lines.append(("error", message, code))

    def debug(self, message: str, code: str, fields: Any = None) -> None:
        self.lines.append(("debug", message, code))


def document(not_after: Optional[int], **change: Any) -> str:
    return canonicalize(
        {
            "v": 1,
            "type": "inapp_message",
            "org": ORG,
            "mode": "live",
            "apps": "all",
            "message_id": "iam_1",
            "version": 3,
            "variant": None,
            "preview": False,
            "not_before": None,
            "not_after": not_after,
            **change,
            "message": {
                "schema_version": 1,
                "content": {"schema_version": 1, "root": {"id": "r", "type": "container", "children": []}},
                "translations": {},
                "assets": {},
                "links": {},
            },
        }
    )


def request(documents: List[str], **change: Any) -> Dict[str, Any]:
    return {
        "protocol": 1,
        "id": "sgr_1",
        "purpose": "publish",
        "organization_id": ORG,
        "mode": "live",
        "created_at": NOW,
        "expires_at": NOW + 900,
        "publisher": {"type": "user", "email": "ada@payease.com", "role": "marketing"},
        "approver": None,
        "documents": documents,
        "info": {"reason": "renewal"},
        **change,
    }


BEFORE = document(NOW + 10 * DAY)
AFTER = document(NOW + 40 * DAY)


def proof(text: str = BEFORE) -> Dict[str, Any]:
    return {"documents": [text], "signatures": [[dict(sign_document(LIVE.signing_key, "inapp-message", text.encode("utf-8")))]]}


def signer(rules: Dict[str, Any], asked: List[Any], logger: SigningLogger, clock: Optional[List[int]] = None) -> Any:
    def approve(view: Any) -> Any:
        asked.append(view)
        return "pending"

    made = create_signer(
        {
            "key": LIVE.secret_text,
            "rules": rules,
            "approve": approve,
            "env": {},
            "now": lambda: (clock[0] if clock is not None else NOW) * 1000,
            "logger": logger,
        }
    )
    assert made is not None
    return made


def test_a_renewal_of_unchanged_content_is_signed_without_the_approver() -> None:
    lines = Lines()
    asked: List[Any] = []
    made = signer({"mode": "approval"}, asked, lines)
    response = made.handle(request([AFTER], renews=proof()))
    assert response["status"] == "signed"
    assert asked == []
    told = [line for line in lines.lines if line[2] == "signing_renewed_unchanged"]
    assert len(told) == 1
    assert told[0][0] == "info"
    assert "sgr_1" in told[0][1]
    for _level, message, _code in lines.lines:
        assert "inapp_message" not in message
        assert LIVE.secret_text not in message
        assert LIVE.public_key.key_id not in message
    # The same request without what it renews waits, and then the approver is asked
    assert made.handle(request([AFTER]))["status"] == "held"
    assert len(asked) == 1


def test_the_switch_in_settings_given_in_code() -> None:
    for given, status in ((False, "held"), (True, "signed"), (None, "signed")):
        rules: Dict[str, Any] = {"mode": "approval"}
        if given is not None:
            rules["approval"] = {"renew_unchanged": given}
        made = signer(rules, [], Lines())
        assert made.handle(request([AFTER], renews=proof()))["status"] == status
        assert made.rules.approval_renew_unchanged is (True if given is None else given)
    with pytest.raises(SigningConfigurationError):
        create_signer(
            {"key": LIVE.secret_text, "rules": {"mode": "approval", "approval": {"renew_unchanged": "no"}}, "env": {}, "logger": Lines()}
        )


def test_a_signature_that_ran_out_a_second_ago_renews_nothing() -> None:
    clock = [NOW]
    made = signer({"mode": "approval"}, [], Lines(), clock)
    body = request([AFTER], renews=proof(), expires_at=NOW + 20 * DAY)
    clock[0] = NOW + 10 * DAY - 1
    assert made.handle({**body, "id": "sgr_a"})["status"] == "signed"
    clock[0] = NOW + 10 * DAY
    assert made.handle({**body, "id": "sgr_b"})["status"] == "held"


def test_what_a_renewal_brings_is_read_strictly_and_never_refuses_the_request() -> None:
    signature = {"kid": "k", "sig": "s"}
    assert read_renews({"documents": ["a"], "signatures": [[signature]]}, 1) == {"documents": ["a"], "signatures": [[signature]]}
    wrong: Tuple[Any, ...] = (
        None,
        7,
        "x",
        [],
        {},
        {"documents": ["a"]},
        {"documents": "a", "signatures": [[signature]]},
        {"documents": ["a"], "signatures": [signature]},
        {"documents": ["a"], "signatures": [[]]},
        {"documents": ["a"], "signatures": [[{"kid": 1, "sig": "s"}]]},
        {"documents": ["a", "b"], "signatures": [[signature], [signature]]},
        {"documents": ["a"], "signatures": [[signature] * 9]},
    )
    for value in wrong:
        assert read_renews(value, 1) is None
    read, _id, reason = read_request(request([AFTER], renews={"documents": 7}))
    assert reason is None
    assert read is not None
    assert read["renews"] is None


def test_the_proof_is_held_to_the_keys_the_purpose_and_the_clock() -> None:
    read, _id, _reason = read_request(request([AFTER], renews=proof()))
    assert read is not None
    assert renews_what_was_signed(read, [LIVE.public_key], NOW) is True
    assert renews_what_was_signed(read, [], NOW) is False
    assert renews_what_was_signed(read, [key("ed25519 live key 2").public_key], NOW) is False
    assert renews_what_was_signed(read, [LIVE.public_key], NOW + 10 * DAY) is False
    for purpose in ("preview", "withdraw", "settings", "setup_check"):
        assert renews_what_was_signed({**read, "purpose": purpose}, [LIVE.public_key], NOW) is False
    assert renews_what_was_signed({**read, "renews": None}, [LIVE.public_key], NOW) is False
