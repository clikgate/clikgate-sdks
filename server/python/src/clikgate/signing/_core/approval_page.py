"""The review page an approver opens from the link the signer sent. It is served by the organisation's own server,
shows everything that would be signed, and turns the decision into a token for Clikgate to carry back. Opening the
link decides nothing: only the form's POST does. When something that would be signed can't be shown (an image that
can't be fetched, a part that can't be read), the page says so and offers no approval."""

from __future__ import annotations

import base64
import json
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import parse_qsl

from ._util import first_code_points, sha256
from .address import domain_allowed, read_web_address
from .approval import decision_token, read_signed_token
from .document import documents_digest, read_message_document
from .http import Fetch
from .request import read_request

if TYPE_CHECKING:
    from .api import ClikgateApi
    from .engine import Signer

RouteAnswer = Tuple[int, Dict[str, str], str]

_HEADERS = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
}

_STYLE = (
    "body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:760px;padding:16px;color:#111;background:#fff}h1{font-size:22px}h2{font-size:18px;margin-top:28px}"
    "table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top;word-break:break-word}"
    "code,pre{font-size:14px}pre{white-space:pre-wrap;word-break:break-all}img{max-width:240px;max-height:240px;display:block}.warn{color:#a40000}button{font-size:16px;padding:10px 18px;margin-right:12px}input{font-size:16px;padding:8px;width:100%;box-sizing:border-box}"
)

_IMAGE_TYPES = ("image/png", "image/webp", "image/jpeg", "image/gif")
#: The most pictures one page fetches, and the most bytes it reads for each.
_MAX_PICTURES = 12
_MAX_PICTURE_BYTES = 1_048_576
_KNOWN_PARTS = ("assets", "content", "image_overrides", "links", "placeholder_fallbacks", "translations")
#: The most characters of a document's own text the page prints.
_MAX_RAW_CHARACTERS = 200_000


def _escape(value: str) -> str:
    return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;").replace("'", "&#39;")


def _page(status: int, title: str, body: str) -> RouteAnswer:
    html = (
        f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{_escape(title)}</title><style>{_STYLE}</style></head><body><h1>{_escape(title)}</h1>{body}</body></html>"
    )
    return status, dict(_HEADERS), html


def _time(seconds: Optional[int]) -> str:
    return "none" if seconds is None else datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _js(value: Any) -> str:
    """A value as a sentence shows it: ``null``, ``true``, a number, a text."""
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    return str(value)


def _entries(value: Dict[str, Any]) -> List[Tuple[str, Any]]:
    return [(key, value[key]) for key in sorted(value)]


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)


def _row(name: str, value: str) -> str:
    return f"<tr><th>{_escape(name)}</th><td>{value}</td></tr>"


def _code(value: str) -> str:
    return f"<code>{_escape(value)}</code>"


def _actions(value: Any, path: str, out: List[Tuple[str, Dict[str, Any]]]) -> None:
    """Every action in a layout, with where it is."""
    if isinstance(value, list):
        for index, item in enumerate(value):
            _actions(item, f"{path}/{index}", out)
    elif isinstance(value, dict):
        for key, item in _entries(value):
            if key in ("action", "tap_action") and isinstance(item, dict):
                out.append((f"{path}/{key}", item))
            else:
                _actions(item, f"{path}/{key}", out)


def _translation_keys(value: Any, path: str, out: List[Tuple[str, str]]) -> None:
    """Every text of the app's own that a layout names (``translation_key``), with where it is."""
    if isinstance(value, list):
        for index, item in enumerate(value):
            _translation_keys(item, f"{path}/{index}", out)
    elif isinstance(value, dict):
        for key, item in _entries(value):
            if key == "translation_key" and isinstance(item, str):
                out.append((f"{path}/{key}", item))
            else:
                _translation_keys(item, f"{path}/{key}", out)


