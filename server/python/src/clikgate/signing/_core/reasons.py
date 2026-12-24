"""Why a request isn't signed. Each reason has a fixed code and one plain sentence for the person who pressed
Publish. The sentences are the same words in every Clikgate SDK."""

from __future__ import annotations

from typing import Any, Dict, Optional

from ._util import ascii_lower
from .data import LANGUAGE_NAMES

MAX_REASON_VALUE = 120
MAX_REASONS = 20

Reason = Dict[str, Any]

_CONTACT_WORDS = {
    "phone_or_account_number": "a phone or account number",
    "ussd_code": "a dial code",
    "email_address": "an email address",
    "web_address": "a web address",
    "social_handle": "a social media name",
}


def _cut(value: str) -> str:
    return value[:MAX_REASON_VALUE] + "\u2026" if len(value) > MAX_REASON_VALUE else value


def language_name(code: str) -> str:
    """ "English", "Yoruba", or the code itself for a language without a listed name."""
    # Only the table's own entries, looked up by an ASCII-lowercased code
    return LANGUAGE_NAMES.get(ascii_lower(code)) or LANGUAGE_NAMES.get(ascii_lower(code.split("-", maxsplit=1)[0])) or code


def _text_of(language: Optional[str]) -> str:
    return "The text" if language is None else f"The {language_name(language)} text"


def _make(
    code: str, message: str, where: Optional[Dict[str, Any]] = None, value: Optional[str] = None, kind: Optional[str] = None
) -> Reason:
    reason: Reason = {"code": code, "message": message}
    where = where or {}
    for name in ("document", "path", "language"):
        if where.get(name) is not None:
            reason[name] = where[name]
    if value is not None:
        reason["value"] = _cut(value)
    if kind is not None:
        reason["kind"] = kind
    return reason


Where = Optional[Dict[str, Any]]


def invalid_request() -> Reason:
    return _make("invalid_request", "Clikgate sent a signing request the signing service can't read")


def unsupported_protocol() -> Reason:
    return _make("unsupported_protocol", "This request needs a newer version of the signing service")


def request_expired() -> Reason:
    return _make("request_expired", "This signing request is too old. Publish again")


def organization_mismatch(where: Where = None) -> Reason:
    return _make("organization_mismatch", "This request is for another organisation", where)


def publisher_not_allowed() -> Reason:
    return _make("publisher_not_allowed", "Your signing rules don't let this account publish in-app messages")


def rate_limited() -> Reason:
    return _make("rate_limited", "Your signing service is receiving too many requests. Try again later")


def no_key_for_mode(mode: str) -> Reason:
    return _make("no_key_for_mode", f"Your signing service has no {mode} key", None, mode)


def mode_not_served(mode: str) -> Reason:
    return _make(
        "mode_not_served",
        f"This signing server doesn't take {mode} requests: it is connected to Clikgate with a key for the other mode",
        None,
        mode,
    )


def signing_key_revoked() -> Reason:
    return _make("signing_key_revoked", "Your signing key was replaced. Ask your engineers to finish the key change on the signing server")


def not_canonical(where: Where) -> Reason:
    return _make("not_canonical", "Clikgate sent a message the signing service can't read exactly", where)


def unsupported_document(where: Where) -> Reason:
    return _make("unsupported_document", "This message needs a newer version of the signing service", where)


def invalid_document(where: Where) -> Reason:
    return _make("invalid_document", "Clikgate sent a message with a part the signing service can't accept", where)


def mode_mismatch(where: Where) -> Reason:
    return _make("mode_mismatch", "A Test message and a Live message can't be signed as each other", where)


def already_ended(where: Where) -> Reason:
    return _make("already_ended", "This message's end date has already passed", where)


def window_too_long(where: Where, days: int) -> Reason:
    return _make(
        "window_too_long",
        f"Your signing service signs a message for at most {days} days at a time. Clikgate asks again before they are over",
        where,
        str(days),
    )


def start_too_far(where: Where, days: int) -> Reason:
    return _make(
        "start_too_far",
        f"Your signing service signs a message at most {days} days before it starts. Clikgate asks again nearer the time",
        where,
        str(days),
    )


#: The three delivery limits of the signed settings, by their key in the document.
_DELIVERY_LIMIT_WORDS = {"per_day": "a day", "per_week": "a week", "overlays_per_session": "a session"}


def limit_too_high(where: Where, limit: str, most: int) -> Reason:
    return _make("limit_too_high", f"Your signing rules allow at most {most} {_DELIVERY_LIMIT_WORDS[limit]}", where, str(most))


def withdrawal_not_proven() -> Reason:
    return _make("withdrawal_not_proven", "Clikgate asked to take a message away without showing that your signing service signed it")


def any_domain_not_allowed(where: Where) -> Reason:
    return _make(
        "domain_not_allowed",
        "Your signing rules list the web domains a message may open. These settings would allow every domain",
        where,
    )


def quiet_defaults_required(where: Where) -> Reason:
    return _make("quiet_defaults_required", "Your signing rules keep the built-in quiet screens on", where)


def unsupported_schema_version(where: Where) -> Reason:
    return _make(
        "unsupported_schema_version",
        "This message uses a newer layout than the signing service knows. Update the Clikgate SDK on your signing server",
        where,
    )


def asset_not_listed(where: Where, asset: str) -> Reason:
    return _make("asset_not_listed", f"An image in this message has no checksum to sign: {_cut(asset)}", where, asset)


def invalid_asset(where: Where, asset: str) -> Reason:
    return _make("invalid_asset", f"An image's details can't be signed: {_cut(asset)}", where, asset)


