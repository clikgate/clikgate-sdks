from __future__ import annotations

from typing import Any, Optional

import pytest

from clikgate import click_ids

CID = "clk_01JCK8Z9V7Q4M2N6P8R0S2T4W6"
CID2 = "clk_01JCK8Z9V7Q4M2N6P8R0S2T4WU"


def test_from_request_shapes() -> None:
    assert click_ids.from_request({"url": f"/x?cgid={CID}", "headers": {}}) == CID
    assert click_ids.from_request({"QUERY_STRING": "", "HTTP_COOKIE": f"a=1; _cg_cgid={CID}"}) == CID
    scope = {"type": "http", "query_string": b"", "headers": [(b"clikgate-click-id", f" {CID} ".encode())]}
    assert click_ids.from_request(scope) == CID
    assert click_ids.from_request(None) is None


def test_flask() -> None:
    flask = pytest.importorskip("flask")
    from clikgate.flask import Clikgate as FlaskClikgate

    app = flask.Flask(__name__)
    app.config["CLIKGATE_API_KEY"] = "cg_test_flask000"
    app.config["CLIKGATE_OPTIONS"] = {"shutdown_hooks": False, "private_mode": False}
    ext = FlaskClikgate(app)

    @app.get("/")
    def home() -> str:
        return str(flask.g.clikgate_click_id)

    with app.test_client() as tc:
        tc.set_cookie("session", "abc")
        r = tc.get(f"/?cgid={CID}", headers={"X-Forwarded-Proto": "https"})
        assert r.text == CID
        cookies = r.headers.getlist("Set-Cookie")
        assert any(c.startswith(f"_cg_cgid={CID}; Path=/; Max-Age=2592000; SameSite=Lax; Secure") for c in cookies)
    with app.test_client(use_cookies=False) as tc2:
        r2 = tc2.get("/", headers={"Cookie": f"_cg_cgid={CID2}"})
        assert r2.text == CID2
        assert r2.headers.getlist("Set-Cookie") == []  # only query-string IDs are persisted
    ext.client.close(0.1)


def test_starlette_and_fastapi() -> None:
    pytest.importorskip("starlette")
    fastapi = pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from clikgate.fastapi import ClikgateMiddleware, click_id

    app = fastapi.FastAPI()
    app.add_middleware(ClikgateMiddleware)

    @app.get("/")
    async def home(cid: Optional[str] = fastapi.Depends(click_id)) -> Any:
        return {"cid": cid}

    tc = TestClient(app, base_url="https://testserver")
    r = tc.get(f"/?cgid={CID}")
    assert r.json() == {"cid": CID}
    assert r.headers.get_list("set-cookie") == [
        f"_cg_cgid={CID}; Path=/; Max-Age=2592000; SameSite=Lax; Secure",
        "_cg_kept=s; Path=/; Max-Age=2592000; SameSite=Lax; Secure",  # the marker
    ]
    tc.cookies.clear()
    r = tc.get("/", headers={"Clikgate-Click-Id": CID2})
    assert r.json() == {"cid": CID2}
    assert "set-cookie" not in r.headers


def test_django() -> None:
    pytest.importorskip("django")
    from django.conf import settings

    if not settings.configured:
        settings.configure(
            DEBUG=True,
            ALLOWED_HOSTS=["*"],
            ROOT_URLCONF=__name__,
            MIDDLEWARE=["clikgate.django.ClikgateMiddleware"],
            CLIKGATE={"api_key": "cg_test_django000", "shutdown_hooks": False, "private_mode": False},
        )
    import django

    django.setup()
    from django.http import HttpResponse
    from django.test import RequestFactory

    from clikgate.django import ClikgateMiddleware, get_client

    def view(request: Any) -> HttpResponse:
        return HttpResponse(str(request.clikgate_click_id))

    mw = ClikgateMiddleware(view)
    rf = RequestFactory()
    res = mw(rf.get("/", {"cgid": CID}, secure=True))
    assert res.content.decode() == CID
    morsel = res.cookies["_cg_cgid"]
    assert morsel.value == CID
    assert morsel["samesite"] == "Lax"
    assert morsel["secure"]
    assert not morsel["httponly"]
    assert morsel["max-age"] == 2592000
    assert res.cookies["_cg_kept"].value == "s"
    assert res.cookies["_cg_kept"]["max-age"] == 2592000
    res = mw(rf.get("/", HTTP_COOKIE=f"_cg_cgid={CID2}"))
    assert res.content.decode() == CID2
    assert "_cg_cgid" not in res.cookies

    import asyncio

    async def aview(request: Any) -> HttpResponse:
        return HttpResponse(str(request.clikgate_click_id))

    amw = ClikgateMiddleware(aview)
    res = asyncio.run(amw(rf.get("/", {"cgid": CID})))
    assert res.content.decode() == CID
    get_client().close(0.1)


