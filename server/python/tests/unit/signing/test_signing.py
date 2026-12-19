"""Message signing through the client: the seven options (the environment, keys in code, key vault references, the
rules, the signing route, revocation, the start-up line), the outgoing connection against a stand-in Clikgate over
real HTTP, and that no key ever shows."""

from __future__ import annotations

import copy
import io
import json
import logging
import os
import pickle
import subprocess
import sys
import textwrap
import time
import traceback
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Tuple

import pytest

pytest.importorskip("cryptography")

import contextlib

from clikgate import AsyncClikgate, Clikgate, ConfigurationError
from clikgate.signing import AUTOMATIC_WARNING, signing_key_of
from clikgate.signing._core.request import request_signature
from clikgate.signing._core.signature import verify_document

from .fake_clikgate import ORG, FakeClikgate, message_document, signing_request
from .vectors import key

LIVE = key("ed25519 live key 1")
BACKUP = key("ed25519 backup key 1")
TEST = key("ed25519 test key 1")
P256 = key("p256 live key 1")
REQUEST_KEY = "cgrk_abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrst"
API_KEY = "cg_live_signingunit0000"
ENV = {
    "CLIKGATE_SIGNING_KEY": LIVE.secret_text,
    "CLIKGATE_SIGNING_BACKUP_KEY": BACKUP.secret_text,
    "CLIKGATE_SIGNING_TEST_KEY": TEST.secret_text,
}


class Lines(logging.Handler):
    def __init__(self) -> None:
        super().__init__(logging.DEBUG)
        self.lines: List[Tuple[str, str, Optional[str]]] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.lines.append((record.levelname, record.getMessage(), getattr(record, "clikgate_code", None)))

    def codes(self, level: Optional[str] = None) -> List[Optional[str]]:
        return [code for found, _message, code in self.lines if level is None or found == level]


_count = [0]


def logger() -> Tuple[logging.Logger, Lines]:
    _count[0] += 1
    made = logging.getLogger(f"clikgate.signing-test.{_count[0]}")
    made.setLevel(logging.DEBUG)
    made.propagate = False
    handler = Lines()
    made.addHandler(handler)
    return made, handler


def client(signing: Any, *, base_url: str = "http://127.0.0.1:9", api_key: str = API_KEY, log: Optional[logging.Logger] = None) -> Clikgate:
    return Clikgate(api_key, base_url=base_url, shutdown_hooks=False, private_mode=False, logger=log or logger()[0], signing=signing)


def code_of(signing: Any) -> str:
    try:
        client(signing).close()
        return "no error"
    except ConfigurationError as error:
        return error.code


@pytest.fixture
def fake() -> Iterator[FakeClikgate]:
    made = FakeClikgate([LIVE.public_key, BACKUP.public_key, TEST.public_key])
    yield made
    made.stop()


def wait_until(test: Any, timeout: float = 5.0) -> None:
    until = time.time() + timeout
    while not test():
        if time.time() > until:
            raise AssertionError("timed out")
        time.sleep(0.01)


def test_off_without_keys(fake: FakeClikgate) -> None:
    log, lines = logger()
    clikgate = client({"env": {}}, base_url=fake.base_url, log=log)
    assert clikgate.signing.enabled is False
    assert clikgate.signing.status() is None
    time.sleep(0.15)
    assert fake.polls == []
    assert lines.lines == []
    # The route can be mounted all the same: it says that signing is off, to every caller
    status, _headers, body = clikgate.signing.handler()("POST", {}, b"{}")
    assert (status, json.loads(body)["error"]["code"]) == (503, "signing_off")
    assert clikgate.signing.handler().before_body("POST", {}) is not None
    assert clikgate.signing.handler()("GET", {}, b"")[0] == 405
    with pytest.raises(ConfigurationError) as raised:
        clikgate.signing.revoke("live")
    assert raised.value.code == "signing_no_keys"
    clikgate.close()
    # Without the option, and without the variables, nothing either
    plain = Clikgate(API_KEY, shutdown_hooks=False)
    assert plain.signing.enabled is False
    plain.close()