def _describe(action: Dict[str, Any], links: Any) -> str:
    kind = _js(action.get("type"))
    if kind == "deep_link":
        fallback = action.get("fallback")
        shown = ""
        if isinstance(fallback, dict):
            shown = (
                f" (if the app doesn't know it: {_js(fallback.get('path') if fallback.get('path') is not None else fallback.get('url'))})"
            )
        return f"Opens the app page {_js(action.get('path'))}{shown}"
    if kind == "web":
        return f"Opens the web page {_js(action.get('url'))}"
    if kind == "clikgate_link":
        link = links.get(_js(action.get("link_id"))) if isinstance(links, dict) else None
        deep = None
        if isinstance(link, dict) and isinstance(link.get("deep_link"), dict):
            data = link["deep_link"].get("data")
            deep = f"the app page {_js(link['deep_link'].get('path'))} with {'' if 'data' not in link['deep_link'] else _dumps(data)}"
        web = f"the web page {link['web_url']}" if isinstance(link, dict) and isinstance(link.get("web_url"), str) else None
        destinations = ", or ".join(item for item in (deep, web) if item is not None)
        return f"Opens a Clikgate link: {destinations or 'no destination listed'}"
    if kind == "custom":
        values = action.get("values")
        return f"Runs your app's own action {_js(action.get('key'))} with {_dumps({} if values is None else values)}"
    if kind == "message":
        return f"Shows another in-app message ({_js(action.get('message_id'))})"
    if kind == "referral_invite":
        return "Opens the referral share sheet. What it shares is decided by Clikgate when it is tapped, and is not signed"
    if kind == "close":
        return "Closes the message"
    return f"Unknown action: {kind}"


class _Pictures:
    """Fetches and checks pictures for a page: each distinct checksum once, only from the hosts the settings list."""

    def __init__(self, signer: Signer, urls: Any, fetch: Fetch) -> None:
        self.signer = signer
        self.urls = urls
        self.fetch = fetch
        self.done: Dict[str, str] = {}
        self.fetched = 0
        #: False when something that would be signed couldn't be shown
        self.complete = True

    def _missing(self, why: str) -> str:
        self.complete = False
        return f'<span class="warn">Not shown: {_escape(why)}</span>'

    def _load(self, checksum: str, kind: Optional[str]) -> str:
        address = self.urls[checksum] if isinstance(self.urls, dict) and isinstance(self.urls.get(checksum), str) else None
        if kind is None:
            return self._missing("this is not a kind of picture the page can show.")
        if address is None:
            return self._missing("Clikgate gave no address for this picture.")
        links = self.signer.rules.approval_links
        hosts = links["image_hosts"] if links is not None else []
        read, _problem = read_web_address(address)
        if read is None or not domain_allowed(read["host"], hosts):
            shown = "" if read is None else f" ({read['host']})"
            return self._missing(f"its address is not on a host listed under approval.links.image_hosts in your signing settings{shown}.")
        if self.fetched >= _MAX_PICTURES:
            return self._missing(f"this page shows at most {_MAX_PICTURES} pictures.")
        self.fetched += 1
        try:
            response = self.fetch(address, "GET", {}, None, 10.0, max_bytes=_MAX_PICTURE_BYTES)
            data = response.body if response.status == 200 else None
            # Only the bytes with the signed checksum are the picture phones will show
            if data is None or len(data) > _MAX_PICTURE_BYTES or sha256(data).hex() != checksum:
                return self._missing("what was served for this picture does not match the checksum that would be signed.")
            return f'<img alt="" src="data:{kind};base64,{base64.b64encode(data).decode("ascii")}">'
        except Exception:
            return self._missing("the picture couldn't be fetched, or is larger than 1 MB.")

    def show(self, checksum: str, kind: Optional[str]) -> str:
        if checksum in self.done:
            return self.done[checksum]
        html = self._load(checksum, kind)
        self.done[checksum] = html
        return html


