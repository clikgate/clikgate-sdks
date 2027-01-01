"""The Python conformance runner (server/conformance/README.md, "Runner protocol").

Starts the shared mock server, runs every case for language "python" and lets the mock judge each one.

    python tests/conformance/runner.py [--async] [--filter <substring>] [--verbose]

``--async`` runs the same cases against ``AsyncClikgate``.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from dataclasses import asdict, dataclass, field
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "src"))

from clikgate import (  # noqa: E402
    AsyncClikgate,
    Clikgate,
    ClikgateError,
    Clock,
    DeliveryFailReason,
    ErrorContext,
    EventType,
    Installation,
    MissingVariablesError,
    Provider,
    RejectReason,
    SendOutcome,
    format_value,
    hash_for_ads,
    installation_from_request,
    installations,
    parse_installation_header,
)

MOCK = HERE.parents[2] / "conformance" / "mock-server" / "server.mjs"
CLEAR = ("CLIKGATE_API_KEY", "CLIKGATE_BASE_URL", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy")


def identify_kwargs(a: Dict[str, Any]) -> Dict[str, Any]:
    """``installation`` is the raw header (a string) or a parsed installation (``{app_id, installation_id}``)."""
    kw = {k: a.get(k) for k in ("click_id", "installation", "app_id", "installation_id", "customer_id", "label")}
    inst = kw.get("installation")
    if isinstance(inst, dict):
        kw["installation"] = Installation(str(inst.get("app_id")), str(inst.get("installation_id")))
    return kw


def start_mock() -> Tuple[subprocess.Popen[str], str]:
    node = shutil.which("node")
    if node is None:
        sys.exit("conformance: Node 18+ must be on the PATH to start the mock server")
    child = subprocess.Popen([node, str(MOCK), "--port", "0"], stdout=subprocess.PIPE, text=True)
    assert child.stdout is not None
    for line in child.stdout:
        m = re.match(r"^CLIKGATE_MOCK_READY (.*)$", line.strip())
        if m:
            return child, f"http://127.0.0.1:{json.loads(m.group(1))['port']}"
    sys.exit("conformance: the mock server exited before it was ready")


def control(base: str, path: str, body: Any = None) -> Any:
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(
        f"{base}/__control{path}", data=data, method="GET" if body is None else "POST", headers={"content-type": "application/json"}
    )
    with urllib.request.urlopen(req, timeout=60) as res:
        return json.loads(res.read())


def _installation_wire(i: Optional[Installation]) -> Optional[Dict[str, str]]:
    return None if i is None else {"app_id": i.app_id, "installation_id": i.installation_id}


def decode(v: Any) -> Any:
    """Decode the typed argument encodings of the case format."""
    if isinstance(v, list):
        return [decode(x) for x in v]
    if isinstance(v, dict):
        if len(v) == 1:
            ((k, x),) = v.items()
            if k == "$decimal":
                return Decimal(str(x))
            if k == "$float":
                return float(x)
            if k == "$bigint":
                return int(str(x))
            if k == "$datetime":
                return datetime.fromisoformat(str(x).replace("Z", "+00:00"))
            if k == "$bytes_base64":
                return base64.b64decode(str(x))
        return {kk: decode(vv) for kk, vv in v.items()}
    return v


def serialise_error(err: BaseException) -> Dict[str, Any]:
    if isinstance(err, ClikgateError):
        return {
            "class": type(err).__name__,
            "code": err.code,
            "http_status": err.http_status,
            "param": err.param,
            "request_id": err.request_id,
            "type": err.type,
            "retry_after": getattr(err, "retry_after", None),
            "field": getattr(err, "field", None),
            "index": getattr(err, "index", None),
            "allowed": getattr(err, "allowed", None),
            "doc_url": getattr(err, "doc_url", None),
            "required_plan": getattr(err, "required_plan", None),
            "limit": getattr(err, "limit", None),
            "message": err.message,
            **({"names": err.names} if isinstance(err, MissingVariablesError) else {}),
        }
    return {"class": type(err).__name__, "code": None, "message": str(err)}


class FakeClock(Clock):
    def __init__(self, now_ms: int) -> None:
        self.ms = now_ms
        self.sleeps: List[int] = []

    def now(self) -> float:
        return self.ms / 1000

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(round(seconds * 1000))

    async def async_sleep(self, seconds: float) -> None:
        self.sleeps.append(round(seconds * 1000))


class Capture(logging.Handler):
    def __init__(self) -> None:
        super().__init__(logging.DEBUG)
        self.warnings: List[str] = []
        self.logs: List[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        code = getattr(record, "clikgate_code", None)
        if record.levelno == logging.WARNING and isinstance(code, str):
            self.warnings.append(code)
        self.logs.append(f"{record.getMessage()} {code or ''}")


@dataclass
class Run:
    clock: FakeClock
    capture: Capture
    on_error: List[Dict[str, Any]] = field(default_factory=list)


def make_options(c: Dict[str, Any], run: Run, index: int) -> Dict[str, Any]:
    cl = c["client"]
    logger = logging.getLogger(f"clikgate.conformance.{index}")
    logger.handlers = [run.capture]
    logger.propagate = False
    logger.setLevel(logging.DEBUG)
    draws = {"i": 0}
    rand = c.get("random") or [0.5]

    def random() -> float:
        r = rand[draws["i"] % len(rand)]
        draws["i"] += 1
        return float(r)

    def on_error(error: ClikgateError, ctx: ErrorContext) -> None:
        run.on_error.append({**serialise_error(error), "events": ctx.events, "dropped": ctx.dropped, "operation": ctx.operation})

    messages = {k: v for k, v in (cl.get("messages") or {}).items() if k != "values_timeout_ms"}
    if "values_timeout_ms" in (cl.get("messages") or {}):
        messages["values_timeout"] = cl["messages"]["values_timeout_ms"] / 1000
    return {
        "messages": messages,
        "api_key": cl["api_key"],
        "base_url": cl["base_url"],
        "timeout": cl["timeout_ms"] / 1000,
        "max_retries": cl["max_retries"],
        "send_mode": cl["send_mode"],
        "private_mode": cl["private_mode"],
        "click_id_param": cl["click_id_param"],
        "batch_size": cl["batch_size"],
        "flush_interval": cl["flush_interval_ms"] / 1000,
        "max_queue_size": cl["max_queue_size"],
        "shutdown_hooks": False,
        "logger": logger,
        "on_error": on_error,
        "clock": run.clock,
        "random": random,
    }


#: The parts of a message that stand under their channel's name on the wire
_MESSAGE_FIELDS = ("id", "channel", "customer_id", "livemode", "flow_id", "step_id", "purpose", "expires_at", "contact")


def messages_app(client: Any, a: Dict[str, Any]) -> Dict[str, Any]:
    """Registers the application a ``messages.poll`` or ``messages.webhook`` step describes, and notes what it gets."""
    seen: Dict[str, Any] = {"sent": [], "values_calls": []}

    def act(does: Optional[Dict[str, Any]]) -> Any:
        does = does or {}
        if does.get("delay_ms"):
            time.sleep(does["delay_ms"] / 1000)
        if "throw" in does:
            raise RuntimeError(does["throw"])
        if "outcome" in does:
            return SendOutcome(**does["outcome"])
        return does.get("return")

    def values(request: Any) -> Any:
        seen["values_calls"].append({"customer_id": request.customer_id, "needed": request.needed, "channel": request.channel})
        return act(a["values"])

    def send(message: Any) -> Any:
        sent = {name: getattr(message, name) for name in _MESSAGE_FIELDS}
        seen["sent"].append({**sent, message.channel: asdict(getattr(message, message.channel))})
        return act(a.get("send"))

    def wrap(fn: Any) -> Any:
        if not isinstance(client, AsyncClikgate):
            return fn

        async def later(request: Any) -> Any:
            return await asyncio.to_thread(fn, request)

        return later

    if "values" in a:
        client.messages.on_values(wrap(values))
    if "contact" in a:
        client.messages.on_contact(wrap(lambda _request: act(a["contact"])))
    for channel in a.get("channels") or []:
        client.messages.on_send(channel, wrap(send))
    return seen


def webhook_answer(answer: Any, seen: Dict[str, Any]) -> Dict[str, Any]:
    return {"status": answer.status, "body": json.loads(answer.body) if answer.body else None, **seen}


GOAL_KEYS = (
    "reference",
    "click_id",
    "code",
    "value",
    "currency",
    "is_first",
    "occurred_at",
    "metadata",
    "consent",
    "extra",
    "provider",
    "label",
    "kept_by",
    "browser_engine",
    "platform",
    "hashed_email",
    "hashed_phone_e164",
    "hashed_phone_digits",
)


def as_provider(v: Any) -> Any:
    """A known provider string becomes the ``Provider`` member (the enum path); others stay strings."""
    try:
        return Provider(v) if isinstance(v, str) else v
    except ValueError:
        return v


def goal_kwargs(a: Dict[str, Any]) -> Dict[str, Any]:
    out = {k: a.get(k) for k in GOAL_KEYS}
    out["provider"] = as_provider(out["provider"])
    return out


def req_opts(a: Dict[str, Any]) -> Any:
    return {"idempotency_key": a["idempotency_key"]} if a.get("idempotency_key") else None


def canonical(result: Any) -> Any:
    return json.loads(json.dumps(result, default=str))


def local_step(client: Any, call: str, a: Dict[str, Any], run: Run) -> Tuple[bool, Any]:
    """Steps that are the same for both clients (no I/O). Returns (handled, result)."""
    if call == "client.mode":
        return True, {"value": client.mode}
    if call == "advance_clock":
        run.clock.ms += a["ms"]
        return True, None
    if call == "webhooks.verify":
        return True, client.webhooks.verify(a["raw_body"], a.get("header"), a["secret"], tolerance=a["tolerance"], now=a["now"])
    if call == "webhooks.verify_any":
        return True, client.webhooks.verify_any(a["raw_body"], a.get("header"), a["secrets"], tolerance=a["tolerance"], now=a["now"])
    if call == "webhooks.typed":
        event = client.webhooks.verify(a["raw_body"], a.get("header"), a["secret"], tolerance=a["tolerance"], now=a["now"])
        return True, getattr(event, _ACCESSORS[a["as"]])()
    if call == "webhooks.event_types":
        return True, {"value": sorted(e.value for e in EventType)}
    if call == "creator_programme.reason_codes":
        return True, {"reject": [r.value for r in RejectReason], "delivery_failed": [r.value for r in DeliveryFailReason]}
    if call == "installations.parse_header":
        return True, {"value": _installation_wire(parse_installation_header(a.get("value")))}
    if call == "installations.push_result_from_apns":
        return True, {"value": installations.push_result_from_apns(a["status"], a.get("body"))}
    if call == "installations.push_result_from_fcm":
        return True, {"value": client.installations.push_result_from_fcm(a.get("error"))}
    if call == "installations.from_request":
        r = a["request"]
        return True, {"value": _installation_wire(installation_from_request({"url": r["url"], "headers": r.get("headers") or {}}))}
    if call == "click_ids.is_valid":
        return True, {"value": client.click_ids.is_valid(a.get("id"))}
    if call == "click_ids.from_request":
        r = a["request"]
        return True, {
            "value": client.click_ids.from_request({"url": r["url"], "headers": r.get("headers") or {}}, consent=a.get("consent"))
        }
    if call == "click_ids.cookie_header":
        return True, {"value": client.click_ids.cookie_header(a["id"], **cookie_kwargs(a))}
    if call == "click_ids.persist":
        res: List[Tuple[str, str]] = [("Set-Cookie", v) for v in a.get("existing_set_cookie") or []]
        client.click_ids.persist(res, a["id"], consent=a.get("consent"), **cookie_kwargs(a))
        return True, {"set_cookie": [v for k, v in res if k.lower() == "set-cookie"]}
    if call == "click_ids.context":
        r = a["request"]
        return True, dict(client.click_ids.context({"url": r["url"], "headers": r.get("headers") or {}}, consent=a.get("consent")))
    if call == "click_ids.keep":
        r = a["request"]
        route = client.click_ids.keep_route(**{k: a[k] for k in ("days", "secure", "domain") if a.get(k) is not None})
        kept = route.handle_keep(r["method"], r.get("headers") or {}, (r.get("body") or "").encode("utf-8"))
        headers = kept.headers

        def first(name: str) -> Any:
            return next((v for k, v in headers if k.lower() == name), None)

        out: Dict[str, Any] = {
            "status": kept.status,
            "cache_control": first("cache-control"),
            "set_cookie": [v for k, v in headers if k.lower() == "set-cookie"],
            "body": kept.body.decode("utf-8"),
            "location": first("location"),
        }
        if first("allow") is not None:
            out["allow"] = first("allow")
        return True, out
    if call == "click_ids.from_payment_metadata":
        return True, {"value": client.click_ids.from_payment_metadata(a.get("payload"))}
    if call == "money.format":
        return True, {"value": format_value(a["value"])}
    if call == "hash_for_ads":
        return True, dict(hash_for_ads(email=a.get("email"), phone=a.get("phone")))
    if call == "payments.build":
        build = getattr(client.payments, f"build_from_{a['gateway']}")
        return True, {"value": build(a.get("response"), goal=a.get("goal"), click_id=a.get("click_id"), customer_id=a.get("customer_id"))}
    if call == "messages.fill":
        fill = {k: a[k] for k in ("format", "variables", "style") if k in a}
        return True, {"value": client.messages.fill(a["content"], a.get("values"), **fill)}
    if call == "messages.set_variables":
        client.messages.set_variables(a["variables"])
        return True, None
    if call == "goal":
        client.goal(a.get("key"), **goal_kwargs(a))
        return True, None
    return False, None


_CONFIRM_KEYS = (
    "provider",
    "reference",
    "status",
    "amount",
    "amount_minor",
    "currency",
    "occurred_at",
    "aliases",
    "click_id",
    "goal",
    "test",
    "extra",
    "customer_id",
)


def confirm_kwargs(a: Dict[str, Any]) -> Dict[str, Any]:
    out = {k: a.get(k) for k in _CONFIRM_KEYS}
    out["provider"] = as_provider(out["provider"])
    return out


def cookie_kwargs(a: Dict[str, Any]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for k in ("days", "secure", "domain"):
        if a.get(k) is not None:
            out[k] = a[k]
    return out


_ACCESSORS = {
    "referral": "as_referral",
    "referrer": "as_referrer",
    "goal_event": "as_goal_event",
    "install": "as_install",
    "payment": "as_payment",
    "conversion": "as_conversion",
    "device_change": "as_device_change",
    "already_referred": "as_already_referred",
    "customer_status_change": "as_customer_status_change",
    "segment_membership": "as_segment_membership",
    "flow_entry": "as_flow_entry",
    "flow_conversion": "as_flow_conversion",
    "flow_step_failure": "as_flow_step_failure",
    "flow_action": "as_flow_action",
    "uninstall_check_request": "as_uninstall_check_request",
    "push_credential": "as_push_credential",
    "send_request_failure": "as_send_request_failure",
    "creator_reward": "as_creator_reward",
    "creator_commission": "as_creator_commission",
    "creator": "as_creator",
    "creator_milestone": "as_creator_milestone",
    "creator_user_link": "as_creator_user_link",
}


def _referral_filters(p: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    q = dict(p or {})
    if "from" in q:
        q["from_"] = q.pop("from")
    return q


#: Calls whose result is the CSV text, reported as ``{"value": text}``.
CSV_CALLS = ("customers.export", "question_answers.export", "flows.export")


def _params(a: Dict[str, Any]) -> Dict[str, Any]:
    """``params`` as keyword arguments (``from`` is ``from_`` in Python)."""
    q = dict(a.get("params") or {})
    if "from" in q:
        q["from_"] = q.pop("from")
    return q


def _flow_calls(client: Any, a: Dict[str, Any]) -> Dict[str, Any]:
    """SPEC 36.4: flows, website messages, discount code lists and customer imports."""
    fl, wm, dc, ci = client.flows, client.website_messages, client.discount_code_lists, client.customer_imports
    fid, mid = a.get("flow_id"), a.get("message_id")
    table: Dict[str, Any] = {
        "flows.list": (fl.list, (), _params(a), True),
        "flows.list_page": (fl.list_page, (), _params(a), False),
        "flows.create": (fl.create, (), _params(a), False),
        "flows.update": (fl.update, (fid,), _params(a), False),
        "flows.check": (fl.check, (fid,), _params(a), False),
        "flows.publish": (fl.publish, (fid,), _params(a), False),
        "flows.reject": (fl.reject, (fid, a.get("reason")), {}, False),
        "flows.get_version": (fl.get_version, (fid, a.get("version_id")), {}, False),
        "flows.restore_version": (fl.restore_version, (fid, a.get("version_id")), {}, False),
        "flows.add_people": (fl.add_people, (fid, a.get("customer_ids")), {}, False),
        "flows.remove_people": (fl.remove_people, (fid, a.get("customer_ids")), {}, False),
        "flows.add_segment": (fl.add_segment, (fid, a.get("segment_id")), {}, False),
        "flows.remove_everyone": (fl.remove_everyone, (fid,), {}, False),
        "flows.results": (fl.results, (fid,), _params(a), False),
        "flows.performance": (fl.performance, (fid,), _params(a), False),
        "flows.ab_tests": (fl.ab_tests, (fid,), _params(a), False),
        "flows.ab_test_breakdown": (fl.ab_test_breakdown, (fid, a.get("step_id"), a.get("category")), _params(a), False),
        "flows.pick_ab_test_winner": (fl.pick_ab_test_winner, (fid, a.get("step_id"), a.get("path_key")), {}, False),
        "flows.breakdown": (fl.breakdown, (fid, a.get("category")), _params(a), False),
        "flows.export": (fl.export, (fid,), _params(a), False),
        "website_messages.list": (wm.list, (), _params(a), True),
        "website_messages.list_page": (wm.list_page, (), _params(a), False),
        "website_messages.create": (wm.create, (), _params(a), False),
        "website_messages.update": (wm.update, (mid,), _params(a), False),
        "website_messages.reject": (wm.reject, (mid, a.get("reason")), {}, False),
        "website_messages.pick_winner": (wm.pick_winner, (mid, a.get("variant")), {}, False),
        "website_messages.results": (wm.results, (mid,), _params(a), False),
        "website_messages.ab_breakdown": (wm.ab_breakdown, (mid, a.get("category")), _params(a), False),
        "discount_code_lists.list": (dc.list, (), {}, False),
        "discount_code_lists.get": (dc.get, (a.get("list_id"),), {}, False),
        "discount_code_lists.delete": (dc.delete, (a.get("list_id"),), {}, False),
        "discount_code_lists.create": (dc.create, (), _params(a), False),
        "discount_code_lists.update": (dc.update, (a.get("list_id"),), _params(a), False),
        "discount_code_lists.add_codes": (dc.add_codes, (a.get("list_id"), a.get("codes")), {}, False),
        "customer_imports.import_rows": (ci.import_rows, (a.get("rows"),), {}, False),
        "customer_imports.list": (ci.list, (), {}, False),
        "customer_imports.get": (ci.get, (a.get("import_id"),), {}, False),
    }
    for name in ("get", "archive", "approve", "pause", "resume", "duplicate", "versions"):
        table[f"flows.{name}"] = (getattr(fl, name), (fid,), {}, False)
    for name in ("get", "archive", "versions", "checks", "publish", "approve", "pause", "end", "duplicate"):
        table[f"website_messages.{name}"] = (getattr(wm, name), (mid,), {}, False)
    return table


def _push_kwargs(a: Dict[str, Any], provider: bool = True) -> Dict[str, Any]:
    keys = ("app_id", "observed_at", "provider", "check_request_id") if provider else ("app_id", "observed_at", "check_request_id")
    return {k: a.get(k) for k in keys}


def _uninstall_and_cart_calls(client: Any, a: Dict[str, Any]) -> Dict[str, Any]:
    """SPEC 37.4 and 38.2: uninstalls reported by your server and cart events."""
    ins = client.installations
    iid = a.get("installation_id")
    return {
        "installations.report_uninstalled": (ins.report_uninstalled, (iid,), _push_kwargs(a), False),
        "installations.report_still_installed": (ins.report_still_installed, (iid,), _push_kwargs(a), False),
        "installations.report_no_push_token": (ins.report_no_push_token, (iid,), _push_kwargs(a, provider=False), False),
        "installations.report_push_results": (ins.report_push_results, (a.get("items"),), {}, False),
        "installations.get_check_request": (ins.get_check_request, (a.get("request_id"),), {}, False),
        "installations.get_uninstall_tracking": (ins.get_uninstall_tracking, (a.get("app_id"),), {}, False),
        "installations.update_uninstall_tracking": (
            ins.update_uninstall_tracking,
            (a.get("app_id"),),
            {k: a.get(k) for k in ("enabled", "server_reports", "server_check_requests", "clikgate_push")},
            False,
        ),
        "carts.report_events": (
            client.carts.report_events,
            (),
            {"customer_id": a.get("customer_id"), "click_id": a.get("click_id"), "consent": a.get("consent"), "events": a.get("events")},
            False,
        ),
    }


def _push_calls(client: Any, a: Dict[str, Any]) -> Dict[str, Any]:
    """SPEC 39.4: push sent by Clikgate."""
    pu = client.push
    app = (a.get("app_id"),)
    return {
        "push.get_sending_status": (pu.get_sending_status, app, {}, False),
        "push.update_sending": (pu.update_sending, app, {"clikgate_sends": a.get("clikgate_sends")}, False),
        "push.set_apns_credentials": (
            pu.set_apns_credentials,
            app,
            {k: a.get(k) for k in ("key_id", "team_id", "topic", "p8", "environment")},
            False,
        ),
        "push.set_fcm_credentials": (
            pu.set_fcm_credentials,
            app,
            {"project_id": a.get("project_id"), "service_account_json": a.get("service_account_json")},
            False,
        ),
        "push.list_credentials": (pu.list_credentials, app, {}, False),
        "push.delete_credentials": (pu.delete_credentials, (a.get("app_id"), a.get("provider")), {}, False),
        "push.test_credentials": (
            pu.test_credentials,
            app,
            {k: a.get(k) for k in ("provider", "token", "validate_only")},
            False,
        ),
        "flows.push_results": (client.flows.push_results, (a.get("flow_id"),), {"step_id": a.get("step_id")}, False),
    }


def _referral_code_calls(client: Any, a: Dict[str, Any]) -> Dict[str, Any]:
    """SPEC 43: custom referral codes (``params`` as keyword arguments; a ``None`` update value is sent as ``null``)."""
    rc, cid = client.referral_codes, a.get("code_id")
    create = {"program_id": None, "owner": None, **_params(a)}
    return {
        "referral_codes.create": (rc.create, (), create, False),
        "referral_codes.list": (rc.list, (), _params(a), True),
        "referral_codes.list_page": (rc.list_page, (), _params(a), False),
        "referral_codes.get": (rc.get, (cid,), {}, False),
        "referral_codes.update": (rc.update, (cid,), _params(a), False),
        "referral_codes.disable": (rc.disable, (cid,), {}, False),
        "referral_codes.enable": (rc.enable, (cid,), {}, False),
        "referral_codes.check": (rc.check, (a.get("code"),), {}, False),
        "referral_codes.suggest": (rc.suggest, (), {}, False),
    }


def _creator_programme_calls(client: Any, a: Dict[str, Any]) -> Dict[str, Any]:
    """SPEC 44: the creator programme (``params`` as keyword arguments; required ones default to ``None``)."""
    cp, pid, eid, prt = client.creator_programme, a.get("program_id"), a.get("earning_id"), a.get("partner_id")
    p = _params(a)
    return {
        "creator_programme.list_earnings": (cp.list_earnings, (pid,), p, True),
        "creator_programme.list_earnings_page": (cp.list_earnings_page, (pid,), p, False),
        "creator_programme.list_creators": (cp.list_creators, (pid,), p, True),
        "creator_programme.list_creators_page": (cp.list_creators_page, (pid,), p, False),
        "creator_programme.get_creator": (cp.get_creator, (pid, prt), {}, False),
        "creator_programme.add_creator": (cp.add_creator, (pid,), {"display_name": None, "email": None, **p}, False),
        "creator_programme.approve": (cp.approve, (pid, eid), {}, False),
        "creator_programme.reject": (cp.reject, (pid, eid), {"reason_code": None, **p}, False),
        "creator_programme.hold": (cp.hold, (pid, eid), {"days": None, "reason_code": None, **p}, False),
        "creator_programme.reverse": (cp.reverse, (pid, eid), {"reason_code": None, **p}, False),
        "creator_programme.mark_delivered": (cp.mark_delivered, (pid, eid), p, False),
        "creator_programme.mark_delivery_failed": (cp.mark_delivery_failed, (pid, eid), {"reason": None, **p}, False),
        "creator_programme.retry_delivery": (cp.retry_delivery, (pid, eid), {}, False),
        "creator_programme.mark_given": (cp.mark_given, (pid, eid), p, False),
        "creator_programme.link_user": (cp.link_user, (pid, prt), {"external_user_id": None, **p}, False),
        "creator_programme.unlink_user": (cp.unlink_user, (pid, prt), {}, False),
        "creator_programme.add_statement_adjustment": (cp.add_statement_adjustment, (pid, prt), {"month": None, "text": None, **p}, False),
        "creator_programme.create_test_reward": (cp.create_test_reward, (pid,), {}, False),
        "creator_programme.get_linked_user": (cp.get_linked_user, (pid, prt), {}, False),
        "creator_programme.list_statement_adjustments": (cp.list_statement_adjustments, (pid, prt, a.get("month")), {}, False),
        "creator_programme.get_decision_settings": (cp.get_decision_settings, (pid,), {}, False),
        "creator_programme.update_decision_settings": (cp.update_decision_settings, (pid,), dict(p), False),
        "creator_programme.get_milestones": (cp.get_milestones, (pid,), {}, False),
        "creator_programme.update_milestones": (cp.update_milestones, (pid, a.get("milestones")), {}, False),
    }


def _messages_calls(client: Any, a: Dict[str, Any]) -> Dict[str, Any]:
    m = client.messages
    outcome = SendOutcome(a.get("status"), a.get("code"), a.get("retry_after_seconds"))  # type: ignore[arg-type]
    return {
        "messages.declare": (m.declare, (), {}, False),
        "messages.opt_out": (m.opt_out, (a.get("customer_id"), a.get("channel")), {"at": a.get("at")}, False),
        "messages.opt_in": (m.opt_in, (a.get("customer_id"), a.get("channel")), {"at": a.get("at")}, False),
        "messages.report_opt_outs": (m.report_opt_outs, (a.get("opt_outs"),), {}, False),
        "messages.get_opt_outs": (m.get_opt_outs, (a.get("customer_id"),), {}, False),
        "messages.report_delivery": (m.report_delivery, (a.get("reports"),), {}, False),
        "messages.start": (m.start, (a.get("id"), a.get("lease_id"), a.get("attempt_id")), {}, False),
        "messages.result": (m.result, (a.get("id"), a.get("lease_id"), outcome, a.get("attempt_id")), {}, False),
    }


def typed_call(client: Any, call: str, a: Dict[str, Any]) -> Optional[Tuple[Any, Tuple[Any, ...], Dict[str, Any], bool]]:
    """The typed-surface calls (SPEC 28-32): (method, args, kwargs, is_iterator), or None for other calls."""
    ro = req_opts(a)
    r, p = client.referrals, client.people
    cu, sg, qa = client.customers, client.segments, client.question_answers
    opt = {
        k: a[k]
        for k in ("display_name", "external_code", "reason", "attributes", "app_id", "occurred_at", "metadata")
        if a.get(k) is not None
    }
    table: Dict[str, Any] = {
        "referrals.get_or_create_referrer": (
            r.get_or_create_referrer,
            (a.get("program_id"),),
            {"customer_id": a.get("customer_id"), **opt, **({"code": a["code"]} if a.get("code") is not None else {})},
            False,
        ),
        "referrals.get_or_create_default_referrer": (
            r.get_or_create_default_referrer,
            (),
            {"customer_id": a.get("customer_id"), **opt, **({"code": a["code"]} if a.get("code") is not None else {})},
            False,
        ),
        "referrals.pause_program": (r.pause_program, (a.get("id"),), {}, False),
        "referrals.resume_program": (r.resume_program, (a.get("id"),), {}, False),
        "referrals.archive_program": (r.archive_program, (a.get("id"),), {}, False),
        "referrals.restore_program": (r.restore_program, (a.get("id"),), {}, False),
        "referrals.make_default_program": (r.make_default_program, (a.get("id"),), {"app_id": a.get("app_id")}, False),
        "referrals.get_referrer": (r.get_referrer, (a.get("id"),), {}, False),
        "referrals.find_referrer": (
            r.find_referrer,
            (a.get("program_id"),),
            {"customer_id": a.get("customer_id"), "code": a.get("code")},
            False,
        ),
        "referrals.get": (r.get, (a.get("id"),), {}, False),
        "referrals.list": (r.list, (), _referral_filters(a.get("params")), True),
        "referrals.list_page": (r.list_page, (), _referral_filters(a.get("params")), False),
        "referrals.qualify": (r.qualify, (a.get("id"),), {"reason": a.get("reason")}, False),
        "referrals.disqualify": (r.disqualify, (a.get("id"),), {"reason": a.get("reason")}, False),
        "referrals.complete_step": (
            r.complete_step,
            (a.get("id"),),
            {"goal": a.get("goal"), "occurred_at": a.get("occurred_at"), "value": a.get("value"), "currency": a.get("currency")},
            False,
        ),
        "referrals.import_referrers": (r.import_referrers, (a.get("program_id"), a.get("rows")), {}, False),
        "referrals.block_referrer": (r.block_referrer, (a.get("id"),), {"reason": a.get("reason")}, False),
        "referrals.unblock_referrer": (r.unblock_referrer, (a.get("id"),), {}, False),
        "referrals.update_referrer": (
            r.update_referrer,
            (a.get("id"),),
            {"display_name": a.get("display_name"), "external_code": a.get("external_code"), "attributes": a.get("attributes")},
            False,
        ),
        "privacy.create_request": (
            client.privacy.create_request,
            (),
            {"type": a.get("type"), "subject_type": a.get("subject_type"), "subject_id": a.get("subject_id"), "app_id": a.get("app_id")},
            False,
        ),
        "privacy.get_request": (client.privacy.get_request, (a.get("id"),), {}, False),
        "links.archive": (client.links.archive, (a.get("id"),), {}, False),
        "links.get_by_reference": (client.links.get_by_reference, (a.get("reference"),), {}, False),
        "links.pause": (client.links.pause, (a.get("id"),), {}, False),
        "links.resume": (client.links.resume, (a.get("id"),), {}, False),
        "people.get": (p.get, (a.get("id"),), {}, False),
        "people.set_label": (p.set_label, (a.get("id"), a.get("label")), {}, False),
        "people.search": (p.search, (a.get("q"),), {}, True),
        "people.search_page": (p.search_page, (a.get("q"),), {"cursor": a.get("cursor"), "limit": a.get("limit")}, False),
        "installs.get_by_customer": (client.installs.get_by_customer, (a.get("customer_id"),), {"app_id": a.get("app_id")}, False),
        "installs.get_by_installation": (
            client.installs.get_by_installation,
            (a.get("installation_id"),),
            {"app_id": a.get("app_id")},
            False,
        ),
        "customers.get": (cu.get, (a.get("customer_id"),), {}, False),
        "customers.list": (cu.list, (), dict(a.get("params") or {}), True),
        "customers.list_page": (cu.list_page, (), dict(a.get("params") or {}), False),
        "customers.timeline": (cu.timeline, (a.get("customer_id"),), {"before": a.get("before"), "limit": a.get("limit")}, False),
        "customers.set_attributes": (cu.set_attributes, (a.get("customer_id"), a.get("attributes")), {}, False),
        "customers.delete": (cu.delete, (a.get("customer_id"),), {}, False),
        "customers.get_deletion": (cu.get_deletion, (a.get("id"),), {}, False),
        "segments.list": (sg.list, (), {}, False),
        "segments.get": (sg.get, (a.get("id"),), {}, False),
        "segments.summary": (sg.summary, (a.get("id"),), {}, False),
        "segments.create": (
            sg.create,
            (),
            {"name": a.get("name"), "rules": a.get("rules"), "description": a.get("description"), "kind": a.get("kind")},
            False,
        ),
        "segments.add_members": (sg.add_members, (a.get("id"), a.get("customer_ids")), {}, False),
        "segments.remove_members": (sg.remove_members, (a.get("id"), a.get("customer_ids")), {}, False),
        "customers.set_tags": (cu.set_tags, (a.get("customer_id"),), {"add": a.get("add"), "remove": a.get("remove")}, False),
        "question_answers.list": (
            qa.list,
            (a.get("message_id"),),
            {"question_id": a.get("question_id"), "limit": a.get("limit")},
            True,
        ),
        "question_answers.list_page": (
            qa.list_page,
            (a.get("message_id"),),
            {"question_id": a.get("question_id"), "limit": a.get("limit"), "starting_after": a.get("starting_after")},
            False,
        ),
        "question_answers.lookup": (
            qa.lookup,
            (a.get("customer_id"),),
            {"message_id": a.get("message_id"), "limit": a.get("limit")},
            True,
        ),
        "question_answers.lookup_page": (
            qa.lookup_page,
            (a.get("customer_id"),),
            {"message_id": a.get("message_id"), "limit": a.get("limit"), "starting_after": a.get("starting_after")},
            False,
        ),
        "customers.list_tags": (cu.list_tags, (), {}, False),
        "question_answers.summary": (qa.summary, (a.get("message_id"),), {}, False),
        "segments.update": (sg.update, (a.get("id"),), {k: a[k] for k in ("name", "description", "rules") if k in a}, False),
        "segments.delete": (sg.delete, (a.get("id"),), {}, False),
        "segments.members": (sg.members, (a.get("id"),), {"limit": a.get("limit")}, True),
        "segments.members_page": (
            sg.members_page,
            (a.get("id"),),
            {"limit": a.get("limit"), "starting_after": a.get("starting_after")},
            False,
        ),
        "codes.redeem": (
            client.codes.redeem,
            (),
            {
                k: a.get(k)
                for k in ("external_id", "code", "channel", "app_id", "occurred_at", "metadata", "subject", "agent_id", "location")
            },
            False,
        ),
    }
    if call.startswith(("flows.", "website_messages.", "discount_code_lists.", "customer_imports.")):
        table.update(_flow_calls(client, a))
    if call.startswith(("installations.", "carts.")):
        table.update(_uninstall_and_cart_calls(client, a))
    if call.startswith("push.") or call == "flows.push_results":
        table.update(_push_calls(client, a))
    if call.startswith("messages."):
        table.update(_messages_calls(client, a))
    if call.startswith("referral_codes."):
        table.update(_referral_code_calls(client, a))
    if call.startswith("creator_programme."):
        table.update(_creator_programme_calls(client, a))
    if call == "customers.export":
        table[call] = (cu.export, (), dict(a.get("params") or {}), False)
    if call == "question_answers.export":
        table[call] = (qa.export, (a.get("message_id"),), {}, False)
    entry = table.get(call)
    if entry is None:
        return None
    fn, args, kwargs, is_iter = entry
    if ro is not None and not is_iter:
        kwargs = {**kwargs, "request_options": ro}
    return fn, args, kwargs, is_iter


def sync_step(client: Clikgate, call: str, a: Dict[str, Any]) -> Any:
    typed = typed_call(client, call, a)
    if typed is not None:
        fn, args, kwargs, is_iter = typed
        if not is_iter:
            out = fn(*args, **kwargs)
            return {"value": out} if call in CSV_CALLS else out
        items = []
        for item in fn(*args, **kwargs):
            items.append(item)
            if a.get("max_items") is not None and len(items) >= a["max_items"]:
                break
        return {"items": items}

    ro = req_opts(a)
    if call == "goals.send":
        return client.goals.send(a.get("key"), request_options=ro, **goal_kwargs(a))  # type: ignore[arg-type]
    if call == "goals.send_batch":
        return client.goals.send_batch(a["events"])
    if call == "goals.reverse":
        return client.goals.reverse(a.get("key"), a.get("reference"), value=a.get("value"), reason=a.get("reason"))  # type: ignore[arg-type]
    if call == "flush":
        return {"value": client.flush(a.get("timeout_ms", 10_000) / 1000)}
    if call == "close":
        return {"value": client.close(a.get("timeout_ms", 10_000) / 1000)}
    if call == "config.get":
        return client.config()
    if call == "conversions.create":
        return client.conversions.create(request_options=ro, **(a.get("params") or {}))
    if call == "identify_user":
        return client.identify_user(request_options=ro, **identify_kwargs(a))
    if call == "payments.confirm":
        return client.payments.confirm(request_options=ro, **confirm_kwargs(a))
    if call == "payments.from":
        return getattr(client.payments, f"from_{a['gateway']}")(
            a.get("response"), goal=a.get("goal"), click_id=a.get("click_id"), customer_id=a.get("customer_id")
        )
    if call == "conversions.reverse":
        return client.conversions.reverse(a.get("id"), **(a.get("params") or {}))  # type: ignore[arg-type]
    if call == "links.create":
        return client.links.create(request_options=ro, **(a.get("params") or {}))
    if call == "links.get":
        return client.links.get(a.get("id"))  # type: ignore[arg-type]
    if call == "links.update":
        return client.links.update(a.get("id"), request_options=ro, **(a.get("params") or {}))  # type: ignore[arg-type]
    if call == "links.list":
        items = []
        limit = a.get("max_items")
        for link in client.links.list(**(a.get("params") or {})):
            items.append(link)
            if limit is not None and len(items) >= limit:
                break
        return {"items": items}
    if call == "links.list_page":
        return client.links.list_page(**(a.get("params") or {}))
    if call == "links.qr":
        q = {k: v for k, v in a.items() if k != "id"}
        qr = client.links.qr(a["id"], **q)
        return {"content_type": qr.content_type, "bytes_length": len(qr.data)}
    if call == "clicks.get":
        return client.clicks.get(a.get("id"))  # type: ignore[arg-type]
    if call == "messages.poll":
        seen = messages_app(client, a)
        client.messages._poll_once()
        return seen
    if call == "messages.webhook":
        seen = messages_app(client, a)
        handler = client.messages.handler(a.get("secret") or "")
        return webhook_answer(handler(a.get("method") or "POST", a.get("headers") or {}, a["raw_body"].encode("utf-8")), seen)
    raise RuntimeError(f"runner: unknown call {call}")


async def async_step(client: AsyncClikgate, call: str, a: Dict[str, Any]) -> Any:
    typed = typed_call(client, call, a)
    if typed is not None:
        fn, args, kwargs, is_iter = typed
        if not is_iter:
            out = await fn(*args, **kwargs)
            return {"value": out} if call in CSV_CALLS else out
        items = []
        async for item in fn(*args, **kwargs):
            items.append(item)
            if a.get("max_items") is not None and len(items) >= a["max_items"]:
                break
        return {"items": items}
    ro = req_opts(a)
    if call == "goals.send":
        return await client.goals.send(a.get("key"), request_options=ro, **goal_kwargs(a))  # type: ignore[arg-type]
    if call == "goals.send_batch":
        return await client.goals.send_batch(a["events"])
    if call == "goals.reverse":
        return await client.goals.reverse(a.get("key"), a.get("reference"), value=a.get("value"), reason=a.get("reason"))  # type: ignore[arg-type]
    if call == "flush":
        return {"value": await client.flush(a.get("timeout_ms", 10_000) / 1000)}
    if call == "close":
        return {"value": await client.close(a.get("timeout_ms", 10_000) / 1000)}
    if call == "config.get":
        return await client.config()
    if call == "conversions.create":
        return await client.conversions.create(request_options=ro, **(a.get("params") or {}))
    if call == "identify_user":
        return await client.identify_user(request_options=ro, **identify_kwargs(a))
    if call == "payments.confirm":
        return await client.payments.confirm(request_options=ro, **confirm_kwargs(a))
    if call == "payments.from":
        return await getattr(client.payments, f"from_{a['gateway']}")(
            a.get("response"), goal=a.get("goal"), click_id=a.get("click_id"), customer_id=a.get("customer_id")
        )
    if call == "conversions.reverse":
        return await client.conversions.reverse(a.get("id"), **(a.get("params") or {}))  # type: ignore[arg-type]
    if call == "links.create":
        return await client.links.create(request_options=ro, **(a.get("params") or {}))
    if call == "links.get":
        return await client.links.get(a.get("id"))  # type: ignore[arg-type]
    if call == "links.update":
        return await client.links.update(a.get("id"), request_options=ro, **(a.get("params") or {}))  # type: ignore[arg-type]
    if call == "links.list":
        items = []
        limit = a.get("max_items")
        async for link in client.links.list(**(a.get("params") or {})):
            items.append(link)
            if limit is not None and len(items) >= limit:
                break
        return {"items": items}
    if call == "links.list_page":
        return await client.links.list_page(**(a.get("params") or {}))
    if call == "links.qr":
        q = {k: v for k, v in a.items() if k != "id"}
        qr = await client.links.qr(a["id"], **q)
        return {"content_type": qr.content_type, "bytes_length": len(qr.data)}
    if call == "clicks.get":
        return await client.clicks.get(a.get("id"))  # type: ignore[arg-type]
    if call == "messages.poll":
        seen = messages_app(client, a)
        await client.messages._poll_once()
        return seen
    if call == "messages.webhook":
        seen = messages_app(client, a)
        handler = client.messages.handler(a.get("secret") or "")
        return webhook_answer(await handler(a.get("method") or "POST", a.get("headers") or {}, a["raw_body"].encode("utf-8")), seen)
    raise RuntimeError(f"runner: unknown call {call}")


def outcome(run: Run, steps: List[Dict[str, Any]], construct_error: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    return {
        "language": "python",
        "construct_error": construct_error,
        "steps": steps,
        "sleeps_ms": run.clock.sleeps,
        "warnings": run.capture.warnings,
        "logs": run.capture.logs,
        "on_error": run.on_error,
    }


def run_sync(base: str, c: Dict[str, Any], index: int) -> Dict[str, Any]:
    run = Run(FakeClock(c["now_ms"]), Capture())
    try:
        options = make_options(c, run, index)
        client = Clikgate(**options)
    except Exception as err:
        return control(base, "/finish", {"case_id": c["id"], **outcome(run, [], serialise_error(err))})  # type: ignore[no-any-return]
    clients = [client]
    steps: List[Dict[str, Any]] = []
    for step in c["steps"]:
        a = decode(step["args"])
        if step["call"] == "new_process":
            client = Clikgate(**options)
            clients.append(client)
            steps.append({"result": None})
            continue
        try:
            handled, result = local_step(client, step["call"], a, run)
            if not handled:
                result = sync_step(client, step["call"], a)
            steps.append({"result": canonical(result)})
        except Exception as err:
            steps.append({"error": serialise_error(err)})
    verdict = control(base, "/finish", {"case_id": c["id"], **outcome(run, steps)})
    for client in clients:
        client.close(1.0)
    return verdict  # type: ignore[no-any-return]


async def run_async(base: str, c: Dict[str, Any], index: int) -> Dict[str, Any]:
    run = Run(FakeClock(c["now_ms"]), Capture())
    try:
        options = make_options(c, run, index)
        client = AsyncClikgate(**options)
    except Exception as err:
        return control(base, "/finish", {"case_id": c["id"], **outcome(run, [], serialise_error(err))})  # type: ignore[no-any-return]
    clients = [client]
    steps: List[Dict[str, Any]] = []
    for step in c["steps"]:
        a = decode(step["args"])
        if step["call"] == "new_process":
            client = AsyncClikgate(**options)
            clients.append(client)
            steps.append({"result": None})
            continue
        try:
            handled, result = local_step(client, step["call"], a, run)
            if not handled:
                result = await async_step(client, step["call"], a)
            steps.append({"result": canonical(result)})
        except Exception as err:
            steps.append({"error": serialise_error(err)})
    verdict = await asyncio.get_running_loop().run_in_executor(
        None, lambda: control(base, "/finish", {"case_id": c["id"], **outcome(run, steps)})
    )
    for client in clients:
        await client.close(1.0)
    return verdict  # type: ignore[no-any-return]


def main() -> int:
    argv = sys.argv[1:]
    use_async = "--async" in argv
    verbose = "--verbose" in argv
    flt = argv[argv.index("--filter") + 1] if "--filter" in argv else None
    for k in CLEAR:
        os.environ.pop(k, None)
    child, base = start_mock()
    passed = failed = 0
    try:
        cases = control(base, "/cases?language=python")["cases"]
        for i, c in enumerate(cases):
            if flt and flt not in c["id"]:
                continue
            started = control(base, "/start", {"case_id": c["id"]})
            verdict = asyncio.run(run_async(base, started, i)) if use_async else run_sync(base, started, i)
            if verdict["ok"]:
                passed += 1
                if verbose:
                    print(f"ok   {c['id']}")
            else:
                failed += 1
                print(f"FAIL {c['id']}: {c['description']}\n  - " + "\n  - ".join(verdict["failures"]))
    finally:
        child.kill()
        child.wait()
    label = "python, AsyncClikgate" if use_async else "python"
    print(f"\nconformance ({label}): {passed} passed, {failed} failed, {passed + failed} total")
    return 1 if failed or passed == 0 else 0


if __name__ == "__main__":
    sys.exit(main())
