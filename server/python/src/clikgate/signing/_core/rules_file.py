"""The settings file, ``clikgate-signing.yaml``: a small, strict subset of YAML read by this parser and no other,
then checked against the one schema. An unknown setting or a construct outside the subset stops the load, with
the line, so one file means the same thing in every SDK."""

from __future__ import annotations

import json
import re
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple, TypeVar
from urllib.parse import urlsplit

from ._util import js_len, js_trim, js_trim_end, js_trim_start, sha256, utf8
from .address import is_host, read_action_pattern, read_domain_pattern, read_path_pattern
from .data import PLACEHOLDERS, REQUEST_LANGUAGES
from .keys import KeyTextError, PublicKey, parse_public_key
from .text import ContactAllowances, SecretRequestRules, WordList, contact_allowances, secret_request_rules, word_list

T = TypeVar("T")


class RulesError(ValueError):
    """A problem in the settings: what is wrong and on which line (0 when the settings came from code)."""

    def __init__(self, message: str, line: int = 0) -> None:
        super().__init__(f"signing settings, line {line}: {message}" if line > 0 else f"signing settings: {message}")
        self.line = line


# THE YAML SUBSET


class _Node:
    __slots__ = ("entries", "items", "kind", "line", "value")

    def __init__(
        self, kind: str, line: int, value: str = "", items: Optional[List[_Node]] = None, entries: Optional[Dict[str, _Node]] = None
    ) -> None:
        self.kind = kind
        self.line = line
        self.value = value
        self.items = items if items is not None else []
        self.entries = entries if entries is not None else {}


class _Line:
    __slots__ = ("indent", "number", "text")

    def __init__(self, indent: int, text: str, number: int) -> None:
        self.indent = indent
        self.text = text
        self.number = number


_QUOTE_CAN_OPEN = re.compile(r"[:,\[-]\Z")


def _without_comment(text: str, number: int) -> str:
    quote = ""
    i = 0
    while i < len(text):
        char = text[i]
        if quote == '"':
            if char == "\\":
                i += 1
            elif char == '"':
                quote = ""
        elif quote == "'":
            if char == "'":
                if i + 1 < len(text) and text[i + 1] == "'":
                    i += 1
                else:
                    quote = ""
        elif char in ('"', "'"):
            before = js_trim_end(text[:i])
            if before == "" or _QUOTE_CAN_OPEN.search(before) is not None:
                quote = char
        elif char == "#" and (i == 0 or text[i - 1] == " "):
            return text[:i]
        i += 1
    if quote != "":
        raise RulesError("a quoted value has no closing quote", number)
    return text


def _lines(source: str) -> List[_Line]:
    out: List[_Line] = []
    raw = (source[1:] if source.startswith("\ufeff") else source).split("\n")
    for i, item in enumerate(raw):
        number = i + 1
        whole = item[:-1] if item.endswith("\r") else item
        indent = len(whole) - len(js_trim_start(whole))
        if "\t" in whole[:indent]:
            raise RulesError("indent with spaces, not tabs", number)
        text = js_trim_end(_without_comment(whole[indent:], number))
        if text == "":
            continue
        if text == "---":
            if out:
                raise RulesError("only one document per file", number)
            continue
        if text == "...":
            raise RulesError("only one document per file", number)
        out.append(_Line(indent, text, number))
    return out


_HEX4 = re.compile(r"[0-9A-Fa-f]{4}")