def _images(document: Dict[str, Any], pictures: _Pictures) -> str:
    """Every variant of every image: one picture for each distinct checksum, with the sizes that use it."""
    assets = document["message"].get("assets")
    if not isinstance(assets, dict) or not assets:
        return "<p>No images.</p>"
    rows: List[str] = []
    for asset_id, asset in _entries(assets):
        variants = _entries(asset["variants"]) if isinstance(asset, dict) and isinstance(asset.get("variants"), dict) else []
        by_checksum: Dict[str, Tuple[Optional[str], List[str]]] = {}
        for density, variant in variants:
            checksum = variant["sha256"] if isinstance(variant, dict) and isinstance(variant.get("sha256"), str) else ""
            kind = variant["content_type"] if isinstance(variant, dict) and variant.get("content_type") in _IMAGE_TYPES else None
            entry = by_checksum.setdefault(checksum, (kind, []))
            entry[1].append(density)
        if not by_checksum:
            pictures.complete = False
            rows.append(f'<tr><td>{_code(asset_id)}</td><td><span class="warn">Not shown: this image lists no picture.</span></td></tr>')
        for checksum, (kind, sizes) in by_checksum.items():
            rows.append(
                f"<tr><td>{_code(asset_id)}<br>Sizes: {_escape(', '.join(sizes))}<br>{_code(checksum)}</td><td>{pictures.show(checksum, kind)}</td></tr>"
            )
    return f"<table><tr><th>Image, the sizes that show this picture, and its checksum</th><th>Picture</th></tr>{''.join(rows)}</table>"


