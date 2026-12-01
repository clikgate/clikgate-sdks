"""The checks a message goes through before it is signed. The structural checks always run; the organisation's
rules run unless the mode is ``automatic``."""

from __future__ import annotations

import re
from decimal import Decimal
from typing import Any, Dict, List, Optional

from . import reasons
from ._util import is_integer, is_number, js_items, js_keys, js_len
from .address import (
    CUSTOM_ACTION_KEY,
    digit_count,
    domain_allowed,
    path_parameters,
    read_app_link,
    read_app_path,
    read_web_address,
    scheme_of,
)
from .canonical import canonical_number
from .data import SCHEMA_VERSIONS, UTM_PARAMETERS
from .document import pointer
from .rules_file import Rules
from .text import blocked_words, contact_details, placeholders_in, secret_requests

_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
_SHA256 = re.compile(r"[0-9a-f]{64}")
_LANGUAGE = re.compile(r"[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*")
_NAME = re.compile(r"[A-Za-z0-9._~-]{1,100}")
_ADDRESS_LIKE = re.compile(
    r"([A-Za-z][A-Za-z0-9+.-]*://|//|(javascript|data|vbscript|file|blob|about|intent|tel|sms|smsto|mailto|geo|market):)",
    re.IGNORECASE | re.ASCII,
)
MAX_ASSET_BYTES = 10_485_760
_MAX_VALUE_LENGTH = 500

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