def _quoted(text: str, number: int) -> str:
    if text.startswith("'"):
        end = len(text) - 1
        body = text[1:end]
        if text[end] != "'" or end == 0 or "'" in body.replace("''", ""):
            raise RulesError("a quoted value must end with its quote and nothing after it", number)
        return body.replace("''", "'")
    out: List[str] = []
    i = 1
    while i < len(text):
        char = text[i]
        if char == '"':
            break
        if char != "\\":
            out.append(char)
            i += 1
            continue
        following = text[i + 1] if i + 1 < len(text) else None
        if following in ('"', "\\", "/"):
            out.append(str(following))
        elif following == "n":
            out.append("\n")
        elif following == "t":
            out.append("\t")
        elif following == "u" and _HEX4.fullmatch(text[i + 2 : i + 6]) is not None:
            out.append(chr(int(text[i + 2 : i + 6], 16)))
            i += 4
        else:
            raise RulesError('in double quotes use only \\" \\\\ \\/ \\n \\t and \\uXXXX', number)
        i += 2
    if i != len(text) - 1:
        raise RulesError("a quoted value must end with its quote and nothing after it", number)
    joined = "".join(out)
    # Two \u escapes that make one character are that character, as in the reference
    return joined.encode("utf-16", "surrogatepass").decode("utf-16", "surrogatepass")


def _scalar(text: str, number: int, in_flow: bool) -> _Node:
    first = text[0]
    if first in ('"', "'"):
        return _Node("scalar", number, _quoted(text, number))
    if first in ("&", "*", "!"):
        raise RulesError(f"anchors, aliases and tags aren't supported; put quotes around a value that starts with {first}", number)
    if first in ("|", ">"):
        raise RulesError("text over several lines isn't supported; write the value on one line", number)
    if first == "{":
        raise RulesError("mappings in braces aren't supported; use indented lines (or quotes, for a value that starts with {)", number)
    if first in "[]},#%@`" or re.match(r"[-?:]( |\Z)", text) is not None:
        raise RulesError(f"put quotes around a value that starts with {first}", number)
    if re.search(r": |:\Z", text) is not None:
        raise RulesError("put quotes around a value that has a colon followed by a space", number)
    if in_flow and re.search(r"[\[\]{},]", text) is not None:
        raise RulesError("put quotes around a list value that has a comma or a bracket in it", number)
    return _Node("scalar", number, text)


def _flow_list(text: str, number: int) -> _Node:
    if not text.endswith("]"):
        raise RulesError("a list in brackets must close on the same line", number)
    inner = js_trim(text[1:-1])
    items: List[_Node] = []
    if inner == "":
        return _Node("list", number, items=items)
    length = len(inner)

    def at_(index: int) -> Optional[str]:
        return inner[index] if 0 <= index < length else None

    at = 0
    while at <= length:
        while at_(at) == " ":
            at += 1
        end = at
        first = at_(at)
        if first in ('"', "'"):
            end += 1
            while end < length:
                if first == '"' and inner[end] == "\\":
                    end += 1
                elif inner[end] == first:
                    if first == "'" and at_(end + 1) == "'":
                        end += 1
                    else:
                        break
                end += 1
            end += 1
            found = re.search(r"[^ ]", inner[end:])
            after = -1 if found is None else found.start()
            if after >= 0 and at_(end + after) != ",":
                raise RulesError("a quoted value must end with its quote and nothing after it", number)
            items.append(_scalar(inner[at:end], number, True))
            end = length if after < 0 else end + after
        else:
            end = inner.find(",", at)
            if end < 0:
                end = length
            item = js_trim(inner[at:end])
            if item == "":
                raise RulesError("a list has an empty value", number)
            items.append(_scalar(item, number, True))
        if end >= length:
            break
        at = end + 1
        if js_trim(inner[at:]) == "":
            raise RulesError("a list has an empty value", number)
    return _Node("list", number, items=items)


_KEY = re.compile(r"([A-Za-z_][A-Za-z0-9_]*):(?: ([^\n\r\u2028\u2029]*))?")


def _is_item(text: str) -> bool:
    return text == "-" or text.startswith("- ")


