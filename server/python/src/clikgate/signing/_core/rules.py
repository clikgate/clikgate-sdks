"""The checks a message goes through before it is signed. The structural checks always run; the organisation's
rules run unless the mode is ``automatic``. A document is always walked in canonical key order, so every Clikgate
SDK finds the same reasons in the same order."""

from __future__ import annotations

import re
from decimal import Decimal
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from . import reasons
from ._util import ascii_lower, is_integer, is_number
from .address import (
    CUSTOM_ACTION_KEY,
    digit_count,
    domain_allowed,
    is_clikgate_link_host,
    is_host,
    path_parameters,
    read_app_link,
    read_app_path,
    read_https_app_link,
    read_web_address,
    scheme_of,
)
from .canonical import canonical_number
from .data import (
    MAX_ACTIONS,
    MAX_DOCUMENT_TEXT_CODE_POINTS,
    MAX_SHOWN_TEXT_CODE_POINTS,
    MAX_TEXT_CODE_POINTS,
    MAX_TEXTS,
    PLACEHOLDERS,
    SCHEMA_VERSIONS,
    UTM_PARAMETERS,
)
from .document import pointer
from .reasons import MAX_REASONS
from .rules_file import Rules
from .text import blocked_words, contact_details, joined_placeholders, placeholders_in, prepare_text, secret_requests, with_fallbacks

_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
_SHA256 = re.compile(r"[0-9a-f]{64}")
_LANGUAGE = re.compile(r"[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*")
_NAME = re.compile(r"[A-Za-z0-9._~-]{1,100}")
_ADDRESS_LIKE = re.compile(
    r"([A-Za-z][A-Za-z0-9+.-]*://|//|(javascript|data|vbscript|file|blob|about|intent|tel|sms|smsto|mailto|geo|market):)",
    re.IGNORECASE | re.ASCII,
)
MAX_ASSET_BYTES = 10_485_760
#: The most code points a text an action hands the app may hold.
_MAX_VALUE_LENGTH = 500
#: A folded text may be this many times as long as the limit for the text itself.
_MAX_FOLDED_GROWTH = 2
_TRANSLATION_KEY = re.compile(r"[A-Za-z0-9_.-]{1,120}")

_ACTION_FIELDS = {
    "deep_link": ("type", "path", "fallback"),
    "clikgate_link": ("type", "link_id"),
    "web": ("type", "url", "open_in", "add_utm"),
    "message": ("type", "message_id"),
    "referral_invite": ("type", "program_id"),
    "custom": ("type", "key", "values"),
    "close": ("type",),
}

_ABSENT: Any = object()


def _entries(value: Dict[str, Any]) -> List[Tuple[str, Any]]:
    """The entries of an object in canonical order."""
    return [(key, value[key]) for key in sorted(value)]


class _Enough(Exception):
    """Raised inside a check to stop it once it has as many reasons as an answer carries."""


def _text_of_value(item: Any) -> str:
    """What the reference writes for a scalar: ``null``, ``true``, a number's canonical text."""
    if item is None:
        return "null"
    if item is True:
        return "true"
    if item is False:
        return "false"
    if isinstance(item, (int, Decimal, float)):
        return canonical_number(item) or str(item)
    return str(item)


class Fills:
    """What a phone fills placeholders with when it is given no value: the fallback texts of a message (placeholder,
    then language), the language it takes one from when the text's own has none, and the languages of its texts."""

    __slots__ = ("default_language", "fallbacks", "languages")

    def __init__(self, fallbacks: Dict[str, Dict[str, str]], default_language: Optional[str], languages: List[str]) -> None:
        self.fallbacks = fallbacks
        self.default_language = default_language
        self.languages = languages


def fills_of(message: Dict[str, Any]) -> Fills:
    """Reads the fallback texts of a message as a phone uses them."""
    fallbacks: Dict[str, Dict[str, str]] = {}
    given = message.get("placeholder_fallbacks")
    for name, texts in _entries(given) if isinstance(given, dict) else []:
        if name not in PLACEHOLDERS or not isinstance(texts, dict):
            continue
        fallbacks[name] = {language: text for language, text in _entries(texts) if isinstance(text, str)}
    default = message.get("default_language")
    translations = message.get("translations")
    languages = [code for code in sorted(translations) if _LANGUAGE.fullmatch(code) is not None] if isinstance(translations, dict) else []
    return Fills(fallbacks, default if isinstance(default, str) else None, languages)