class _Check:
    def __init__(self, rules: Rules, document: int, enforce: bool) -> None:
        self.rules = rules
        self.document = document
        self.enforce = enforce
        self.found: List[Dict[str, Any]] = []

    def at(self, path: str, language: Optional[str] = None) -> Dict[str, Any]:
        where: Dict[str, Any] = {"document": self.document, "path": path}
        if language is not None:
            where["language"] = language
        return where

    # TEXT

    def text(self, value: str, path: str, language: Optional[str], placeholders: bool) -> None:
        if not self.enforce:
            return
        where = self.at(path, language)
        if placeholders:
            for name in placeholders_in(value):
                if name not in self.rules.text_placeholders:
                    self.found.append(reasons.placeholder_not_allowed(where, name))
        for words in secret_requests(value, self.rules.text_requests, self.rules.text_words):
            self.found.append(reasons.secret_request(where, words))
        for word in blocked_words(value, self.rules.text_words):
            self.found.append(reasons.blocked_word(where, word))
        for item in contact_details(value, self.rules.text_contacts):
            self.found.append(reasons.contact_details(where, item["kind"], item["value"]))

    def language_allowed(self, code: str) -> bool:
        allowed = self.rules.languages
        if allowed is None:
            return True
        lower = code.lower()
        return any(lower == item or lower.startswith(f"{item}-") for item in allowed)

    def texts(self, value: Any, path: str, language_first: bool) -> None:
        if value is _ABSENT:
            return
        if not isinstance(value, dict):
            self.found.append(reasons.invalid_document(self.at(path)))
            return
        for outer, group in js_items(value):
            group_path = pointer(path, outer)
            if not isinstance(group, dict) or (language_first and _LANGUAGE.fullmatch(outer) is None):
                self.found.append(reasons.invalid_document(self.at(group_path)))
                continue
            if language_first and self.enforce and not self.language_allowed(outer):
                self.found.append(reasons.language_not_allowed(self.at(group_path, outer), outer))
            for inner, text in js_items(group):
                text_path = pointer(group_path, inner)
                language = outer if language_first else inner
                if not isinstance(text, str) or _LANGUAGE.fullmatch(language) is None:
                    self.found.append(reasons.invalid_document(self.at(text_path)))
                    continue
                self.text(text, text_path, language, language_first)

    # ADDRESSES

    def placeholders(self, parameters: List[Dict[str, str]], path: str) -> None:
        for parameter in parameters:
            for name in placeholders_in(parameter["value"]):
                if name not in self.rules.text_placeholders:
                    self.found.append(reasons.placeholder_not_allowed(self.at(path), name))

    def web(self, address: str, path: str) -> None:
        read, problem = read_web_address(address)
        if read is None:
            self.found.append(reasons.invalid_web_address(self.at(path), address, str(problem)))
            return
        if not self.enforce:
            return
        if not domain_allowed(read["host"], self.rules.web_domains):
            self.found.append(reasons.domain_not_allowed(self.at(path), read["host"]))
            return
        for parameter in read["parameters"]:
            if parameter["name"] not in UTM_PARAMETERS and parameter["name"] not in self.rules.web_parameters:
                self.found.append(reasons.web_parameter_not_allowed(self.at(path), read["host"], parameter["name"]))
        self.placeholders(read["parameters"], path)

    def app_path(self, segments: List[str], parameters: List[Dict[str, str]], path: str) -> None:
        if not self.enforce:
            return
        written = "/" + "/".join(segments)
        names = path_parameters(segments, self.rules.app_paths)
        if names is None:
            if self.rules.other_paths == "refuse":
                self.found.append(reasons.path_not_allowed(self.at(path), written))
                return
            if any(digit_count(segment) >= 7 for segment in segments):
                self.found.append(reasons.path_number_not_allowed(self.at(path), written))
            for parameter in parameters:
                self.found.append(reasons.path_parameter_not_allowed(self.at(path), written, parameter["name"]))
            return
        if "*" not in names:
            for parameter in parameters:
                if parameter["name"] not in names:
                    self.found.append(reasons.path_parameter_not_allowed(self.at(path), written, parameter["name"]))
        self.placeholders(parameters, path)

    def deep_link(self, address: str, path: str, extra: Optional[List[Dict[str, str]]] = None) -> None:
        read: Optional[Dict[str, Any]]
        if address.startswith("/"):
            read, _problem = read_app_path(address)
        elif address.startswith("https://"):
            web, problem = read_web_address(address)
            if web is None:
                self.found.append(reasons.invalid_web_address(self.at(path), address, str(problem)))
                return
            if self.enforce and not domain_allowed(web["host"], self.rules.web_domains):
                self.found.append(reasons.domain_not_allowed(self.at(path), web["host"]))
                return
            query = "&".join(f"{item['name']}={item['value']}" for item in web["parameters"])
            if web["fragment"] is None:
                read, _problem = read_app_path(f"{web['path'] if web['path'] != '' else '/'}{'' if query == '' else '?' + query}")
            else:
                read = None
        else:
            scheme = scheme_of(address)
            if scheme is None:
                self.found.append(reasons.invalid_app_address(self.at(path), address))
                return
            if self.enforce and scheme not in self.rules.app_schemes:
                self.found.append(reasons.scheme_not_allowed(self.at(path), scheme))
                return
            read, _problem = read_app_link(address)
        if read is None:
            self.found.append(reasons.invalid_app_address(self.at(path), address))
            return
        everything = list(read["parameters"])
        for parameter in extra or []:
            if any(item["name"] == parameter["name"] for item in everything):
                self.found.append(reasons.invalid_app_address(self.at(path), address))
                return
            everything.append(parameter)
        self.app_path(read["segments"], everything, path)

    # ACTIONS

    def action(self, value: Any, path: str, links: Optional[Dict[str, Any]]) -> None:
        if not isinstance(value, dict):
            self.found.append(reasons.invalid_action(self.at(path)))
            return
        kind = value.get("type")
        if not isinstance(kind, str):
            self.found.append(reasons.invalid_action(self.at(path)))
            return
        fields = _ACTION_FIELDS.get(kind)
        if fields is None:
            self.found.append(reasons.unknown_action(self.at(pointer(path, "type")), kind))
            return
        if any(key not in fields for key in value):
            self.found.append(reasons.invalid_action(self.at(path)))
            return
        if kind == "deep_link":
            target = value.get("path")
            if not isinstance(target, str):
                self.found.append(reasons.invalid_action(self.at(pointer(path, "path"))))
            else:
                self.deep_link(target, pointer(path, "path"))
            fallback = value.get("fallback")
            if fallback is not None:
                fallback_path = pointer(path, "fallback")
                if not isinstance(fallback, dict) or len(fallback) != 1:
                    self.found.append(reasons.invalid_action(self.at(fallback_path)))
                elif isinstance(fallback.get("path"), str):
                    self.deep_link(fallback["path"], pointer(fallback_path, "path"))
                elif isinstance(fallback.get("url"), str):
                    self.web(fallback["url"], pointer(fallback_path, "url"))
                else:
                    self.found.append(reasons.invalid_action(self.at(fallback_path)))
        elif kind == "web":
            url = value.get("url")
            if not isinstance(url, str):
                self.found.append(reasons.invalid_action(self.at(pointer(path, "url"))))
            else:
                self.web(url, pointer(path, "url"))
            if "open_in" in value and value["open_in"] not in ("in_app", "browser"):
                self.found.append(reasons.invalid_action(self.at(pointer(path, "open_in"))))
            if "add_utm" in value and not isinstance(value["add_utm"], bool):
                self.found.append(reasons.invalid_action(self.at(pointer(path, "add_utm"))))
        elif kind == "clikgate_link":
            link = value.get("link_id")
            if not isinstance(link, str) or _ID.fullmatch(link) is None:
                self.found.append(reasons.invalid_action(self.at(pointer(path, "link_id"))))
            elif links is None or not isinstance(links.get(link), dict):
                self.found.append(reasons.link_not_listed(self.at(pointer(path, "link_id")), link))
        elif kind == "message":
            message = value.get("message_id")
            if not isinstance(message, str) or _ID.fullmatch(message) is None:
                self.found.append(reasons.invalid_action(self.at(pointer(path, "message_id"))))
        elif kind == "referral_invite":
            program = value.get("program_id")
            if program is not None and (not isinstance(program, str) or _ID.fullmatch(program) is None):
                self.found.append(reasons.invalid_action(self.at(pointer(path, "program_id"))))
        elif kind == "custom":
            self.custom(value, path)

    def custom(self, value: Dict[str, Any], path: str) -> None:
        key = value.get("key")
        if not isinstance(key, str) or CUSTOM_ACTION_KEY.fullmatch(key) is None:
            self.found.append(reasons.invalid_action(self.at(pointer(path, "key"))))
            return
        values = value.get("values")
        if values is not None and not isinstance(values, dict):
            self.found.append(reasons.invalid_action(self.at(pointer(path, "values"))))
            return
        pattern = next((item for item in self.rules.custom_actions if item["key"] == key), None)
        if self.enforce and pattern is None:
            self.found.append(reasons.custom_action_not_allowed(self.at(pointer(path, "key")), key))
            return
        for name, item in js_items(values or {}):
            value_path = pointer(pointer(path, "values"), name)
            scalar = isinstance(item, (str, bool)) or is_number(item)
            if CUSTOM_ACTION_KEY.fullmatch(name) is None or not scalar or (isinstance(item, str) and js_len(item) > _MAX_VALUE_LENGTH):
                self.found.append(reasons.invalid_action(self.at(value_path)))
                continue
            if self.enforce and pattern is not None and "*" not in pattern["values"] and name not in pattern["values"]:
                self.found.append(reasons.custom_value_not_allowed(self.at(value_path), key, name))
                continue
            if isinstance(item, str):
                self.text(item, value_path, None, True)

    # THE REST OF THE MESSAGE

    def walk(self, value: Any, path: str, links: Optional[Dict[str, Any]], assets: Optional[Dict[str, None]]) -> None:
        if isinstance(value, str):
            if _ADDRESS_LIKE.match(value) is not None:
                self.found.append(reasons.address_outside_action(self.at(path), value))
            return
        if isinstance(value, list):
            for index, item in enumerate(value):
                self.walk(item, pointer(path, index), links, assets)
            return
        if not isinstance(value, dict):
            return
        for key, item in js_items(value):
            item_path = pointer(path, key)
            if key in ("action", "tap_action"):
                if item is not None:
                    self.action(item, item_path, links)
                continue
            if assets is not None and key in ("asset_id", "image") and isinstance(item, str):
                assets[f"{item}\n{item_path}"] = None
            self.walk(item, item_path, links, assets)

    def assets(self, value: Any, used: Dict[str, None]) -> None:
        listed = value if isinstance(value, dict) else None
        if value is not _ABSENT and listed is None:
            self.found.append(reasons.invalid_document(self.at("/message/assets")))
        for asset_id, asset in js_items(listed or {}):
            path = pointer("/message/assets", asset_id)
            variants = asset.get("variants", _ABSENT) if isinstance(asset, dict) else _ABSENT
            if _ID.fullmatch(asset_id) is None or not isinstance(variants, dict) or not variants:
                self.found.append(reasons.invalid_asset(self.at(path), asset_id))
                continue
            for density, variant in js_items(variants):
                ok = (
                    isinstance(variant, dict)
                    and isinstance(variant.get("sha256"), str)
                    and _SHA256.fullmatch(variant["sha256"]) is not None
                    and is_integer(variant.get("bytes"))
                    and 1 <= variant["bytes"] <= MAX_ASSET_BYTES
                )
                if not ok:
                    self.found.append(reasons.invalid_asset(self.at(pointer(pointer(path, "variants"), density)), asset_id))
        for entry in used:
            parts = entry.split("\n")
            asset_id, where = parts[0], parts[1]
            if listed is None or not isinstance(listed.get(asset_id), dict):
                self.found.append(reasons.asset_not_listed(self.at(where), asset_id))

    def links(self, value: Any) -> Optional[Dict[str, Any]]:
        if value is _ABSENT:
            return None
        if not isinstance(value, dict):
            self.found.append(reasons.invalid_document(self.at("/message/links")))
            return None
        for link_id, link in js_items(value):
            path = pointer("/message/links", link_id)
            if (
                _ID.fullmatch(link_id) is None
                or not isinstance(link, dict)
                or len(link) != 2
                or "deep_link" not in link
                or "web_url" not in link
            ):
                self.found.append(reasons.invalid_link(self.at(path), link_id))
                continue
            deep = link["deep_link"]
            web = link["web_url"]
            if deep is None and web is None:
                self.found.append(reasons.invalid_link(self.at(path), link_id))
                continue
            if web is not None:
                if not isinstance(web, str):
                    self.found.append(reasons.invalid_link(self.at(pointer(path, "web_url")), link_id))
                else:
                    self.web(web, pointer(path, "web_url"))
            if deep is not None:
                deep_path = pointer(path, "deep_link")
                data = deep.get("data") if isinstance(deep, dict) else None
                shape = isinstance(deep, dict) and len(deep) == 2 and isinstance(deep.get("path"), str) and isinstance(data, dict)
                if not shape:
                    self.found.append(reasons.invalid_link(self.at(deep_path), link_id))
                    continue
                assert isinstance(deep, dict)
                assert isinstance(data, dict)
                extra: List[Dict[str, str]] = []
                fine = True
                for name, item in js_items(data):
                    scalar = (
                        item is None
                        or isinstance(item, bool)
                        or is_number(item)
                        or (isinstance(item, str) and js_len(item) <= _MAX_VALUE_LENGTH)
                    )
                    if _NAME.fullmatch(name) is None or not scalar:
                        fine = False
                    else:
                        extra.append({"name": name, "value": "" if isinstance(item, str) else _text_of_value(item)})
                if not fine:
                    self.found.append(reasons.invalid_link(self.at(pointer(deep_path, "data")), link_id))
                else:
                    self.deep_link(deep["path"], pointer(deep_path, "path"), extra)
        return value