class _YamlParser:
    def __init__(self, lines: List[_Line]) -> None:
        self.all = lines
        self.at = 0

    def document(self) -> _Node:
        if not self.all:
            return _Node("map", 0)
        first = self.all[0]
        if first.indent != 0:
            raise RulesError("the first setting can't be indented", first.number)
        node = self.block(0)
        if self.at < len(self.all):
            raise RulesError("this line is indented less than the lines above it allow", self.all[self.at].number)
        return node

    def block(self, indent: int) -> _Node:
        return self.list(indent) if _is_item(self.all[self.at].text) else self.map(indent)

    def list(self, indent: int) -> _Node:
        items: List[_Node] = []
        start = self.all[self.at].number
        while self.at < len(self.all):
            line = self.all[self.at]
            if line.indent < indent:
                break
            if line.indent > indent:
                raise RulesError("this line is indented more than the list it is in", line.number)
            if not _is_item(line.text):
                break
            value = js_trim(line.text[1:])
            if value == "":
                raise RulesError("a list has an empty value", line.number)
            if _KEY.fullmatch(value) is not None or value.startswith("- ") or value.startswith("["):
                raise RulesError("lists hold plain values, one per line", line.number)
            items.append(_scalar(value, line.number, False))
            self.at += 1
        return _Node("list", start, items=items)

    def map(self, indent: int) -> _Node:
        entries: Dict[str, _Node] = {}
        start = self.all[self.at].number
        while self.at < len(self.all):
            line = self.all[self.at]
            if line.indent < indent:
                break
            if line.indent > indent:
                raise RulesError("this line is indented more than the lines above it", line.number)
            match = _KEY.fullmatch(line.text)
            if match is None:
                if _is_item(line.text):
                    raise RulesError("a list item where a setting was expected", line.number)
                raise RulesError('expected "name: value"', line.number)
            key = match.group(1)
            if key in entries:
                raise RulesError(f'"{key}" is set twice', line.number)
            value = js_trim(match.group(2) or "")
            self.at += 1
            if value != "":
                entries[key] = _flow_list(value, line.number) if value.startswith("[") else _scalar(value, line.number, False)
                continue
            following = self.all[self.at] if self.at < len(self.all) else None
            if following is not None and following.indent > indent:
                entries[key] = self.block(following.indent)
            elif following is not None and following.indent == indent and _is_item(following.text):
                entries[key] = self.list(indent)
            else:
                raise RulesError(f'"{key}" has no value', line.number)
        return _Node("map", start, entries=entries)


def _from_object(value: Any, path: str) -> _Node:
    if isinstance(value, str):
        return _Node("scalar", 0, value)
    if isinstance(value, bool):
        return _Node("scalar", 0, "true" if value else "false")
    if isinstance(value, int) and -9_007_199_254_740_991 <= value <= 9_007_199_254_740_991:
        return _Node("scalar", 0, str(value))
    if isinstance(value, (list, tuple)):
        return _Node("list", 0, items=[_from_object(item, f"{path}[{index}]") for index, item in enumerate(value)])
    if isinstance(value, dict):
        entries: Dict[str, _Node] = {}
        for key, item in value.items():
            if item is not None:
                entries[str(key)] = _from_object(item, str(key) if path == "" else f"{path}.{key}")
        return _Node("map", 0, entries=entries)
    raise RulesError(f'"{path}" must be text, a whole number, true or false, a list or an object')


# THE SCHEMA