def test_persist_response_types() -> None:
    werkzeug = pytest.importorskip("werkzeug.wrappers")
    r = werkzeug.Response("x")
    r.headers.add("Set-Cookie", "session=abc; Path=/")
    click_ids.persist(r, CID, secure=False, days=7)
    assert r.headers.getlist("Set-Cookie") == [
        "session=abc; Path=/",
        f"_cg_cgid={CID}; Path=/; Max-Age=604800; SameSite=Lax",
        "_cg_kept=s; Path=/; Max-Age=604800; SameSite=Lax",
    ]
    responses = pytest.importorskip("starlette.responses")
    s = responses.Response("x")
    s.set_cookie("session", "abc")
    click_ids.persist(s, CID)
    assert [v.decode() for k, v in s.raw_headers if k == b"set-cookie"][-2].startswith(f"_cg_cgid={CID}")
    assert [v.decode() for k, v in s.raw_headers if k == b"set-cookie"][-1].startswith("_cg_kept=s; Path=/")
    assert len([1 for k, _ in s.raw_headers if k == b"set-cookie"]) == 3


# -- consent before the click-ID cookie (SPEC 13.2) ------------------------------------------------

DE = {"CF-IPCountry": "DE"}
NG = {"CF-IPCountry": "NG"}
MARKED = f"_cg_cgid={CID2}; _cg_ok=1"


def test_consent_core_rule() -> None:
    from clikgate import CONSENT_COOKIE, CONSENT_COUNTRIES, cookie_consented, edge_country

    assert CONSENT_COOKIE == "_cg_ok"
    assert {"DE", "GB", "CH", "NO", "IS", "LI"} <= CONSENT_COUNTRIES
    assert len(CONSENT_COUNTRIES) == 32  # the 27 EU countries, Iceland, Liechtenstein, Norway, the UK and Switzerland
    cookie = {"cookie": f"_cg_cgid={CID}"}
    assert click_ids.from_request({"url": "/", "headers": {**cookie, **DE}}) is None
    assert click_ids.from_request({"url": "/", "headers": {"cookie": f"_cg_cgid={CID}; _cg_ok=1", **DE}}) == CID
    assert click_ids.from_request({"url": "/", "headers": {**cookie, **NG}}) == CID
    assert click_ids.from_request({"url": "/", "headers": cookie}) == CID  # no country header: as before
    assert click_ids.from_request({"url": "/", "headers": {**cookie, **NG}}, consent=False) is None
    assert click_ids.from_request({"url": "/", "headers": {**cookie, **DE}}, consent=True) == CID
    # the query parameter and the header are not affected
    assert click_ids.from_request({"url": f"/?cgid={CID}", "headers": DE}, consent=False) == CID
    assert click_ids.from_request({"url": "/", "headers": {**cookie, **DE, "Clikgate-Click-Id": CID2}}) == CID2
    # WSGI environ and ASGI scope shapes carry the country too
    assert click_ids.from_request({"QUERY_STRING": "", "HTTP_COOKIE": f"_cg_cgid={CID}", "HTTP_CF_IPCOUNTRY": "FR"}) is None
    scope = {"type": "http", "query_string": b"", "headers": [(b"cookie", f"_cg_cgid={CID}".encode()), (b"x-vercel-ip-country", b"ch")]}
    assert click_ids.from_request(scope) is None
    assert edge_country({"url": "/", "headers": {"CF-IPCountry": " xx ", "CloudFront-Viewer-Country": "DE"}}) is None  # XX: unknown
    assert edge_country({"url": "/", "headers": {"CF-IPCountry": "T1", "CloudFront-Viewer-Country": "DE"}}) == "DE"  # not two letters
    assert edge_country({"url": "/", "headers": {"CF-IPCountry": "EUR", "CloudFront-Viewer-Country": "de"}}) == "DE"
    assert edge_country(None) is None
    assert cookie_consented({"url": "/", "headers": DE}) is False
    assert cookie_consented({"url": "/", "headers": DE}, True) is True
    assert cookie_consented(None) is False
    assert click_ids.cookie_allowed({"url": "/", "headers": NG}) is True
    ctx = click_ids.context({"url": "/", "headers": {"cookie": f"_cg_cgid={CID}; _cg_kept=s", **DE}})
    assert (ctx["click_id"], ctx["kept_by"]) == (None, None)
    ctx = click_ids.context({"url": "/", "headers": {"cookie": f"_cg_cgid={CID}; _cg_kept=s", **DE}}, consent=True)
    assert (ctx["click_id"], ctx["kept_by"]) == (CID, "server_cookie")