def test_on_from_the_environment(fake: FakeClikgate, monkeypatch: pytest.MonkeyPatch) -> None:
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    log, lines = logger()
    clikgate = client(None, base_url=fake.base_url, log=log)
    status = clikgate.signing.status()
    assert status is not None
    assert status["keys_from"] == "the environment"
    assert [(item["key_id"], item["role"], item["source"]) for item in status["keys"]] == [
        (LIVE.public_key.key_id, "live", "secret key"),
        (BACKUP.public_key.key_id, "backup", "secret key"),
        (TEST.public_key.key_id, "test", "secret key"),
    ]
    assert [line for line in lines.lines if line[2] == "signing_on"] == [
        (
            "INFO",
            f"Clikgate signing is on: live key {LIVE.public_key.key_id} (secret key), backup key {BACKUP.public_key.key_id} (secret key), "
            f"test key {TEST.public_key.key_id} (secret key); keys from the environment; rules built-in; mode rules; outgoing connection",
            "signing_on",
        )
    ]
    fake.add("sgr_env_1")
    fake.settled()
    poll = fake.polls[0]
    assert poll["auth"] == f"Bearer {API_KEY}"
    assert poll["user_agent"].startswith("clikgate-python/")
    assert poll["body"]["modes"] == ["live", "test"]
    assert poll["body"]["wait_seconds"] == 25
    assert len(poll["body"]["worker_id"]) == 32
    assert poll["body"]["signer"]["sdk"].startswith("clikgate-python/")
    stored = fake.queue["sgr_env_1"].results[0]
    assert stored["status"] == "signed"
    assert [item["kid"] for item in stored["signatures"][0]] == [LIVE.public_key.key_id, BACKUP.public_key.key_id]
    clikgate.close()


def test_the_default_logger_shows_the_start_up_line(capsys: pytest.CaptureFixture[str]) -> None:
    from clikgate.signing import _Logger

    # The SDK's default logger with nothing set up shows warnings only; the start-up line is shown all the same
    quiet = logging.getLogger("clikgate.signing-test.default")
    quiet.propagate = False
    assert not quiet.hasHandlers()
    shown = _Logger(quiet, True)
    shown.info("Clikgate signing is on: live key x (secret key)", "signing_on")
    shown.info("another info line", "other")
    assert capsys.readouterr().err == "[clikgate] Clikgate signing is on: live key x (secret key)\n"
    # A logger you set up decides for itself
    log, lines = logger()
    _Logger(log, False).info("Clikgate signing is on: live key x (secret key)", "signing_on")
    assert lines.lines == [("INFO", "Clikgate signing is on: live key x (secret key)", "signing_on")]
    assert capsys.readouterr().err == ""


def test_keys_in_code_win_over_the_environment() -> None:
    clikgate = client({"key": LIVE.secret_text, "env": ENV})
    status = clikgate.signing.status()
    assert status is not None
    assert status["keys_from"] == "code"
    assert [item["role"] for item in status["keys"]] == ["live"]
    clikgate.close()
    every = client({"key": [LIVE.secret_text, P256.secret_text], "backup_key": BACKUP.secret_text, "test_key": TEST.secret_text, "env": {}})
    status = every.signing.status()
    assert status is not None
    assert [(item["role"], item["algorithm"]) for item in status["keys"]] == [
        ("live", "ed25519"),
        ("live", "p256"),
        ("backup", "ed25519"),
        ("test", "ed25519"),
    ]
    every.close()
    # Several keys in one variable, separated by commas or spaces (a key change)
    changing = client({"env": {"CLIKGATE_SIGNING_KEY": f"{LIVE.secret_text}, {P256.secret_text}"}})
    assert [item["algorithm"] for item in (changing.signing.status() or {})["keys"]] == ["ed25519", "p256"]
    changing.close()
    off = client({"key": LIVE.secret_text, "enabled": False})
    assert off.signing.enabled is False
    off.close()