def _collect_overrides(value: Any, path: str, used: Dict[str, None]) -> None:
    if isinstance(value, str):
        used[f"{value}\n{path}"] = None
    elif isinstance(value, dict):
        for key, item in js_items(value):
            _collect_overrides(item, pointer(path, key), used)


def check_message(document: Dict[str, Any], rules: Rules, index: int, enforce: bool) -> List[Dict[str, Any]]:
    """Checks one message document. With ``enforce`` false (``automatic`` mode) only the structure is checked.
    Returns every reason found, in document order; an empty list means it may be signed."""
    check = _Check(rules, index, enforce)
    message: Dict[str, Any] = document["message"]
    if message.get("schema_version") not in SCHEMA_VERSIONS:
        return [reasons.unsupported_schema_version({"document": index, "path": "/message/schema_version"})]
    links = check.links(message.get("links", _ABSENT))
    used: Dict[str, None] = {}
    for key in js_keys(message):
        value = message[key]
        path = pointer("/message", key)
        if key in ("links", "assets"):
            continue
        if key == "translations":
            check.texts(value, path, True)
        elif key == "placeholder_fallbacks":
            check.texts(value, path, False)
        else:
            check.walk(value, path, links, used if key in ("content", "image_overrides") else None)
    if isinstance(message.get("image_overrides"), dict):
        _collect_overrides(message["image_overrides"], "/message/image_overrides", used)
    check.assets(message.get("assets", _ABSENT), used)
    return check.found
