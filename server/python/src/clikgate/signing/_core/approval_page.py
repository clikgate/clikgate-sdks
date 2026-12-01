"""The review page an approver opens from the link the signer sent. It is served by the organisation's own server,
shows the whole message as it would be signed, and turns the decision into a token for Clikgate to carry back.
Opening the link decides nothing: only the form's POST does."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import parse_qsl

from ._util import js_items, sha256
from .approval import decision_token, read_token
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
    "code{font-size:14px}img{max-width:240px;max-height:240px;display:block}.warn{color:#a40000}button{font-size:16px;padding:10px 18px;margin-right:12px}input{font-size:16px;padding:8px;width:100%;box-sizing:border-box}"
)

_IMAGE_TYPES = ("image/png", "image/webp", "image/jpeg", "image/gif")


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
    """How the reference shows a value in a sentence."""
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    return str(value)


def _actions(value: Any, path: str, out: List[Tuple[str, Dict[str, Any]]]) -> None:
    if isinstance(value, list):
        for index, item in enumerate(value):
            _actions(item, f"{path}/{index}", out)
    elif isinstance(value, dict):
        for key, item in js_items(value):
            if key in ("action", "tap_action") and isinstance(item, dict):
                out.append((f"{path}/{key}", item))
            else:
                _actions(item, f"{path}/{key}", out)


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)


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
            deep = f"the app page {_js(link['deep_link'].get('path'))} with {_dumps(link['deep_link'].get('data'))}"
        web = f"the web page {link['web_url']}" if isinstance(link, dict) and isinstance(link.get("web_url"), str) else None
        destinations = ", or ".join(item for item in (deep, web) if item is not None)
        return f"Opens a Clikgate link: {destinations or 'no destination listed'}"
    if kind == "custom":
        return f"Runs your app's own action {_js(action.get('key'))} with {_dumps(action.get('values') or {})}"
    if kind == "message":
        return f"Shows another in-app message ({_js(action.get('message_id'))})"
    if kind == "referral_invite":
        return "Opens the referral share sheet"
    if kind == "close":
        return "Closes the message"
    return f"Unknown action: {kind}"


def _size(item: Tuple[str, Any]) -> int:
    """The bytes of an image variant, for picking the largest."""
    found = item[1].get("bytes") if isinstance(item[1], dict) else None
    return found if isinstance(found, int) and not isinstance(found, bool) else 0


def _images(document: Dict[str, Any], urls: Any, fetch: Optional[Fetch]) -> str:
    import base64

    assets = document["message"].get("assets")
    if not isinstance(assets, dict) or not assets:
        return "<p>No images.</p>"
    rows: List[str] = []
    shown = 0
    for asset_id, asset in js_items(assets):
        variants = list(js_items(asset["variants"])) if isinstance(asset, dict) and isinstance(asset.get("variants"), dict) else []
        variants.sort(key=_size, reverse=True)
        variant = variants[0][1] if variants and isinstance(variants[0][1], dict) else None
        checksum = variant["sha256"] if variant is not None and isinstance(variant.get("sha256"), str) else ""
        address = urls[checksum] if isinstance(urls, dict) and isinstance(urls.get(checksum), str) else None
        picture = '<span class="warn">Not shown: no address was given for this image.</span>'
        if address is not None and fetch is not None and shown < 12 and address.startswith("https://"):
            shown += 1
            try:
                response = fetch(address, "GET", {}, None, 10.0)
                data = response.body if response.status == 200 else None
                kind = variant["content_type"] if variant is not None and variant.get("content_type") in _IMAGE_TYPES else None
                if data is not None and kind is not None and len(data) <= 1_048_576 and sha256(data).hex() == checksum:
                    picture = f'<img alt="" src="data:{kind};base64,{base64.b64encode(data).decode("ascii")}">'
                else:
                    picture = '<span class="warn">Not shown: what Clikgate served for this image does not match the checksum that would be signed.</span>'
            except Exception:
                picture = '<span class="warn">Not shown: the image couldn\'t be fetched.</span>'
        rows.append(f"<tr><td><code>{_escape(asset_id)}</code><br><code>{_escape(checksum)}</code></td><td>{picture}</td></tr>")
    return f"<table><tr><th>Image and checksum</th><th>Picture</th></tr>{''.join(rows)}</table>"


def _summary(request: Dict[str, Any], fetch: Optional[Fetch]) -> str:
    publisher = request["publisher"]
    who = (
        f"{publisher.get('email', '')} ({publisher.get('role', '')})"
        if publisher["type"] == "user"
        else f"API key {publisher.get('api_key_prefix', '')}"
    )
    approver = request["approver"]
    approved = (
        "nobody" if approver is None else f"{approver.get('email') or approver.get('api_key_prefix') or ''} ({approver.get('role', '')})"
    )
    name = request["info"]["message_name"] if isinstance(request["info"].get("message_name"), str) else request["id"]
    html = (
        f"<table><tr><th>Message</th><td>{_escape(name)}</td></tr><tr><th>Mode</th><td>{_escape(request['mode'])}</td></tr>"
        f"<tr><th>Published in Clikgate by</th><td>{_escape(who)}</td></tr><tr><th>Approved in Clikgate by</th><td>{_escape(approved)}</td></tr></table>"
        "<p>The names above are what Clikgate reports. Everything below is exactly what would be signed.</p>"
    )
    for index, text in enumerate(request["documents"]):
        d, _ = read_message_document(text)
        if d is None:
            html += f'<h2>Version {index + 1}</h2><p class="warn">This part can\'t be read and would not be signed.</p>'
            continue
        apps = "every app" if d["apps"] == "all" else ", ".join(f"{app['identifier']} ({app['platform']})" for app in d["apps"])
        message = d["message"]
        title = "The message" if d["variant"] is None else f"Variant {d['variant']}"
        place = message.get("place_key") if message.get("place_key") is not None else message.get("screen")
        html += (
            f"<h2>{_escape(title)}</h2><table><tr><th>Shows in</th><td>{_escape(apps)}</td></tr><tr><th>From</th><td>{_escape(_time(d['not_before']))}</td></tr>"
            f"<tr><th>Until</th><td>{_escape(_time(d['not_after']))}</td></tr><tr><th>Format and place</th><td>{_escape(_js(message.get('format', '')))} "
            f"{_escape(_js(place if place is not None else ''))}</td></tr></table>"
        )
        translations = message.get("translations") if isinstance(message.get("translations"), dict) else {}
        for language, texts in js_items(translations):
            rows = (
                [f"<tr><td><code>{_escape(text_id)}</code></td><td>{_escape(_js(value))}</td></tr>" for text_id, value in js_items(texts)]
                if isinstance(texts, dict)
                else []
            )
            html += f"<h2>Text: {_escape(language)}</h2><table>{''.join(rows)}</table>"
        found: List[Tuple[str, Dict[str, Any]]] = []
        _actions(message.get("content"), "", found)
        listing = (
            "<p>None.</p>"
            if not found
            else "<table>"
            + "".join(
                f"<tr><td><code>{_escape(where)}</code></td><td>{_escape(_describe(action, message.get('links')))}</td></tr>"
                for where, action in found
            )
            + "</table>"
        )
        html += f"<h2>Buttons and taps</h2>{listing}"
        html += f"<h2>Images</h2>{_images(d, request['info'].get('asset_urls'), fetch)}"
    return html


def _query(text: str) -> Dict[str, str]:
    out: Dict[str, str] = {}
    for name, value in parse_qsl(text, keep_blank_values=True):
        out[name] = value
    return out


def approval_page(signer: Signer, api: ClikgateApi, fetch: Optional[Fetch] = None) -> Callable[[str, str, bytes], RouteAnswer]:
    """The review page's handler: ``page(method, url, body)``. GET with ``?token=`` shows the request; the page's
    own POST records the decision. ``url`` is the request's path and query."""

    def handle(method: str, url: str, body: bytes) -> RouteAnswer:
        method = method.upper()
        if method not in ("GET", "POST"):
            status, headers, html = _page(405, "Not available", "")
            return status, {**headers, "Allow": "GET, POST"}, html
        form = _query(body[:16_384].decode("utf-8", "replace")) if method == "POST" else {}
        token = form.get("token") if method == "POST" else _query(url[url.index("?") + 1 :] if "?" in url else "").get("token")
        link = None if token is None else read_token(token, signer.public_keys())
        if (
            link is None
            or link.get("type") != "approval_link"
            or not isinstance(link.get("request_id"), str)
            or type(link.get("expires_at")) is not int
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
        if digest != link.get("documents_sha256"):
            return _page(
                409,
                "The message has changed",
                '<p class="warn">What Clikgate holds now is not what this link was made for. Nothing was approved.</p>',
            )
        if method == "GET":
            body_html = (
                f'{_summary(request, fetch)}<h2>Your decision</h2><form method="post"><input type="hidden" name="token" value="{_escape(str(token))}">'
                '<p><label>Your name or email, for your organisation\'s records<br><input name="approver" maxlength="200" required></label></p>'
                '<p><button name="decision" value="approved">Approve and sign</button><button name="decision" value="refused">Refuse</button></p></form>'
            )
            return _page(200, "Approve an in-app message", body_html)
        decision = form.get("decision") if form.get("decision") in ("approved", "refused") else None
        keys = signer.signing_keys(request["mode"])
        if decision is None or not keys:
            return _page(400, "Nothing was recorded", "<p>Choose Approve or Refuse.</p>")
        try:
            api.submit_approval(
                request["id"], decision_token(keys[0], request["id"], digest, decision, form.get("approver", ""), signer.now_seconds())
            )
        except Exception:
            return _page(502, "Your decision was not recorded", "<p>Clikgate could not be reached. Try again.</p>")
        if decision == "approved":
            return _page(200, "Approved", "<p>Your signing service will now sign the message.</p>")
        return _page(200, "Refused", "<p>The message will not be signed.</p>")

    return handle