class Rules:
    """The settings, checked and ready to use. Made by :func:`load_rules` or :func:`parse_rules`."""

    def __init__(self, **values: Any) -> None:
        self.mode: str = values["mode"]
        self.organization: Optional[str] = values["organization"]
        self.web_domains: List[Dict[str, Any]] = values["web_domains"]
        self.web_parameters: List[str] = values["web_parameters"]
        self.app_schemes: List[str] = values["app_schemes"]
        self.app_paths: List[Dict[str, Any]] = values["app_paths"]
        self.other_paths: str = values["other_paths"]
        self.custom_actions: List[Dict[str, Any]] = values["custom_actions"]
        self.text_requests: SecretRequestRules = values["text_requests"]
        self.text_words: WordList = values["text_words"]
        self.text_contacts: ContactAllowances = values["text_contacts"]
        self.text_placeholders: List[str] = values["text_placeholders"]
        self.languages: Optional[List[str]] = values["languages"]
        self.publisher_email_domains: Optional[List[str]] = values["publisher_email_domains"]
        self.publisher_roles: Optional[List[str]] = values["publisher_roles"]
        self.approval_test_messages: bool = values["approval_test_messages"]
        self.approval_timeout_hours: int = values["approval_timeout_hours"]
        self.approval_webhook: Optional[Dict[str, str]] = values["approval_webhook"]
        self.approval_links: Optional[Dict[str, Optional[str]]] = values["approval_links"]
        self.requests_per_hour: int = values["requests_per_hour"]
        self.keys: Optional[Dict[str, List[str]]] = values["keys"]
        self.public_keys: List[PublicKey] = values["public_keys"]
        #: ``built-in``, or ``sha256:<hex>`` of the settings as they were given.
        self.source: str = values["source"]

    def __repr__(self) -> str:
        return f"Rules(mode={self.mode!r}, source={self.source!r})"


_VAULT_REFERENCE = re.compile(r"(gcp-kms|aws-kms|azure-kv)://\S+")
_UNSAFE_SCHEMES = [
    "http",
    "https",
    "javascript",
    "data",
    "file",
    "vbscript",
    "about",
    "blob",
    "content",
    "intent",
    "tel",
    "sms",
    "smsto",
    "mailto",
    "geo",
    "market",
    "itms",
    "itms-apps",
    "ws",
    "wss",
    "ftp",
]
_LANGUAGE = re.compile(r"[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*")
_PARAMETER = re.compile(r"[A-Za-z0-9._~-]{1,100}")
_ENV_NAME = re.compile(r"[A-Z][A-Z0-9_]{0,99}")


class _Reader:
    def __init__(self, node: _Node, where: str) -> None:
        self.node = node
        self.where = where

    def name(self, key: str) -> str:
        return key if self.where == "" else f"{self.where}.{key}"

    @staticmethod
    def map(node: _Node, where: str, known: Sequence[str]) -> _Reader:
        if node.kind != "map":
            raise RulesError(f'"{where}" must be a group of settings', node.line)
        for key, child in node.entries.items():
            if key not in known:
                folded = re.sub(r"[_-]", "", key).lower()
                near = next((item for item in known if item.replace("_", "") == folded), None)
                shown = key if where == "" else f"{where}.{key}"
                hint = "" if near is None else f' (did you mean "{near}"?)'
                raise RulesError(f'unknown setting "{shown}"{hint}', child.line or node.line)
        return _Reader(node, where)

    def get(self, key: str) -> Optional[_Node]:
        return self.node.entries.get(key) if self.node.kind == "map" else None

    def text(self, key: str) -> Optional[Tuple[str, int]]:
        node = self.get(key)
        if node is None:
            return None
        if node.kind != "scalar":
            raise RulesError(f'"{self.name(key)}" must be a single value', node.line)
        return node.value, node.line

    def one_of(self, key: str, values: Sequence[str], fallback: str) -> str:
        found = self.text(key)
        if found is None:
            return fallback
        if found[0] not in values:
            raise RulesError(f'"{self.name(key)}" must be one of: {", ".join(values)}', found[1])
        return found[0]

    def flag(self, key: str, fallback: bool) -> bool:
        found = self.text(key)
        if found is None:
            return fallback
        if found[0] not in ("true", "false"):
            raise RulesError(f'"{self.name(key)}" must be true or false', found[1])
        return found[0] == "true"

    def whole(self, key: str, low: int, high: int, fallback: int) -> int:
        found = self.text(key)
        if found is None:
            return fallback
        value = int(found[0]) if re.fullmatch(r"0|[1-9][0-9]{0,8}", found[0]) is not None else None
        if value is None or not low <= value <= high:
            raise RulesError(f'"{self.name(key)}" must be a whole number from {low} to {high}', found[1])
        return value

    def list(self, key: str, each: Callable[[str, int, str], T]) -> Optional[List[T]]:
        node = self.get(key)
        if node is None:
            return None
        if node.kind == "list":
            items = node.items
        elif node.kind == "scalar":
            items = [node]
        else:
            raise RulesError(f'"{self.name(key)}" must be a list', node.line)
        out: List[T] = []
        for item in items:
            if item.kind != "scalar":
                raise RulesError(f'"{self.name(key)}" must be a list of plain values', item.line)
            out.append(each(item.value, item.line, self.name(key)))
        return out

    def group(self, key: str, known: Sequence[str]) -> Optional[_Reader]:
        node = self.get(key)
        return None if node is None else _Reader.map(node, self.name(key), known)