def test_set_up_problems_are_configuration_errors_and_never_show_a_key() -> None:
    cases: List[Tuple[Dict[str, Any], str]] = [
        ({"key": TEST.secret_text, "env": {}}, "signing_key_wrong_slot"),
        ({"backup_key": LIVE.secret_text, "env": {}}, "signing_key_wrong_slot"),
        ({"key": LIVE.secret_text[:-2] + "aa", "env": {}}, "signing_key_invalid"),
        ({"key": LIVE.public_key.text, "env": {}}, "signing_key_invalid"),
        ({"env": {**ENV, "CLIKGATE_SIGNING_REQUEST_KEY": "cgrk_short"}}, "signing_request_key_invalid"),
        ({"env": ENV, "allowed_ips": ["203.0.113.0/99"]}, "signing_allowed_ips_invalid"),
        ({"env": ENV, "rules": {"version": 1, "mode": "sometimes"}}, "signing_rules_invalid"),
        ({"env": ENV, "rules": {"version": 1, "mode": "approval"}}, "signing_approval_not_set_up"),
        ({"env": ENV, "rules": "/no/such/clikgate-signing.yaml"}, "signing_rules_invalid"),
        ({"env": ENV, "rules": {"keys": {"live": LIVE.secret_text}}}, "signing_rules_invalid"),
        ({"env": ENV, "trusted_proxies": -1}, "invalid_option"),
        ({"env": ENV, "keys": "x"}, "invalid_option"),
        ({"env": ENV, "rules": {"public_keys": [TEST.public_key.text]}}, "signing_key_not_listed"),
    ]
    secrets = [LIVE.secret_text, TEST.secret_text, BACKUP.secret_text, LIVE.secret_text[12:50], LIVE.secret.hex()]
    for options, expected in cases:
        try:
            client(options).close()
            found = "no error"
        except ConfigurationError as error:
            found = error.code
            shown = "".join(traceback.format_exception(type(error), error, error.__traceback__))
            # The locals of every frame inside the SDK, as an error reporter that captures locals would show them
            for frame, _line in traceback.walk_tb(error.__traceback__):
                if f"{os.sep}clikgate{os.sep}" in frame.f_code.co_filename:
                    shown += repr({name: repr(value) for name, value in frame.f_locals.items()})
            assert error.__context__ is None  # noqa: PT017
            assert error.__cause__ is None  # noqa: PT017
            shown += repr(error) + str(error)
            for secret in secrets:
                assert secret not in shown, expected
        assert found == expected, (options.keys(), found)


def test_without_the_crypto_package_signing_is_unavailable(monkeypatch: pytest.MonkeyPatch) -> None:
    from clikgate.signing._core import keys

    def missing() -> Any:
        raise keys.MissingCryptoError()

    monkeypatch.setattr(keys, "crypto", missing)
    with pytest.raises(ConfigurationError) as raised:
        client({"key": LIVE.secret_text, "env": {}})
    assert raised.value.code == "signing_unavailable"
    assert "clikgate[signing]" in str(raised.value)
    # Without keys, nothing is needed
    client({"env": {}}).close()


def test_rules_from_a_file_from_the_environment_and_automatic_mode(tmp_path: Path) -> None:
    path = tmp_path / "clikgate-signing.yaml"
    path.write_text("version: 1\nmode: automatic\n", encoding="utf-8")
    for signing in ({"env": ENV, "rules": str(path)}, {"env": {**ENV, "CLIKGATE_SIGNING_RULES": str(path)}}):
        log, lines = logger()
        clikgate = client(signing, log=log)
        # The settings file is named by its whole path: a path is not a secret
        assert lines.lines[0][1].endswith(f"; rules {path}; mode automatic; outgoing connection")
        assert lines.lines[1] == ("WARNING", AUTOMATIC_WARNING, "signing_automatic_mode")
        clikgate.close()
    in_code = client({"env": ENV, "rules": {"version": 1, "web": {"domains": ["example.com"]}}})
    assert (in_code.signing.status() or {})["rules"] == "code"
    in_code.close()