def fallbacks_for(fills: Fills, language: str) -> Dict[str, str]:
    """The fallback text of each placeholder for a text in ``language``: the one written for that language, else the
    one written for the message's default language. A placeholder with neither isn't in the answer."""
    out: Dict[str, str] = {}
    for name in PLACEHOLDERS:
        texts = fills.fallbacks.get(name)
        if texts is None:
            continue
        text = texts.get(language)
        if text is None and fills.default_language is not None:
            text = texts.get(fills.default_language)
        if text is not None:
            out[name] = text
    return out


class _Check:
    def __init__(self, rules: Rules, document: int, enforce: bool, link_domains: Sequence[Any]) -> None:
        self.rules = rules
        self.document = document
        #: False in ``automatic`` mode: only the structure is checked
        self.enforce = enforce
        self.found: List[Dict[str, Any]] = []
        self.texts_seen = 0
        self.text_code_points = 0
        self.shown_code_points = 0
        self.actions = 0
        #: what a phone fills placeholders with when it has no value
        self.fills = Fills({}, None, [])
        self.link_hosts = [item for item in link_domains if isinstance(item, str) and is_host(item)]

    def at(self, path: str, language: Optional[str] = None) -> Dict[str, Any]:
        where: Dict[str, Any] = {"document": self.document, "path": path}
        if language is not None:
            where["language"] = language
        return where

    def add(self, reason: Dict[str, Any]) -> None:
        """Adds a reason. A document's check ends when it has as many as an answer carries."""
        self.found.append(reason)
        if len(self.found) >= MAX_REASONS:
            raise _Enough

    # TEXT

    def shown(self, value: str, language: Optional[str]) -> List[str]:
        """A text as a phone shows it when placeholders have no value: once for every choice of its placeholders
        that have a fallback text, with those replaced by it and the others left as they are. A text without a
        language (a value an action hands the app) is filled in for every language of the message."""
        names = [name for name in PLACEHOLDERS if "{" + name + "}" in value]
        if not names:
            return []
        every = self.fills.languages
        default = self.fills.default_language
        languages = [language] if language is not None else every if every else [default] if default is not None else []
        out: List[str] = []
        for code in languages:
            fallbacks = fallbacks_for(self.fills, code)
            resolved = [(name, fallbacks[name]) for name in names if name in fallbacks]
            # Every choice but the empty one, counted up in binary with the first name as the lowest digit
            for mask in range(1, 1 << len(resolved)):
                chosen = {name: text for index, (name, text) in enumerate(resolved) if mask & (1 << index)}
                filled = with_fallbacks(value, chosen)
                if filled != value and filled not in out:
                    out.append(filled)
        return out

    def read(self, value: str, path: str, language: Optional[str], joins: bool, found: Set[str], filled: bool) -> bool:
        """Applies the text rules to one text, each finding once however many filled-in forms hold it. False when
        the text wasn't looked at to the end."""
        where = self.at(path, language)

        def report(reason: Dict[str, Any]) -> None:
            key = f"{reason['code']}\n{reason.get('kind', '')}\n{reason.get('value', '')}"
            if key in found:
                return
            found.add(key)
            self.add(reasons.as_shown(reason) if filled else reason)

        prepared = prepare_text(value)
        # A filled-in form is as long as its fallback texts make it: those are bounded together, where they are made
        if not filled and prepared.folded_length > MAX_TEXT_CODE_POINTS * _MAX_FOLDED_GROWTH:
            report(reasons.invalid_document(self.at(path)))
            return False
        # A text that hides the order it is read in isn't looked at any further: what the rules read is not what is shown
        if prepared.direction == "refused":
            report(reasons.text_direction(where))
            return False
        if joins:
            for name in joined_placeholders(prepared.folded):
                report(reasons.placeholder_joined(where, name))
        for words in secret_requests(prepared, self.rules.text_requests, self.rules.text_words):
            report(reasons.secret_request(where, words))
        for word in blocked_words(prepared, self.rules.text_words):
            report(reasons.blocked_word(where, word))
        for item in contact_details(prepared, self.rules.text_contacts):
            report(reasons.contact_details(where, item["kind"], item["value"]))
        return True

    def text(self, value: str, path: str, language: Optional[str], placeholders: bool) -> None:
        # What a text may cost is bounded before anything looks at it
        self.texts_seen += 1
        length = len(value)
        self.text_code_points += length
        if self.texts_seen > MAX_TEXTS or self.text_code_points > MAX_DOCUMENT_TEXT_CODE_POINTS:
            # The document as a whole holds more text than a signer looks at: that is its one reason
            self.found.append(reasons.invalid_document(self.at(path)))
            raise _Enough
        if length > MAX_TEXT_CODE_POINTS:
            self.add(reasons.invalid_document(self.at(path)))
            return
        if not self.enforce:
            return
        where = self.at(path, language)
        # What this text has been refused for: one text gives a reason once
        found: Set[str] = set()
        if placeholders:
            for name in placeholders_in(value):
                if name in self.rules.text_placeholders:
                    continue
                reason = reasons.placeholder_not_allowed(where, name)
                key = f"{reason['code']}\n{reason.get('kind', '')}\n{reason.get('value', '')}"
                if key in found:
                    continue
                found.add(key)
                self.add(reason)
        # The text as it is written: a placeholder in it stands for whatever a phone may be given to put there
        if not self.read(value, path, language, placeholders, found, False) or not placeholders:
            return
        # And as a phone shows it when it is given nothing: with the fallback texts in their places
        for filled in self.shown(value, language):
            self.shown_code_points += len(filled)
            if self.shown_code_points > MAX_SHOWN_TEXT_CODE_POINTS:
                # More than a signer reads: one reason, and the document's check ends
                self.found.append(reasons.invalid_document(self.at(path)))
                raise _Enough
            self.read(filled, path, language, False, found, True)

    def language_allowed(self, code: str) -> bool:
        allowed = self.rules.languages
        if allowed is None:
            return True
        lower = ascii_lower(code)
        return any(lower == item or lower.startswith(f"{item}-") for item in allowed)

    def text_groups(self, value: Any, path: str, language_first: bool) -> None:
        """``{language: {id: text}}`` (translations) or ``{name: {language: text}}`` (placeholder fallbacks)."""
        if value is _ABSENT:
            return
        if not isinstance(value, dict):
            self.add(reasons.invalid_document(self.at(path)))
            return
        for outer, group in _entries(value):
            group_path = pointer(path, outer)
            if not isinstance(group, dict) or (language_first and _LANGUAGE.fullmatch(outer) is None):
                self.add(reasons.invalid_document(self.at(group_path)))
                continue
            if language_first and self.enforce and not self.language_allowed(outer):
                self.add(reasons.language_not_allowed(self.at(group_path, outer), outer))
            for inner, text in _entries(group):
                text_path = pointer(group_path, inner)
                language = outer if language_first else inner
                if not isinstance(text, str) or _LANGUAGE.fullmatch(language) is None:
                    self.add(reasons.invalid_document(self.at(text_path)))
                    continue
                # A fallback is shown as it is: it holds no placeholders of its own
                self.text(text, text_path, language, language_first)

    # ADDRESSES

    def placeholders(self, parameters: List[Dict[str, str]], path: str) -> None:
        for parameter in parameters:
            for name in placeholders_in(parameter["value"]):
                if name not in self.rules.text_placeholders:
                    self.add(reasons.placeholder_not_allowed(self.at(path), name))

    def link_host(self, host: str) -> bool:
        """True for a host that Clikgate serves links on: one of Clikgate's own link domains, one the settings list
        under ``web.link_domains``, or one this request names. Such an address is signed only as a Clikgate link."""
        return (
            is_clikgate_link_host(host)
            or _link_domain(host, self.rules.web_link_domains)
            or any(host == item or host.endswith(f".{item}") for item in self.link_hosts)
        )

    def app_link_host(self, host: str, segments: List[str], path: str) -> bool:
        """The host of an app link in its web form (``https://host/page``). A phone opens the page by its path and asks
        nothing of the host, so it only has to be one the organisation calls its own: one of ``web.domains``, or one
        of its own link domains for a page listed under ``app.paths``. False after adding the reason."""
        if self.link_host(host):
            if _link_domain(host, self.rules.web_link_domains) and path_parameters(segments, self.rules.app_paths) is not None:
                return True
            self.add(reasons.app_link_on_link_domain(self.at(path), host, "/" + "/".join(segments)))
            return False
        if not domain_allowed(host, self.rules.web_domains):
            self.add(reasons.domain_not_allowed(self.at(path), host))
            return False
        return True

    def host(self, host: str, path: str) -> bool:
        """The host of an https address must be one of the organisation's own. False after adding the reason."""
        if self.link_host(host):
            self.add(reasons.clikgate_link_required(self.at(path), host))
            return False
        if not domain_allowed(host, self.rules.web_domains):
            self.add(reasons.domain_not_allowed(self.at(path), host))
            return False
        return True

    def web(self, address: str, path: str) -> None:
        read, problem = read_web_address(address)
        if read is None:
            self.add(reasons.invalid_web_address(self.at(path), address, str(problem)))
            return
        if not self.enforce or not self.host(read["host"], path):
            return
        for parameter in read["parameters"]:
            if parameter["name"] not in UTM_PARAMETERS and parameter["name"] not in self.rules.web_parameters:
                self.add(reasons.web_parameter_not_allowed(self.at(path), read["host"], parameter["name"]))
        self.placeholders(read["parameters"], path)

    def app_path(self, segments: List[str], parameters: List[Dict[str, str]], path: str) -> None:
        if not self.enforce:
            return
        written = "/" + "/".join(segments)
        names = path_parameters(segments, self.rules.app_paths)
        if names is None:
            if self.rules.other_paths == "refuse":
                self.add(reasons.path_not_allowed(self.at(path), written))
                return
            # Not listed: allowed as a plain page, with nothing that looks like a phone or account number in it,
            # counted over the whole path so that a number can't be spread over its segments
            if digit_count(written) >= 7:
                self.add(reasons.path_number_not_allowed(self.at(path), written))
            for parameter in parameters:
                self.add(reasons.path_parameter_not_allowed(self.at(path), written, parameter["name"]))
            return
        if "*" not in names:
            for parameter in parameters:
                if parameter["name"] not in names:
                    self.add(reasons.path_parameter_not_allowed(self.at(path), written, parameter["name"]))
        self.placeholders(parameters, path)

    def deep_link(self, address: str, path: str, extra: Optional[List[Dict[str, str]]] = None) -> None:
        """A page of the app: an app path, an app link on the app's own scheme, or an app link in its web form
        (``https://host/page``). In all three the app is handed a path and its parameters, which follow the app path
        rules whichever way they are written."""
        read: Optional[Dict[str, Any]]
        # The host of an app link in its web form
        host: Optional[str] = None
        if address.startswith("/"):
            read, _problem = read_app_path(address)
        elif address.startswith("https://"):
            web, problem = read_web_address(address)
            if web is None:
                self.add(reasons.invalid_web_address(self.at(path), address, str(problem)))
                return
            # A phone opens the page by the path and parameters of the address, and never asks where it leads
            link, _problem = read_https_app_link(address)
            read = None if link is None else link["app"]
            host = web["host"]
        else:
            scheme = scheme_of(address)
            if scheme is None:
                self.add(reasons.invalid_app_address(self.at(path), address))
                return
            if self.enforce and scheme not in self.rules.app_schemes:
                self.add(reasons.scheme_not_allowed(self.at(path), scheme))
                return
            read, _problem = read_app_link(address)
        if read is None:
            self.add(reasons.invalid_app_address(self.at(path), address))
            return
        everything = list(read["parameters"])
        for parameter in extra or []:
            if any(item["name"] == parameter["name"] for item in everything):
                self.add(reasons.invalid_app_address(self.at(path), address))
                return
            everything.append(parameter)
        if host is not None and self.enforce and not self.app_link_host(host, read["segments"], path):
            return
        self.app_path(read["segments"], everything, path)

    # ACTIONS

    def action(self, value: Any, path: str, links: Optional[Dict[str, Any]]) -> None:
        self.actions += 1
        if self.actions > MAX_ACTIONS:
            # More actions than a signer looks at: one reason, and the document's check ends
            self.found.append(reasons.invalid_document(self.at(path)))
            raise _Enough
        if not isinstance(value, dict):
            self.add(reasons.invalid_action(self.at(path)))
            return
        kind = value.get("type")
        if not isinstance(kind, str):
            self.add(reasons.invalid_action(self.at(path)))
            return
        fields = _ACTION_FIELDS.get(kind)
        if fields is None:
            self.add(reasons.unknown_action(self.at(pointer(path, "type")), kind))
            return
        if any(key not in fields for key in sorted(value)):
            self.add(reasons.invalid_action(self.at(path)))
            return
        if kind == "deep_link":
            target = value.get("path")
            if not isinstance(target, str):
                self.add(reasons.invalid_action(self.at(pointer(path, "path"))))
            else:
                self.deep_link(target, pointer(path, "path"))
            fallback = value.get("fallback")
            if fallback is not None:
                fallback_path = pointer(path, "fallback")
                if not isinstance(fallback, dict) or len(fallback) != 1:
                    self.add(reasons.invalid_action(self.at(fallback_path)))
                elif isinstance(fallback.get("path"), str):
                    self.deep_link(fallback["path"], pointer(fallback_path, "path"))
                elif isinstance(fallback.get("url"), str):
                    self.web(fallback["url"], pointer(fallback_path, "url"))
                else:
                    self.add(reasons.invalid_action(self.at(fallback_path)))
        elif kind == "web":
            url = value.get("url")
            if not isinstance(url, str):
                self.add(reasons.invalid_action(self.at(pointer(path, "url"))))
            else:
                self.web(url, pointer(path, "url"))
            if "open_in" in value and value["open_in"] not in ("in_app", "browser"):
                self.add(reasons.invalid_action(self.at(pointer(path, "open_in"))))
            if "add_utm" in value and not isinstance(value["add_utm"], bool):
                self.add(reasons.invalid_action(self.at(pointer(path, "add_utm"))))
        elif kind == "clikgate_link":
            link = value.get("link_id")
            if not isinstance(link, str) or _ID.fullmatch(link) is None:
                self.add(reasons.invalid_action(self.at(pointer(path, "link_id"))))
            elif links is None or not isinstance(links.get(link), dict):
                self.add(reasons.link_not_listed(self.at(pointer(path, "link_id")), link))
        elif kind == "message":
            message = value.get("message_id")
            if not isinstance(message, str) or _ID.fullmatch(message) is None:
                self.add(reasons.invalid_action(self.at(pointer(path, "message_id"))))
        elif kind == "referral_invite":
            program = value.get("program_id")
            if program is not None and (not isinstance(program, str) or _ID.fullmatch(program) is None):
                self.add(reasons.invalid_action(self.at(pointer(path, "program_id"))))
        elif kind == "custom":
            self.custom(value, path)

    def custom(self, value: Dict[str, Any], path: str) -> None:
        key = value.get("key")
        if not isinstance(key, str) or CUSTOM_ACTION_KEY.fullmatch(key) is None:
            self.add(reasons.invalid_action(self.at(pointer(path, "key"))))
            return
        values = value.get("values")
        if values is not None and not isinstance(values, dict):
            self.add(reasons.invalid_action(self.at(pointer(path, "values"))))
            return
        pattern = next((item for item in self.rules.custom_actions if item["key"] == key), None)
        if self.enforce and pattern is None:
            self.add(reasons.custom_action_not_allowed(self.at(pointer(path, "key")), key))
            return
        for name, item in _entries(values or {}):
            value_path = pointer(pointer(path, "values"), name)
            scalar = isinstance(item, (str, bool)) or is_number(item)
            if CUSTOM_ACTION_KEY.fullmatch(name) is None or not scalar or (isinstance(item, str) and len(item) > _MAX_VALUE_LENGTH):
                self.add(reasons.invalid_action(self.at(value_path)))
                continue
            if self.enforce and pattern is not None and "*" not in pattern["values"] and name not in pattern["values"]:
                self.add(reasons.custom_value_not_allowed(self.at(value_path), key, name))
                continue
            if isinstance(item, str):
                self.value(item, value_path)

    def value(self, item: str, path: str) -> None:
        """A text an action hands the app (a custom action's value, a Clikgate link's data): it follows the text rules."""
        self.text(item, path, None, True)

    def translation_key(self, item: Any, path: str) -> None:
        if not isinstance(item, str) or _TRANSLATION_KEY.fullmatch(item) is None:
            self.add(reasons.invalid_document(self.at(path)))
            return
        if not self.enforce:
            return
        # The app shows its own text for this key, which the signer never sees: only keys the organisation listed
        listed = any(item.startswith(entry[:-1]) if entry.endswith("*") else item == entry for entry in self.rules.text_translation_keys)
        if not listed:
            self.add(reasons.translation_key_not_allowed(self.at(path), item))

    # THE REST OF THE MESSAGE

    def walk(self, value: Any, path: str, links: Optional[Dict[str, Any]], assets: Optional[List[Tuple[str, str]]]) -> None:
        """Walks a part of the message: actions go to the action rules, any other text must not be an address."""
        if isinstance(value, str):
            if _ADDRESS_LIKE.match(value) is not None:
                self.add(reasons.address_outside_action(self.at(path), value))
            return
        if isinstance(value, list):
            for index, item in enumerate(value):
                self.walk(item, pointer(path, index), links, assets)
            return
        if not isinstance(value, dict):
            return
        for key, item in _entries(value):
            item_path = pointer(path, key)
            if key in ("action", "tap_action"):
                if item is not None:
                    self.action(item, item_path, links)
                continue
            if key == "translation_key":
                if item is not None:
                    self.translation_key(item, item_path)
                continue
            if assets is not None and key in ("asset_id", "image") and isinstance(item, str):
                assets.append((item, item_path))
            self.walk(item, item_path, links, assets)

    def assets(self, value: Any, used: List[Tuple[str, str]]) -> None:
        listed = value if isinstance(value, dict) else None
        if value is not _ABSENT and listed is None:
            self.add(reasons.invalid_document(self.at("/message/assets")))
        for asset_id, asset in _entries(listed or {}):
            path = pointer("/message/assets", asset_id)
            variants = asset.get("variants", _ABSENT) if isinstance(asset, dict) else _ABSENT
            if _ID.fullmatch(asset_id) is None or not isinstance(variants, dict) or not variants:
                self.add(reasons.invalid_asset(self.at(path), asset_id))
                continue
            for density, variant in _entries(variants):
                ok = (
                    isinstance(variant, dict)
                    and isinstance(variant.get("sha256"), str)
                    and _SHA256.fullmatch(variant["sha256"]) is not None
                    and is_integer(variant.get("bytes"))
                    and 1 <= variant["bytes"] <= MAX_ASSET_BYTES
                )
                if not ok:
                    self.add(reasons.invalid_asset(self.at(pointer(pointer(path, "variants"), density)), asset_id))
        for asset_id, where in used:
            if listed is None or _ID.fullmatch(asset_id) is None or not isinstance(listed.get(asset_id), dict):
                self.add(reasons.asset_not_listed(self.at(where), asset_id))

    def links(self, value: Any) -> Optional[Dict[str, Any]]:
        if value is _ABSENT:
            return None
        if not isinstance(value, dict):
            self.add(reasons.invalid_document(self.at("/message/links")))
            return None
        for link_id, link in _entries(value):
            path = pointer("/message/links", link_id)
            if _ID.fullmatch(link_id) is None or not isinstance(link, dict) or set(link) != {"deep_link", "web_url"}:
                self.add(reasons.invalid_link(self.at(path), link_id))
                continue
            deep = link["deep_link"]
            web = link["web_url"]
            if deep is None and web is None:
                self.add(reasons.invalid_link(self.at(path), link_id))
                continue
            if web is not None:
                if not isinstance(web, str):
                    self.add(reasons.invalid_link(self.at(pointer(path, "web_url")), link_id))
                else:
                    self.web(web, pointer(path, "web_url"))
            if deep is not None:
                deep_path = pointer(path, "deep_link")
                data = deep.get("data") if isinstance(deep, dict) else None
                if not (isinstance(deep, dict) and len(deep) == 2 and isinstance(deep.get("path"), str) and isinstance(data, dict)):
                    self.add(reasons.invalid_link(self.at(deep_path), link_id))
                    continue
                # What the link hands the app besides the path counts as that path's parameters
                extra: List[Dict[str, str]] = []
                texts: List[Tuple[str, str]] = []
                fine = True
                for name, item in _entries(data):
                    scalar = (
                        item is None
                        or isinstance(item, bool)
                        or is_number(item)
                        or (isinstance(item, str) and len(item) <= _MAX_VALUE_LENGTH)
                    )
                    if _NAME.fullmatch(name) is None or not scalar:
                        fine = False
                    else:
                        extra.append({"name": name, "value": "" if isinstance(item, str) else _text_of_value(item)})
                        if isinstance(item, str):
                            texts.append((item, pointer(pointer(deep_path, "data"), name)))
                if not fine:
                    self.add(reasons.invalid_link(self.at(pointer(deep_path, "data")), link_id))
                else:
                    # What a Clikgate link opens in the app is a path of the app: never another link
                    page = deep["path"]
                    if not page.startswith("/"):
                        self.add(reasons.invalid_app_address(self.at(pointer(deep_path, "path")), page))
                    else:
                        self.deep_link(page, pointer(deep_path, "path"), extra)
                    # The texts among them are read by the app like a custom action's values
                    for item, item_path in texts:
                        self.value(item, item_path)
        return value