def _summary(request: Dict[str, Any], mode: str, pictures: _Pictures) -> Tuple[str, bool]:
    publisher = request["publisher"]
    who = (
        f"{publisher.get('email', '')} ({publisher.get('role', '')})"
        if publisher["type"] == "user"
        else f"API key {publisher.get('api_key_prefix', '')}"
    )
    approver = request["approver"]
    approved = (
        "nobody"
        if approver is None
        else f"{approver.get('email') if approver.get('email') is not None else approver.get('api_key_prefix', '')} ({approver.get('role', '')})"
    )
    name = request["info"]["message_name"] if isinstance(request["info"].get("message_name"), str) else request["id"]
    complete = True
    html = (
        f"<table>{_row('Message, as Clikgate names it', _escape(name))}{_row('Published in Clikgate by', _escape(who))}"
        f"{_row('Approved in Clikgate by', _escape(approved))}</table>"
        "<p>The three lines above are what Clikgate reports. Everything below is read from what would be signed.</p>"
    )
    for index, text in enumerate(request["documents"]):
        d, _ = read_message_document(text)
        if d is None or d["mode"] != mode:
            complete = False
            html += f"<h2>Part {index + 1}</h2><p class=\"warn\">This part can't be read, or isn't a {_escape(mode)} message. It would not be signed.</p>"
            continue
        message = d["message"]
        apps = (
            "every app of the organisation"
            if d["apps"] == "all"
            else ", ".join(f"{app['identifier']} ({app['platform']})" for app in d["apps"])
        )
        title = "The message" if d["variant"] is None else f"Variant {d['variant']}"
        preview = "no" if d["preview"] is False else f"yes, on the one paired phone {_code(d['preview']['device'])}"
        html += (
            f"<h2>{_escape(title)}</h2><table>{_row('Message ID', _code(d['message_id']))}{_row('Version', _escape(str(d['version'])))}"
            f"{_row('Mode', _escape(d['mode']))}{_row('Shows in', _escape(apps))}{_row('From', _escape(_time(d['not_before'])))}"
            f"{_row('Until', _escape(_time(d['not_after'])))}{_row('Preview', preview)}</table>"
        )
        other = [(key, value) for key, value in _entries(message) if key not in _KNOWN_PARTS]
        listed = "<p>None.</p>" if not other else "<table>" + "".join(_row(key, _code(_dumps(value))) for key, value in other) + "</table>"
        html += f"<h2>Format, place and timing</h2>{listed}"
        translations = message.get("translations") if isinstance(message.get("translations"), dict) else {}
        for language, texts in _entries(translations):
            rows = (
                [f"<tr><td>{_code(text_id)}</td><td>{_escape(_js(item))}</td></tr>" for text_id, item in _entries(texts)]
                if isinstance(texts, dict)
                else []
            )
            html += f"<h2>Text: {_escape(language)}</h2><table>{''.join(rows)}</table>"
        fallbacks = _entries(message["placeholder_fallbacks"]) if isinstance(message.get("placeholder_fallbacks"), dict) else []
        html += "<h2>Shown when a value can&#39;t be filled in</h2>"
        if not fallbacks:
            html += "<p>Nothing.</p>"
        else:
            rows = []
            for placeholder, by_language in fallbacks:
                for language, item in _entries(by_language) if isinstance(by_language, dict) else []:
                    rows.append(
                        f"<tr><td>{_code('{' + placeholder + '}')}</td><td>{_escape(language)}</td><td>{_escape(_js(item))}</td></tr>"
                    )
            html += f"<table><tr><th>In place of</th><th>Language</th><th>Text</th></tr>{''.join(rows)}</table>"
        keys: List[Tuple[str, str]] = []
        _translation_keys(message.get("content"), "", keys)
        if keys:
            html += (
                "<h2>Texts of your own app</h2><p>These blocks show a text that is built into your app. It is not part of the message and is not shown here.</p>"
                "<table>" + "".join(f"<tr><td>{_code(where)}</td><td>{_code(key)}</td></tr>" for where, key in keys) + "</table>"
            )
        found: List[Tuple[str, Dict[str, Any]]] = []
        _actions(message.get("content"), "", found)
        listing = (
            "<p>None.</p>"
            if not found
            else "<table>"
            + "".join(
                f"<tr><td>{_code(where)}</td><td>{_escape(_describe(action, message.get('links')))}</td></tr>" for where, action in found
            )
            + "</table>"
        )
        html += f"<h2>Buttons and taps</h2>{listing}"
        html += f"<h2>Images</h2>{_images(d, pictures)}"
        overrides = message.get("image_overrides")
        if isinstance(overrides, dict) and overrides:
            rows = []
            for language, blocks in _entries(overrides):
                for block, asset in _entries(blocks) if isinstance(blocks, dict) else []:
                    rows.append(f"<tr><td>{_escape(language)}</td><td>{_code(block)}</td><td>{_code(_js(asset))}</td></tr>")
            html += f"<h2>Images that differ by language</h2><table><tr><th>Language</th><th>Block</th><th>Image</th></tr>{''.join(rows)}</table>"
        cut = len(text) > _MAX_RAW_CHARACTERS
        html += (
            f"<details><summary>The exact text that would be signed{' (the first part)' if cut else ''}</summary>"
            f"<pre>{_escape(first_code_points(text, _MAX_RAW_CHARACTERS) if cut else text)}</pre></details>"
        )
    return html, complete and pictures.complete


def _query(text: str) -> Dict[str, str]:
    out: Dict[str, str] = {}
    for name, value in parse_qsl(text, keep_blank_values=True):
        out[name] = value
    return out


PageRoute = Callable[..., RouteAnswer]