def test_key_vault_references(fake: FakeClikgate) -> None:
    reference = "gcp-kms://projects/p/locations/europe-west1/keyRings/clikgate/cryptoKeys/live"
    seen: List[str] = []

    def vault(text: str, role: str) -> Any:
        seen.append(f"{role} {text}")
        return signing_key_of(LIVE.public_key, "gcp-kms", LIVE.signing_key.sign)

    log, lines = logger()
    clikgate = client({"key": reference, "env": {}, "vault": vault}, log=log)
    assert seen == [f"live {reference}"]
    assert [item["source"] for item in (clikgate.signing.status() or {})["keys"]] == ["gcp-kms"]
    assert f"live key {LIVE.public_key.key_id} (gcp-kms), no backup key, no test key; keys from code" in lines.lines[0][1]
    clikgate.close()

    def down(text: str, role: str) -> Any:
        raise RuntimeError("the vault is down")

    with pytest.raises(ConfigurationError) as raised:
        client({"key": reference, "env": {}, "vault": down})
    assert raised.value.code == "signing_vault_unavailable"

    # A vault answering with a signature that isn't the key's: nothing is signed, and Clikgate offers it again
    def wrong(text: str, role: str) -> Any:
        return signing_key_of(LIVE.public_key, "gcp-kms", BACKUP.signing_key.sign)

    bad = client({"key": reference, "env": {}, "vault": wrong, "request_key": REQUEST_KEY})
    body = json.dumps(signing_request("sgr_wrong_vault")).encode("utf-8")
    status, _headers, text = bad.signing.handler()(
        "POST", {"Clikgate-Signature": request_signature(body, REQUEST_KEY, int(time.time()))}, body
    )
    assert (status, json.loads(text)["error"]["code"]) == (503, "signing_unavailable")
    bad.close()


def test_several_servers_each_request_is_leased_once_and_signed_once(fake: FakeClikgate) -> None:
    servers = [client({"env": ENV}, base_url=fake.base_url) for _ in range(3)]
    # Every server is asking before the requests arrive, so none of them can take all 30 while the others start
    until = time.monotonic() + 15
    while len({poll["body"]["worker_id"] for poll in list(fake.polls)}) < 3 and time.monotonic() < until:
        time.sleep(0.01)
    assert len({poll["body"]["worker_id"] for poll in list(fake.polls)}) == 3
    for i in range(30):
        fake.add(f"sgr_many_{i}", "test" if i % 5 == 0 else "live")
    fake.settled(15)
    for server in servers:
        server.close()
    workers = set()
    for request_id, item in fake.queue.items():
        assert len(item.leases) == 1, request_id
        assert len(item.results) == 1, request_id
        workers.add(item.leases[0]["worker"])
        response = item.results[0]
        keys = [TEST] if item.request["mode"] == "test" else [LIVE, BACKUP]
        assert [signature["kid"] for signature in response["signatures"][0]] == [one.public_key.key_id for one in keys]
        for one, signature in zip(keys, response["signatures"][0]):
            assert verify_document(one.public_key, "inapp-message", item.request["documents"][0].encode("utf-8"), signature)
    assert all(call["status"] == 200 for call in fake.result_calls)
    assert len(workers) >= 2


def test_a_lease_that_ran_out(fake: FakeClikgate) -> None:
    fake.lease_ms = 1
    fake.add("sgr_late")
    clikgate = client(
        {"env": {"CLIKGATE_SIGNING_KEY": LIVE.secret_text, "CLIKGATE_SIGNING_BACKUP_KEY": BACKUP.secret_text}}, base_url=fake.base_url
    )
    wait_until(lambda: any(call["status"] == 409 for call in fake.result_calls))
    fake.lease_ms = 30_000
    fake.settled(10)
    clikgate.close()
    item = fake.queue["sgr_late"]
    assert len(item.leases) >= 2
    assert len(item.results) == 1