def _collect_overrides(value: Any, path: str, used: List[Tuple[str, str]]) -> None:
    """``{language: {block id: asset id}}``: every text at the leaves is an asset in use."""
    if isinstance(value, str):
        used.append((value, path))
    elif isinstance(value, dict):
        for key, item in _entries(value):
            _collect_overrides(item, pointer(path, key), used)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            _collect_overrides(item, pointer(path, index), used)


def _link_domain(host: str, patterns: List[Dict[str, Any]]) -> bool:
    return any(host == pattern["host"] or host.endswith(f".{pattern['host']}") for pattern in patterns)


def check_message(
    document: Dict[str, Any], rules: Rules, index: int, enforce: bool, link_domains: Optional[Sequence[Any]] = None
) -> List[Dict[str, Any]]:
    """Checks one message document. With ``enforce`` false (``automatic`` mode) only the structure is checked.
    ``link_domains``: the organisation's Clikgate link domains as Clikgate reports them (they only add refusals).
    Returns the reasons found, in document order, at most as many as an answer carries; an empty list means it may
    be signed."""
    check = _Check(rules, index, enforce, link_domains or [])
    message: Dict[str, Any] = document["message"]
    schema_version = message.get("schema_version")
    if isinstance(schema_version, bool) or schema_version not in SCHEMA_VERSIONS:
        return [reasons.unsupported_schema_version({"document": index, "path": "/message/schema_version"})]
    try:
        check.fills = fills_of(message)
        links = check.links(message.get("links", _ABSENT))
        used: List[Tuple[str, str]] = []
        for key, value in _entries(message):
            path = pointer("/message", key)
            if key in ("links", "assets"):
                continue
            if key == "translations":
                check.text_groups(value, path, True)
            elif key == "placeholder_fallbacks":
                check.text_groups(value, path, False)
            elif key == "image_overrides":
                _collect_overrides(value, path, used)
            else:
                check.walk(value, path, links, used if key == "content" else None)
        check.assets(message.get("assets", _ABSENT), used)
    except _Enough:
        pass
    return check.found
