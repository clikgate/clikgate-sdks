"""The calls the signer makes to Clikgate over the outgoing connection. Requests go out with the server API key;
nothing is ever opened for Clikgate to call in."""

from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Optional
from urllib.parse import quote

from ._util import Secret, is_number, refuse_copy
from .http import DEFAULT_MAX_RESPONSE_BYTES, Fetch, HttpResponse
from .request import is_unicode_json

_RESULT_PROBLEMS = ("lease_expired", "already_completed", "signature_rejected", "key_revoked")
#: The largest signing request, in bytes: the same limit the signing route has.
_MAX_LEASED_REQUEST_BYTES = 4_194_304


def _refuse_constant(name: str) -> Any:
    raise ValueError(f"{name} is not JSON")


def read_json(text: str) -> Any:
    """JSON as every reader accepts it: ``NaN`` and ``Infinity`` are not JSON. Raises ``ValueError``."""
    return json.loads(text, parse_constant=_refuse_constant)


def read_lease_answer(body: str, max_requests: int) -> Optional[Dict[str, Any]]:
    """Reads the body of a lease answer. None when it isn't a JSON object that every JSON reader accepts (not JSON,
    not an object, or an escape for half of a pair anywhere in it): the poll then counts as failed. ``requests``
    holds the entries that are objects with a text ``lease_id``, at most ``max_requests`` of them; ``revoked_key_ids``
    the texts. Anything else in either list is passed over, and a missing list is an empty one."""
    try:
        value = read_json(body)
    except (ValueError, RecursionError):
        return None
    if not isinstance(value, dict) or not is_unicode_json(value):
        return None
    requests: List[Dict[str, Any]] = []
    given = value.get("requests")
    for item in given if isinstance(given, list) else []:
        if len(requests) == max_requests:
            break
        if not isinstance(item, dict) or not isinstance(item.get("lease_id"), str):
            continue
        entry: Dict[str, Any] = {
            "lease_id": item["lease_id"],
            "lease_seconds": item["lease_seconds"] if is_number(item.get("lease_seconds")) else 0,
        }
        if "request" in item:
            entry["request"] = item["request"]
        requests.append(entry)
    found = value.get("revoked_key_ids")
    revoked = [item for item in found if isinstance(item, str)] if isinstance(found, list) else []
    return {"requests": requests, "revoked_key_ids": revoked}


class ApiError(RuntimeError):
    def __init__(self, status: int, code: str) -> None:
        super().__init__(f"Clikgate answered {status} {code}")
        self.status = status
        self.code = code


class ClikgateApi:
    """The signing calls of Clikgate's API, with the server API key (kept out of sight)."""

    __slots__ = ("_api_key", "_base", "_fetch", "_user_agent", "mode")

    def __init__(self, api_key: str, base_url: str, fetch: Fetch, user_agent: str) -> None:
        if api_key.startswith("cg_live_"):
            self.mode = "live"
        elif api_key.startswith("cg_test_"):
            self.mode = "test"
        else:
            raise ValueError("The signing connection needs a server API key (it starts with cg_live_ or cg_test_)")
        base = base_url.rstrip("/")
        if not base.startswith("https://") and re.fullmatch(r"http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?", base) is None:
            raise ValueError("The Clikgate API address must be https")
        self._api_key = Secret(api_key)
        self._base = base
        self._fetch = fetch
        self._user_agent = user_agent

    def __repr__(self) -> str:
        return f"ClikgateApi(mode={self.mode!r}, base={self._base!r})"

    __reduce__ = __reduce_ex__ = refuse_copy("ClikgateApi")
    __copy__ = __deepcopy__ = refuse_copy("ClikgateApi")

    def _call(self, method: str, path: str, body: Any, timeout: float, max_bytes: int = DEFAULT_MAX_RESPONSE_BYTES) -> HttpResponse:
        headers = {"Authorization": f"Bearer {self._api_key.reveal()}", "User-Agent": self._user_agent, "Accept": "application/json"}
        data: Optional[bytes] = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body, ensure_ascii=False, separators=(",", ":"), default=str).encode("utf-8")
        return self._fetch(f"{self._base}{path}", method, headers, data, timeout, max_bytes=max_bytes)

    @staticmethod
    def _json(response: HttpResponse) -> Any:
        try:
            return read_json(response.text()) if response.body else None
        except (ValueError, RecursionError):
            return None

    @staticmethod
    def _code(value: Any, status: int) -> str:
        error = value.get("error") if isinstance(value, dict) else None
        code = error.get("code") if isinstance(error, dict) else None
        return code if isinstance(code, str) else f"http_{status}"

    def _ok(self, response: HttpResponse) -> Any:
        value = self._json(response)
        if not 200 <= response.status < 300:
            raise ApiError(response.status, self._code(value, response.status))
        return value

    def lease(self, body: Dict[str, Any]) -> Dict[str, Any]:
        """Asks for requests; may wait up to ``wait_seconds``. Its answer holds at most the requests that were asked
        for, each at most as large as a request may be. An answer nobody can read is a failed poll."""
        answer = self._call(
            "POST",
            "/v1/signing/requests/lease",
            body,
            float(body["wait_seconds"]) + 10.0,
            _MAX_LEASED_REQUEST_BYTES * int(body["max_requests"]) + 65_536,
        )
        self._ok(answer)
        read = read_lease_answer(answer.text(), int(body["max_requests"]))
        if read is None:
            raise ApiError(answer.status, "invalid_response")
        return read

    def result(self, request_id: str, lease_id: str, response: Dict[str, Any]) -> str:
        """``accepted``, or why Clikgate didn't take it (another server answered, the lease ran out, \u2026)."""
        answer = self._call(
            "POST", f"/v1/signing/requests/{quote(request_id, safe='')}/result", {"lease_id": lease_id, "response": response}, 10.0
        )
        if 200 <= answer.status < 300:
            return "accepted"
        problem = self._code(self._json(answer), answer.status)
        if problem in _RESULT_PROBLEMS:
            return problem
        raise ApiError(answer.status, problem)

    def get_request(self, request_id: str) -> Any:
        return self._ok(
            self._call("GET", f"/v1/signing/requests/{quote(request_id, safe='')}", None, 10.0, _MAX_LEASED_REQUEST_BYTES + 65_536)
        )

    def submit_approval(self, request_id: str, token: str) -> None:
        self._ok(self._call("POST", f"/v1/signing/requests/{quote(request_id, safe='')}/approval", {"token": token}, 10.0))

    def server_config(self) -> Dict[str, Any]:
        """``GET /v1/server-sdk/config``: what Clikgate knows about this API key (its ``organization_id``)."""
        value = self._ok(self._call("GET", "/v1/server-sdk/config", None, 10.0))
        return value if isinstance(value, dict) else {}

    def submit_revocation(self, notice: Dict[str, Any]) -> None:
        self._ok(self._call("POST", "/v1/signing/revocations", {"signed": notice["signed"], "signatures": notice["signatures"]}, 10.0))


__all__: List[str] = ["ApiError", "ClikgateApi", "read_json", "read_lease_answer"]