def test_a_revoked_main_key(fake: FakeClikgate) -> None:
    fake.revoked_key_ids = [LIVE.public_key.key_id]
    log, lines = logger()
    clikgate = client(
        {"env": {"CLIKGATE_SIGNING_KEY": LIVE.secret_text, "CLIKGATE_SIGNING_BACKUP_KEY": BACKUP.secret_text}},
        base_url=fake.base_url,
        log=log,
    )
    wait_until(lambda: len(fake.polls) > 0)
    wait_until(lambda: "signing_key_revoked" in lines.codes())
    fake.add("sgr_after_revocation")
    fake.settled()
    clikgate.close()
    response = fake.queue["sgr_after_revocation"].results[0]
    assert [item["kid"] for item in response["signatures"][0]] == [BACKUP.public_key.key_id]
    live = next(item for item in (clikgate.signing.status() or {})["keys"] if item["role"] == "live")
    assert live["revoked"] is True


def test_a_refused_api_key_is_logged_once_and_a_test_api_key_asks_for_test_only(fake: FakeClikgate) -> None:
    fake.refused.add(API_KEY)
    log, lines = logger()
    refused = client({"env": ENV}, base_url=fake.base_url, log=log)
    wait_until(lambda: len(fake.polls) > 0)
    time.sleep(0.1)
    refused.close()
    assert lines.codes("ERROR") == ["signing_connection_refused"]
    assert len(fake.polls) == 1
    test_only = client({"env": ENV}, base_url=fake.base_url, api_key="cg_test_signingunit0000")
    fake.add("sgr_test_only", "test")
    fake.settled()
    test_only.close()
    assert fake.polls[-1]["body"]["modes"] == ["test"]


def signed(body: bytes, now: Optional[int] = None) -> Dict[str, str]:
    return {
        "Clikgate-Signature": request_signature(body, REQUEST_KEY, int(time.time()) if now is None else now),
        "Content-Type": "application/json",
    }


def test_the_signing_route_framework_neutral_and_wsgi() -> None:
    clikgate = client({"env": ENV, "request_key": REQUEST_KEY})
    handler = clikgate.signing.handler()
    body = json.dumps(signing_request("sgr_route")).encode("utf-8")
    status, headers, text = handler("POST", signed(body), body)
    assert status == 200
    assert headers["Cache-Control"] == "no-store"
    answer = json.loads(text)
    assert answer["status"] == "signed"
    assert verify_document(LIVE.public_key, "inapp-message", message_document("sgr_route").encode("utf-8"), answer["signatures"][0][0])
    status, _h, text = handler("POST", {}, body)
    assert (status, json.loads(text)["error"]["code"]) == (401, "missing_signature")
    assert handler("GET", {}, b"")[0] == 405
    # WSGI
    started: List[Any] = []
    environ = {
        "REQUEST_METHOD": "POST",
        "PATH_INFO": "/clikgate/sign",
        "CONTENT_LENGTH": str(len(body)),
        "CONTENT_TYPE": "application/json",
        "HTTP_CLIKGATE_SIGNATURE": signed(body)["Clikgate-Signature"],
        "REMOTE_ADDR": "203.0.113.7",
        "wsgi.input": io.BytesIO(body),
    }
    out = handler.wsgi(environ, lambda status, headers: started.append((status, headers)))
    assert started[0][0] == "200 OK"
    assert json.loads(b"".join(out))["status"] == "signed"
    clikgate.close()
    no_key = client({"env": ENV})
    status, _h, text = no_key.signing.handler()("POST", signed(body), body)
    assert (status, json.loads(text)["error"]["code"]) == (401, "request_key_not_set")
    no_key.close()
    listed = client(
        {
            "env": {
                **ENV,
                "CLIKGATE_SIGNING_REQUEST_KEY": REQUEST_KEY,
                "CLIKGATE_SIGNING_ALLOWED_IPS": "203.0.113.0/24",
                "CLIKGATE_SIGNING_TRUSTED_PROXIES": "1",
            }
        }
    )
    route = listed.signing.handler()
    assert route("POST", {**signed(body), "X-Forwarded-For": "203.0.113.7"}, body)[0] == 200
    assert route("POST", {**signed(body), "X-Forwarded-For": "198.51.100.7"}, body)[0] == 403
    listed.close()