def approval_page(signer: Signer, api: ClikgateApi, fetch: Optional[Fetch] = None) -> PageRoute:
    """The review page's handler: ``page(method, url, body, approver=None)``. GET with ``?token=`` shows the request;
    the page's own POST records the decision. ``url`` is the request's path and query. Pictures are fetched with
    ``fetch`` (an HTTPS client of the SDK's own when none is given). Serve this page behind your own sign-in and pass
    who is signed in as ``approver``: that name goes into the decision, and the page asks for none."""
    holder: List[Fetch] = [] if fetch is None else [fetch]

    def get() -> Fetch:
        if not holder:
            from .engine import _default_fetch

            holder.append(_default_fetch())
        return holder[0]

    def handle(method: str, url: str, body: bytes, approver: Optional[str] = None) -> RouteAnswer:
        method = method.upper()
        if method not in ("GET", "POST"):
            status, headers, html = _page(405, "Not available", "")
            return status, {**headers, "Allow": "GET, POST"}, html
        known_approver = approver if isinstance(approver, str) and approver != "" else None
        form = _query(bytes(body[:16_384]).decode("utf-8", "replace")) if method == "POST" else {}
        token = form.get("token") if method == "POST" else _query(url[url.index("?") + 1 :] if "?" in url else "").get("token")
        signed = None if token is None else read_signed_token(token, signer.public_keys())
        link = None if signed is None else signed[0]
        mode = link.get("mode") if link is not None and link.get("mode") in ("live", "test") else None
        # A link counts only when a key that signs this mode made it: a test key can never open the door to a Live message
        by_right_key = (
            signed is not None and mode is not None and any(key.public_key.key_id == signed[1] for key in signer.signing_keys(mode))
        )
        if (
            link is None
            or mode is None
            or not by_right_key
            or link.get("type") != "approval_link"
            or not isinstance(link.get("request_id"), str)
            or isinstance(link.get("expires_at"), bool)
            or not isinstance(link.get("expires_at"), (int, float))
        ):
            return _page(403, "This link is not valid", "<p>Ask for a new approval link.</p>")
        if link["expires_at"] < signer.now_seconds():
            return _page(403, "This link has expired", "<p>Ask the publisher to publish the message again.</p>")
        try:
            request, _id, _reason = read_request(api.get_request(link["request_id"]))
        except Exception:
            return _page(
                502,
                "The message couldn't be loaded",
                "<p>Clikgate did not return the request. It may already be signed, refused or cancelled.</p>",
            )
        if request is None:
            return _page(502, "The message couldn't be loaded", "<p>Clikgate returned a request that cannot be read.</p>")
        digest = documents_digest(request["documents"])
        # The link was made for one exact content and one mode. Anything else is not what was sent for approval
        if digest != link.get("documents_sha256") or request["mode"] != mode or request["id"] != link["request_id"]:
            return _page(
                409,
                "The message has changed",
                '<p class="warn">What Clikgate holds now is not what this link was made for. Nothing was approved.</p>',
            )
        shown, complete = _summary(request, str(mode), _Pictures(signer, request["info"].get("asset_urls"), get()))
        if method == "GET":
            warning = (
                ""
                if complete
                else '<p class="warn">Part of this message could not be shown, so it can&#39;t be approved here. You can refuse it, or fix what is missing and open the link again.</p>'
            )
            approve = '<button name="decision" value="approved">Approve and sign</button>' if complete else ""
            who = (
                '<p><label>Your name or email, for your organisation&#39;s records<br><input name="approver" maxlength="200" required></label></p>'
                if known_approver is None
                else f"<p>Deciding as {_escape(known_approver)}.</p>"
            )
            body_html = (
                f'{shown}<h2>Your decision</h2>{warning}<form method="post"><input type="hidden" name="token" value="{_escape(str(token))}">'
                f'{who}<p>{approve}<button name="decision" value="refused">Refuse</button></p></form>'
            )
            return _page(200, "Approve an in-app message", body_html)
        decision = form.get("decision") if form.get("decision") in ("approved", "refused") else None
        keys = signer.signing_keys(str(mode))
        if decision is None or not keys:
            return _page(400, "Nothing was recorded", "<p>Choose Approve or Refuse.</p>")
        if decision == "approved" and not complete:
            return _page(
                409,
                "Nothing was approved",
                '<p class="warn">Part of this message could not be shown, so it can&#39;t be approved here.</p>',
            )
        try:
            api.submit_approval(
                request["id"],
                decision_token(
                    keys[0],
                    request["id"],
                    str(mode),
                    digest,
                    decision,
                    known_approver if known_approver is not None else form.get("approver", ""),
                    signer.now_seconds(),
                ),
            )
        except Exception:
            return _page(502, "Your decision was not recorded", "<p>Clikgate could not be reached. Try again.</p>")
        if decision == "approved":
            return _page(200, "Approved", "<p>Your signing service will now sign the message.</p>")
        return _page(200, "Refused", "<p>The message will not be signed.</p>")

    return handle
