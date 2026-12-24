# mypy: disable-error-code="misc"
# (each case is a lambda bound to its item; mypy cannot infer those, and nothing else is hidden by this)
"""Every message signing vector file, run against the signing core built into this SDK. The same files run in every
Clikgate server SDK; each case is counted, and every failure is listed with its case."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import pytest

pytest.importorskip("cryptography")

from clikgate.signing._core import approval, canonical, document, rules, rules_file, text, verify
from clikgate.signing._core.address import (
    domain_allowed,
    is_clikgate_link_host,
    is_shared_suffix,
    path_parameters,
    read_action_pattern,
    read_app_link,
    read_app_path,
    read_domain_pattern,
    read_path_pattern,
    read_service_address,
    read_web_address,
    scheme_of,
)
from clikgate.signing._core.api import ClikgateApi, read_lease_answer
from clikgate.signing._core.approval import chat_text
from clikgate.signing._core.canonical import CanonicalError, canonicalize, is_canonical_number, parse_canonical
from clikgate.signing._core.data import FOLD_MAP, FOLD_REMOVE, FOLD_TABLE, TABLES, VALUE_SCRIPTS
from clikgate.signing._core.engine import (
    SigningLogger,
    create_signer,
    split_key_list,
)
from clikgate.signing._core.handler import route_handler
from clikgate.signing._core.http import HttpResponse
from clikgate.signing._core.keys import (
    KeyTextError,
    format_secret_key,
    low_s,
    make_public_key,
    make_secret_key,
    parse_public_key,
    parse_secret_key,
    public_key_of,
)
from clikgate.signing._core.request import (
    address_allowed,
    check_request_signature,
    client_address,
    is_email,
    read_address_range,
)
from clikgate.signing._core.signature import ecdsa_der_to_raw, ecdsa_raw_to_der, sign_document, signing_input, verify_document
from clikgate.signing._core.vault import read_vault_reference, sign_aws_request, vault_resolver
from clikgate.signing._core.worker import SigningWorker, backoff_ms

from .vectors import KEYS, key, vectors

COUNTS: Dict[str, List[int]] = {}


class Cases:
    """Runs each case of one file, keeps going after a failure, and fails the test with every failure listed."""

    def __init__(self, file: str) -> None:
        self.file = file
        self.failures: List[str] = []
        COUNTS.setdefault(file, [0, 0])

    def check(self, name: Any, run: Callable[[], Any]) -> None:
        COUNTS[self.file][1] += 1
        try:
            run()
            COUNTS[self.file][0] += 1
        except Exception as error:  # every case is reported, not just the first
            self.failures.append(f"{name}: {type(error).__name__}: {str(error)[:600]}")

    def done(self) -> None:
        if self.failures:
            pytest.fail(f"{self.file}: {len(self.failures)} case(s) failed\n" + "\n".join(self.failures[:60]))


def same(expected: Any, actual: Any, what: str = "") -> None:
    if expected != actual:
        raise AssertionError(
            f"{what} expected {json.dumps(expected, default=str, ensure_ascii=False)[:400]} got {json.dumps(actual, default=str, ensure_ascii=False)[:400]}"
        )


def decode(value: Any) -> Any:
    """{"$decimal": "1.5"} back to the number it stands for."""
    if isinstance(value, list):
        return [decode(item) for item in value]
    if isinstance(value, dict):
        if isinstance(value.get("$decimal"), str):
            return Decimal(value["$decimal"])
        return {name: decode(item) for name, item in value.items()}
    return value


def code_of(run: Callable[[], Any]) -> str:
    try:
        run()
        return "accepted"
    except (CanonicalError, KeyTextError) as error:
        return error.code


class Quiet(SigningLogger):
    def info(self, message: str, code: str) -> None:
        pass

    def warn(self, message: str, code: str) -> None:
        pass

    def error(self, message: str, code: str) -> None:
        pass

    def debug(self, message: str, code: str, fields: Any = None) -> None:
        pass


def pick(names: List[str]) -> List[Any]:
    return [key(name).signing_key for name in names]


def test_canonical() -> None:
    file = vectors("canonical.json")
    cases = Cases("canonical.json")
    for item in file["valid"]:

        def valid(item: Dict[str, Any] = item) -> None:
            same(item["text"], canonicalize(decode(item["value"])), "text")
            same(decode(item["value"]), parse_canonical(item["text"]), "read")
            same(decode(item["value"]), parse_canonical(item["text"].encode("utf-8")), "read bytes")

        cases.check(item["name"], valid)
    for item in file["invalid"]:
        cases.check(item["name"], lambda item=item: same(item["error"], code_of(lambda: parse_canonical(item["text"]))))
    for item in file["invalid_bytes"]:
        cases.check(
            item["name"], lambda item=item: same(item["error"], code_of(lambda: parse_canonical(base64.b64decode(item["bytes_base64"]))))
        )
    for item in file["sizes"]:
        cases.check(
            item["name"],
            lambda item=item: same(
                item.get("error") or "accepted", code_of(lambda: parse_canonical('"' + item["unit"] * item["times"] + '"'))
            ),
        )
    for item in file["byte_sizes"]:
        cases.check(
            item["name"], lambda item=item: same(item["error"], code_of(lambda: parse_canonical(bytes([item["byte"]]) * item["times"])))
        )
    for item in file["numbers"]:
        cases.check(item["literal"], lambda item=item: same(item["canonical"], is_canonical_number(item["literal"])))
    special = {
        "NaN": float("nan"),
        "Infinity": float("inf"),
        "-0": -0.0,
        "0.30000000000000004": 0.1 + 0.2,
        "9007199254740992": 9007199254740992,
    }
    for item in file["writer_refuses"]:

        def refuses(item: Dict[str, Any] = item) -> None:
            value = item["value"] if isinstance(item["value"], str) else special[item["value"]["$special"]]
            same(item["error"], code_of(lambda: canonicalize({"value": value})))

        cases.check(item["name"], refuses)
    cases.done()


def test_keys() -> None:
    file = vectors("keys.json")
    cases = Cases("keys.json")
    for item in file["keys"]:

        def one(item: Dict[str, Any] = item) -> None:
            secret = make_secret_key(item["role"], item["algorithm"], bytes.fromhex(item["secret_hex"]))
            secret_text = "".join(item["secret_parts"])
            assert re.fullmatch(file["secret_scanning_pattern"], secret_text) is not None
            same(secret_text, format_secret_key(secret), "secret text")
            assert parse_secret_key(secret_text) == secret
            public = public_key_of(secret)
            same(item["public_hex"], public.bytes.hex(), "public bytes")
            same(item["public"], public.text, "public text")
            same(item["key_id"], public.key_id, "key id")
            assert parse_public_key(item["public"]) == make_public_key(item["role"], item["algorithm"], bytes.fromhex(item["public_hex"]))

        cases.check(item["name"], one)
    for item in file["invalid_secret"]:
        cases.check(item["name"], lambda item=item: same(item["error"], code_of(lambda: parse_secret_key("".join(item["text_parts"])))))
    for item in file["invalid_public"]:
        cases.check(item["name"], lambda item=item: same(item["error"], code_of(lambda: parse_public_key("".join(item["text_parts"])))))
    cases.done()


def test_signatures() -> None:
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec, ed25519, utils

    file = vectors("signatures.json")
    cases = Cases("signatures.json")
    for index, item in enumerate(file["signing_inputs"]):
        cases.check(
            f"signing_input {index}",
            lambda item=item: same(
                item["signing_input"], signing_input(item["purpose"], item["key_id"], item["document"].encode("utf-8")).decode("ascii")
            ),
        )
    for item in file["signed"]:

        def signed(item: Dict[str, Any] = item) -> None:
            vector_key = key(item["key"])
            made = sign_document(vector_key.signing_key, item["purpose"], item["document"].encode("utf-8"))
            if item["deterministic"]:
                same(item["signature"], made, "signature")
            assert verify_document(vector_key.public_key, item["purpose"], item["document"].encode("utf-8"), made)
            assert verify_document(vector_key.public_key, item["purpose"], item["document"].encode("utf-8"), item["signature"])

        cases.check(item["key"], signed)
    for item in file["verify"]:
        cases.check(
            item["name"],
            lambda item=item: same(
                item["valid"],
                verify_document(parse_public_key(item["public_key"]), item["purpose"], item["document"].encode("utf-8"), item["signature"]),
            ),
        )
    raw_ed = file["raw_ed25519"] if isinstance(file["raw_ed25519"], list) else [file["raw_ed25519"]]
    for index, item in enumerate(raw_ed):

        def ed(item: Dict[str, Any] = item) -> None:
            private = ed25519.Ed25519PrivateKey.from_private_bytes(bytes.fromhex(item["seed_hex"]))
            from cryptography.hazmat.primitives import serialization

            same(
                item["public_hex"],
                private.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw).hex(),
                "public",
            )
            same(item["signature_hex"], private.sign(bytes.fromhex(item["message_hex"])).hex(), "signature")

        cases.check(f"raw_ed25519 {index}", ed)
    raw_p = file["raw_p256"] if isinstance(file["raw_p256"], list) else [file["raw_p256"]]
    for index, item in enumerate(raw_p):

        def p256(item: Dict[str, Any] = item) -> None:
            private = ec.derive_private_key(int(item["scalar_hex"], 16), ec.SECP256R1())
            numbers = private.public_key().public_numbers()
            same(item["public_hex"], (numbers.x.to_bytes(32, "big") + numbers.y.to_bytes(32, "big")).hex(), "public")
            message = item["message"].encode("utf-8")
            private.public_key().verify(ecdsa_raw_to_der(bytes.fromhex(item["signature_hex"])), message, ec.ECDSA(hashes.SHA256()))
            made = private.sign(message, ec.ECDSA(hashes.SHA256()))
            r, s = utils.decode_dss_signature(made)
            private.public_key().verify(utils.encode_dss_signature(r, s), message, ec.ECDSA(hashes.SHA256()))

        cases.check(f"raw_p256 {index}", p256)
    for item in file["ecdsa_der"]:

        def der(item: Dict[str, Any] = item) -> None:
            raw = ecdsa_der_to_raw(bytes.fromhex(item["der_hex"]))
            same(item["raw_hex"], None if raw is None else raw.hex())

        cases.check(item["name"], der)
    for index, item in enumerate(file["low_s"]):
        cases.check(f"low_s {index}", lambda item=item: same(item["low_s_hex"], low_s(bytes.fromhex(item["signature_hex"])).hex()))
    cases.done()


def test_documents() -> None:
    file = vectors("documents.json")
    cases = Cases("documents.json")
    for item in file["messages"]:

        def message(item: Dict[str, Any] = item) -> None:
            same(item["text"], canonicalize(decode(item["document"])), "text")
            assert document.read_message_document(item["text"])[0] is not None

        cases.check(item["name"], message)
    for item in file["invalid_messages"]:
        cases.check(item["name"], lambda item=item: same(item["problem"], document.read_message_document(item["text"])[1]))
    for item in file["request_messages"]:
        cases.check(item["name"], lambda item=item: same(item["problem"], document.read_message_document(item["text"], "request")[1]))
    for index, item in enumerate(file["signed_previews"]):
        cases.check(
            f"signed_preview {index}", lambda item=item: same(item["signed"], document.preview_with_end(item["text"], item["not_after"]))
        )
    for item in file["revocations"]:
        cases.check(item["name"], lambda item=item: same(item["problem"], document.read_revocation_notice(item["text"])[1]))
    for item in file["setup_checks"]:
        cases.check(item["name"], lambda item=item: same(item["problem"], document.read_setup_check(item["text"])[1]))
    for index, item in enumerate(file["digests"]):
        cases.check(f"digest {index}", lambda item=item: same(item["documents_sha256"], document.documents_digest(item["documents"])))
    cases.done()


def test_browser_keygen() -> None:
    # The browser key module isn't part of a server SDK; its answers must come out of the core's own key functions
    file = vectors("browser-keygen.json")
    cases = Cases("browser-keygen.json")
    for item in file["encode"]:

        def encode(item: Dict[str, Any] = item) -> None:
            secret = make_secret_key(item["role"], item["algorithm"], bytes.fromhex(item["secret_hex"]))
            public = public_key_of(secret)
            same(item["public_hex"], public.bytes.hex(), "public bytes")
            same(["".join(item["secret_parts"]), item["public"], item["key_id"]], [format_secret_key(secret), public.text, public.key_id])

        cases.check(item.get("name", item["key_id"]), encode)
    for item in file["read_public_key"]:

        def read(item: Dict[str, Any] = item) -> None:
            try:
                parsed = parse_public_key("".join(item["text_parts"]))
                found: Any = {"role": parsed.role, "algorithm": parsed.algorithm, "key_id": parsed.key_id}
            except KeyTextError:
                found = None
            same(item["result"], found)

        cases.check(item["name"], read)
    cases.done()


def test_data() -> None:
    # The tables shipped in this package are the shared tables, unchanged
    file = vectors("data.json")
    cases = Cases("data.json")
    for name, value in file.items():
        cases.check(name, lambda name=name, value=value: same(value, TABLES.get(name)))

    def letters() -> None:
        # What a phone reads each letter of a value as, made with the folding table
        for index, script in enumerate(file["value_letters"]):
            own = VALUE_SCRIPTS[index]
            same(script["script"], own.name, "script")
            for entry in script["ranges"]:
                for point in range(entry["from"], entry["to"] + 1):
                    expected = "." if "bases" not in entry else entry["bases"][point - entry["from"]]
                    same(expected, verify.value_letter_base(point), f"U+{point:04X}")

    cases.check("value_letter_bases", letters)
    cases.check("value_secret_words_made", lambda: same(file["value_secret_words"], text.value_secret_words()))
    cases.check("value_request_words_made", lambda: same(file["value_request_words"], text.value_request_words()))
    cases.done()


def test_fold() -> None:
    file = vectors("fold.json")
    cases = Cases("fold.json")
    data = vectors("data.json")
    cases.check(
        "versions", lambda: same([data["unicode_version"], data["table_version"]], [file["unicode_version"], file["table_version"]])
    )
    cases.check("remove", lambda: same(file["remove"], [list(pair) for pair in FOLD_REMOVE.pairs]))

    def table() -> None:
        same(file, FOLD_TABLE, "the shipped table")
        same(len(file["map"]), len(FOLD_MAP), "entries")
        for source, target in file["map"].items():
            expected = "".join(chr(int(item, 16)) for item in target.split(" "))
            same(expected, FOLD_MAP.get(int(source, 16)), source)
            # Folding a folded text changes nothing
            same(expected, text.fold(expected), source)

    cases.check("map", table)
    for item in file["samples"]:
        cases.check(f"sample {item['text']!r}", lambda item=item: same(item["folded"], text.fold(item["text"])))
    cases.done()


def test_text() -> None:
    file = vectors("text.json")
    cases = Cases("text.json")
    for item in file["fold"]:
        cases.check(f"fold {item['text']!r}", lambda item=item: same(item["folded"], text.fold(item["text"])))
    for item in file["set_apart"]:

        def set_apart(item: Dict[str, Any] = item) -> None:
            same(item["apart"], text.capitals_apart(item["text"]), "apart")
            same(item["folded"], text.fold(item["apart"], True), "folded")

        cases.check(f"set apart {item['text']!r}", set_apart)
    for item in file["directions"]:
        cases.check(f"direction {item['text']!r}", lambda item=item: same(item["direction"], text.text_direction(item["text"])))
    for item in file["display_orders"]:

        def orders(item: Dict[str, Any] = item) -> None:
            found = text.display_orders(item["text"])
            same([item["from_left"], item["from_right"]], [found.from_left, found.from_right])

        cases.check(f"display orders {item['text']!r}", orders)
    everything = text.secret_request_rules(vectors("data.json")["request_languages"])
    none = text.word_list([], [])
    for item in file["secret_requests"]:
        cases.check(item["text"], lambda item=item: same(item["found"], text.secret_requests(item["text"], everything, none)))
    for item in file["secret_requests_tuned"]:
        cases.check(
            item["name"],
            lambda item=item: same(
                item["found"],
                text.secret_requests(
                    item["text"],
                    text.secret_request_rules(item["languages"], item["secret_words"], item["request_words"]),
                    text.word_list([], item["allowed_phrases"]),
                ),
            ),
        )
    for item in file["blocked_words"]:
        cases.check(
            item["text"],
            lambda item=item: same(
                item["found"], text.blocked_words(item["text"], text.word_list(item["blocked_words"], item["allowed_phrases"]))
            ),
        )
    for item in file["contact_details"]:
        cases.check(
            item["text"],
            lambda item=item: same(
                item["found"], text.contact_details(item["text"], text.contact_allowances(item["allow"], item["domains"]))
            ),
        )
    for item in file["placeholders"]:
        cases.check(item["text"], lambda item=item: same(item["found"], text.placeholders_in(item["text"])))
    for item in file["joined_placeholders"]:
        cases.check(f"joined {item['text']!r}", lambda item=item: same(item["joined"], text.joined_placeholders(text.fold(item["text"]))))
    for item in file["filled_in"]:
        cases.check(
            f"filled in {item['text']!r}", lambda item=item: same(item["shown"], text.with_fallbacks(item["text"], item["fallbacks"]))
        )
    cases.done()


def test_corpus() -> None:
    file = vectors("corpus.json")
    cases = Cases("corpus.json")
    settings = file["settings"]
    requests = text.secret_request_rules(settings["languages"], settings["secret_words"], settings["request_words"])
    lists = text.word_list(settings["blocked_words"], settings["allowed_phrases"])
    allow = text.contact_allowances(settings["contact_details"], settings["domains"])
    for item in file["texts"]:

        def one(item: Dict[str, Any] = item) -> None:
            direction = text.text_direction(item["text"])
            same(item["direction"], direction, "direction")
            same(item["joined_placeholders"], text.joined_placeholders(text.fold(item["text"])), "joined placeholders")
            # A text that hides the order it is read in is refused, and no other rule looks at it
            if direction == "refused":
                return
            same(item["secret_requests"], text.secret_requests(item["text"], requests, lists), "secret requests")
            same(item["blocked_words"], text.blocked_words(item["text"], lists), "blocked words")
            same(item["contact_details"], text.contact_details(item["text"], allow), "contact details")

        cases.check(repr(item["text"]), one)
    for item in file["values"]:
        cases.check(
            f"{item['name']} {item['value']!r}",
            lambda item=item: same(item["accepted"], verify.accept_placeholder_value(item["name"], item["value"])),
        )
    everything = text.secret_request_rules(vectors("data.json")["request_languages"])
    none = text.word_list([], [])
    nothing = text.contact_allowances([], [])
    for item in file["edges"]:

        def edge(item: Dict[str, Any] = item) -> None:
            rule = item["rule"]
            if rule == "secret_requests":
                same(item["found"], text.secret_requests(item["text"], everything, none))
            elif rule == "blocked_words":
                same(item["found"], text.blocked_words(item["text"], text.word_list(item["blocked_words"], [])))
            elif rule == "contact_details":
                same(item["found"], text.contact_details(item["text"], nothing))
            else:
                raise AssertionError(f"an edge of an unknown rule: {rule}")

        cases.check(item["name"], edge)
    cases.done()


def _read(result: Any) -> Any:
    value, problem = result
    return value if value is not None else problem


def _expected(item: Dict[str, Any]) -> Any:
    return item["read"] if "read" in item else item.get("problem")


def test_addresses() -> None:
    file = vectors("addresses.json")
    cases = Cases("addresses.json")
    for item in file["web"]:
        cases.check(item["address"], lambda item=item: same(_expected(item), _read(read_web_address(item["address"]))))
    for item in file["app_paths"]:
        cases.check(item["path"], lambda item=item: same(_expected(item), _read(read_app_path(item["path"]))))
    for item in file["app_links"]:

        def link(item: Dict[str, Any] = item) -> None:
            same(item["scheme"], scheme_of(item["link"]), "scheme")
            same(_expected(item), _read(read_app_link(item["link"])))

        cases.check(item["link"], link)
    domains = [read_domain_pattern(item) for item in file["domain_patterns"]]
    for item in file["domains"]:
        cases.check(item["host"], lambda item=item: same(item["allowed"], domain_allowed(item["host"], domains)))  # type: ignore[arg-type]
    for item in file["invalid_domain_patterns"]:
        cases.check(item, lambda item=item: same(None, read_domain_pattern(item)))
    patterns = [read_path_pattern(item) for item in file["path_patterns"]]
    for item in file["path_matches"]:

        def matches(item: Dict[str, Any] = item) -> None:
            read, _ = read_app_path(item["path"])
            assert read is not None
            same(item["parameters"], path_parameters(read["segments"], patterns))  # type: ignore[arg-type]

        cases.check(item["path"], matches)
    for item in file["invalid_path_patterns"]:
        cases.check(item, lambda item=item: same(None, read_path_pattern(item)))
    for item in file["action_patterns"]:
        cases.check(item["pattern"], lambda item=item: same(item["read"], read_action_pattern(item["pattern"])))
    for item in file["service_addresses"]:

        def service(item: Dict[str, Any] = item) -> None:
            read, _ = read_service_address(item["address"])
            same(item["read"], None if read is None else {"host": read["host"], "port": read["port"], "path": read["path"]})

        cases.check(item["address"], service)
    for item in file["shared_suffixes"]:
        cases.check(f"shared {item['host']}", lambda item=item: same(item["shared"], is_shared_suffix(item["host"])))
    for item in file["clikgate_link_hosts"]:
        cases.check(
            f"clikgate link host {item['host']}", lambda item=item: same(item["clikgate_link_host"], is_clikgate_link_host(item["host"]))
        )
    cases.done()


def _domain(item: Dict[str, Any]) -> str:
    return ("*." if item["subdomains"] else "") + str(item["host"])


def settings_summary(r: rules_file.Rules) -> Dict[str, Any]:
    """The settings as the vectors write them out."""
    links = r.approval_links
    return {
        "mode": r.mode,
        "organization": r.organization,
        "web": {
            "domains": [_domain(item) for item in r.web_domains],
            "link_domains": [_domain(item) for item in r.web_link_domains],
            "parameters": r.web_parameters,
        },
        "app": {"schemes": r.app_schemes, "paths": r.app_paths, "other_paths": r.other_paths},
        "custom_actions": r.custom_actions,
        "placeholders": r.text_placeholders,
        "translation_keys": r.text_translation_keys,
        "languages": r.languages,
        "publishers": {"email_domains": r.publisher_email_domains, "roles": r.publisher_roles},
        "approval": {
            "test_messages": r.approval_test_messages,
            "live_previews": r.approval_live_previews,
            "timeout_hours": r.approval_timeout_hours,
            "webhook": r.approval_webhook,
            "links": None if links is None else {**links, "image_hosts": [_domain(item) for item in links["image_hosts"]]},
        },
        "limits": {"requests_per_hour": r.requests_per_hour, "max_days": r.max_days, "max_start_days": r.max_start_days},
        "keys": r.keys,
        "public_keys": [item.text for item in r.public_keys],
    }


def test_rules() -> None:
    file = vectors("rules.json")
    cases = Cases("rules.json")
    for item in file["settings"]:
        cases.check(item["name"], lambda item=item: same(item["settings"], settings_summary(rules_file.parse_rules(item["yaml"]))))
    cases.check("defaults", lambda: same(file["defaults"], settings_summary(rules_file.load_rules(None))))
    for item in file["invalid_settings_bytes"]:

        def from_bytes(item: Dict[str, Any] = item) -> None:
            line: Optional[int] = None
            try:
                rules_file.parse_rules(base64.b64decode(item["bytes_base64"]))
            except rules_file.RulesError as error:
                line = error.line
            same(item["error_line"], line)

        cases.check(item["name"], from_bytes)
    for item in file["settings_in_code"]:

        def in_code(item: Dict[str, Any] = item) -> None:
            read = rules_file.load_rules(item["settings"])
            same(item["digest"], read.source, "digest")
            same(item["read"], settings_summary(read))

        cases.check(item["name"], in_code)
    for item in file["invalid_settings_in_code"]:

        def invalid_in_code(item: Dict[str, Any] = item) -> None:
            given = item["settings"]
            if "live_parts" in (given.get("keys") or {}):
                given = {"keys": {"live": "".join(given["keys"]["live_parts"])}}
            try:
                rules_file.load_rules(given)
            except rules_file.RulesError as error:
                same(item["error"], str(error))
                return
            raise AssertionError("accepted")

        cases.check(item["name"], invalid_in_code)
    for index, item in enumerate(file["redacted_messages"]):
        cases.check(f"redacted {index}", lambda item=item: same(item["redacted"], rules_file.redact("".join(item["message_parts"]))))
    for item in file["invalid_settings"]:

        def invalid(item: Dict[str, Any] = item) -> None:
            yaml = str(item["yaml"]) if item.get("yaml") is not None else "".join(item["yaml_parts"])
            try:
                rules_file.parse_rules(yaml)
            except rules_file.RulesError as error:
                same([item["error"]["line"], item["error"]["message"]], [error.line, str(error)])
                return
            raise AssertionError("accepted")

        cases.check(item["name"], invalid)
    for item in file["delivery_settings"]:

        def delivery(item: Dict[str, Any] = item) -> None:
            for read in (rules_file.parse_rules(item["yaml"]), rules_file.load_rules(item["settings_in_code"])):
                same(
                    item["delivery"],
                    {
                        "max_per_day": read.delivery_max_per_day,
                        "max_per_week": read.delivery_max_per_week,
                        "max_overlays_per_session": read.delivery_max_overlays_per_session,
                        "allow_quiet_defaults_off": read.delivery_allow_quiet_defaults_off,
                    },
                )

        cases.check(f"delivery {item['name']}", delivery)
    for item in file["checks"]:

        def check(item: Dict[str, Any] = item) -> None:
            read, problem = document.read_message_document(item["document"])
            assert read is not None, problem
            loaded = rules_file.load_rules(None) if item["settings"] is None else rules_file.parse_rules(item["settings"])
            same(item["reasons"], rules.check_message(read, loaded, 0, item["enforce"], item.get("link_domains")))

        cases.check(item["name"], check)
    cases.done()


def _approval_answer(answer: str, request: Any) -> Any:
    """What the approval callback of a case answers: see the description of requests.json."""
    if answer == "approved":
        return request.approve(request["documents_sha256"], "ngozi@payease.com")
    if answer == "refused":
        return request.refuse(request["documents_sha256"], "ngozi@payease.com")
    if answer == "approved_earlier_for_other_documents":
        return request.approve("0" * 64, "ngozi@payease.com")
    if answer == "approved_with_no_hash":
        return request.approve(None, "ngozi@payease.com")
    if answer == "approved_without_the_documents":
        return "approved"
    if answer == "approved_for_other_documents":
        return {"decision": "approved", "documents_sha256": "0" * 64}
    return answer


def test_requests() -> None:
    file = vectors("requests.json")
    cases = Cases("requests.json")
    for item in file["cases"]:

        def one(item: Dict[str, Any] = item) -> None:
            spec = item["signer"]
            # The clock of the case: `now`, and from the moment the approver is asked `now_at_signing`, where a case has one
            clock = [spec["now"]]
            options: Dict[str, Any] = {
                "key": pick(spec["key"]),
                "backup_key": pick(spec["backup_key"]),
                "test_key": pick(spec["test_key"]),
                "now": lambda: clock[0] * 1000,
                "env": {},
                "logger": Quiet(),
                "sdk": "vectors",
            }
            if spec["settings"] is not None:
                options["rules"] = rules_file.parse_rules(spec["settings"])
            if spec["approve"] is not None:

                def approve(request: Any) -> Any:
                    if "now_at_signing" in spec:
                        clock[0] = spec["now_at_signing"]
                    return _approval_answer(spec["approve"], request)

                options["approve"] = approve
            signer = create_signer(options)
            assert signer is not None
            signer.note_revoked(spec["revoked_key_ids"])
            modes = spec["modes"]
            for request_id in spec["earlier_request_ids"]:
                signer.handle({**item["request"], "id": request_id}, modes)
            for documents in spec["earlier_documents"]:
                signer.handle({**item["request"], "documents": documents}, modes)
            response = json.loads(json.dumps(signer.handle(item["request"], modes)))
            if item["deterministic"]:
                same(item["response"], response)
                return
            # ECDSA: the signatures differ every time; everything else is the same, and both sets verify
            same({**item["response"], "signatures": None}, {**response, "signatures": None})
            for signatures in (response["signatures"], item["response"]["signatures"]):
                for index, items in enumerate(signatures):
                    for signature in items:
                        public = next(found for found in signer.public_keys() if found.key_id == signature["kid"])
                        # For a preview the signatures are for the text the answer carries: the document with its end in
                        signed_text = (response.get("signed_documents") or item["request"]["documents"])[index]
                        purpose = {"setup_check": "setup-check", "settings": "inapp-settings", "withdraw": "withdrawal"}.get(
                            item["request"]["purpose"], "inapp-message"
                        )
                        assert verify_document(public, purpose, signed_text.encode("utf-8"), signature)

        cases.check(item["name"], one)
    for index, item in enumerate(file["startup_lines"]):

        def line(item: Dict[str, Any] = item) -> None:
            spec = item["signer"]
            options: Dict[str, Any] = {
                "key": pick(spec["key"]),
                "backup_key": pick(spec["backup_key"]),
                "test_key": pick(spec["test_key"]),
                "env": {},
                "logger": Quiet(),
            }
            # Settings read from a file are named by the file's path; settings given as text stand for settings in code
            if spec["settings"] is not None and spec.get("settings_path") is None:
                options["rules"] = rules_file.parse_rules(spec["settings"])
            elif spec["settings"] is not None:
                options["rules"] = spec["settings_path"]
                options["read_file"] = lambda _path: spec["settings"]
            signer = create_signer(options)
            assert signer is not None
            same(item["line"], signer.startup_line(item.get("transport")))

        cases.check(f"startup_line {index}", line)
    cases.check("request_key_pattern", lambda: same(True, re.fullmatch(file["request_key_pattern"], file["route_request_key"]) is not None))
    for item in file["route_signatures"]:
        cases.check(
            item["name"],
            lambda item=item: same(
                item["problem"], check_request_signature(item["body"].encode("utf-8"), item["header"], item["request_key"], item["now"])
            ),
        )
    base = {"key": pick(["ed25519 live key 1"]), "now": lambda: file["now"] * 1000, "env": {}, "logger": Quiet(), "sdk": "vectors"}
    routes = {
        "open": create_signer({**base, "request_key": file["route_request_key"]}),
        "address_list": create_signer(
            {**base, "request_key": file["route_request_key"], "allowed_ips": ["203.0.113.0/24", "2001:db8::/32"], "trusted_proxies": 1}
        ),
        "no_request_key": create_signer(base),
        # Signing is off: no keys anywhere
        "off": create_signer({"env": {}, "logger": Quiet()}),
    }
    cases.check("off", lambda: same(None, routes["off"]))
    for item in file["route"]:

        def route(item: Dict[str, Any] = item) -> None:
            request = item["request"]
            if "body_filler" in request:
                body = bytes([request["body_filler"]["byte"]]) * request["body_filler"]["times"]
            elif "body_base64" in request:
                body = base64.b64decode(request["body_base64"])
            else:
                body = request["body"].encode("utf-8")
            status, headers, answer_body = route_handler(routes[item["route"]])(
                request["method"], request["headers"], body, request.get("remote_address")
            )
            answer = json.loads(answer_body)
            same(
                [item["status"], item["error"], item["response_status"]],
                [status, (answer.get("error") or {}).get("code"), answer.get("status") if status == 200 else None],
            )
            same("no-store", headers["Cache-Control"], "cache")

        cases.check(item["name"], route)
    ranges = [read_address_range(item) for item in file["address_ranges"]]
    for item in file["addresses"]:
        cases.check(item["address"], lambda item=item: same(item["allowed"], address_allowed(item["address"], ranges)))  # type: ignore[arg-type]
    for item in file["invalid_address_ranges"]:
        cases.check(item, lambda item=item: same(None, read_address_range(item)))
    for item in file["client_addresses"]:
        cases.check(
            str(item),
            lambda item=item: same(
                item["address"], client_address(item.get("remote_address"), item.get("forwarded_for"), item["trusted_proxies"])
            ),
        )
    for item in file["key_lists"]:
        cases.check(f"key list {item['value']!r}", lambda item=item: same(item["items"], split_key_list(item["value"])))
    for item in file["emails"]:
        cases.check(f"email {item['email']!r}", lambda item=item: same(item["accepted"], is_email(item["email"])))
    for item in file["chat_texts"]:
        cases.check(f"chat {item['text']!r}", lambda item=item: same(item["chat"], chat_text(item["text"])))
    cases.done()


def _state_of(state: Dict[str, Any]) -> verify.AppState:
    made = verify.new_app_state()
    for key_id in state["revoked_key_ids"]:
        made.revoke(key_id)
    made.versions.update(state["versions"])
    return made


def _state_as(state: verify.AppState) -> Dict[str, Any]:
    return {"revoked_key_ids": list(state.revoked), "versions": dict(state.versions)}


def _result_as(result: Dict[str, Any]) -> Dict[str, Any]:
    return {"ok": True, "key_id": result["key_id"]} if result["ok"] else {"ok": False, "failure": result["failure"]}


def test_verification_and_revocations() -> None:
    file = vectors("verification.json")
    cases = Cases("verification.json")
    for item in file["cases"]:

        def one(item: Dict[str, Any] = item) -> None:
            state = _state_of(item["state"])
            app = item["app"]
            trust = verify.AppTrust(verify.trusted_keys(app["signing_keys"]), app["mode"], app["platform"], app["identifier"])
            result = verify.verify_message(item["entry"], trust, state, item["now"], item.get("paired") is True, item.get("preview_id"))
            same(item["result"], _result_as(result), "result")
            may_show = verify.may_show_now(result["document"], trust, item["now"], item.get("paired") is True) if result["ok"] else False
            same(item["may_show"], may_show, "may_show")
            same(item["state_after"], _state_as(state), "state")

        cases.check(item["name"], one)
    trust = verify.AppTrust(
        verify.trusted_keys([key(name).public_key.text for name in ("ed25519 live key 1", "ed25519 backup key 1", "ed25519 test key 1")]),
        "live",
        "android",
        "com.payease.app",
    )
    state = verify.new_app_state()
    for item in file["manifests"]:

        def manifest(item: Dict[str, Any] = item) -> None:
            same(
                item["results"],
                [_result_as(result) for result in verify.verify_manifest(item["manifest"], trust, state, item["now"])],
                "results",
            )
            # From the first manifest that carried signed settings, the state names the ones the app holds
            held = {**_state_as(state), "signed_settings": state.settings} if verify.SETTINGS_NAME in state.versions else _state_as(state)
            same(item["state_after"], held, "state")

        cases.check(item["name"], manifest)
    for item in file["placeholder_values"]:
        cases.check(
            f"{item['name']}: {item['value']}",
            lambda item=item: same(item["accepted"], verify.accept_placeholder_value(item["name"], item["value"])),
        )
    for item in file["deep_links"]:
        cases.check(
            f"deep link {item['path']!r}", lambda item=item: same(item["open"], verify.deep_link_target(item["path"], item["app_schemes"]))
        )
    cases.done()
    notices = Cases("revocations.json")
    for item in vectors("revocations.json")["notices"]:

        def notice(item: Dict[str, Any] = item) -> None:
            fresh = verify.new_app_state()
            trust = verify.AppTrust(verify.trusted_keys(item["signing_keys"]), "live", "android", "com.payease.app")
            same(item["revoked_key_id"], verify.accept_revocation(item["notice"], trust, fresh), "revoked")
            same([] if item["revoked_key_id"] is None else [item["revoked_key_id"]], list(fresh.revoked), "state")

        notices.check(item["name"], notice)
    notices.done()


def _trust_of(app: Dict[str, Any]) -> verify.AppTrust:
    return verify.AppTrust(verify.trusted_keys(app["signing_keys"]), app["mode"], "android", "com.payease.app")


def _signing_input_case(file: Dict[str, Any]) -> None:
    given = file["signing_input"]
    same(given["input"], signing_input(given["purpose"], given["key_id"], given["text"].encode("utf-8")).decode("utf-8"))


def test_settings() -> None:
    file = vectors("settings.json")
    cases = Cases("settings.json")
    for item in file["documents"]:

        def good(item: Dict[str, Any] = item) -> None:
            read, problem = document.read_settings_document(item["text"])
            assert read is not None, problem
            same(item["sha256"], hashlib.sha256(item["text"].encode("utf-8")).hexdigest(), "sha256")

        cases.check(item["name"], good)
    for item in file["invalid_documents"]:

        def invalid(item: Dict[str, Any] = item) -> None:
            read, problem = document.read_settings_document(item["text"])
            same(item["problem"], "accepted" if read is not None else problem)

        cases.check(item["name"], invalid)
    cases.check("signing input", lambda: _signing_input_case(file))
    for item in file["cases"]:

        def one(item: Dict[str, Any] = item) -> None:
            trust = _trust_of(item["app"])
            state = _state_of(item["state"])
            state.settings = item["state"]["held"]
            result = None if item["signed_settings"] is None else verify.accept_settings(item["signed_settings"], trust, state, item["now"])
            shown = (
                None
                if result is None
                else {"ok": True, "key_id": result["key_id"], "version": result["document"]["version"]}
                if result["ok"]
                else {"ok": False, "failure": result["failure"]}
            )
            same(item["result"], shown, "result")
            same(item["in_force"], verify.settings_in_force(item["unsigned"], trust, state, item["now"]), "in force")
            same(item["state_after"], {"versions": dict(state.versions), "held": state.settings}, "state")
            # The same through a manifest
            again = _state_of(item["state"])
            again.settings = item["state"]["held"]
            verify.verify_manifest({"signed_settings": item["signed_settings"], "messages": []}, trust, again, item["now"])
            same(item["state_after"], {"versions": dict(again.versions), "held": again.settings}, "state through a manifest")

        cases.check(item["name"], one)
    for index, item in enumerate(file["message_limits"]):
        cases.check(
            f"message limit {index}", lambda item=item: same(item["limit"], verify.message_limit(item["own"], item["organisation"]))
        )
    cases.done()


def test_withdrawals() -> None:
    file = vectors("withdrawals.json")
    cases = Cases("withdrawals.json")
    for item in file["notices"]:
        cases.check(item["name"], lambda item=item: same(item["problem"], document.read_withdrawal_notice(item["text"])[1]))
    cases.check("signing input", lambda: _signing_input_case(file))
    for item in file["accept"]:

        def accept(item: Dict[str, Any] = item) -> None:
            trust = _trust_of(item["app"])
            state = _state_of(item["state"])
            same(item["withdrawn"], verify.accept_withdrawal(item["notice"], trust, state), "withdrawn")
            same(item["versions_after"], dict(state.versions), "versions")
            # The same through a manifest
            again = _state_of(item["state"])
            verify.verify_manifest({"withdrawals": [item["notice"]], "messages": []}, trust, again, file["now"])
            same(item["versions_after"], dict(again.versions), "versions through a manifest")

        cases.check(item["name"], accept)
    trust = verify.AppTrust(
        verify.trusted_keys([key(name).public_key.text for name in ("ed25519 live key 1", "ed25519 backup key 1", "ed25519 test key 1")]),
        "live",
        "android",
        "com.payease.app",
    )
    for item in file["after"]:

        def after(item: Dict[str, Any] = item) -> None:
            state = verify.new_app_state()
            assert verify.accept_withdrawal(file["example"], trust, state) is not None
            result = verify.verify_message(item["entry"], trust, state, file["now"], False, item.get("preview_id"))
            same(item["result"], _result_as(result), "result")

        cases.check(item["name"], after)
    cases.done()


class FakeLease:
    def __init__(self, mode: str, offered: Optional[List[Dict[str, Any]]] = None) -> None:
        self.mode = mode
        self.offered = offered or []
        self.sent: List[Dict[str, Any]] = []
        self.answers: List[Dict[str, Any]] = []

    def lease(self, body: Dict[str, Any]) -> Dict[str, Any]:
        self.sent.append(body)
        return {"requests": self.offered, "revoked_key_ids": []}

    def result(self, request_id: str, lease_id: str, response: Dict[str, Any]) -> str:
        reason = (response["reasons"][0]["code"] if response["reasons"] else None) if response["status"] == "refused" else None
        self.answers.append({"id": request_id, "status": response["status"], "reason": reason})
        return "accepted"


def test_transport() -> None:
    file = vectors("transport.json")
    cases = Cases("transport.json")
    for index, item in enumerate(file["backoff"]):
        cases.check(f"backoff {index}", lambda item=item: same(item["wait_ms"], backoff_ms(item["failures_in_a_row"], item["random"])))
    for item in file["lease_answers"]:
        cases.check(item["name"], lambda item=item: same(item["read"], read_lease_answer(item["body"], item["max_requests"])))
    signer = create_signer(
        {
            "key": pick(["ed25519 live key 1"]),
            "backup_key": pick(["ed25519 backup key 1"]),
            "test_key": pick(["ed25519 test key 1"]),
            "env": {},
            "logger": Quiet(),
            "sdk": "vectors",
        }
    )
    assert signer is not None
    for item in file["lease_bodies"]:

        def body(item: Dict[str, Any] = item) -> None:
            api = FakeLease(item["api_key_mode"])
            SigningWorker(signer, api, sdk="vectors").poll_once()
            sent = api.sent[0]
            assert re.fullmatch(r"[0-9a-f]{32}", sent["worker_id"]) is not None
            same(item["body"], {**sent, "worker_id": item["body"]["worker_id"]})

        cases.check(f"lease_body {item['api_key_mode']}", body)
    for item in file["result_answers"]:

        def answer(item: Dict[str, Any] = item) -> None:
            calls: List[Any] = []

            def fetch(
                url: str,
                method: str,
                headers: Dict[str, str],
                body: Optional[bytes] = None,
                timeout: float = 10.0,
                *,
                max_bytes: Optional[int] = None,
            ) -> HttpResponse:
                calls.append((method, url))
                text_body = (
                    '{"status":"accepted"}' if item["code"] is None else json.dumps({"error": {"code": item["code"], "message": "x"}})
                )
                return HttpResponse(item["status"], {}, text_body.encode("utf-8"))

            api = ClikgateApi("cg_live_vectors", "https://api.clikgate.com", fetch, "vectors")
            same(item["code"] or "accepted", api.result("sgr_x", "lse_x", {"status": "signed"}))
            same(("POST", "https://api.clikgate.com/v1/signing/requests/sgr_x/result"), calls[0])

        cases.check(f"result_answer {item['status']} {item['code']}", answer)
    clocked = create_signer(
        {
            "key": pick(["ed25519 live key 1"]),
            "backup_key": pick(["ed25519 backup key 1"]),
            "test_key": pick(["ed25519 test key 1"]),
            "now": lambda: vectors("requests.json")["now"] * 1000,
            "env": {},
            "logger": Quiet(),
            "sdk": "vectors",
        }
    )
    assert clocked is not None
    for item in file["polls"]:

        def poll(item: Dict[str, Any] = item) -> None:
            api = FakeLease(
                item["api_key_mode"],
                [{"lease_id": f"lse_{index}", "lease_seconds": 30, "request": request} for index, request in enumerate(item["offered"])],
            )
            SigningWorker(clocked, api, wait_seconds=0, max_requests=item["max_requests"], sdk="vectors").poll_once()
            same(item["answers"], api.answers)

        cases.check(item["name"], poll)
    cases.done()


class FakeVault:
    """Google Cloud KMS, AWS KMS or Azure Key Vault holding one vector key, answering a sign call as the vector says."""

    def __init__(self, item: Dict[str, Any]) -> None:
        self.item = item
        self.key = key("ed25519 live key 1" if item["algorithm"] == "ed25519" else "p256 live key 1").public_key
        self.sign_request: Dict[str, Any] = {}

    def spki(self) -> bytes:
        prefix = "302a300506032b6570032100" if self.key.algorithm == "ed25519" else "3059301306072a8648ce3d020106082a8648ce3d03010703420004"
        return bytes.fromhex(prefix) + self.key.bytes

    def __call__(
        self, url: str, method: str, headers: Dict[str, str], body: Any = None, timeout: float = 10.0, *, max_bytes: Optional[int] = None
    ) -> HttpResponse:
        lower = {name.lower(): value for name, value in headers.items()}
        vault = self.item["vault"]
        if ":asymmetricSign" in url or "/sign?" in url or lower.get("x-amz-target") == "TrentService.Sign":
            self.sign_request = {"method": method, "url": url, "headers": lower, "body": body}
            return HttpResponse(200, {}, json.dumps(self.item["sign_response"]).encode("utf-8"))
        if vault == "gcp-kms":
            pem = "-----BEGIN PUBLIC KEY-----\n" + base64.b64encode(self.spki()).decode("ascii") + "\n-----END PUBLIC KEY-----\n"
            answer: Dict[str, Any] = {
                "algorithm": "EC_SIGN_ED25519" if self.key.algorithm == "ed25519" else "EC_SIGN_P256_SHA256",
                "pem": pem,
            }
        elif vault == "aws-kms":
            answer = {
                "KeySpec": "ECC_NIST_EDWARDS25519" if self.key.algorithm == "ed25519" else "ECC_NIST_P256",
                "KeyUsage": "SIGN_VERIFY",
                "PublicKey": base64.b64encode(self.spki()).decode("ascii"),
            }
        else:
            x = base64.urlsafe_b64encode(self.key.bytes[:32]).decode("ascii").rstrip("=")
            y = base64.urlsafe_b64encode(self.key.bytes[32:]).decode("ascii").rstrip("=")
            answer = {"key": {"kty": "EC", "crv": "P-256", "x": x, "y": y}}
        return HttpResponse(200, {}, json.dumps(answer).encode("utf-8"))


_REFERENCES = {
    "gcp-kms": "gcp-kms://projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live",
    "aws-kms": "aws-kms://eu-west-1/1234abcd-12ab-34cd-56ef-1234567890ab",
    "azure-kv": "azure-kv://payease/clikgate-live/0123456789abcdef0123456789abcdef",
}


def test_vaults() -> None:
    file = vectors("vaults.json")
    cases = Cases("vaults.json")
    for item in file["references"]:
        cases.check(item["reference"], lambda item=item: same(item["read"], read_vault_reference(item["reference"])))
    sigv4 = file["sigv4"] if isinstance(file["sigv4"], list) else [file["sigv4"]]
    for index, item in enumerate(sigv4):

        def aws(item: Dict[str, Any] = item) -> None:
            request = item["request"]
            when = int(datetime.fromisoformat(request["time"].replace("Z", "+00:00")).timestamp() * 1000)
            signed = sign_aws_request(
                request["method"],
                request["url"],
                {},
                "",
                request["region"],
                request["service"],
                {"accessKeyId": request["access_key_id"], "secretAccessKey": "".join(request["secret_access_key_parts"])},
                when,
            )
            same(item["authorization"], signed["authorization"], "authorization")
            same(item["x_amz_date"], signed["x-amz-date"], "date")

        cases.check(f"sigv4 {index}", aws)
    for item in file["exchanges"]:

        def exchange(item: Dict[str, Any] = item) -> None:
            fake = FakeVault(item)
            resolver = vault_resolver(
                fake,
                {"AWS_ACCESS_KEY_ID": "AKIDEXAMPLE", "AWS_SECRET_ACCESS_KEY": "vectors"},
                lambda: 1_796_083_260_000,
                lambda _path: "",
                gcp_access_token=lambda: "token",
                azure_access_token=lambda: "token",
            )
            signing_key = resolver(_REFERENCES[item["vault"]], "live")
            same(item["signature_hex"], signing_key.sign(item["signing_input"].encode("ascii")).hex(), "signature")
            sent = fake.sign_request
            same(item["sign_request"]["method"], sent["method"], "method")
            same(item["sign_request"]["url"], sent["url"], "url")
            same(item["sign_request"]["body"], json.loads(sent["body"]), "body")
            if "target" in item["sign_request"]:
                same(item["sign_request"]["target"], sent["headers"].get("x-amz-target"), "target")

        cases.check(item["name"], exchange)
    cases.done()


def test_zz_report() -> None:
    """Writes the count of cases per file when CLIKGATE_SIGNING_VECTOR_REPORT names a file (the report of a run)."""
    target = os.environ.get("CLIKGATE_SIGNING_VECTOR_REPORT")
    if target:
        Path(target).write_text(json.dumps(COUNTS, indent=1) + "\n", encoding="utf-8")
    assert all(passed == total for passed, total in COUNTS.values()) or not COUNTS


_ = (approval, canonical, KEYS)