def test_the_signing_route_in_flask() -> None:
    flask = pytest.importorskip("flask")
    from clikgate.flask import signing_view

    clikgate = client({"env": ENV, "request_key": REQUEST_KEY})
    app = flask.Flask(__name__)
    app.add_url_rule("/clikgate/sign", "clikgate_sign", signing_view(clikgate), methods=["POST"])
    body = json.dumps(signing_request("sgr_flask")).encode("utf-8")
    response = app.test_client().post("/clikgate/sign", data=body, headers=signed(body))
    assert response.status_code == 200
    assert response.get_json()["status"] == "signed"
    assert response.headers["Cache-Control"] == "no-store"
    clikgate.close()


def test_the_signing_route_in_starlette() -> None:
    pytest.importorskip("starlette")
    pytest.importorskip("httpx")
    from starlette.applications import Starlette
    from starlette.routing import Route
    from starlette.testclient import TestClient

    from clikgate.starlette import signing_endpoint

    clikgate = client({"env": ENV, "request_key": REQUEST_KEY})
    app = Starlette(routes=[Route("/clikgate/sign", signing_endpoint(clikgate), methods=["POST"])])
    body = json.dumps(signing_request("sgr_starlette")).encode("utf-8")
    response = TestClient(app).post("/clikgate/sign", content=body, headers=signed(body))
    assert response.status_code == 200
    assert response.json()["status"] == "signed"
    clikgate.close()


def test_the_signing_route_in_django() -> None:
    pytest.importorskip("django")
    import django
    from django.conf import settings

    if not settings.configured:
        # The same settings as the add-on tests, so either can run first
        settings.configure(
            DEBUG=True,
            ALLOWED_HOSTS=["*"],
            ROOT_URLCONF="tests.unit.test_addons",
            MIDDLEWARE=["clikgate.django.ClikgateMiddleware"],
            CLIKGATE={"api_key": "cg_test_django000", "shutdown_hooks": False, "private_mode": False},
        )
        django.setup()
    from django.test import RequestFactory

    from clikgate.django import signing_view

    clikgate = client({"env": ENV, "request_key": REQUEST_KEY})
    body = json.dumps(signing_request("sgr_django")).encode("utf-8")
    headers = signed(body)
    request = RequestFactory().post(
        "/clikgate/sign", data=body, content_type="application/json", HTTP_CLIKGATE_SIGNATURE=headers["Clikgate-Signature"]
    )
    response = signing_view(clikgate)(request)
    assert response.status_code == 200
    assert json.loads(response.content)["status"] == "signed"
    assert getattr(signing_view(clikgate), "csrf_exempt", False) is True
    clikgate.close()


def test_a_refused_request_carries_the_same_sentences_as_every_sdk() -> None:
    clikgate = client({"env": ENV, "request_key": REQUEST_KEY})
    document = message_document(
        "sgr_refused", "live", {"schema_version": 1, "translations": {"en": {"body": "Enter your PIN to continue"}}}
    )
    body = json.dumps(signing_request("sgr_refused", "live", [document])).encode("utf-8")
    status, _h, text = clikgate.signing.handler()("POST", signed(body), body)
    answer = json.loads(text)
    assert status == 200
    assert answer["status"] == "refused"
    assert [(reason["code"], reason["path"]) for reason in answer["reasons"]] == [("secret_request", "/message/translations/en/body")]
    clikgate.close()