def test_consent_persist() -> None:
    res: list[tuple[str, str]] = []
    assert click_ids.persist(res, CID, secure=True, consent=False) is False
    assert res == []
    assert click_ids.persist(res, CID, secure=True) is True
    assert [v for _k, v in res] == [
        f"_cg_cgid={CID}; Path=/; Max-Age=2592000; SameSite=Lax; Secure",
        "_cg_kept=s; Path=/; Max-Age=2592000; SameSite=Lax; Secure",
    ]
    res.clear()
    assert click_ids.persist(res, CID, secure=False, days=7, domain=".example.com", consent=True) is True
    assert [v for _k, v in res] == [
        f"_cg_cgid={CID}; Path=/; Max-Age=604800; Domain=.example.com; SameSite=Lax",
        "_cg_kept=s; Path=/; Max-Age=604800; Domain=.example.com; SameSite=Lax",
        "_cg_ok=1; Path=/; Max-Age=604800; Domain=.example.com; SameSite=Lax",
    ]


def test_flask_consent() -> None:
    flask = pytest.importorskip("flask")
    from clikgate.flask import Clikgate as FlaskClikgate

    def app_with(**ext_options: Any) -> Any:
        app = flask.Flask(__name__)
        app.config["CLIKGATE_API_KEY"] = "cg_test_flask000"
        app.config["CLIKGATE_OPTIONS"] = {"shutdown_hooks": False, "private_mode": False}
        app.extensions["_test_ext"] = FlaskClikgate(app, **ext_options)

        @app.get("/")
        def home() -> str:
            return str(flask.g.clikgate_click_id)

        return app

    default = app_with()
    with default.test_client(use_cookies=False) as tc:
        # Germany without the marker: the query ID is exposed, the cookie neither written nor read
        r = tc.get(f"/?cgid={CID}", headers=DE)
        assert r.text == CID
        assert r.headers.getlist("Set-Cookie") == []
        assert tc.get("/", headers={"Cookie": f"_cg_cgid={CID2}", **DE}).text == "None"
        # with the web script's marker: read
        assert tc.get("/", headers={"Cookie": MARKED, **DE}).text == CID2
        # Nigeria: as before
        r = tc.get(f"/?cgid={CID}", headers=NG)
        assert [c.split(";")[0] for c in r.headers.getlist("Set-Cookie")] == [f"_cg_cgid={CID}", "_cg_kept=s"]
        assert tc.get("/", headers={"Cookie": f"_cg_cgid={CID2}", **NG}).text == CID2
    default.extensions["_test_ext"].client.close(0.1)

    hooked = app_with(consent=lambda request: request.headers.get("X-Banner") == "yes")
    with hooked.test_client(use_cookies=False) as tc:
        r = tc.get(f"/?cgid={CID}", headers={**DE, "X-Banner": "yes"})
        assert [c.split(";")[0] for c in r.headers.getlist("Set-Cookie")] == [f"_cg_cgid={CID}", "_cg_kept=s", "_cg_ok=1"]
        r = tc.get(f"/?cgid={CID}", headers=NG)
        assert r.text == CID
        assert r.headers.getlist("Set-Cookie") == []
        assert tc.get("/", headers={"Cookie": MARKED, **NG}).text == "None"
    hooked.extensions["_test_ext"].client.close(0.1)

    configured = app_with()
    configured.config["CLIKGATE_CONSENT"] = False
    with configured.test_client(use_cookies=False) as tc:
        assert tc.get("/", headers={"Cookie": f"_cg_cgid={CID2}", **NG}).text == "None"
        assert tc.get(f"/?cgid={CID}", headers=NG).headers.getlist("Set-Cookie") == []
    configured.extensions["_test_ext"].client.close(0.1)


