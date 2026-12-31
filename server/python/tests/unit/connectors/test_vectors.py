"""conformance/vectors/message-connector-cases.json: what each connector asks its provider and what it makes of the answer.
Nothing is sent: the HTTP call is a stand-in, the mail server runs on this machine, and every key is made here."""

from __future__ import annotations

import base64
import json
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict, Iterator, List
from urllib.parse import parse_qsl

import httpx
import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa, utils

from clikgate import ConfigurationError
from clikgate._messages._note import note_of
from clikgate._messages._types import EmailContent, EmailMessage, PushContent, PushMessage, RichPush, SmsContent, SmsMessage
from clikgate.connectors import _email, _push, _sms, _smtp
from clikgate.connectors._common import Seams
from clikgate.connectors._http import Answer, Ask, NoAnswer

CONFORMANCE = Path(__file__).resolve().parents[4] / "conformance"
FILE = json.loads((CONFORMANCE / "vectors" / "message-connector-cases.json").read_text(encoding="utf-8"))
NOW = FILE["now_ms"] / 1000
RSA = rsa.generate_private_key(65537, 2048)
P256 = ec.generate_private_key(ec.SECP256R1())
_AS_PEM = (serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
PEM = {"rsa": RSA.private_bytes(*_AS_PEM).decode(), "p256": P256.private_bytes(*_AS_PEM).decode()}
SECRETS = ["made-up", "madeup", "PRIVATE KEY", PEM["rsa"][40:80], PEM["p256"][40:80]]
MAKERS: Dict[str, Any] = {
    "fcm": _push.make_fcm,
    "apns": _push.make_apns,
    "sendgrid": _email.make_sendgrid,
    "brevo": _email.make_brevo,
    "ses": _email.make_ses,
    "termii": _sms.make_termii,
    "infobip": _sms.make_infobip,
    "africas_talking": _sms.make_africas_talking,
    "twilio": _sms.make_twilio,
}


def prepared(value: Any) -> Any:
    if isinstance(value, list):
        return [prepared(item) for item in value]
    if not isinstance(value, dict):
        return value
    if "$key" in value:
        return PEM[value["$key"]]
    if "json_text" in value:
        return json.dumps(prepared(value["json_text"]))
    return {name: prepared(item) for name, item in value.items()}


def message_of(wire: Dict[str, Any]) -> Any:
    channel = wire["channel"]
    message, content = {
        "email": (EmailMessage, EmailContent),
        "sms": (SmsMessage, SmsContent),
        "push": (PushMessage, PushContent),
    }[channel]
    fields = dict(wire[channel])
    if isinstance(fields.get("rich"), dict):
        fields["rich"] = RichPush(**fields["rich"])
    return message(**{**wire, channel: content(**fields)})


def check_jwt(text: str, want: Dict[str, Any], where: str) -> None:
    prefix = want.get("prefix", "")
    assert text.startswith(prefix), where
    parts = text[len(prefix) :].split(".")
    header, claims, signature = (base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)) for part in parts)
    assert json.loads(header) == want["header"], where
    assert json.loads(claims) == want["claims"], where
    signed = ".".join(parts[:2]).encode()
    # Raises when the signature is wrong
    if want["header"]["alg"] == "RS256":
        RSA.public_key().verify(signature, signed, padding.PKCS1v15(), hashes.SHA256())
    else:
        assert len(signature) == 64, where
        der = utils.encode_dss_signature(int.from_bytes(signature[:32], "big"), int.from_bytes(signature[32:], "big"))
        P256.public_key().verify(der, signed, ec.ECDSA(hashes.SHA256()))


def same(got: Any, want: Any, where: str) -> None:
    if isinstance(want, dict):
        if "$regex" in want:
            assert re.search(want["$regex"], got), where
        elif "$jwt" in want:
            check_jwt(got, want["$jwt"], where)
        elif "json_text" in want:
            assert json.loads(got) == want["json_text"], where
        else:
            assert isinstance(got, dict), where
            assert sorted(got) == sorted(want), where
            for name, inner in want.items():
                same(got[name], inner, f"{where}.{name}")
    elif isinstance(want, list):
        assert isinstance(got, list), where
        assert len(got) == len(want), where
        for i, inner in enumerate(want):
            same(got[i], inner, f"{where}[{i}]")
    else:
        assert type(got) is type(want), where
        assert got == want, where


def check_outcome(got: Any, case: Dict[str, Any]) -> None:
    """The outcome as it goes over the wire, and that nobody's data is in what is logged."""
    wire = {name: value for name, value in vars(got).items() if value is not None and not name.startswith("_")}
    assert wire == case["outcome"], case["id"]
    assert note_of(got) == case["log"], f"{case['id']}: the note"
    if case["log"] is not None:
        assert case["log"] not in repr(got), f"{case['id']}: the note is out of sight"