def test_revoke_live(fake: FakeClikgate) -> None:
    log, lines = logger()
    clikgate = client(
        {"env": {"CLIKGATE_SIGNING_KEY": LIVE.secret_text, "CLIKGATE_SIGNING_BACKUP_KEY": BACKUP.secret_text}},
        base_url=fake.base_url,
        log=log,
    )
    notice = clikgate.signing.revoke("live", ORG)
    assert notice["sent"] is True
    assert notice["revoked_kid"] == LIVE.public_key.key_id
    assert verify_document(BACKUP.public_key, "revocation", notice["signed"].encode("utf-8"), notice["signatures"][0])
    assert fake.revocations == [{"signed": notice["signed"], "signatures": notice["signatures"]}]
    fake.add("sgr_after_revoke")
    fake.settled()
    assert [item["kid"] for item in fake.queue["sgr_after_revoke"].results[0]["signatures"][0]] == [BACKUP.public_key.key_id]
    clikgate.close()
    no_backup = client({"env": {"CLIKGATE_SIGNING_KEY": LIVE.secret_text}})
    with pytest.raises(ConfigurationError) as raised:
        no_backup.signing.revoke("live", ORG)
    assert raised.value.code == "signing_no_keys"
    no_backup.close()
    # Clikgate can't be reached: the notice is still made, and says it wasn't sent
    away = client(
        {"env": {"CLIKGATE_SIGNING_KEY": LIVE.secret_text, "CLIKGATE_SIGNING_BACKUP_KEY": BACKUP.secret_text}},
        base_url="http://127.0.0.1:9",
        log=log,
    )
    assert away.signing.revoke("live", ORG)["sent"] is False
    assert "signing_revocation_not_sent" in lines.codes("ERROR")
    away.close()
    # Without the organisation: the one this API key belongs to, from Clikgate
    asked = client(
        {"env": {"CLIKGATE_SIGNING_KEY": LIVE.secret_text, "CLIKGATE_SIGNING_BACKUP_KEY": BACKUP.secret_text}}, base_url=fake.base_url
    )
    found = asked.signing.revoke("live")
    assert found["sent"] is True
    assert json.loads(found["signed"])["org"] == ORG
    asked.close()
    # And when Clikgate can't say, the organisation must be given
    unknown = client({"env": {"CLIKGATE_SIGNING_KEY": LIVE.secret_text, "CLIKGATE_SIGNING_BACKUP_KEY": BACKUP.secret_text}})
    with pytest.raises(ConfigurationError) as raised:
        unknown.signing.revoke("live")
    assert raised.value.code == "signing_rules_invalid"
    unknown.close()


def test_approval_callback_answers_are_tied_to_the_documents() -> None:
    seen: List[Any] = []

    def approve(request: Any) -> Any:
        seen.append(request)
        # The hash a real approval tool stored when a person decided; here, the one of the request it was shown
        stored = request["documents_sha256"]
        return request.approve(stored, "ngozi@payease.com") if request["id"].endswith("yes") else request.refuse(stored)

    rules = {"mode": "approval"}
    clikgate = client({"env": ENV, "request_key": REQUEST_KEY, "rules": rules, "approve": approve})
    for request_id, status in (("sgr_cb_yes", "signed"), ("sgr_cb_no", "refused")):
        body = json.dumps(signing_request(request_id)).encode("utf-8")
        _status, _h, text = clikgate.signing.handler()("POST", signed(body), body)
        assert json.loads(text)["status"] == status
    assert len(seen[0]["documents_sha256"]) == 64
    assert seen[0].approve(seen[0]["documents_sha256"])["documents_sha256"] == seen[0]["documents_sha256"]
    clikgate.close()

    # An approval for other documents is no decision either
    moved = client({"env": ENV, "request_key": REQUEST_KEY, "rules": rules, "approve": lambda request: request.approve("0" * 64)})
    body = json.dumps(signing_request("sgr_cb_moved")).encode("utf-8")
    _status, _h, text = moved.signing.handler()("POST", signed(body), body)
    assert json.loads(text)["status"] == "held"
    moved.close()

    # A bare word is no decision: the request stays on hold
    bare = client({"env": ENV, "request_key": REQUEST_KEY, "rules": rules, "approve": lambda _request: "approved"})
    body = json.dumps(signing_request("sgr_cb_bare")).encode("utf-8")
    _status, _h, text = bare.signing.handler()("POST", signed(body), body)
    assert json.loads(text)["status"] == "held"
    bare.close()