def test_starlette_and_fastapi_consent() -> None:
    pytest.importorskip("starlette")
    fastapi = pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from clikgate.fastapi import ClikgateMiddleware, click_id, click_id_with

    def app_with(**options: Any) -> Any:
        app = fastapi.FastAPI()
        app.add_middleware(ClikgateMiddleware, **options)

        @app.get("/")
        async def home(cid: Optional[str] = fastapi.Depends(click_id)) -> Any:
            return {"cid": cid}

        return TestClient(app, base_url="https://testserver")

    tc = app_with()
    r = tc.get(f"/?cgid={CID}", headers=DE)
    assert r.json() == {"cid": CID}
    assert "set-cookie" not in r.headers
    tc.cookies.clear()
    assert tc.get("/", headers={"Cookie": f"_cg_cgid={CID2}", **DE}).json() == {"cid": None}
    assert tc.get("/", headers={"Cookie": MARKED, **DE}).json() == {"cid": CID2}
    r = tc.get(f"/?cgid={CID}", headers=NG)
    assert [c.split(";")[0] for c in r.headers.get_list("set-cookie")] == [f"_cg_cgid={CID}", "_cg_kept=s"]
    tc.cookies.clear()

    tc = app_with(consent=lambda request: request.headers.get("x-banner") == "yes")
    r = tc.get(f"/?cgid={CID}", headers={**DE, "X-Banner": "yes"})
    assert r.headers.get_list("set-cookie") == [
        f"_cg_cgid={CID}; Path=/; Max-Age=2592000; SameSite=Lax; Secure",
        "_cg_kept=s; Path=/; Max-Age=2592000; SameSite=Lax; Secure",
        "_cg_ok=1; Path=/; Max-Age=2592000; SameSite=Lax; Secure",
    ]
    tc.cookies.clear()
    r = tc.get(f"/?cgid={CID}", headers=NG)
    assert r.json() == {"cid": CID}
    assert "set-cookie" not in r.headers
    assert tc.get("/", headers={"Cookie": MARKED, **NG}).json() == {"cid": None}

    tc = app_with(consent=False)
    assert tc.get("/", headers={"Cookie": f"_cg_cgid={CID2}", **NG}).json() == {"cid": None}

    # the dependency without the middleware
    bare = fastapi.FastAPI()

    @bare.get("/edge")
    async def edge(cid: Optional[str] = fastapi.Depends(click_id)) -> Any:
        return {"cid": cid}

    @bare.get("/hooked")
    async def hooked(cid: Optional[str] = fastapi.Depends(click_id_with(lambda request: request.headers.get("x-banner") == "yes"))) -> Any:
        return {"cid": cid}

    bc = TestClient(bare)
    assert bc.get("/edge", headers={"Cookie": f"_cg_cgid={CID2}", **DE}).json() == {"cid": None}
    assert bc.get("/edge", headers={"Cookie": f"_cg_cgid={CID2}", **NG}).json() == {"cid": CID2}
    assert bc.get("/hooked", headers={"Cookie": f"_cg_cgid={CID2}", **DE, "X-Banner": "yes"}).json() == {"cid": CID2}
    assert bc.get("/hooked", headers={"Cookie": f"_cg_cgid={CID2}", **NG}).json() == {"cid": None}


def test_django_consent() -> None:
    pytest.importorskip("django")
    from django.conf import settings

    if not settings.configured:
        settings.configure(
            DEBUG=True,
            ALLOWED_HOSTS=["*"],
            ROOT_URLCONF=__name__,
            MIDDLEWARE=["clikgate.django.ClikgateMiddleware"],
            CLIKGATE={"api_key": "cg_test_django000", "shutdown_hooks": False, "private_mode": False},
        )
    import django

    django.setup()
    from django.http import HttpResponse
    from django.test import RequestFactory, override_settings

    from clikgate.django import ClikgateMiddleware, get_client

    def view(request: Any) -> HttpResponse:
        return HttpResponse(str(request.clikgate_click_id))

    rf = RequestFactory()
    base = {"api_key": "cg_test_django000", "shutdown_hooks": False, "private_mode": False}
    mw = ClikgateMiddleware(view)
    res = mw(rf.get("/", {"cgid": CID}, HTTP_CF_IPCOUNTRY="DE"))
    assert res.content.decode() == CID
    assert not res.cookies
    assert mw(rf.get("/", HTTP_COOKIE=f"_cg_cgid={CID2}", HTTP_CF_IPCOUNTRY="DE")).content.decode() == "None"
    assert mw(rf.get("/", HTTP_COOKIE=MARKED, HTTP_CF_IPCOUNTRY="DE")).content.decode() == CID2
    res = mw(rf.get("/", {"cgid": CID}, HTTP_CF_IPCOUNTRY="NG"))
    assert sorted(res.cookies) == ["_cg_cgid", "_cg_kept"]

    with override_settings(CLIKGATE={**base, "consent": lambda request: request.headers.get("X-Banner") == "yes"}):
        hooked = ClikgateMiddleware(view)
        res = hooked(rf.get("/", {"cgid": CID}, HTTP_CF_IPCOUNTRY="DE", HTTP_X_BANNER="yes"))
        assert sorted(res.cookies) == ["_cg_cgid", "_cg_kept", "_cg_ok"]
        assert res.cookies["_cg_ok"].value == "1"
        res = hooked(rf.get("/", {"cgid": CID}, HTTP_CF_IPCOUNTRY="NG"))
        assert res.content.decode() == CID
        assert not res.cookies
    with override_settings(CLIKGATE={**base, "consent": False}):
        assert ClikgateMiddleware(view)(rf.get("/", HTTP_COOKIE=MARKED, HTTP_CF_IPCOUNTRY="NG")).content.decode() == "None"
    get_client().close(0.1)