def _words(value: str, line: int, name: str) -> str:
    if js_trim(value) == "" or js_len(value) > 200:
        raise RulesError(f'"{name}" entries are 1 to 200 characters', line)
    return value


def _https_url(value: str, line: int, name: str) -> str:
    try:
        if any(ord(char) <= 0x20 for char in value.strip(" \t\n\r\x0b\x0c")):
            raise ValueError("space")
        parts = urlsplit(value.strip(" \t\n\r\x0b\x0c"))
        _ = parts.port
        if not parts.scheme or not parts.netloc or not parts.hostname:
            raise ValueError("no host")
    except ValueError:
        raise RulesError(f'"{name}" must be an https address', line) from None
    if parts.scheme.lower() != "https" or parts.username is not None or parts.password is not None:
        raise RulesError(f'"{name}" must be an https address without a user name', line)
    return value


def _build(root: _Node, source: str) -> Rules:
    top = _Reader.map(
        root,
        "",
        [
            "version",
            "mode",
            "organization",
            "web",
            "app",
            "custom_actions",
            "text",
            "languages",
            "publishers",
            "approval",
            "limits",
            "keys",
            "public_keys",
        ],
    )
    version = top.text("version")
    if version is not None and version[0] != "1":
        raise RulesError('"version" must be 1; a newer file needs a newer Clikgate SDK', version[1])
    mode = top.one_of("mode", ["rules", "approval", "automatic"], "rules")
    organization = top.text("organization")
    if organization is not None and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", organization[0]) is None:
        raise RulesError('"organization" must be your organisation ID (org_\u2026)', organization[1])

    web = top.group("web", ["domains", "parameters"])

    def domain(value: str, line: int, _name: str) -> Dict[str, Any]:
        pattern = read_domain_pattern(value)
        if pattern is None:
            raise RulesError(
                f'"{value}" isn\'t a domain: write it in lowercase, like payease.com or "*.payease.com" (punycode for other scripts)', line
            )
        return pattern

    def parameter(value: str, line: int, _name: str) -> str:
        if _PARAMETER.fullmatch(value) is None:
            raise RulesError(f'"{value}" isn\'t a parameter name', line)
        return value

    domains = (web.list("domains", domain) if web is not None else None) or []
    web_parameters = (web.list("parameters", parameter) if web is not None else None) or []

    app = top.group("app", ["schemes", "paths", "other_paths"])

    def scheme(value: str, line: int, _name: str) -> str:
        if re.fullmatch(r"[a-z][a-z0-9+.-]{0,31}", value) is None:
            raise RulesError(f'"{value}" isn\'t an app link scheme: write it like payease', line)
        if value in _UNSAFE_SCHEMES:
            raise RulesError(f"\"{value}\" can't be listed as your app's scheme", line)
        return value

    def path(value: str, line: int, _name: str) -> Dict[str, Any]:
        pattern = read_path_pattern(value)
        if pattern is None:
            raise RulesError(f'"{value}" isn\'t an app path: write it like /wallet/fund?amount= or /offers/*', line)
        return pattern

    schemes = (app.list("schemes", scheme) if app is not None else None) or []
    paths = (app.list("paths", path) if app is not None else None) or []
    other_paths = app.one_of("other_paths", ["allow", "refuse"], "allow") if app is not None else "allow"

    def action(value: str, line: int, _name: str) -> Dict[str, Any]:
        pattern = read_action_pattern(value)
        if pattern is None:
            raise RulesError(f'"{value}" isn\'t a custom action: write it like open_kyc or open_offer?offer_id=', line)
        return pattern

    custom_actions = top.list("custom_actions", action) or []

    text = top.group("text", ["secret_requests", "blocked_words", "allowed_phrases", "contact_details", "placeholders"])
    requests = text.group("secret_requests", ["languages", "secret_words", "request_words"]) if text is not None else None

    def request_language(value: str, line: int, _name: str) -> str:
        if value not in REQUEST_LANGUAGES:
            raise RulesError(
                f'there are no built-in lists for "{value}" ({", ".join(REQUEST_LANGUAGES)}): use "blocked_words" for other languages', line
            )
        return value

    def placeholder(value: str, line: int, _name: str) -> str:
        if value not in PLACEHOLDERS:
            raise RulesError(f'"{value}" isn\'t a placeholder ({", ".join(PLACEHOLDERS)})', line)
        return value

    chosen = requests.list("languages", request_language) if requests is not None else None
    request_languages = chosen if chosen is not None else list(REQUEST_LANGUAGES)
    secret_words = (requests.list("secret_words", _words) if requests is not None else None) or []
    request_words = (requests.list("request_words", _words) if requests is not None else None) or []
    blocked_list = (text.list("blocked_words", _words) if text is not None else None) or []
    allowed_phrases = (text.list("allowed_phrases", _words) if text is not None else None) or []
    contacts = (text.list("contact_details", _words) if text is not None else None) or []
    listed_placeholders = text.list("placeholders", placeholder) if text is not None else None
    placeholders = listed_placeholders if listed_placeholders is not None else list(PLACEHOLDERS)

    def language(value: str, line: int, _name: str) -> str:
        if _LANGUAGE.fullmatch(value) is None:
            raise RulesError(f'"{value}" isn\'t a language code: write it like en, yo or en-NG', line)
        return value.lower()

    languages = top.list("languages", language)

    publishers = top.group("publishers", ["email_domains", "roles"])

    def email_domain(value: str, line: int, _name: str) -> str:
        if not is_host(value):
            raise RulesError(f'"{value}" isn\'t an email domain: write it in lowercase, like payease.com', line)
        return value

    def role(value: str, line: int, _name: str) -> str:
        if re.fullmatch(r"[a-z][a-z0-9_]{0,39}", value) is None:
            raise RulesError(f'"{value}" isn\'t a role name', line)
        return value

    email_domains = publishers.list("email_domains", email_domain) if publishers is not None else None
    roles = publishers.list("roles", role) if publishers is not None else None

    approval = top.group("approval", ["test_messages", "timeout_hours", "webhook", "links"])
    webhook_group = approval.group("webhook", ["url", "secret_env"]) if approval is not None else None
    links_group = approval.group("links", ["base_url", "slack_webhook_env", "notify_webhook"]) if approval is not None else None

    def required(group: _Reader, key: str, where: str) -> Tuple[str, int]:
        found = group.text(key)
        if found is None:
            raise RulesError(f'"{where}.{key}" is needed')
        return found

    def env_name(found: Tuple[str, int], name: str) -> str:
        if _ENV_NAME.fullmatch(found[0]) is None:
            raise RulesError(f'"{name}" must be the name of an environment variable (the secret itself never goes in this file)', found[1])
        return found[0]

    webhook: Optional[Dict[str, str]] = None
    if webhook_group is not None:
        url = required(webhook_group, "url", "approval.webhook")
        webhook = {
            "url": _https_url(url[0], url[1], "approval.webhook.url"),
            "secret_env": env_name(required(webhook_group, "secret_env", "approval.webhook"), "approval.webhook.secret_env"),
        }
    links: Optional[Dict[str, Optional[str]]] = None
    if links_group is not None:
        base = required(links_group, "base_url", "approval.links")
        slack = links_group.text("slack_webhook_env")
        notify = links_group.text("notify_webhook")
        if slack is None and notify is None:
            raise RulesError('"approval.links" needs "slack_webhook_env" or "notify_webhook": where the links are sent')
        links = {
            "base_url": _https_url(base[0], base[1], "approval.links.base_url"),
            "slack_webhook_env": None if slack is None else env_name(slack, "approval.links.slack_webhook_env"),
            "notify_webhook": None if notify is None else _https_url(notify[0], notify[1], "approval.links.notify_webhook"),
        }
    if webhook is not None and links is not None:
        raise RulesError('"approval" takes "webhook" or "links", not both')

    limits = top.group("limits", ["requests_per_hour"])

    keys_group = top.group("keys", ["live", "backup", "test"])

    def reference(value: str, line: int, name: str) -> str:
        if value.startswith("cgsk_"):
            raise RulesError(
                f'"{name}" holds a secret key. Never put a secret key in this file: use the environment or your secrets manager, and replace this key',
                line,
            )
        if _VAULT_REFERENCE.fullmatch(value) is None:
            raise RulesError(f'"{name}" must be a key vault reference (gcp-kms://, aws-kms:// or azure-kv://)', line)
        return value

    keys = (
        None
        if keys_group is None
        else {
            "live": keys_group.list("live", reference) or [],
            "backup": keys_group.list("backup", reference) or [],
            "test": keys_group.list("test", reference) or [],
        }
    )

    def public(value: str, line: int, _name: str) -> PublicKey:
        try:
            return parse_public_key(value)
        except KeyTextError as error:
            raise RulesError(f'"public_keys": {error}', line) from None

    public_keys = top.list("public_keys", public) or []

    return Rules(
        mode=mode,
        organization=None if organization is None else organization[0],
        web_domains=domains,
        web_parameters=web_parameters,
        app_schemes=schemes,
        app_paths=paths,
        other_paths=other_paths,
        custom_actions=custom_actions,
        text_requests=secret_request_rules(request_languages, secret_words, request_words),
        text_words=word_list(blocked_list, allowed_phrases),
        text_contacts=contact_allowances(
            contacts, [f"*.{pattern['host']}" if pattern["subdomains"] else pattern["host"] for pattern in domains]
        ),
        text_placeholders=placeholders,
        languages=languages,
        publisher_email_domains=email_domains,
        publisher_roles=roles,
        approval_test_messages=approval.flag("test_messages", False) if approval is not None else False,
        approval_timeout_hours=approval.whole("timeout_hours", 1, 720, 72) if approval is not None else 72,
        approval_webhook=webhook,
        approval_links=links,
        requests_per_hour=limits.whole("requests_per_hour", 0, 1_000_000, 0) if limits is not None else 0,
        keys=keys,
        public_keys=public_keys,
        source=source,
    )


def parse_rules(yaml: str) -> Rules:
    """Parses the text of a settings file. Raises :class:`RulesError` with the line of the first problem."""
    return _build(_YamlParser(_lines(yaml)).document(), f"sha256:{sha256(utf8(yaml)).hex()}")


def load_rules(given: Any = None) -> Rules:
    """The settings in use: from the text of a file, from a dict of the same shape, or the built-in rules."""
    if given is None:
        return _build(_Node("map", 0), "built-in")
    if isinstance(given, str):
        return parse_rules(given)
    digest = sha256(utf8(json.dumps(given, ensure_ascii=False, separators=(",", ":"), default=str))).hex()
    return _build(_from_object(given, ""), f"sha256:{digest}")


def default_rules() -> Rules:
    return load_rules(None)