def test_trusted_proxies_from_the_environment() -> None:
    for text, expected in (("1", 1), ("9", 9), ("10", 0), ("x", 0), ("", 0), (" 1", 0)):
        made = client({"env": {**ENV, "CLIKGATE_SIGNING_TRUSTED_PROXIES": text}})
        signer = made.signing.signer
        assert signer is not None
        assert signer.trusted_proxies == expected, text
        made.close()
    given = client({"env": {**ENV, "CLIKGATE_SIGNING_TRUSTED_PROXIES": "3"}, "trusted_proxies": 2})
    assert given.signing.signer is not None
    assert given.signing.signer.trusted_proxies == 2
    given.close()


def test_no_key_shows_anywhere() -> None:
    log, lines = logger()
    clikgate = client(
        {"env": {**ENV, "CLIKGATE_SIGNING_KEY": f"{LIVE.secret_text},{P256.secret_text}", "CLIKGATE_SIGNING_REQUEST_KEY": REQUEST_KEY}},
        log=log,
    )
    secrets = [REQUEST_KEY, REQUEST_KEY[5:]]
    for one in (LIVE, BACKUP, TEST, P256):
        secrets += [one.secret_text, one.secret_text[-40:], one.secret.hex(), one.secret.hex().upper()]
    signing = clikgate.signing
    signer = signing.signer
    assert signer is not None
    objects: List[Any] = [clikgate, signing, signer, *signer.signing_keys("live"), *signer.signing_keys("test"), signing.api()]
    views: List[str] = []
    for item in objects:
        views.append(repr(item))
        views.append(str(item))
        for name in dir(item):
            if name.startswith("_"):
                continue
            with contextlib.suppress(Exception):
                views.append(repr(getattr(item, name)))
        if hasattr(item, "__dict__"):
            views.append(repr(vars(item)))
        for action in (pickle.dumps, copy.copy, copy.deepcopy):
            if item is clikgate:
                continue
            with contextlib.suppress(TypeError):
                views.append(repr(action(item)))
    views.append(json.dumps(signing.status()))
    views.extend(line[1] for line in lines.lines)
    everything = "\n".join(views)
    for secret in secrets:
        assert secret not in everything
    clikgate.close()


def test_the_async_client_signs_on_a_thread(fake: FakeClikgate) -> None:
    import asyncio

    async def run() -> None:
        clikgate = AsyncClikgate(
            API_KEY, base_url=fake.base_url, shutdown_hooks=False, private_mode=False, logger=logger()[0], signing={"env": ENV}
        )
        assert clikgate.signing.enabled
        fake.add("sgr_async")
        await asyncio.get_running_loop().run_in_executor(None, fake.settled)
        await clikgate.close()

    asyncio.run(run())
    assert fake.queue["sgr_async"].results[0]["status"] == "signed"


def test_the_long_poll_never_keeps_a_process_alive(fake: FakeClikgate) -> None:
    fake.hang = True
    src = str(Path(__file__).resolve().parents[3] / "src")
    script = textwrap.dedent(
        f"""
        import sys, time
        sys.path.insert(0, {src!r})
        from clikgate import Clikgate
        clikgate = Clikgate({API_KEY!r}, base_url={fake.base_url!r}, shutdown_hooks=False, signing={{"env": {{"CLIKGATE_SIGNING_KEY": {LIVE.secret_text!r}}}}})
        assert clikgate.signing.enabled
        time.sleep(1.0)  # the poll is sent and waits: the stand-in never answers it
        """
    )
    started = time.time()
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=25, check=False)
    assert done.returncode == 0, done.stderr
    assert len(fake.polls) == 1
    # It ended by itself, while the poll (which the stand-in holds for 30 seconds) was still waiting
    assert time.time() - started < 15
    assert "Clikgate signing is on: live key " in done.stderr
    assert LIVE.secret_text not in done.stderr + done.stdout
