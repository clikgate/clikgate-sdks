"""The signer: keys, rules and the one decision every request goes through, whichever way it arrived (the outgoing
connection or the signing route).

Secrets (the options, the keys, the environment) travel inside :class:`~._util.Secret` holders, so no repr, dump
or traceback of a signer shows them."""

from __future__ import annotations

import contextlib
import os
import re
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple, Union

from . import reasons
from ._util import Secret, ascii_lower, refuse_copy, utf8
from .address import domain_allowed
from .approval import ApprovalContext, approval_step, is_held_already, renews_what_was_signed, withdraws_what_was_signed
from .data import TABLE_VERSION, UNICODE_VERSION
from .document import (
    CLOCK_SECONDS,
    PREVIEW_SECONDS,
    document_type,
    documents_digest,
    preview_with_end,
    read_message_document,
    read_settings_document,
    read_setup_check,
    read_withdrawal_notice,
    write_revocation_notice,
)
from .http import Fetch
from .keys import KeyTextError, PublicKey, SigningKey, is_signing_key, local_signing_key, parse_secret_key
from .reasons import MAX_REASONS
from .request import AddressRange, check_request_signature, read_address_range, read_request
from .rules import check_message
from .rules_file import Rules, RulesError, load_rules, parse_rules, redact, redact_keys
from .signature import Signature, sign_document
from .vault import is_vault_reference, vault_resolver

VERSION = "1.0.0"
#: The Unicode version and the version of the tables the text rules use.
TABLES = f"{UNICODE_VERSION}-{TABLE_VERSION}"

#: The warning every start in ``automatic`` mode carries.
AUTOMATIC_WARNING = (
    "Clikgate signing is in automatic mode: every request from Clikgate is signed without being checked. That protects you from "
    "attacks on the network, not from misuse of a Clikgate account or of Clikgate itself."
)

#: The warning a start carries while a wildcard is an allowed web domain and no link domain is listed.
WILDCARD_WARNING = (
    'Clikgate signing: "web.domains" allows every host under a domain, and "web.link_domains" lists none. If Clikgate serves '
    'links on a host of yours (go.example.com), list it under "web.link_domains": where such a link leads is decided when it is '
    "opened, and a web button on it would not be signed with its destination."
)

#: The warning a start carries while any app page may be opened and none is listed.
OPEN_PATHS_WARNING = (
    "Clikgate signing: your signing settings list no app pages, so a message may open any page of your app, with whatever its path "
    'holds. If a page of your app takes a value from its path (a recipient, an amount), list your pages under "app.paths" and set '
    '"app.other_paths: refuse".'
)

_SLOT_NAME = {"live": "key", "backup": "backup_key", "test": "test_key"}
_SLOT_ROLES = {"live": ("live", "backup"), "backup": ("backup",), "test": ("test",)}
_ROLES = ("live", "backup", "test")
_REQUEST_KEY = re.compile(r"cgrk_[a-z2-7]{52}")
_KEY_SEPARATORS = re.compile(r"[ \t\r\n,]+")
_ONE_DIGIT = re.compile(r"[0-9]")
#: How many requests a process remembers having sent an approval link for.
_MAX_NOTIFIED = 10_000


class SigningConfigurationError(ValueError):
    """A problem with how signing is set up. Raised when the signer is made, never later. The message never holds a
    key: every message goes through the redaction rule, whatever was put into which setting."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(redact(message))
        self.code = code


class SigningUnavailableError(RuntimeError):
    """A key couldn't sign (its key vault is down). Not an answer to the request: Clikgate offers it again."""

    def __init__(self, message: str) -> None:
        super().__init__(redact(message))


class SigningLogger:
    """What the core logs through: ``info``, ``warn``, ``error`` and ``debug``, each with a message and a code."""

    def info(self, message: str, code: str) -> None:  # pragma: no cover - interface
        pass

    def warn(self, message: str, code: str) -> None:  # pragma: no cover - interface
        pass

    def error(self, message: str, code: str) -> None:  # pragma: no cover - interface
        pass

    def debug(self, message: str, code: str, fields: Optional[Dict[str, Any]] = None) -> None:  # pragma: no cover - interface
        pass


class _PrintLogger(SigningLogger):
    def info(self, message: str, code: str) -> None:
        import sys

        sys.stderr.write(f"{message}\n")

    warn = info
    error = info


def split_key_list(value: Optional[str]) -> List[str]:
    """The keys in one text: several may stand in it, separated by commas, spaces, tabs or line breaks (these five
    characters and no others)."""
    return [item for item in _KEY_SEPARATORS.split(value or "") if item != ""]


def _list(value: Any) -> List[Any]:
    """One key, several keys in one text, or a list of either."""
    out: List[Any] = []
    for item in [] if value is None else list(value) if isinstance(value, (list, tuple)) else [value]:
        if isinstance(item, str):
            out.extend(split_key_list(item))
        elif item is not None:
            out.append(item)
    return out


def _env(options: Dict[str, Any]) -> Mapping[str, str]:
    env = options.get("env")
    return env if env is not None else os.environ