def link_not_listed(where: Where, link: str) -> Reason:
    return _make("link_not_listed", f"A Clikgate link in this message has no destination to sign: {_cut(link)}", where, link)


def invalid_link(where: Where, link: str) -> Reason:
    return _make("invalid_link", f"A Clikgate link's destination can't be signed: {_cut(link)}", where, link)


def domain_not_allowed(where: Where, host: str) -> Reason:
    return _make("domain_not_allowed", f"Link not on your allowed domains: {_cut(host)}", where, host)


def clikgate_link_required(where: Where, host: str) -> Reason:
    return _make(
        "clikgate_link_required",
        f"Use a Clikgate link button for {_cut(host)}, so that where it leads is signed with the message",
        where,
        host,
    )


def app_link_on_link_domain(where: Where, host: str, page: str) -> Reason:
    return _make(
        "clikgate_link_required",
        f"{_cut(host)} is a domain your Clikgate links are on. Use a Clikgate link button, or the page's own path in your app: {_cut(page)}",
        where,
        host,
    )


def invalid_web_address(where: Where, address: str, problem: str) -> Reason:
    message = (
        f"Only https web addresses can be used: {_cut(address)}"
        if problem == "not_https"
        else f"This web address can't be used: {_cut(address)}"
    )
    return _make("invalid_address", message, where, address)


def invalid_app_address(where: Where, address: str) -> Reason:
    return _make("invalid_address", f"This app page can't be used: {_cut(address)}", where, address)


def web_parameter_not_allowed(where: Where, host: str, name: str) -> Reason:
    return _make("parameter_not_allowed", f'The web address on {_cut(host)} can\'t carry "{_cut(name)}"', where, name)


def path_parameter_not_allowed(where: Where, path: str, name: str) -> Reason:
    return _make("parameter_not_allowed", f'The app page {_cut(path)} can\'t carry "{_cut(name)}"', where, name)


def custom_value_not_allowed(where: Where, key: str, name: str) -> Reason:
    return _make("parameter_not_allowed", f'The custom action {_cut(key)} can\'t carry "{_cut(name)}"', where, name)


def path_not_allowed(where: Where, path: str) -> Reason:
    return _make("path_not_allowed", f"App page not on your allowed paths: {_cut(path)}", where, path)


def path_number_not_allowed(where: Where, path: str) -> Reason:
    return _make(
        "path_not_allowed", f"This app page carries a long number, which your signing rules don't allow: {_cut(path)}", where, path
    )


def scheme_not_allowed(where: Where, scheme: str) -> Reason:
    return _make("scheme_not_allowed", f"Only your own app's links can be used: {_cut(scheme)}://", where, scheme)


def custom_action_not_allowed(where: Where, key: str) -> Reason:
    return _make("custom_action_not_allowed", f"Custom action not on your allowed list: {_cut(key)}", where, key)


def unknown_action(where: Where, kind: str) -> Reason:
    return _make("unknown_action", f"This button has an action the signing service doesn't know: {_cut(kind)}", where, kind)


def invalid_action(where: Where) -> Reason:
    return _make("invalid_action", "This button's action isn't set up correctly", where)


def address_outside_action(where: Where, value: str) -> Reason:
    return _make("address_outside_action", f"An address was found outside a button's action: {_cut(value)}", where, value)


def text_direction(where: Where) -> Reason:
    language = (where or {}).get("language")
    return _make("text_direction", f"{_text_of(language)} has hidden marks that change the order it is read in", where)


def secret_request(where: Where, words: str) -> Reason:
    language = (where or {}).get("language")
    return _make("secret_request", f'{_text_of(language)} asks for a PIN, password or other secret: "{_cut(words)}"', where, words)


def blocked_word(where: Where, word: str) -> Reason:
    language = (where or {}).get("language")
    return _make("blocked_word", f'{_text_of(language)} has a blocked word: "{_cut(word)}"', where, word)


def contact_details(where: Where, kind: str, value: str) -> Reason:
    language = (where or {}).get("language")
    return _make("contact_details", f"{_text_of(language)} has {_CONTACT_WORDS[kind]}: {_cut(value)}", where, value, kind)


def placeholder_not_allowed(where: Where, name: str) -> Reason:
    language = (where or {}).get("language")
    return _make(
        "placeholder_not_allowed", f"{_text_of(language)} uses {{{_cut(name)}}}, which your signing rules don't allow", where, name
    )


def placeholder_joined(where: Where, name: str) -> Reason:
    language = (where or {}).get("language")
    return _make(
        "placeholder_not_allowed",
        f"{_text_of(language)} has {{{_cut(name)}}} written against the text next to it. Leave a space on both sides of it",
        where,
        name,
    )


def as_shown(reason: Reason) -> Reason:
    """The same reason for a text as a phone shows it when a placeholder has no value: with its fallback in its place."""
    return {**reason, "message": f"{reason['message']} (with a fallback text filled in)"}


def translation_key_not_allowed(where: Where, key: str) -> Reason:
    return _make(
        "translation_key_not_allowed",
        f"This message shows one of your app's own texts, which your signing rules don't list: {_cut(key)}",
        where,
        key,
    )


def language_not_allowed(where: Where, code: str) -> Reason:
    return _make("language_not_allowed", f"Your signing rules don't cover this language: {_cut(code)}", where, code)


def refused_by_approver() -> Reason:
    return _make("refused_by_approver", "Refused by your organisation's approver")


def approval_timed_out() -> Reason:
    return _make("approval_timed_out", "Nobody in your organisation approved this message in time")