@pytest.mark.parametrize("connector", [*MAKERS, "smtp"])
def test_options_what_is_wrong_is_found_at_once_and_no_value_is_shown(connector: str) -> None:
    def never(_ask: Ask) -> Answer:
        raise AssertionError("no call")

    sets = [item for item in FILE["options"] if item["connector"] == connector]
    assert len(sets) >= 10
    for item in sets:
        where = f"{connector} {str(item['options'])[:200]}"
        options = prepared(item["options"])

        def make(options: Dict[str, Any] = options) -> Any:
            return _smtp.make_smtp(options) if connector == "smtp" else MAKERS[connector](options, Seams(never))

        if item["error"] is None:
            made = make()
            assert callable(made), where
            assert not [secret for secret in SECRETS if secret in repr(made)], where
            continue
        with pytest.raises(ConfigurationError) as caught:
            make()
        assert caught.value.code == "invalid_option", where
        assert caught.value.param == item["error"], where
        shown = f"{caught.value!r} {caught.value} {vars(caught.value)}"
        assert not [text for text in [*SECRETS, "evil", "mauve", "Bcc"] if text in shown], where


@pytest.mark.parametrize("connector", list(MAKERS))
def test_every_case(connector: str) -> None:
    cases = [case for case in FILE["cases"] if case["connector"] == connector]
    assert len(cases) >= 20
    for case in cases:
        left: List[Dict[str, Any]] = list(case["exchanges"])

        def exchange(ask: Ask, left: List[Dict[str, Any]] = left, case: Dict[str, Any] = case) -> Answer:
            assert left, f"{case['id']}: a call too many to {ask.url}"
            step = left.pop(0)
            request = step["request"]
            assert request["method"] == "POST"
            assert ask.url == request["url"], case["id"]
            assert 0 < ask.timeout <= 15
            headers = {name.lower(): value for name, value in ask.headers.items()}
            for name, want in request["headers"].items():
                assert name in headers, f"{case['id']}: {name}"
                same(headers[name], want, f"{case['id']}: {name}")
            if "json" in request:
                same(json.loads(ask.body), request["json"], case["id"])
            else:
                same(dict(parse_qsl(ask.body.decode("ascii"), keep_blank_values=True)), request["form"], case["id"])
            if "fail" in step:
                raise NoAnswer(step["fail"])
            answer = step["answer"]
            text = json.dumps(answer["json"]) if "json" in answer else answer.get("text", "")
            return Answer(answer["status"], {name.lower(): value for name, value in answer.get("headers", {}).items()}, text)

        gone: List[str] = []

        def on_invalid_token(found: _push.InvalidToken, gone: List[str] = gone) -> None:
            assert (found.customer_id, found.app_id) == ("user_8841", "app_1")
            assert found.token not in repr(found)
            assert "user_8841" not in repr(found)
            gone.append(found.token)
            raise RuntimeError("the application failed")

        options = prepared(case["options"])
        if connector in ("fcm", "apns"):
            options["on_invalid_token"] = on_invalid_token
        send = MAKERS[connector](options, Seams(exchange, lambda: NOW))
        got = None
        for _ in range(case.get("send", 1)):
            got = send(message_of(case["message"]))
        assert not left, f"{case['id']}: calls that weren't made"
        check_outcome(got, case)
        assert gone == case.get("invalid_tokens", []), case["id"]


@pytest.fixture
def mail_server() -> Iterator[Dict[str, Any]]:
    node = shutil.which("node")
    if node is None:
        pytest.skip("the stand-in mail server runs on Node.js")
    command = [node, str(CONFORMANCE / "mock-server" / "smtp.mjs")]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as server:
        assert server.stdout is not None
        try:
            yield json.loads(server.stdout.readline().decode().replace("CLIKGATE_SMTP_READY ", ""))
        finally:
            server.kill()


def test_smtp_every_case_against_a_stand_in_mail_server(mail_server: Dict[str, Any]) -> None:
    assert len(FILE["smtp"]) >= 25
    with httpx.Client(base_url=mail_server["control"], trust_env=False) as control:
        for case in FILE["smtp"]:
            control.post("/script", json=case["server"])
            send = _smtp.make_smtp({**prepared(case["options"]), "port": mail_server["port"]}, lambda: NOW)
            check_outcome(send(message_of(case["message"])), case)
            session = control.get("/session").json()
            want = dict(case["session"])
            mail, commands = want.pop("mail", ...), want.pop("commands", None)
            for name, value in want.items():
                assert session[name] == value, f"{case['id']}: {name}"
            if commands is not None:
                # QUIT may still be on its way
                assert [verb for verb in session["commands"] if verb != "QUIT"] == [verb for verb in commands if verb != "QUIT"], case["id"]
            if mail is None:
                assert session["mail"] is None, case["id"]
            if not isinstance(mail, dict):
                continue
            for name, value in mail.items():
                if name == "headers":
                    for header, text in value.items():
                        assert session["mail"]["headers"].get(header) == text, f"{case['id']}: {header}"
                elif name == "absent":
                    assert not [header for header in value if header in session["mail"]["headers"]], case["id"]
                else:
                    assert session["mail"][name] == value, f"{case['id']}: {name}"