def _forget(memory: Dict[str, int], now_seconds: int) -> None:
    """Makes room in a memory of what happened when: what is older than an hour goes first, then the oldest
    entries. What happened in the last hour is never forgotten for the sake of room."""
    if len(memory) < _MAX_NOTIFIED:
        return
    for key in [key for key, at in memory.items() if at <= now_seconds - 3600]:
        del memory[key]
    for key in list(memory):
        if len(memory) < _MAX_NOTIFIED:
            break
        del memory[key]


class _Notified:
    """Requests an approval link was sent for by this process, with the second each was sent."""

    def __init__(self) -> None:
        self.sent: Dict[str, int] = {}

    def has(self, key: str) -> bool:
        return key in self.sent

    def add(self, key: str, now_seconds: int) -> None:
        _forget(self.sent, now_seconds)
        self.sent[key] = now_seconds

    def sent_in_the_last_hour(self, now_seconds: int) -> int:
        return sum(1 for sent in self.sent.values() if sent > now_seconds - 3600)


class Signer:
    """The one decision-maker. Make it with :func:`create_signer`. What it shows of itself (repr, status) is key
    IDs, the mode and the rules: its keys, request key, callbacks and environment are held out of sight."""

    __slots__ = (
        "_lock",
        "_notified",
        "_options",
        "_recent",
        "_recent_withdrawals",
        "_request_key",
        "_revoked",
        "_slots",
        "_waiting_for_link",
        "allowed_ranges",
        "keys_from",
        "rules",
        "rules_name",
        "trusted_proxies",
    )

    def __init__(
        self,
        slots: Dict[str, List[SigningKey]],
        rules: Rules,
        keys_from: str,
        rules_name: str,
        options: Secret,
        allowed_ranges: Optional[List[AddressRange]],
        request_key: Optional[str] = None,
        trusted_proxies: int = 0,
    ) -> None:
        self._slots = slots
        self.rules = rules
        self.keys_from = keys_from
        self.rules_name = rules_name
        self._options = options
        #: the address ranges the signing route accepts, or None for any
        self.allowed_ranges = allowed_ranges
        #: how many proxies of the organisation's own stand in front of the signing route
        self.trusted_proxies = trusted_proxies
        self._request_key = Secret(request_key)
        self._revoked: List[str] = []
        #: request IDs counted against the hourly limit, with the second each was first seen
        self._recent: Dict[str, int] = {}
        # The withdrawals counted in the last hour, kept apart from the requests
        self._recent_withdrawals: Dict[str, int] = {}
        self._notified = _Notified()
        #: requests that were told they wait for their link, with the second each was last told
        self._waiting_for_link: Dict[str, int] = {}
        self._lock = threading.Lock()

    def __repr__(self) -> str:
        keys = ", ".join(f"{key['role']} {key['key_id']}" for key in self.status()["keys"])
        return f"Signer(keys=[{keys}], keys_from={self.keys_from!r}, rules={self.rules_name!r}, mode={self.rules.mode!r})"

    __reduce__ = __reduce_ex__ = refuse_copy("Signer")
    __copy__ = __deepcopy__ = refuse_copy("Signer")

    @property
    def _o(self) -> Dict[str, Any]:
        value: Dict[str, Any] = self._options.reveal()
        return value

    @property
    def reporter(self) -> SigningLogger:
        logger = self._o.get("logger")
        return logger if logger is not None else _PrintLogger()

    def now_seconds(self) -> int:
        now = self._o.get("now")
        return int(now() // 1000) if now is not None else int(time.time())

    @property
    def has_request_key(self) -> bool:
        """True when a request key is set, which turns the signing route on."""
        return self._request_key.reveal() is not None

    def route_signature_problem(self, body: bytes, header: Optional[str]) -> Optional[str]:
        """Checks the ``Clikgate-Signature`` header of a request to the signing route against this signer's request
        key. None when it is good, else why not. The key itself never leaves the signer."""
        key = self._request_key.reveal()
        if key is None:
            return "no_matching_signature"
        return check_request_signature(body, header, key, self.now_seconds())

    def public_keys(self) -> List[PublicKey]:
        """Every key loaded, with its role."""
        seen = set()
        out: List[PublicKey] = []
        for role in _ROLES:
            for key in self._slots[role]:
                if key.public_key.key_id not in seen:
                    seen.add(key.public_key.key_id)
                    out.append(key.public_key)
        return out

    def signing_keys(self, mode: str) -> List[SigningKey]:
        """The keys a document of this mode is signed with: every main key that isn't revoked, then the backup key."""
        if mode == "test":
            return list(self._slots["test"])
        out: List[SigningKey] = []
        for key in [*self._slots["live"], *self._slots["backup"]]:
            if key.public_key.key_id not in self._revoked and not any(item.public_key.key_id == key.public_key.key_id for item in out):
                out.append(key)
        return out

    def note_revoked(self, key_ids: List[str]) -> None:
        """Notes key IDs Clikgate says are revoked. Only this signer's own main keys are affected."""
        for key_id in key_ids:
            mine = next((key for key in self._slots["live"] if key.public_key.key_id == key_id and key.public_key.role == "live"), None)
            with self._lock:
                if mine is None or key_id in self._revoked:
                    continue
                self._revoked.append(key_id)
            if self.signing_keys("live"):
                self.reporter.warn(
                    f"Clikgate signing: key {key_id} is revoked; Live messages are now signed with the backup key", "signing_key_revoked"
                )
            else:
                self.reporter.warn(
                    f"Clikgate signing: key {key_id} is revoked and no other live key is loaded. Put the backup key in CLIKGATE_SIGNING_KEY (or signing.key) on this server",
                    "signing_key_revoked",
                )

    def status(self) -> Dict[str, Any]:
        keys = []
        for role in _ROLES:
            for key in self._slots[role]:
                keys.append(
                    {
                        "key_id": key.public_key.key_id,
                        "role": key.public_key.role,
                        "algorithm": key.public_key.algorithm,
                        "source": key.source,
                        "revoked": key.public_key.key_id in self._revoked,
                    }
                )
        return {
            "keys": keys,
            "keys_from": self.keys_from,
            "mode": self.rules.mode,
            "rules": self.rules_name,
            "rules_digest": self.rules.source,
            "tables": TABLES,
        }

    def startup_line(self, transport: Optional[str] = None) -> str:
        """Signing is on, which keys (by key ID, never the key) and which rules; ``transport`` says how requests
        arrive: ``outgoing connection``, ``signing route``, or ``outgoing connection and signing route``."""

        def part(role: str, name: str) -> str:
            keys = self._slots[role]
            if not keys:
                return f"no {name} key"
            return ", ".join(f"{name} key {key.public_key.key_id} ({key.source})" for key in keys)

        line = f"Clikgate signing is on: {part('live', 'live')}, {part('backup', 'backup')}, {part('test', 'test')}; keys from {self.keys_from}; rules {self.rules_name}; mode {self.rules.mode}"
        return line if transport is None else f"{line}; {transport}"

    def announce(self, transport: Optional[str] = None) -> None:
        """Logs the start-up line, and the warnings a set-up carries: automatic mode, and app pages left open."""
        self.reporter.info(self.startup_line(transport), "signing_on")
        if self.rules.mode == "automatic":
            self.reporter.warn(AUTOMATIC_WARNING, "signing_automatic_mode")
            return
        if not self.rules.app_paths and self.rules.other_paths == "allow":
            self.reporter.warn(OPEN_PATHS_WARNING, "signing_app_paths_open")
        if not self.rules.web_link_domains and any(domain["subdomains"] for domain in self.rules.web_domains):
            self.reporter.warn(WILDCARD_WARNING, "signing_wildcard_without_link_domains")

    def info(self) -> Dict[str, str]:
        return {
            "core": VERSION,
            "sdk": self._o.get("sdk") or f"clikgate-signing/{VERSION}",
            "mode": self.rules.mode,
            "rules": self.rules.source,
            "tables": TABLES,
        }

    def _refused(self, request_id: str, found: List[Dict[str, Any]]) -> Dict[str, Any]:
        return {"protocol": 1, "id": request_id, "status": "refused", "reasons": found[:MAX_REASONS], "signer": self.info()}

    def _record(self, request: Optional[Dict[str, Any]], response: Dict[str, Any]) -> None:
        publisher = (
            ""
            if request is None
            else (
                request["publisher"]["email"]
                if request["publisher"].get("email") is not None
                else f"api_key:{request['publisher'].get('api_key_prefix', '')}"
            )
        )
        key_ids: List[str] = []
        if response["status"] == "signed":
            for signatures in response["signatures"]:
                for signature in signatures:
                    if signature["kid"] not in key_ids:
                        key_ids.append(signature["kid"])
        record = {
            "request_id": response["id"],
            "status": response["status"],
            "purpose": "" if request is None else request["purpose"],
            "mode": "" if request is None else request["mode"],
            "organization_id": "" if request is None else request["organization_id"],
            "publisher": publisher,
            "reason_codes": [reason["code"] for reason in response["reasons"]] if response["status"] == "refused" else [],
            "key_ids": key_ids,
            "documents": 0 if request is None else len(request["documents"]),
        }
        # A log line carries internal IDs only: the publisher's email goes to on_decision, not to the log
        with contextlib.suppress(Exception):
            fields = {**record, "publisher": "" if request is None else request["publisher"].get("id", "")}
            self.reporter.debug(f"Clikgate signing: request {record['request_id']} {record['status']}", "signing_decision", fields)
        on_decision = self._o.get("on_decision")
        if on_decision is not None:
            try:
                on_decision(record)
            except Exception:
                self.reporter.error("Clikgate signing: the on_decision callback raised", "signing_on_decision_failed")

    def _publisher_allowed(self, request: Dict[str, Any]) -> bool:
        """``publishers.roles`` names the roles that may publish, and ``api_key`` for API keys;
        ``publishers.email_domains`` the email domains of the users who may. As soon as either is set, an API key
        publishes only when ``roles`` lists ``api_key``."""
        domains = self.rules.publisher_email_domains
        roles = self.rules.publisher_roles
        publisher = request["publisher"]
        if publisher["type"] == "api_key":
            return domains is None if roles is None else "api_key" in roles
        # The word `api_key` in the list stands for API keys: a user whose role has that name is not let in by it
        if roles is not None and (publisher.get("role") == "api_key" or publisher.get("role", "") not in roles):
            return False
        if domains is not None:
            # The part after the "@", with A to Z as a to z and nothing else changed
            email = ascii_lower(publisher.get("email") or "")
            return email[email.rfind("@") + 1 :] in domains
        return True

    def _within_limit(self, request: Dict[str, Any], digest: str, now: int, waiting: bool, withdrawal: bool = False) -> bool:
        """The hourly limit counts requests, not offers: a request that was counted, or that comes back with this
        signer's own state token because it is waiting for approval, is never counted again. A request is its ID
        together with its documents: the same ID with other documents is another request. Withdrawals that would be
        signed have a count of their own, beside the count of all requests."""
        limit = self.rules.withdrawals_per_hour if withdrawal else self.rules.requests_per_hour
        recent = self._recent_withdrawals if withdrawal else self._recent
        if limit == 0:
            return True
        with self._lock:
            for request_id in list(recent):
                if recent[request_id] > now - 3600:
                    break
                del recent[request_id]
            key = f"{request['id']}:{digest}"
            if waiting or key in recent:
                return True
            if len(recent) >= limit:
                return False
            recent[key] = now
            return True

    @staticmethod
    def _problem(problem: Dict[str, str], index: int) -> Dict[str, Any]:
        where: Dict[str, Any] = {"document": index}
        if problem.get("path") is not None:
            where["path"] = problem["path"]
        if problem["code"] == "not_canonical":
            return reasons.not_canonical(where)
        if problem["code"] == "unsupported_document":
            return reasons.unsupported_document(where)
        return reasons.invalid_document(where)

    def handle(self, value: Any, modes: Optional[Sequence[str]] = None) -> Dict[str, Any]:
        """Decides one signing request (parsed JSON). ``modes``: the modes this caller takes requests for (the
        outgoing connection passes what its API key covers). Never raises for anything in the request; raises
        :class:`SigningUnavailableError` only when a key couldn't sign."""
        request, request_id, reason = read_request(value)
        if request is None:
            response = self._refused(request_id, [reason] if reason is not None else [])
            self._record(None, response)
            return response
        response = self._decide(request, modes)
        self._record(request, response)
        return response

    def _check_documents(self, request: Dict[str, Any], now: int, enforce: bool) -> List[Dict[str, Any]]:
        found: List[Dict[str, Any]] = []
        if request["purpose"] == "settings":
            # One settings document for the organisation and mode
            if len(request["documents"]) != 1:
                return [reasons.invalid_request()]
            d, problem = read_settings_document(request["documents"][0])
            if d is None:
                found.append(self._problem(problem or {"code": "invalid_document"}, 0))
            elif d["org"] != request["organization_id"]:
                found.append(reasons.organization_mismatch({"document": 0, "path": "/org"}))
            elif d["mode"] != request["mode"]:
                found.append(reasons.mode_mismatch({"document": 0, "path": "/mode"}))
            elif d["not_after"] <= now:
                found.append(reasons.already_ended({"document": 0, "path": "/not_after"}))
            # Signed settings always end. Where rules run they are signed for a limited time, like a message
            elif enforce and d["not_after"] - now > self.rules.max_days * 86_400 + CLOCK_SECONDS:
                found.append(reasons.window_too_long({"document": 0, "path": "/not_after"}, self.rules.max_days))
            else:
                settings = d["settings"]
                # The ceilings of the settings file apply in every mode, automatic included
                for name, highest in (
                    ("per_day", self.rules.delivery_max_per_day),
                    ("per_week", self.rules.delivery_max_per_week),
                    ("overlays_per_session", self.rules.delivery_max_overlays_per_session),
                ):
                    if settings["limits"][name] > highest:
                        found.append(reasons.limit_too_high({"document": 0, "path": f"/settings/limits/{name}"}, name, highest))
                if not settings["quiet"]["defaults"] and not self.rules.delivery_allow_quiet_defaults_off:
                    found.append(reasons.quiet_defaults_required({"document": 0, "path": "/settings/quiet/defaults"}))
                # Where rules run and the file lists web domains, the signed list stays inside them
                listed = enforce and bool(self.rules.web_domains)
                # Settings that name no domains allow every domain: not where the file lists the ones it allows
                if listed and settings["web_domains"] is None and len(found) < MAX_REASONS:
                    found.append(reasons.any_domain_not_allowed({"document": 0, "path": "/settings/web_domains"}))
                hosts = (settings["web_domains"] or []) if listed else []
                for index, host in enumerate(hosts):
                    if len(found) >= MAX_REASONS:
                        break
                    if not domain_allowed(host, self.rules.web_domains):
                        found.append(reasons.domain_not_allowed({"document": 0, "path": f"/settings/web_domains/{index}"}, host))
            return found
        if request["purpose"] == "withdraw":
            # One notice. No rule about content applies to it: taking a message away is never refused for what the
            # message held. What it must bring is looked at once the keys are known
            if len(request["documents"]) != 1:
                return [reasons.invalid_request()]
            notice, problem = read_withdrawal_notice(request["documents"][0])
            if notice is None:
                found.append(self._problem(problem or {"code": "invalid_document"}, 0))
            elif notice["org"] != request["organization_id"]:
                found.append(reasons.organization_mismatch({"document": 0, "path": "/org"}))
            elif notice["mode"] != request["mode"]:
                found.append(reasons.mode_mismatch({"document": 0, "path": "/mode"}))
            return found
        if request["purpose"] == "setup_check":
            if len(request["documents"]) != 1:
                return [reasons.invalid_request()]
            check, problem = read_setup_check(request["documents"][0])
            if check is None:
                found.append(self._problem(problem or {"code": "invalid_document"}, 0))
            elif check["org"] != request["organization_id"]:
                found.append(reasons.organization_mismatch({"document": 0, "path": "/org"}))
            elif check["mode"] != request["mode"]:
                found.append(reasons.mode_mismatch({"document": 0, "path": "/mode"}))
            return found
        given = request["info"].get("link_domains")
        link_domains = [item for item in given if isinstance(item, str)] if isinstance(given, list) else []
        # A published message is signed for a limited time, and not long before it starts; a preview has no window of
        # its own (the signer writes its end when it signs). Both limits leave room for clocks that differ
        max_seconds = self.rules.max_days * 86_400 + CLOCK_SECONDS
        max_start_seconds = self.rules.max_start_days * 86_400 + CLOCK_SECONDS
        for index, text in enumerate(request["documents"]):
            if len(found) >= MAX_REASONS:
                break
            document, problem = read_message_document(text, "request")
            if document is None:
                # A setup check where a message belongs is a request that doesn't hold together
                if document_type(text) == "setup_check":
                    found.append(reasons.invalid_document({"document": index, "path": "/type"}))
                else:
                    found.append(self._problem(problem or {"code": "invalid_document"}, index))
                continue
            not_after = document["not_after"]
            not_before = document["not_before"]
            preview = document["preview"] is not False
            windowed = enforce and not preview
            if document["org"] != request["organization_id"]:
                found.append(reasons.organization_mismatch({"document": index, "path": "/org"}))
            elif document["mode"] != request["mode"]:
                found.append(reasons.mode_mismatch({"document": index, "path": "/mode"}))
            elif preview != (request["purpose"] == "preview"):
                found.append(reasons.invalid_document({"document": index, "path": "/preview"}))
            elif not_after is not None and not_after <= now:
                found.append(reasons.already_ended({"document": index, "path": "/not_after"}))
            # A signature is good for a limited time: a message with no end, or a longer one, is asked for again
            elif windowed and (not_after is None or not_after - max(now, now if not_before is None else not_before) > max_seconds):
                found.append(reasons.window_too_long({"document": index, "path": "/not_after"}, self.rules.max_days))
            # And it is not signed long before it starts: the rules that count are the ones in force near that time
            elif windowed and not_before is not None and not_before - now > max_start_seconds:
                found.append(reasons.start_too_far({"document": index, "path": "/not_before"}, self.rules.max_start_days))
            else:
                found.extend(check_message(document, self.rules, index, enforce, link_domains))
        return found

    def _decide(self, request: Dict[str, Any], modes: Optional[Sequence[str]]) -> Dict[str, Any]:
        now = self.now_seconds()
        enforce = self.rules.mode != "automatic"
        if request["expires_at"] < now:
            return self._refused(request["id"], [reasons.request_expired()])
        if self.rules.organization is not None and request["organization_id"] != self.rules.organization:
            return self._refused(request["id"], [reasons.organization_mismatch()])
        if modes is not None and request["mode"] not in modes:
            return self._refused(request["id"], [reasons.mode_not_served(request["mode"])])
        # Who may publish is a rule about messages and settings. A setup check has no publisher, and a withdrawal
        # only ever takes a message away
        if enforce and request["purpose"] not in ("setup_check", "withdraw") and not self._publisher_allowed(request):
            return self._refused(request["id"], [reasons.publisher_not_allowed()])
        keys = self.signing_keys(request["mode"])
        digest = documents_digest(request["documents"])
        held_already = is_held_already(request, digest, keys)
        if not self._within_limit(request, digest, now, held_already):
            return self._refused(request["id"], [reasons.rate_limited()])

        purpose = {"setup_check": "setup-check", "settings": "inapp-settings", "withdraw": "withdrawal"}.get(
            request["purpose"], "inapp-message"
        )
        found = self._check_documents(request, now, enforce)
        if found:
            return self._refused(request["id"], found)

        if not keys:
            revoked = request["mode"] == "live" and any(key.public_key.key_id in self._revoked for key in self._slots["live"])
            return self._refused(request["id"], [reasons.signing_key_revoked() if revoked else reasons.no_key_for_mode(request["mode"])])

        if request["purpose"] == "withdraw":
            # A notice is signed only for a message this signer signed, up to the version it signed: whoever sends
            # the requests can't take away a version that was never published, or the ones still to come. In every mode
            notice = read_withdrawal_notice(request["documents"][0])[0]
            if notice is None or not withdraws_what_was_signed(request, notice, [key.public_key for key in keys]):
                return self._refused(request["id"], [reasons.withdrawal_not_proven()])
            # And only so many an hour
            if not self._within_limit(request, digest, now, held_already, True):
                return self._refused(request["id"], [reasons.rate_limited()])

        # What waits for a person: Live messages and Live settings; previews in a Live app unless the settings say
        # otherwise; Test messages and Test settings only when the settings ask for it. A withdrawal waits only
        # where the settings ask for that
        waits = (
            self.rules.approval_test_messages
            if request["mode"] == "test"
            else request["purpose"] != "preview" or self.rules.approval_live_previews
        )
        # A renewal of what this signer signed, with nothing changed but its end, was approved when it was first
        # signed: nobody is asked again, unless the settings want a person every time
        renewal = (
            self.rules.mode == "approval"
            and waits
            and self.rules.approval_renew_unchanged
            and renews_what_was_signed(request, [key.public_key for key in keys], now)
        )
        if renewal:
            # The request's ID and nothing of its documents or of a key
            self.reporter.info(
                f"Clikgate signing: request {request['id']} is a renewal of unchanged content and was signed without a second approval",
                "signing_renewed_unchanged",
            )
        asks = request["purpose"] != "setup_check" and (request["purpose"] != "withdraw" or self.rules.approval_withdrawals)
        if self.rules.mode == "approval" and asks and waits and not renewal:
            fetch = self._o.get("fetch") or _default_fetch()
            env = _env(self._o)
            outcome = approval_step(
                ApprovalContext(
                    request,
                    digest,
                    keys,
                    now,
                    self.rules.approval_timeout_hours,
                    self._o.get("approve"),
                    self.rules.approval_webhook,
                    self.rules.approval_links,
                    env.get,
                    fetch,
                    lambda code, message: self._approval_warning(code, message, f"{request['id']}:{digest}", now),
                    self._notified,
                )
            )
            if outcome["outcome"] == "refused":
                return self._refused(request["id"], [reasons.refused_by_approver()])
            if outcome["outcome"] == "timed_out":
                return self._refused(request["id"], [reasons.approval_timed_out()])
            if outcome["outcome"] == "held":
                return {
                    "protocol": 1,
                    "id": request["id"],
                    "status": "held",
                    "hold": {
                        "code": "waiting_for_approval",
                        "message": "Waiting for approval in your organisation's system",
                        "retry_after": outcome["retry_after"],
                    },
                    "signer_state": outcome["state"],
                    "signer": self.info(),
                }

        signatures: List[List[Signature]] = []
        failure: Optional[str] = None
        # A preview lasts half an hour from the moment it is signed, however long it waited for a person: its end is
        # written now, into the text that is signed, and the answer carries that text
        preview = request["purpose"] == "preview"
        preview_end = self.now_seconds() + PREVIEW_SECONDS
        signed_documents = [preview_with_end(text, preview_end) for text in request["documents"]] if preview else request["documents"]
        try:
            for text in signed_documents:
                data = utf8(text)
                signatures.append([sign_document(key, purpose, data) for key in keys])
        except Exception as error:
            # The key (a vault, usually) couldn't sign. That is not a refusal: the request stays open and is tried again
            failure = redact(str(error) or type(error).__name__)
        if failure is not None:
            self.reporter.error(f"Clikgate signing: request {request['id']} could not be signed: {failure}", "signing_failed")
            raise SigningUnavailableError(failure)
        if preview:
            return {
                "protocol": 1,
                "id": request["id"],
                "status": "signed",
                "signatures": signatures,
                "signed_documents": signed_documents,
                "signer": self.info(),
            }
        return {"protocol": 1, "id": request["id"], "status": "signed", "signatures": signatures, "signer": self.info()}

    def _approval_warning(self, code: str, message: str, key: str, now: int) -> None:
        # A request that waits for its link is offered again every minute: it is told once an hour
        if code == "approval_links_limit":
            with self._lock:
                told = self._waiting_for_link.get(key)
                if told is not None and told > now - 3600:
                    return
                _forget(self._waiting_for_link, now)
                self._waiting_for_link[key] = now
        self.reporter.warn(f"Clikgate signing: {message}", code)

    def revoke(self, which: str, organization: Optional[str] = None) -> Dict[str, Any]:
        """Revokes the main key: makes a revocation notice for it, signed with the backup key, and from then on this
        process signs Live messages with the backup key. With several main keys loaded it is the first one that
        isn't revoked yet. The notice must reach Clikgate. It can't be undone."""
        if which != "live":
            raise SigningConfigurationError("signing_key_invalid", "Only the main key can be revoked: revoke('live')")
        org = organization if organization is not None else self.rules.organization
        if org is None:
            raise SigningConfigurationError(
                "signing_rules_invalid",
                "Give your organisation ID: revoke('live', 'org_\u2026'), or set \"organization\" in the signing settings",
            )
        if not self._slots["backup"]:
            raise SigningConfigurationError(
                "signing_no_keys",
                "Revoking needs the backup key: set CLIKGATE_SIGNING_BACKUP_KEY (or signing.backup_key) where you run this",
            )
        backup = self._slots["backup"][0]
        target = next(
            (key for key in self._slots["live"] if key.public_key.role == "live" and key.public_key.key_id not in self._revoked), None
        )
        if target is None:
            raise SigningConfigurationError("signing_no_keys", "There is no main key loaded here to revoke")
        signed = write_revocation_notice(org, target.public_key.key_id, self.now_seconds())
        signatures = [sign_document(backup, "revocation", utf8(signed))]
        with self._lock:
            self._revoked.append(target.public_key.key_id)
        self.reporter.warn(
            f"Clikgate signing: key {target.public_key.key_id} is revoked. Live messages are now signed with the backup key {backup.public_key.key_id}. "
            "On every signing server, put the backup key in CLIKGATE_SIGNING_KEY (or signing.key)",
            "signing_key_revoked",
        )
        return {"signed": signed, "signatures": signatures, "revoked_kid": target.public_key.key_id}


def _default_fetch() -> Fetch:
    import httpx

    from .http import httpx_fetch

    return httpx_fetch(httpx.Client(follow_redirects=False))


def _read_rules(options: Dict[str, Any], env: Mapping[str, str]) -> Tuple[Rules, str]:
    given = options.get("rules")
    try:
        if isinstance(given, Rules):
            return given, ("built-in" if given.source == "built-in" else "code")
        if isinstance(given, dict):
            return load_rules(given), "code"
        path = str(given) if isinstance(given, (str, Path)) else env.get("CLIKGATE_SIGNING_RULES")
        if not path:
            return load_rules(None), "built-in"
        # The file's bytes, so that a file that isn't UTF-8 stops the load instead of being read with repairs
        read_file = options.get("read_file") or (lambda name: Path(name).read_bytes())
        content: Union[str, bytes, None] = None
        try:
            content = read_file(path)
        except Exception:
            content = None
        if not isinstance(content, (str, bytes)):
            raise SigningConfigurationError("signing_rules_invalid", f"The signing settings file can't be read: {path}")
        # The file was read and is a settings file: its path is shown whole. A path is not a secret
        return parse_rules(content), redact_keys(path)
    except RulesError as error:
        message = str(error)
    raise SigningConfigurationError("signing_rules_invalid", message)


_Loaded = Tuple[Dict[str, List[Any]], str, Rules, str]


def _load(options: Dict[str, Any]) -> Optional[_Loaded]:
    env = _env(options)
    rules, name = _read_rules(options, env)
    slots: Dict[str, List[Any]]
    in_code = {"live": _list(options.get("key")), "backup": _list(options.get("backup_key")), "test": _list(options.get("test_key"))}
    # First match wins, and sources are never mixed: keys in code, then the settings file's, then the environment's
    if sum(len(items) for items in in_code.values()) > 0:
        slots = in_code
        keys_from = "code"
    elif rules.keys is not None and sum(len(items) for items in rules.keys.values()) > 0:
        slots = {role: list(rules.keys[role]) for role in _ROLES}
        keys_from = "the settings file"
    else:
        slots = {
            "live": split_key_list(env.get("CLIKGATE_SIGNING_KEY")),
            "backup": split_key_list(env.get("CLIKGATE_SIGNING_BACKUP_KEY")),
            "test": split_key_list(env.get("CLIKGATE_SIGNING_TEST_KEY")),
        }
        keys_from = "the environment"
    if sum(len(items) for items in slots.values()) == 0:
        return None
    # Each key text is held out of sight from here on
    hidden = {role: [item if not isinstance(item, str) else Secret(item) for item in items] for role, items in slots.items()}
    return hidden, keys_from, rules, name


def _parse_hidden(text: Secret) -> Tuple[Optional[Any], str]:
    """Parses a hidden secret key: ``(key, "")`` or ``(None, why)``; the text never reaches a message or a traceback."""
    try:
        return parse_secret_key(text.reveal()), ""
    except KeyTextError as error:
        return None, str(error)


def _local_key(item: Any, slot: str) -> Optional[SigningKey]:
    roles = _SLOT_ROLES[slot]
    if not isinstance(item, Secret):
        if not is_signing_key(item):
            raise SigningConfigurationError(
                "signing_key_invalid", f"signing.{_SLOT_NAME[slot]}: give a secret key, a key vault reference or a list of them"
            )
        role = item.public_key.role
        if role not in roles:
            raise SigningConfigurationError(
                "signing_key_wrong_slot", f"signing.{_SLOT_NAME[slot]} holds a {role} key. It takes {' or '.join(roles)} keys"
            )
        result: SigningKey = item
        return result
    if is_vault_reference(item.reveal()):
        return None
    secret, why = _parse_hidden(item)
    if secret is None:
        raise SigningConfigurationError("signing_key_invalid", f"signing.{_SLOT_NAME[slot]}: {why}")
    if secret.role not in roles:
        raise SigningConfigurationError(
            "signing_key_wrong_slot", f"signing.{_SLOT_NAME[slot]} holds a {secret.role} key. It takes {' or '.join(roles)} keys"
        )
    return local_signing_key(secret)


def _ranges(options: Dict[str, Any]) -> Optional[List[AddressRange]]:
    given = options.get("allowed_ips")
    items = (
        split_key_list(given)
        if isinstance(given, str)
        else list(given)
        if given is not None
        else split_key_list(_env(options).get("CLIKGATE_SIGNING_ALLOWED_IPS"))
    )
    if not items:
        return None
    out: List[AddressRange] = []
    for item in items:
        found = read_address_range(item) if isinstance(item, str) else None
        if found is None:
            raise SigningConfigurationError(
                "signing_allowed_ips_invalid", f'signing.allowed_ips: "{item}" isn\'t an address or a range such as 203.0.113.0/24'
            )
        out.append(found)
    return out


def _request_key(options: Dict[str, Any]) -> Optional[str]:
    """The request key of the signing route: the option, else ``CLIKGATE_SIGNING_REQUEST_KEY``; None when not set."""
    key = options.get("request_key")
    if key is None:
        key = _env(options).get("CLIKGATE_SIGNING_REQUEST_KEY")
    if key is None or key == "":
        return None
    if not isinstance(key, str) or _REQUEST_KEY.fullmatch(key) is None:
        raise SigningConfigurationError(
            "signing_request_key_invalid",
            'signing.request_key must be the request key from Settings \u203a Signing (it starts with "cgrk" and an underscore)',
        )
    return key


def _trusted_proxies(options: Dict[str, Any]) -> int:
    """How many proxies of the organisation's own stand in front of the route: the option (0 to 9), else
    ``CLIKGATE_SIGNING_TRUSTED_PROXIES`` (one digit; anything else is 0)."""
    given = options.get("trusted_proxies")
    if given is not None:
        return given if isinstance(given, int) and not isinstance(given, bool) and 0 <= given <= 9 else 0
    text = _env(options).get("CLIKGATE_SIGNING_TRUSTED_PROXIES") or ""
    return int(text) if _ONE_DIGIT.fullmatch(text) is not None else 0


def _approval_ready(rules: Rules, options: Dict[str, Any]) -> None:
    if rules.mode == "approval" and options.get("approve") is None and rules.approval_webhook is None and rules.approval_links is None:
        raise SigningConfigurationError(
            "signing_approval_not_set_up",
            'Approval mode needs a way to ask your people: signing.approve in code, or "approval.webhook" or "approval.links" in the signing settings',
        )


def _hold(options: Union[Secret, Dict[str, Any], None]) -> Secret:
    return options if isinstance(options, Secret) else Secret(dict(options or {}))


def check_signer_options(options: Union[Secret, Dict[str, Any], None] = None) -> bool:
    """Checks everything that can be checked without the network. Raises :class:`SigningConfigurationError`.
    Returns False when signing is off (no keys, or ``enabled`` False)."""
    held = _hold(options)
    del options
    return _check(held)


def _check(held: Secret) -> bool:
    o: Dict[str, Any] = held.reveal()
    if o.get("enabled") is False:
        return False
    loaded = _load(o)
    if loaded is None:
        return False
    for role in _ROLES:
        for item in loaded[0][role]:
            _local_key(item, role)
    _ranges(o)
    _request_key(o)
    _approval_ready(loaded[2], o)
    return True


def create_signer(options: Union[Secret, Dict[str, Any], None] = None) -> Optional[Signer]:
    """Makes the signer from the options, the settings file and the environment. None when signing is off. Keys
    come from one place only, the first that has any: the options, the settings file's ``keys``, the environment.

    Options: ``key``, ``backup_key``, ``test_key`` (a secret key, several in one text separated by commas, spaces or
    line breaks, a key vault reference, a :class:`SigningKey`, or a list of these), ``rules``, ``enabled``,
    ``approve``, ``on_decision``, ``request_key``, ``allowed_ips``, ``trusted_proxies``, ``sdk``, and the seams
    ``env``, ``logger``, ``now`` (milliseconds), ``read_file``, ``vault``, ``fetch``."""
    held = _hold(options)
    del options
    return _create(held)


def _create(held: Secret) -> Optional[Signer]:
    o: Dict[str, Any] = held.reveal()
    if o.get("enabled") is False:
        return None
    loaded = _load(o)
    if loaded is None:
        return None
    slots_in, keys_from, rules, rules_name = loaded
    allowed = _ranges(o)
    route_key = _request_key(o)
    _approval_ready(rules, o)
    slots: Dict[str, List[SigningKey]] = {"live": [], "backup": [], "test": []}
    resolver: Optional[Callable[[str, str], SigningKey]] = o.get("vault")
    for role in _ROLES:
        for item in slots_in[role]:
            key = _local_key(item, role)
            if key is None:
                if resolver is None:
                    resolver = vault_resolver(o.get("fetch") or _default_fetch(), o.get("env"), o.get("now"), o.get("read_file"))
                failure: Optional[str] = None
                try:
                    key = resolver(item.reveal(), role)
                except SigningConfigurationError:
                    raise
                except Exception as error:
                    failure = str(error) or type(error).__name__
                if failure is not None or key is None:
                    raise SigningConfigurationError(
                        "signing_vault_unavailable", f"signing.{_SLOT_NAME[role]}: the key vault key can't be used: {failure}"
                    )
            if any(existing.public_key.key_id == key.public_key.key_id for existing in slots[role]):
                continue
            listed = rules.public_keys
            # A listed key is listed with its role: a key listed as a test key can't be loaded as a live one
            if listed and not any(entry.key_id == key.public_key.key_id and entry.role == key.public_key.role for entry in listed):
                raise SigningConfigurationError(
                    "signing_key_not_listed",
                    f'signing.{_SLOT_NAME[role]}: key {key.public_key.key_id} isn\'t one of "public_keys" in the signing settings as a {key.public_key.role} key',
                )
            slots[role].append(key)
    return Signer(slots, rules, keys_from, rules_name, held, allowed, route_key, _trusted_proxies(o))
