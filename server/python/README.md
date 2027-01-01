# clikgate (Python)

The official Clikgate server SDK for Python. It:

- sends goals in three lines;
- keeps the click ID;
- verifies webhooks;
- has private mode built in.

It supports Python 3.9+, has one dependency (`httpx`), ships full type hints (`py.typed`, mypy strict), and offers a sync `Clikgate` and an async `AsyncClikgate`.

```bash
pip install clikgate
```

```python
from decimal import Decimal
from clikgate import Clikgate

clikgate = Clikgate()  # reads CLIKGATE_API_KEY (cg_live_… or cg_test_…)
clikgate.goal("account_opened", click_id=click_id, reference="APP-55231", value=Decimal("2000000"))
```

Create one client and reuse it. It is thread-safe.

- **`goal()`** is the one method for goals and payments. It never raises: it queues the event, and a daemon thread sends it in batches with safe retries.
- **`goals.send()`** waits for the API and returns the result: `status` is `GoalStatus.COUNTED`, `WAITING`, `RECEIVED` or `REFUSED` (with `reason`), plus `goal_kind`, `attributed_to`, … `received` means the name isn't ticked as a goal in the dashboard yet (or the goal is archived): it is stored, not counted, and shows in "Seen from your app and website". Every status is a result, never an error, and none is retried. Goals work on every plan, up to the plan's allowance.

```python
from clikgate import GoalKind, GoalStatus, Provider

event = clikgate.goals.send("order_paid", reference="T123456", value="7500", currency="NGN", provider=Provider.PAYSTACK, click_id=click_id)
if event["status"] == GoalStatus.COUNTED:  # members are str: == "counted" works too
    ...
elif event["goal_kind"] == GoalKind.PAYMENT and event["status"] == GoalStatus.WAITING:
    ...  # a Payment goal waiting for its confirmation
```

`GoalKind`, `GoalStatus` and `Provider` are `str` enums generated from the API. A value this release doesn't know (a newer status, or a gateway added later) stays a plain `str`, and `provider` also takes a provider-key string such as `"acme_pay"`.


### Match by hashed email or phone (ad networks)

When the business has turned on matching by hashed email or phone for an ad network destination, a goal can carry your own SHA-256 hashes: `hashed_email`, `hashed_phone_e164` and `hashed_phone_digits`. `hash_for_ads` makes them on your server (offline, no client needed) and returns only the fields for the values you give, ready to pass to `goal()` or `goals.send()`:

```python
from clikgate import hash_for_ads

clikgate.goal(
    "account_opened",
    reference="APP-55231",
    click_id=click_id,
    **hash_for_ads(email="ada.obi@example.com", phone="+234 803 123 4567"),
)
```

The email is trimmed and lowercased. The phone must include its country code (`+234…` or `00234…`); a national number such as `0803 123 4567` is an `InvalidRequestError` (`invalid_argument`), and the SDK never guesses the country. A hashed value that isn't 64 lowercase hex characters is refused before sending (`invalid_hashed_identifier`). `conversions.create` takes the same fields. Hashed values are never logged.

In private mode, hash on your own server: Clikgate never hashes for you there.

## End to end

A Django app that signs users in, counts goals and payments, runs a referral program and handles webhooks, with typed methods only:

```python
import os
from decimal import Decimal

from django.http import HttpResponse, JsonResponse
from clikgate import Clikgate, EventType, SignatureVerificationError, create_identity_token, webhooks

clikgate = Clikgate()  # CLIKGATE_API_KEY; CLIKGATE_IDENTITY_SECRET for identity tokens
PROGRAM_ID = "rpg_01J…"


def sign_in(request):
    user = authenticate_from_your_own_form(request)  # your own sign-in check
    # Path A: an identity token in the response; the app passes it to the mobile SDK.
    token = create_identity_token(str(user.id), customer_since=user.date_joined)
    # Path B: the app's Clikgate-Installation header, with the customer ID from your own session.
    clikgate.identify_user(installation=request.headers.get("Clikgate-Installation"), customer_id=str(user.id))
    # The customer's referral code and link (created the first time).
    referrer = clikgate.referrals.get_or_create_referrer(PROGRAM_ID, customer_id=str(user.id), display_name=user.first_name)
    return JsonResponse({"clikgate_identity_token": token, "referral_code": referrer["code"], "referral_url": referrer["url"]})


def application_approved(application):
    clikgate.goal("account_opened", click_id=application.click_id, reference=application.ref, value=Decimal("2000000"))


def order_paid(order, verify_response):
    # After your own GET /transaction/verify/{reference} with Paystack.
    clikgate.payments.from_paystack(verify_response, goal="order_paid", click_id=order.click_id)
    # Or any gateway: clikgate.payments.confirm(provider="paystack", reference=order.ref, status="success", amount=order.total, currency="NGN")


def clikgate_webhook(request):
    try:
        event = webhooks.verify(request.body, request.headers.get("Clikgate-Signature"), os.environ["CLIKGATE_WEBHOOK_SECRET"])
    except SignatureVerificationError as err:
        return HttpResponse(err.code, status=400)
    referral = event.as_referral()  # None for any other event type
    if referral is not None and event.type == EventType.REFERRAL_QUALIFIED:
        reward = (referral.get("reward_snapshot") or {}).get("referrer") or {}
        credit_wallet(referral["referrer"]["customer_id"], reward.get("amount"), reward.get("currency"))  # "500.00", "NGN"
    goal = event.as_goal_event()
    if goal is not None and event.type == EventType.GOAL_COMPLETED:
        record_sale(goal["goal"], goal["value"])  # dedupe on event.id: delivery is at-least-once
    return HttpResponse(status=200)
```

## Identify your users

Two ways to tell Clikgate which of your users is using the app. Full guide: https://clikgate.com/docs/identify-users. The customer ID is your own user ID from your database, never an email, phone number or ID number. Anonymous users don't need either path.

**Path A (default): identity token.** Create the identity secret in Developers › SDKs › your app › Set up identity › Identity secret and store it as `CLIKGATE_IDENTITY_SECRET` on your server only. `create_identity_token(customer_id, app_id=None)` (also `clikgate.create_identity_token()`, with the `identity_secret` / `identity_secrets` options) signs a token with no network call; return it in the responses the app already calls, and the app passes it to the mobile SDK's `identifyUser()`. Tokens last 30 days by default and are never force-refreshed. Throws `ClikgateServerOnlyError` in browser or mobile Python builds (Pyodide, WASI, iOS, Android).

```python
from clikgate import create_identity_token

# sign-in and "current user" responses: one extra field
return {"user": user, "clikgate_identity_token": create_identity_token(str(user.id))}  # reads CLIKGATE_IDENTITY_SECRET
create_identity_token(str(user.id), app_id="app_…")  # several apps: CLIKGATE_IDENTITY_SECRETS
```

**Path B: the installation header, no secret or token.** The mobile SDK gives your app a `Clikgate-Installation` header (`<app_id>:<installation_id>`, not a secret), which the app sends to your server with its sign-in request and signed-in requests. After your own sign-in check succeeds, and at every signed-in app open, pass it to `identify_user` as `installation` with your signed-in user's ID. Your server never needs to know which Clikgate app ID belongs to which platform. Clikgate accepts installations active in the last 7 days.

- **The customer ID always comes from your own authenticated user.** The header only names the app installation. Call `identify_user` only after your sign-in check succeeds, and never read the customer ID from the request.
- **A missing or invalid header is ignored** (`None`, never an error or a log line): skip the call. Parsing is strict: `app_…`, one colon, a lowercase UUID, at most 128 characters, trimmed.
- **`app_id` is optional.** With only an installation ID, Clikgate finds the app. If the same installation ID is active in several of your apps (iOS apps sharing a Keychain access group can share one), the API answers `409 installation_in_several_apps`, a `ConflictError` with param `app_id`: send `app_id` too.

```python
# Django (the middleware sets request.clikgate_installation: an Installation or None)
user = authenticate(request, username=form["email"], password=form["password"])  # your own sign-in check first
if user is not None and request.clikgate_installation:
    clikgate.identify_user(installation=request.clikgate_installation, customer_id=str(user.id))  # the parsed installation

# Any framework: pass the raw header value (ignored when missing or invalid)
clikgate.identify_user(installation=request.headers.get("Clikgate-Installation"), customer_id=str(user.id))
# Or parse it yourself: Installation(app_id, installation_id) or None
inst = parse_installation_header(request.headers.get("Clikgate-Installation"))
```
## Customers from before Clikgate

Tell Clikgate who was already your customer before you added it, so they are never counted as a referral or a new customer. Send the account's creation date with the identity token (version 2) or from your server, and import the rest of your existing customers once. Use your own customer IDs, never emails or phone numbers: Clikgate stores a keyed fingerprint of each imported ID, not the ID itself. Not available in private mode. Guide: https://clikgate.com/docs/identify-users.

```python
token = create_identity_token(str(user.id), customer_since=user.created_at)  # version 2
clikgate.identify_user(installation=request.headers.get("Clikgate-Installation"), customer_id=str(user.id), customer_since=user.created_at)
result = clikgate.known_customers.import_customers([{"customer_id": "u_10482", "customer_since": "2024-03-02"}])  # batches of 10,000
print(result["accepted"], result["refused_by_reason"])  # refused rows are counted by reason, never returned
```

## People: identify a user and label them

Link a click, an app installation or your customer ID to a person, and give them a label your team sees instead of the click ID (1-80 characters; Growth and up). From your server this is always verified. Goals take the same `label`, and `is_first` from your server is what counts a new customer. Don't put information in labels that your customers wouldn't expect you to keep.

```python
clikgate.identify_user(click_id=order.click_id, customer_id="user_42", label="Ada (VIP)")
clikgate.goal("account_opened", click_id=click_id, reference="APP-55231", is_first=True, label="Ada (VIP)")
```

## Keep the click ID

The pattern is: capture it on landing, save it with your own record, then send the goal later from any job.

| Framework | Install | Usage | Read it |
|---|---|---|---|
| Django | `pip install "clikgate[django]"` | add `"clikgate.django.ClikgateMiddleware"` to `MIDDLEWARE` | `request.clikgate_click_id` |
| Flask | `pip install "clikgate[flask]"` | `from clikgate.flask import Clikgate; Clikgate(app)` | `g.clikgate_click_id` |
| FastAPI / Starlette | `pip install "clikgate[fastapi]"` | `app.add_middleware(ClikgateMiddleware, client=clikgate)` from `clikgate.fastapi` | `Depends(click_id)` |

Each add-on keeps a click ID that arrives as `?cgid=…` in the first-party `_cg_cgid` cookie, which the web script also reads. The extras add no dependencies to the core package.

```python
# Django: save it with your record…
Application.objects.create(reference="APP-55231", click_id=request.clikgate_click_id)

# …and days later, when the account is approved, from any job:
from clikgate.django import get_client

get_client().goal("account_opened", click_id=app.click_id, reference=app.reference, value=Decimal("2000000"), currency="NGN")
```

- **Without a framework:** `clikgate.click_ids.from_request(request)` and `clikgate.click_ids.persist(response, click_id, request=request)`.
- **The app's installation** (`Clikgate-Installation` header, for `identify_user`): Django `request.clikgate_installation`, Flask `g.clikgate_installation`, FastAPI / Starlette `Depends(installation)` from `clikgate.fastapi`, and without a framework `installation_from_request(request)` or `parse_installation_header(value)`. Each is an `Installation(app_id, installation_id)` or `None`, and can be passed to `identify_user` as `installation`, like the raw header.
- **From payment payloads** (Paystack, Flutterwave, Shopify, WooCommerce): `clikgate.click_ids.from_payment_metadata(payload)`.

### Consent before the click-ID cookie

A website visit without consent never gets credit for a sale. A click ID kept in a cookie follows a visitor across visits, so the SDK reads and writes the `_cg_<param>` cookie only when the visitor allowed attribution or doesn't need to:

- **By default (the edge rule):** the cookie is used when the web script marked it with `_cg_ok=1` (it does that when it keeps a click ID with attribution allowed), or when the visitor's country is unknown or outside the EEA, the UK and Switzerland. The country comes from your CDN's header: `CF-IPCountry`, `CloudFront-Viewer-Country` or `X-Vercel-IP-Country`. Visitors elsewhere, and requests without a country header, are handled as before.
- **Your own consent banner, or consent required everywhere:** pass `consent`, a boolean or a function of the request.
- **Not affected:** a click ID in the query string (this request only, nothing stored) or in the `Clikgate-Click-Id` header (the web script already applied consent in the page).

```python
def allows(request) -> bool:
    return request.COOKIES.get("cookie_consent") == "all"  # however your banner stores it


CLIKGATE = {"api_key": env("CLIKGATE_API_KEY"), "consent": allows}  # Django
Clikgate(app, consent=lambda request: request.cookies.get("cookie_consent") == "all")  # Flask
app.add_middleware(ClikgateMiddleware, client=clikgate, consent=lambda r: r.cookies.get("cookie_consent") == "all")  # FastAPI

clikgate.click_ids.from_request(request, consent=allows(request))  # without a framework
clikgate.click_ids.persist(response, click_id, request=request, consent=True)  # also writes _cg_ok=1
```

With `consent=False` the cookie is never read, and `persist` writes nothing and returns `False`. Clikgate checks consent on its side too: a goal whose `consent` doesn't allow `attribution` is never credited to its click.

## Keep the click ID longer (Safari)

Safari, and every browser on iPhone, keeps a click ID saved by a script for up to 7 days (sometimes less). When your server saves it, it lasts as long as you choose, up to the browser's limit.

Add a `/cg/keep` route to your server and tell the web script about it with `data-server-endpoint="/cg/keep"`. When a click ID arrives in the page URL, the script makes one `POST` to that route, and your server sets the `_cg_<param>` cookie (30 days by default, `days` up to 400) plus a small `_cg_kept=s` marker, so goals report `kept_by="server_cookie"`.

- **Same server:** the route must be served by the same host as the website (the page's own origin, e.g. `https://shop.example.com/cg/keep`), not by another domain or subdomain. A cookie set by another host doesn't get the longer lifetime.
- **Readable by the page on purpose:** the cookies are not `HttpOnly`, because the web script reads them. They are `SameSite=Lax` and `Secure` (default `True` here; pass `secure=False` only for local `http://` development).
- **Locked down:** only a same-origin `POST` (`Sec-Fetch-Site: same-origin`, or an `Origin` equal to the request's host) with a valid click ID that matches the page URL's, is accepted. With the web script's statement that the visitor allowed attribution (`"attribution": "allowed"`) the route also sets the `_cg_ok=1` consent marker; without it (an older script) the visitor's country decides, as for the cookie; any other value is refused. Every answer is `Cache-Control: no-store, private` with an empty body; it never redirects, and the input is never echoed or logged. The cookie name comes from your configuration (`click_id_param`, else `cgid`), never from the request.

```html
<script src="https://sdk.clikgate.com/v1/static/clikgate.js" data-web-key="cgw_live_…" data-server-endpoint="/cg/keep" async></script>
```

**Django** (the view is CSRF-exempt on purpose: it checks the origin itself and only sets the cookie):

```python
# urls.py
from clikgate.django import keep_view

urlpatterns = [
    path("cg/keep", keep_view()),  # or keep_view(days=90)
    # …
]

# settings.py: the middleware also keeps ?cgid=… from the query on any page (and writes the marker)
MIDDLEWARE = [..., "clikgate.django.ClikgateMiddleware"]
```

**Flask:** `app.add_url_rule("/cg/keep", "clikgate_keep", keep_view(), methods=["POST"])` with `from clikgate.flask import keep_view`.

**FastAPI / Starlette:** `app.add_api_route("/cg/keep", keep_endpoint(client=clikgate), methods=["POST"])` with `from clikgate.fastapi import keep_endpoint` (Starlette: `Route("/cg/keep", keep_endpoint(client=clikgate), methods=["POST"])`).

**Anything else:** `route = clikgate.click_ids.keep_route()`, then `route.handle_keep(method, headers, body)` returns a `KeepResponse(status, headers, body)` to send as is (read at most 1025 bytes of the body; the body it returns is always empty).

Then send what you know about how it was kept with the goal. `click_ids.context(request)` returns `{"click_id", "kept_by", "browser_engine", "platform"}`; the engine and platform are worked out from the `User-Agent` in the SDK (the User-Agent itself is never sent), and all three are allowed in private mode:

```python
clikgate.goal("account_opened", reference=application.reference, **clikgate.click_ids.context(request))
```

`kept_by` is `server_cookie` (your server set the cookie), `script_cookie` (the web script did), `form` (the `Clikgate-Click-Id` header) or `None`; you can also pass `"payment_metadata"` or `"unknown"` yourself. `persist()` and the framework add-ons also write the `_cg_kept=s` marker.

## Money

- `value` is in **normal units** (₦2,000,000 is `2000000`, never kobo) and is always sent as a decimal string.
- It accepts `Decimal`, `int` or `str`. A `float` raises `TypeError`, because floats can't hold exact amounts.

## Payment goals

A goal is **Standard** or **Payment** (`GoalKind`), set in the goal's settings, never in the call. A Payment goal counts only when a trusted source confirms it:

- Your website or app **reports** the payment with `goal()` on the Payment goal, with `provider` and `reference` (never an amount). It waits for the confirmation (`status: waiting`).
- Your server **confirms** it, either with the payments helpers below, or by sending the same Payment goal with the confirmed value: `clikgate.goals.send("order_paid", reference="T123456", value="7500", currency="NGN", provider=Provider.PAYSTACK)`. It is counted at once with a `click_id`, and otherwise waits for the report.

Call the helper **right after your own server has verified the payment with
the gateway**, with the gateway's verified response. Never pass data from the browser or the app. The helper sends
only the reference, status, amount, currency, time and `cg_click_id`. It never sends customer details, and it
never needs your gateway key.

```python
# Paystack: after your own GET /transaction/verify/{reference}
clikgate.payments.from_paystack(verify_response, goal="order_paid")
# Flutterwave: after your own GET /v3/transactions/{id}/verify
clikgate.payments.from_flutterwave(verify_response)
# Monnify: after your own GET /api/v2/transactions/{transactionReference}
clikgate.payments.from_monnify(status_response)
# Stripe: a PaymentIntent you retrieved, or the Checkout Session from a webhook you verified
clikgate.payments.from_stripe(payment_intent)

# Any other gateway, or a refund:
clikgate.payments.confirm(provider=Provider.PAYSTACK, reference="T_ref_001", status="refunded", amount="2500.00", currency="NGN")
```

- Amounts are exact decimals, never floats: Paystack's `750000` kobo becomes `"7500"`.
- Raw JSON text is parsed with `Decimal`.
- The helpers return `None` (and send nothing) when the response has no reference or no known status.
  `build_from_paystack(...)` and the other builders return the body without sending it.
- **Always send the click ID:** put `cg_click_id` in the gateway's metadata when you start each payment, so the gateway's own confirmation names the click. A report from a website or an app then can't claim someone else's payment. The helpers read it for you; `click_id=` (on `confirm` and the `from_*` helpers) passes one your server stored, and wins.
- `customer_id=` (on `confirm` and the `from_*` helpers): your customer ID for the customer who paid, the same ID you send to `identify_user`, so repeat payments from the same customer are recognised and their first payment is counted once. 1-128 characters; refused in private mode (`PrivateModeFieldRejectedError` before sending, `422` from the API).
- `AsyncClikgate` has the same methods (`await`).
- Private mode allows every field these send.
- Payments need the Starter plan or above: on Free the API answers `403 plan_feature_unavailable` (`PermissionError`, `required_plan == "starter"`).
- `provider` and `reference` are required on a Payment goal (`422 payment_goal_needs_confirmation`, with `missing`); the SDK can't check it, because the kind lives only in the goal's settings. `conversions.create(goal=...)` on a Payment goal is the same confirmation and returns the goal event (`result["object"] == "goal_event"`).

## Webhooks

```python
from clikgate import EventType, webhooks, SignatureVerificationError

event = webhooks.verify(request.body, request.headers.get("Clikgate-Signature"), os.environ["CLIKGATE_WEBHOOK_SECRET"])
referral = event.as_referral()  # a typed Referral, or None for other event types
if referral is not None and event.type == EventType.REFERRAL_QUALIFIED:
    ...
```

- Pass the **raw** body (`request.body` in Django, `request.get_data()` in Flask, `await request.body()` in Starlette).
- Deliveries are at-least-once: dedupe on `event.id`.
- `event` is a `WebhookEvent`: a `dict` (`event["data"]["object"]` keeps working) with the attributes `id`, `type`, `api_version`, `created_at`, `organization_id`, `livemode` and `data`.
- Typed accessors give `data.object` for their family of events, or `None` for any other: `as_referral()` (`referral.*`, with reward `amount`s), `as_referrer()` (`referrer.*`), `as_goal_event()` (`goal.completed`, `goal.reversed`), `as_install()` (`install.*`), `as_payment()` (`payment.*`), `as_conversion()` (`conversion.*`), `as_device_change()` (`person.device_changed`), `as_already_referred()` (`referral.already_referred`: the attempt's IDs and the `winning_referral_id` and `winning_program_id` that got the credit), `as_customer_status_change()` (`customer.status_changed`), `as_segment_membership()` (`segment.entered`, `segment.left`), `as_flow_entry()` (`flow.entered`, `flow.exited`), `as_flow_conversion()` (`flow.converted`), `as_flow_step_failure()` (`flow.step_failed`), `as_flow_action()` (`flow.action`), `as_uninstall_check_request()` (`installation.uninstall_check_requested`, see [Uninstalls reported by your server](#uninstalls-reported-by-your-server)), `as_push_credential()` (`app.push_credentials_invalid`, see [Push sent by Clikgate](#push-sent-by-clikgate)) and `as_send_request_failure()` (`send_request.failed`: a message for your own server that wasn't sent, and why).
- `EventType` lists every event type (`EventType.REFERRAL_QUALIFIED == "referral.qualified"`). `event.typed()` returns the event typed as the `TypedWebhookEvent` union, which mypy narrows on `e["type"] == "referral.qualified"`.
- Use `webhooks.verify_any(body, header, [new_secret, old_secret])` while you rotate your own secrets.

## Async

```python
from clikgate import AsyncClikgate

clikgate = AsyncClikgate()
event = await clikgate.goals.send("account_opened", click_id=click_id, reference="APP-55231", value="2000000")
clikgate.goal("signup", reference=user.id)  # non-blocking; needs a running event loop
await clikgate.close()  # in your lifespan shutdown
```

## Short-lived processes

In a serverless function, a Celery task or a management command, call `clikgate.flush()` before returning (`atexit` also flushes at a normal exit). Alternatively use `Clikgate(send_mode="sync")` with `clikgate.goals.send(…)`.

## Private mode

- With `private_mode="auto"` (the default), the SDK reads your organisation's setting from `GET /v1/server-sdk/config` and caches it for 10 minutes.
- When private mode is on, a goal sends only `goal`, `click_id`, `code`, `reference`, `value`, `currency`, `is_first`, `occurred_at`, `consent`, `provider`, `kept_by`, `browser_engine` and `platform`, plus `label` and the hashed email and phone fields when your organisation allows them in private mode. Anything else (`metadata`, emails, customer IDs, …) is refused **before sending** with `PrivateModeFieldRejectedError`, which names the field, never its value.
- References are redacted in logs.
- If the setting can't be loaded, the SDK assumes private mode is on.

## Links

```python
link = clikgate.links.create(
    destination_url="https://example.com/spring", og_title="Spring sale", og_image_url="https://example.com/og.png"
)
result = clikgate.links.update(link["id"], destination_url="https://example.com/summer")
if not result["applied"]:
    print("waiting for a second person:", result["change_request"]["id"])
for link in clikgate.links.list(limit=100):
    print(link["short_url"])

# Filter by your own link metadata (sent as metadata[seller_id]=sel_ada); analytics take it too.
for link in clikgate.links.list(metadata={"seller_id": "sel_ada"}):
    print(link["metadata"]["seller_id"])
ada = clikgate.api.analytics.analytics_summary(
    var_from="2026-10-01T00:00:00Z", to="2026-11-01T00:00:00Z", metadata={"seller_id": "sel_ada"}
)
```

`links.create` and `links.update` also take a typed `LinkCreateParams` / `LinkUpdateParams` dict as the first argument (`clikgate.links.create({"destination_url": …})`). `links.archive(id)`, `links.pause(id)`, `links.resume(id)` and `links.get_by_reference("order-1001")` return the link.

`clikgate.clicks.get(click_id)` returns one click: the click's time, link, campaign, country and device type, and whether it looks like a bot.

A locked link raises `LinkLockedError`. `clikgate.api.<resource>.<operation>()` exposes every other API-key operation ("advanced"), generated from the OpenAPI document and sent through the same pipeline.

## Referrals

```python
referrer = clikgate.referrals.get_or_create_referrer(PROGRAM_ID, customer_id=str(user.id), display_name="Ada")
referrer["code"], referrer["url"], referrer["created"]  # created: True the first time
clikgate.referrals.find_referrer(PROGRAM_ID, code="ADA42")  # a Referrer, or None when there is none
for referral in clikgate.referrals.list(program_id=PROGRAM_ID, status="qualified"):
    print(referral["referee"]["customer_id"], referral.get("reward_snapshot"))
clikgate.referrals.complete_step(referral_id, goal="first_order", occurred_at=order.paid_at, value=Decimal("1500.50"), currency="NGN")
clikgate.referrals.qualify(referral_id, reason="Checked by support")  # or disqualify(...)
jobs = clikgate.referrals.import_referrers(PROGRAM_ID, [{"customer_id": "user-42", "external_code": "ADA-OLD"}])  # batches of 1000
clikgate.referrals.block_referrer(
    referrer["id"], reason="Fake installs"
)  # unblock_referrer, update_referrer(display_name=, external_code=, attributes=)

# Your organisation's default programme, without its ID (it covers your website and every app)
mine = clikgate.referrals.get_or_create_default_referrer(customer_id=str(user.id), app_id="app_01J…")

# Programmes: archive (never deleted), restore (comes back paused), pause, resume, make the default
program = clikgate.referrals.archive_program(PROGRAM_ID)
clikgate.referrals.restore_program(PROGRAM_ID)
clikgate.referrals.resume_program(PROGRAM_ID)  # or pause_program
clikgate.referrals.make_default_program(PROGRAM_ID)  # app_id= for one app's default
```

- **The default programme.** Every organisation has a default referral programme in Live and one in Test (`is_default`), covering your website and every app. `get_or_create_default_referrer` puts the referrer in it; with `app_id=`, that app's own default programme is used when it has one, and the referrer's link opens that app (`get_or_create_referrer` takes `app_id=` too). A new referrer in a paused or archived programme is a `ConflictError` (`program_paused`, `program_archived`), and so is `no_destination` while your organisation has neither a website nor an app; an app outside the programme is an `InvalidRequestError` (`unknown_app`).
- **Programmes.** `archive_program` keeps the programme's links and codes working, takes no new referrers or referrals and lets in-flight referrals finish. The default (your organisation's or an app's) can't be archived (`ConflictError`, `default_program`): make another programme the default first. `restore_program` brings it back paused. Each returns a `ReferralProgram` with `is_default`, `default_for_app_id`, `locked` (the plan doesn't include referrals), `archived_at` and `qualification` (`None` while no rule is set: referrals are recorded but never qualify, and `qualify` is a `ConflictError`, `qualification_not_set`). All of them are on `AsyncClikgate` too.
- **One new user, one programme.** A new user is credited in the first programme whose link or code they used. A later attempt in another programme is a referral with status `already_referred`, plus `winning_referral_id` and `winning_program_id`; it earns nothing. An existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically.

- `get_or_create_referrer` keywords: `code=` is your own Clikgate code for a new referrer instead of a generated one. It is 3-32 letters, digits, `-` or `_`, and stored exactly as you send it. It must be unique in your organisation, ignoring case: else `ConflictError` with code `code_taken` (409). A code in another format is an `InvalidRequestError` with code `invalid_code` (422), and one that ends like a share link ending is `reserved_link_ending` (422). `external_code=` (2-64 letters, digits, `-` or `_`) is an extra code from an older referral system that keeps working alongside the Clikgate code. Both apply only when the referrer is created: an existing referrer is returned unchanged. `update_referrer(referrer_id, external_code=...)` replaces the extra code later; the Clikgate `code` can't be changed.
- Results are typed dicts with the API's keys; your customer ID is `customer_user_id`, and the SDK adds the same value as `customer_id` on referrers and on a referral's `referrer` and `referee`. `list_page(...)` returns one page; `list(...)` iterates lazily (filters `program_id`, `referrer_id`, `referee_customer_id`, `status`, `from_`, `to`, `limit`).
- A reward side's `amount_minor` (minor units, as the API sends it) comes with `amount`, the same amount in normal units as a decimal string with the currency's decimals (`50000` NGN is `"500.00"`, `1500` JPY is `"1500"`). Clikgate never pays rewards.

## Custom referral codes

Codes you make by hand in a referral programme: for one of your customers, a partner (a creator or agent) or a
campaign with no person (radio, events, posters). Each has its own short link and QR code, optional dates, a use
limit, platforms and countries. Custom referral codes are turned on per organisation (else `PermissionError`,
`custom_referral_codes_unavailable`); API keys need `links:read` to read and `links:write` to write.

```python
from datetime import datetime, timezone

answer = clikgate.referral_codes.check("LAGOSFAIR")  # available, reason, message, suggestions
code = clikgate.referral_codes.create(
    program_id=PROGRAM_ID,
    owner={"type": "person", "customer_id": str(user.id), "display_name": "Ada"},
    code="LAGOSFAIR",  # or generate=True for an 8-character one
    valid_until=datetime(2027, 2, 1, tzinfo=timezone.utc),
    max_uses=500,
    platforms=["ios", "android"],
    countries=["NG"],
    label="Lagos trade fair",
)
print(code["code"], code["url"], code["qr_path"])

clikgate.referral_codes.create(program_id=PROGRAM_ID, owner={"type": "campaign", "name": "Radio Lagos"}, generate=True)
clikgate.referral_codes.create(program_id=PROGRAM_ID, owner={"type": "partner", "partner_id": "prt_01J…"}, code="KEMI")

for c in clikgate.referral_codes.list(program_id=PROGRAM_ID, origin="custom", status="active"):  # every page, lazily
    print(c["code"], c["uses"], (c.get("stats") or {}).get("confirmed_revenue"))
clikgate.referral_codes.update(code["id"], max_uses=1000, valid_until=None)  # None clears it
clikgate.referral_codes.disable(code["id"])  # or enable; never deleted
fresh = clikgate.referral_codes.suggest()["code"]
```

- **Owners:** `{"type": "person", "customer_id", "display_name"?}` (your customer ID, sent as `customer_user_id`:
  found or made as a referrer of the programme), `{"type": "person", "referrer_id"}`, `{"type": "partner",
  "partner_id"}`, `{"type": "campaign", "name"}` or `{"type": "campaign", "referrer_id"}`. An owner is never found by
  email or phone.
- **Codes:** a typed `code` (4-20 letters and digits; the API keeps it in upper case) or `generate=True`. A code in
  use is a `ConflictError` (`code_taken`, with three free codes in `err.raw["suggestions"]`); one the API can't take
  is an `InvalidRequestError` (`invalid_code`).
- **Limits:** `valid_from` / `valid_until` take a timezone-aware `datetime` or an RFC 3339 string; `max_uses` is 1 to
  10,000,000; `platforms` are `ios`, `android`, `web` and `countries` ISO 3166-1 alpha-2 codes (empty: all); `label`
  is up to 80 characters.
- **`update`** sends only the arguments given; `None` for `valid_from`, `valid_until`, `max_uses` or `label` clears
  it. `code` and `program_id` change only before the first use (`ConflictError`, `code_locked`).
- **Programme codes** (the ones a programme makes for its referrers) are listed with `origin="program"` but are
  read-only here (`program_code_read_only`): change them through the referrer.
- Results are typed dicts: `ReferralCode` (with `owner`, `created_by` and `stats`, revenue in minor units),
  `ReferralCodePage`, `ReferralCodeCheck` and `ReferralCodeSuggestion`. Other refusals: `ConflictError` with
  `owner_code_limit`, `partner_in_other_program`, `program_paused` or `program_archived`; `RateLimitError` with
  `daily_code_limit`; `InvalidRequestError` with `code_or_generate`, `invalid_owner`, `invalid_validity`,
  `invalid_platforms`, `invalid_countries` or `invalid_update`.
- Empty IDs, a missing owner, an empty customer ID and an empty code for `check` are refused before anything is sent
  (`InvalidRequestError`, `invalid_argument`). The SDK never logs customer IDs or owner display names. All of it is on
  `AsyncClikgate` too (`await`, `async for`).

## Creator programme: decisions and rewards

```python
from clikgate import DeliveryFailReason, EventType, RejectReason, webhooks

event = webhooks.verify(request.body, request.headers.get("Clikgate-Signature"), WEBHOOK_SECRET)

earning = event.as_creator_commission()  # partner_earning.* (None for other events)
if earning is not None and event.type == EventType.PARTNER_EARNING_DECISION_NEEDED:
    if kyc_passed(earning.get("customer_id")):
        clikgate.creator_programme.approve(earning["program_id"], earning["id"])
    else:
        clikgate.creator_programme.hold(
            earning["program_id"], earning["id"], days=30, reason_code=RejectReason.OTHER, note="Waiting for KYC"
        )

reward = event.as_creator_reward()  # partner_reward.*
if reward is not None and event.type == EventType.PARTNER_REWARD_DELIVERY_REQUESTED:
    user = reward.get("external_user_id") or find_user_by_creator_email((reward.get("partner") or {}).get("email"))
    if user is None:
        clikgate.creator_programme.mark_delivery_failed(
            reward["program_id"], reward["earning_id"], reason=DeliveryFailReason.USER_NOT_FOUND
        )
    else:
        grant = grant_once(reward["idempotency_key"], user, reward["reward_key"], reward.get("quantity") or 1)  # once per key
        clikgate.creator_programme.mark_delivered(reward["program_id"], reward["earning_id"], reference=grant.id)

clikgate.creator_programme.link_user(program_id, partner_id, external_user_id=user.id)  # or unlink_user
for e in clikgate.creator_programme.list_earnings(program_id, status="awaiting_decision"):
    print(e["id"], e.get("decision_due_at"))
```

- **Decisions:** `approve`, `reject` and `reverse` (a `reason_code` from `RejectReason` and an optional `note`, up to
  300 characters, that creators never see), `hold` (1 to 90 more days, at most 90 extra in all, else `InvalidRequestError`,
  `hold_extension_limit`). Clikgate's own checks come first (`ConflictError`, `clikgate_checks_flagged`); an approved
  earning is reversed, not rejected (`earning_approved_use_reverse`); after an earning is paid or its reward given, `reverse` raises
  `settled_use_adjustment`: use `add_statement_adjustment(program_id, partner_id, month="2026-12", text=...)`.
- **Delivery:** `mark_delivered` (idempotent), `mark_delivery_failed` (`DeliveryFailReason`), `retry_delivery` (the
  same `idempotency_key` again) and `mark_given` for a reward given by hand. Without a linked user the reward event
  carries the creator's `partner` (`id`, `code`, `display_name`, `email`) for your server to match.
- **Settings:** `get_decision_settings` / `update_decision_settings` (`decision_mode` `manual`, `automatic` or
  `business`, `decision_timeout_days`, `decision_timeout_action`, `delivery_overdue_hours`), `get_milestones` /
  `update_milestones` (replaces the list; `[]` removes them all). Also `get_linked_user` and
  `list_statement_adjustments(program_id, partner_id, "2026-12")`.
- **Events:** `as_creator_reward()` (`partner_reward.*`), `as_creator_commission()` (`partner_earning.*`),
  `as_creator_user_link()` (`partner.user_linked` / `partner.user_unlinked`), `as_creator()` (other `partner.*`)
  and `as_creator_milestone()` (`partner_milestone.reached`).
- **Reads:** `list_earnings` / `list_earnings_page`, `list_creators` / `list_creators_page`, `get_creator`, and
  `add_creator` with an optional `external_user_id`. `create_test_reward(program_id)` (test key) makes a test in-app
  reward. Every method is on `AsyncClikgate` too.
- API keys need the `partners` scope, plus `partners:decide` for decisions, delivery, links and adjustments; creator
  rewards automation must be turned on for your organisation (else `creator_rewards_automation_unavailable`). External
  user IDs, emails and notes are never logged. Clikgate records; you give: nothing here moves money.

## Privacy, people, installs and codes

```python
clikgate.privacy.create_request(type="erasure", subject_type="customer_user", subject_id=str(user.id))
clikgate.privacy.get_request("prq_01J…")  # an export's result has its download link
clikgate.people.get("per_01J…")
clikgate.people.set_label("per_01J…", "Ada (VIP)")
for person in clikgate.people.search("Ada"):  # the text goes in the body, never the URL
    print(person["id"], person.get("label"))
clikgate.installs.get_by_customer(str(user.id), app_id="app_01J…")  # or get_by_installation(installation_id, app_id=…)
redemption = clikgate.codes.redeem(external_id="POS-991", code="ADA42", channel="pos")
```

All of it is on `AsyncClikgate` too (`await`, `async for`).

## Uninstalls reported by your server

Your server already sends pushes with its own Apple push key and Firebase service account. When Apple or Firebase
answers that a device is gone, the app was uninstalled: tell Clikgate. No push key or device token goes to Clikgate,
and no method takes one. Store the installation ID next to each device token: read the `Clikgate-Installation` header
(`installation_from_request(request)`) on the call where your app registers its push token.

```python
from clikgate import installations

# After each push your server sends
if installations.push_result_from_apns(res.status_code, res.content) == "unregistered":
    clikgate.installations.report_uninstalled(installation_id, app_id=app_id, provider="apns")
result = installations.push_result_from_fcm(err.code if err else None)  # None or "" is delivered
if result == "unregistered":
    clikgate.installations.report_uninstalled(installation_id, app_id=app_id, provider="fcm")

# Clikgate asks about installations your pushes don't reach (answer before respond_by)
request = event.as_uninstall_check_request()  # installation.uninstall_check_requested
if request is not None:
    results = clikgate.installations.report_push_results(
        [
            {
                "app_id": request["app_id"],
                "installation_id": i["installation_id"],
                "result": "still_installed",
                "provider": "fcm",
                "check_request_id": request["id"],
            }
            for i in request["installations"]
        ]
    )["results"]
    print([r["outcome"] for r in results])  # applied, duplicate, stale, unknown_installation, route_off
checked = clikgate.installations.get_check_request("ucr_01J…")  # status, answered_count, installations

# Turn the routes on or off for one app (only what you give changes), and see what arrived
clikgate.installations.update_uninstall_tracking(app_id, enabled=True, server_reports=True, server_check_requests=True, clikgate_push="off")
tracking = clikgate.installations.get_uninstall_tracking(app_id)  # routes, last_report_at, answer_rate_7d
```

- `report_uninstalled`, `report_still_installed` and `report_no_push_token(installation_id, app_id=…,
  check_request_id=…)` send one result and return its outcome (`PushResultOutcome`); `report_push_results(items)`
  sends up to 500 (`PUSH_RESULTS_MAX_ITEMS`; the SDK never splits a batch) and returns `PushResults`. An item is a dict
  `{app_id, installation_id, result, observed_at?, provider?, check_request_id?}`. `observed_at` (when the provider
  answered) is a timezone-aware `datetime` (sent in UTC) or an RFC 3339 string (sent as given); unset, it is now.
- `installations.push_result_from_apns(status, body=None)` (`body` as text, bytes or a dict): `200` is `delivered`,
  `410` with reason `Unregistered` is `unregistered`. `installations.push_result_from_fcm(error=None)` takes the error
  code (`UNREGISTERED`, `NOT_FOUND`, `messaging/registration-token-not-registered`) or the FCM HTTP v1 error body as a
  dict. Anything else is `other` (`PushResult.OTHER`): never report it. Both are also on `clikgate.installations`.
- The same uninstall reported again is `duplicate`, never a second uninstall; an install's `uninstall_source` says
  which route saw it (`clikgate_push` or `server_report`). The API key needs the `installs:write` scope.
- No items, an empty `installation_id` or `app_id` (`invalid_argument`, with `index` for items) and more than 500 items
  (`too_many_items`) raise `InvalidRequestError` before anything is sent. The SDK never logs installation IDs or puts
  them in its errors.

## Push sent by Clikgate

This is one of two ways to send push. When you don't want Clikgate to hold your push keys, your own server sends it: see [Messages your server sends](#messages-your-server-sends).

Clikgate can send your app's flow push messages. Upload the app's Apple push key (APNs `.p8`) or Firebase service
account once; the same upload serves Clikgate's uninstall checks. Two switches decide what the keys are used for:
`installations.update_uninstall_tracking(…, clikgate_push=…)` for uninstall checks and `push.update_sending(…,
clikgate_sends=…)` for flow push messages. Sending is off until you turn it on.

```python
from pathlib import Path
from clikgate import PushProvider

clikgate.push.set_apns_credentials(app_id, key_id=key_id, team_id=team_id, topic="com.shop.app", p8=p8)
clikgate.push.set_fcm_credentials(app_id, project_id="shop-prod", service_account_json=Path("sa.json").read_text())
result = clikgate.push.test_credentials(app_id, provider=PushProvider.FCM, token=test_device_token)
print(result["result"], result["provider_reason"])  # accepted, unregistered, bad_token, auth_error, rate_limited, error

clikgate.push.update_sending(app_id, clikgate_sends=True)
status = clikgate.push.get_sending_status(app_id)  # clikgate_sends, uninstall_checks, credentials, last_7_days
for credential in clikgate.push.list_credentials(app_id)["data"]:
    print(credential["provider"], credential["status"], credential["last_error"])
clikgate.push.delete_credentials(app_id, PushProvider.APNS)

for step in clikgate.flows.push_results(flow_id)["data"]:  # step_id=… narrows it to one step
    print(step["step_id"], step["delivered"], step["failed"], step["opened"], step["failed_by_reason"])

credential = event.as_push_credential()  # app.push_credentials_invalid: Apple or Firebase refused the key
if credential is not None:
    print(credential["provider"], credential["last_error"], event.data["provider_reason"])
```

- `set_apns_credentials(app_id, key_id=…, team_id=…, topic=…, p8=…, environment=None)`: `key_id` and `team_id` are
  Apple's 10-character IDs, `topic` is the app's bundle ID, `p8` the key file's text; `environment` is `production` or
  `sandbox` (unset: `production` for live keys, `sandbox` for test keys). `set_fcm_credentials(app_id,
  project_id=…, service_account_json=…)` takes the service account file's text or the parsed file (a `dict`), sent as
  given. A new key replaces the stored one. Both return a `PushCredential` (which key and whether it works; never the
  key).
- `update_sending` sends only the settings you give and returns the stored `PushSendingSettings`. Turning it on needs a
  stored key that isn't marked invalid (`push_credentials_missing`). Turning it off keeps the keys; device tokens are
  deleted 30 days after both switches are off (`tokens_delete_at` in the status).
- `test_credentials(app_id, provider=…, token=…, validate_only=None)` sends one silent check push with the stored key
  to a device push token of your own test device, and returns Apple's or Firebase's answer (`PushTestResult`).
  `validate_only` (Firebase only) checks the push without delivering it.
- `delete_credentials(app_id, provider)` deletes one provider's key and returns `None`.
- Providers, results and statuses are plain strings (`PushProvider.APNS`, `PushProvider.FCM`), so a value added later
  works too.
- Scopes: `get_sending_status` needs `apps:read`; `update_sending` and the key methods need `apps:manage`;
  `flows.push_results` needs `flows:read`.
- Errors: `InvalidRequestError` with `push_credentials_missing`, `validate_only_not_supported`, `invalid_apns_key`
  (param `p8`), `topic_mismatch` (param `topic`) or `invalid_service_account` (param `service_account_json`);
  `NotFoundError` for an unknown app, flow or provider key. An empty `app_id`, `flow_id`, `provider`, `token`,
  `key_id`, `team_id`, `topic`, `p8`, `project_id` or `service_account_json`, `update_sending` with no setting and a
  `clikgate_sends` that isn't a boolean raise `invalid_argument` before anything is sent.
- The SDK never logs the `p8` key, the service account or the device token, and never puts them in its errors.

All of it is on `AsyncClikgate` too (`await`).

## Cart events from your server

```python
clikgate.carts.report_events(
    customer_id=str(user.id),  # or click_id= when there is no customer ID (and in private mode)
    events=[
        {
            "event_id": "cart-7f3a9c21",
            "type": "add_to_cart",
            "product_id": "sku_123",
            "quantity": 2,
            "unit_amount_minor": 450000,
            "currency": "NGN",
        }
    ],
)
```

- They go where the website's cart events go: the Customer Trail, the customer's cart and the flows that start on cart
  events. Cart events are never goals, never charged and never on a meter.
- `type` is `add_to_cart`, `remove_from_cart`, `cart_viewed` or `checkout_started`; `product_id` is needed for
  `add_to_cart` and `remove_from_cart`. At most 50 events; `event_id` (8 to 64 letters, digits, `-` or `_`) makes a
  resend safe. `occurred_at` (a timezone-aware `datetime` or an RFC 3339 string) defaults to now; events older than
  7 days are dropped.
- The answer (`CartEventsResult`) has `accepted`, `duplicates`, `dropped` and `not_stored` (why nothing was stored:
  `cart_signals_off`, `no_person`, `unknown_person`, `consent_denied`). Pass `consent` as on goals. In private mode
  the API refuses `customer_id` (`PrivateModeFieldRejectedError`). The API key needs `conversions:write`. The SDK
  never logs the customer ID.

Both are on `AsyncClikgate` too (`await`).

## Customers and segments

The Customer Trail, by your own customer ID (the one you identify users with): how each customer first arrived, what
they did since and what they have paid so far (confirmed payments only). Segments are groups of customers defined by
rules; membership updates by itself. Growth plan and above. The same methods are on `AsyncClikgate` (with `await` and
`async for`).

```python
customer = clikgate.customers.get(user.id)  # the ID is sent in the body, never in a URL
print(customer["status"]["name"], customer["paid_so_far"], customer["first_arrived_from"]["channel"])

for c in clikgate.customers.list(filters={"status": ["repeat"], "first_seen_from": date(2026, 9, 1)}, sort="-paid_minor"):
    print(c["customer_id"], c["confirmed_payments"])

timeline = clikgate.customers.timeline(user.id, limit=50)  # newest first
older = clikgate.customers.timeline(user.id, before=timeline["next_cursor"])

clikgate.customers.set_attributes(user.id, {"plan": "gold", "orders_this_year": 3, "trial_source": None})  # None removes one
deletion = clikgate.customers.delete(user.id)  # trail, attributes and segment memberships
clikgate.customers.get_deletion(deletion["id"])

segment = clikgate.segments.create(
    name="Ready to buy again",
    rules={
        "match": "all",
        "conditions": [
            {"type": "status", "values": ["first_time_buyer"]},
            {"type": "goal", "goal_key": "added_to_cart", "when": {"type": "last_days", "days": 30}},
        ],
    },
)
segments = clikgate.segments.list()  # data, limit, used
for member in clikgate.segments.members(segment["id"]):
    print(member["customer_id"], member["joined_at"])
summary = clikgate.segments.summary(segment["id"])  # size history, joined and left, where it is used
clikgate.segments.update(segment["id"], description=None)  # only the arguments given are sent
clikgate.segments.delete(segment["id"])
```

- **Attributes:** up to 50 per customer; names like `plan` (`^[a-z][a-z0-9_]{0,39}$`), values text (up to 100
  characters), numbers or true/false. The API refuses (`InvalidRequestError`, code `attribute_not_allowed`) values
  that look like an email address, a phone number, a BVN or NIN, a card or bank account number, and names such as
  `name`, `first_name`, `email`, `phone`, `address`, `bvn` or `dob`. Never store names or contact details.
- `segment["size"]` is always the exact number, 0 to 9 too (`size_text` says it in words: "3 customers now");
  `members_page(...)["total"]` is exact as well.
- Webhooks: `event.as_customer_status_change()` (`customer.status_changed`) and `event.as_segment_membership()`
  (`segment.entered`, `segment.left`) give the customer ID, the status or segment ID and the time. `customer_id` is
  `None` once the customer was deleted.
- Errors: `PermissionError` with `customer_trail_unavailable` or `segments_unavailable` while the feature is off for
  your organisation, and `segment_limit_reached`; `NotFoundError` with `customer_not_found`; `ConflictError` with
  `segment_in_use`.

### Tags, manual groups and exports

```python
tagged = clikgate.customers.set_tags(user.id, add=["vip"], remove=["trial"])  # tagged["tags"]
tags = clikgate.customers.list_tags()["data"]  # [{tag, customers, customers_text}], most used first
for c in clikgate.customers.list(filters={"tag": ["vip"]}):
    print(c["customer_id"])

group = clikgate.segments.create(name="Beta testers", kind="manual")  # no rules
change = clikgate.segments.add_members(group["id"], [user.id, other_user.id])  # up to 1000 IDs
print(change["changed"], change["unchanged"], change["not_found"], change["size_text"])
clikgate.segments.remove_members(group["id"], [user.id])

from clikgate import ExportColumn

csv = clikgate.customers.export(
    view_id="ctv_01J…",
    filters={"status": ["repeat"], "tag": ["vip"]},
    columns=[ExportColumn.CUSTOMER_ID, ExportColumn.STATUS, ExportColumn.PAID_SO_FAR_MINOR, ExportColumn.CURRENCY],
)
Path("repeat-customers.csv").write_text(csv, encoding="utf-8")
```

- **Tags:** up to 50 per customer, 40 characters each (letters, digits, spaces and `-_.:`). The API refuses tags that
  look like an email address, a phone number or another contact detail (`InvalidRequestError`, `tag_not_allowed`).
- **Manual groups** (`kind="manual"`) have no rules; your server adds and removes people by customer ID. A rules
  segment answers `ConflictError` (`not_a_manual_group`). IDs not in the Customer Trail are counted in `not_found`.
- **Tag filter:** `filters={"tag": [...]}` (up to 20 tags) finds the customers with any of them, compared without
  case, in `list`, `list_page` and `export`. `list_tags()` gives up to 200 tags in use; `customers` is `None` under 10.
- **Exports** return the CSV text. `ExportColumn` lists every column (generated from the API's column list; plain
  strings work too); an unknown or repeated column is `InvalidRequestError` (`invalid_columns`). Every export is
  recorded in your organisation's audit log.
- Errors: `InvalidRequestError` with `invalid_tag`, `tag_not_allowed`, `no_tags`, `too_many_tags`, `invalid_columns`
  or `manual_group_rules`; `ConflictError` with `not_a_manual_group`.

## Question answers

What people answered in the question blocks of your in-app messages: choices, ratings 1 to 5, short text (masked) and
skips. The same methods are on `AsyncClikgate`.

```python
for answer in clikgate.question_answers.list("iam_01J…", question_id="q_size"):  # newest first
    print(answer["option_ids"], answer["rating"], answer["customer_id"])
page = clikgate.question_answers.list_page("iam_01J…", limit=200)
for a in clikgate.question_answers.lookup(user.id, message_id="iam_01J…"):  # one customer's answers, every page
    print(a["question_id"])
first_page = clikgate.question_answers.lookup_page(user.id, limit=50)  # next: starting_after=first_page["next_cursor"]

summary = clikgate.question_answers.summary("iam_01J…")
for q in summary["questions"]:
    print(q["question_id"], q["responses_text"], q["average_rating"], [o["count_text"] for o in q["options"]])
Path("answers.csv").write_text(clikgate.question_answers.export("iam_01J…"), encoding="utf-8")
```

- Groups of 1 to 9 people are `None` and shown as "Fewer than 10"; a number hidden only so that a small group can't
  be worked out by subtraction has `withheld: True` ("Hidden"). Answers from people Clikgate doesn't know are counted
  apart, as totals only (`anonymous`).
- `text` is masked (`[phone]`, `[email]`, `[number]`) and `None` when your key may not see it. The CSV's `text`
  column is filled only for Owners and Admins.
- Errors: `PermissionError` with `question_blocks_unavailable` while question blocks are off for your organisation
  (`tap_to_reveal_unavailable` for the Reveal block, from `api` in-app message calls); `InvalidRequestError` with
  `private_mode` for `lookup` in private mode, and `invalid_cursor` for a cursor the API can't read.

## Flows, website messages, discount codes and customer imports

Flows are journeys people move through (waits, messages, splits, actions); website messages are the bars, pop-ups,
corners and inline messages the web script shows on your website. Both need the plan that includes them. The same
methods are on `AsyncClikgate` (`async for` over `list`).

```python
from datetime import date

for flow in clikgate.flows.list(status="live"):  # every page, lazily
    print(flow["name"], flow["people_in_flow_text"])
flow = clikgate.flows.create(name="Welcome series", template_key="welcome")
check = clikgate.flows.check(flow["id"])  # problems, needs_approval
clikgate.flows.publish(flow["id"], move_policy="stay", note="First version")

result = clikgate.flows.add_people(flow["id"], [user.id])  # your customer IDs, 1 to 10,000
print(result["accepted"], result["unknown"])
clikgate.flows.add_segment(flow["id"], "seg_01J…")
clikgate.flows.remove_people(flow["id"], [user.id])

results = clikgate.flows.results(flow["id"], from_=date(2026, 11, 1), to="2026-11-30")
print(results["totals"]["converted"], results["lift"]["verdict"])
by_country = clikgate.flows.breakdown(flow["id"], "country")
Path("flow-steps.csv").write_text(clikgate.flows.export(flow["id"], report="steps"), encoding="utf-8")

message = clikgate.website_messages.create(
    name="Free delivery bar",
    format="top_bar",
    content={"blocks": [{"type": "text", "text": "Free delivery over {{amount}}"}]},
    trigger={"type": "page_load"},
    domains=["shop.example.ng"],
)
clikgate.website_messages.publish(message["id"])
print(clikgate.website_messages.results(message["id"])["totals"]["click_rate"])

codes = clikgate.discount_code_lists.create(name="December 10% off", low_codes_alert=50)
upload = clikgate.discount_code_lists.add_codes(codes["id"], ["XMAS-7Q2A", "XMAS-9KD3"])
print(upload["added"], upload["duplicates"], upload["refused_by_reason"])

imp = clikgate.customer_imports.import_rows(
    [
        {
            "customer_id": user.id,
            "customer_since": user.created_at,
            "attributes": {"plan": "gold"},
            "payments": [{"amount_minor": 250000, "currency": "NGN", "paid_at": "2026-11-02T10:00:00Z"}],
        },
    ]
)
print(clikgate.customer_imports.get(imp["id"])["status"])  # queued, running, done, failed or refused
```

- **Flows:** `list`, `list_page`, `get`, `create`, `update`, `archive`, `check`, `publish`, `approve`, `reject`,
  `pause`, `resume`, `duplicate`, `versions`, `get_version`, `restore_version`, `add_people`, `add_segment`,
  `remove_people`, `remove_everyone`, `results`, `performance`, `ab_tests`, `ab_test_breakdown`,
  `pick_ab_test_winner`, `breakdown` and `export` (the CSV text: `results`, `steps` or `ab_tests`). `definition` and
  `canvas` are dicts sent and returned as given; the steps are built in the dashboard's flow editor.
- **Website messages:** `list`, `list_page`, `get`, `create`, `update`, `archive`, `versions`, `checks`, `publish`,
  `approve`, `pause`, `end`, `duplicate`, `reject`, `pick_winner`, `results` and `ab_breakdown`. `update` sends only
  the arguments given. `list` and `list_page` take `q` (the messages whose name contains the text, in any case).
  `versions` gives a `WebsiteMessageVersionList` of `WebsiteMessageVersion` (`version`, `snapshot`, `published_by`,
  `approved_by`, `created_at`); `checks` gives `WebsiteMessageChecks` (`ready`, `approval_required`, `problems` of
  `WebsiteMessageProblem`: `path`, `code`, `message`, `severity` `error` or `warning`; errors block publishing).
- **Periods:** `from_` and `to` take a `date` or `"YYYY-MM-DD"`, in your organisation's time zone; the default is the
  last 30 days. **Categories** (`breakdown`, `ab_test_breakdown`, `ab_breakdown`): `source`, `campaign`, `partner`,
  `agent`, `segment`, `platform`, `app_language`, `country`, `has_app`, `paid_before`, `customer_kind`.
- **One version of a flow:** `version_id=` (`flv_…`, from `flows.versions`) in `results`, `performance`, `ab_tests`,
  `ab_test_breakdown`, `breakdown` and `export`, e.g. `clikgate.flows.ab_tests(flow_id, version_id=version_id)`. The default is every version.
- **Small numbers:** every count of people is `None` when it is 1 to 9 ("Fewer than 10"), or when it is held back so a
  small group can't be worked out by subtraction ("Hidden"); `hidden` maps each such field to `fewer_than_10` or
  `withheld`, and the `*_text` fields give the words to show.
- **People in flows** are added only to live flows that start by hand; the flow's entry checks still apply.
- **Discount codes:** 1 to 10,000 per call, 1 to 64 letters, digits, `-`, `_` or `.` each. Duplicates are skipped and
  counted; codes that look like an email address or a phone number are refused. The answer gives row numbers, never
  codes.
- **Customer imports:** 1 to 10,000 rows per call; `customer_since` and `paid_at` take a timezone-aware `datetime` or
  an RFC 3339 string. Attributes follow the Customer Trail rules. The import runs in the background.
- Customer IDs, codes and rows go in request bodies only, and the SDK never logs them or a CSV export.
- Webhooks: `event.as_flow_entry()` (`flow.entered`, `flow.exited`), `event.as_flow_conversion()` (`flow.converted`),
  `event.as_flow_step_failure()` (`flow.step_failed`) and `event.as_flow_action()` (`flow.action`: what a flow's
  "Tell your server" step sends, as a `FlowAction` with `event_name`, `details`, `in_quiet_hours`, `test` and
  `customer_id`; answer with a 2xx status, or the flow retries and then sends `flow.step_failed`). Test runs of a flow
  send no events. The SDK never logs `details` or `customer_id`.
- Errors: `PermissionError` with `flows_unavailable`, `website_messages_unavailable`, `publish_not_allowed` or
  `plan_required`; `ConflictError` with `flow_not_live`, `flow_not_manual`, `flow_not_paused`, `live_flow_limit` or
  `not_waiting_for_approval`; `InvalidRequestError` with `people_missing`, `period_invalid`, `period_too_long`,
  `too_many_codes` or `attribute_not_allowed`. Empty IDs and empty lists are refused before anything is sent
  (`invalid_argument`, `param` the argument's name).

## Message signing

Your own server signs every in-app message before it can be published, and your apps show only messages your server signed. Not even Clikgate can add or change one. The formats and rules are in the [signing specification](https://github.com/clikgate/clikgate-sdks/blob/main/server/signing/SPEC.md).

```bash
pip install "clikgate[signing]"     # adds the cryptography package
```

**Turn it on** by setting the keys you created in Settings › In-app messages › Signing, where your app already reads `CLIKGATE_API_KEY`:

```bash
CLIKGATE_SIGNING_KEY=cgsk_live_…
CLIKGATE_SIGNING_BACKUP_KEY=cgsk_backup_…
CLIKGATE_SIGNING_TEST_KEY=cgsk_test_…
```

That's all. The client then connects out to Clikgate with your server API key on a background thread, receives each signing request, applies your rules, signs here and sends the signature back. Nothing is opened for Clikgate to call in, and there is no route to write. Run it on as many servers as you like: each request is signed once. The thread never keeps your process alive, and `clikgate.close()` stops it. Without keys, signing stays off and nothing changes.

```python
clikgate = Clikgate()  # reads the keys from the environment
clikgate = Clikgate(signing={"rules": "clikgate-signing.yaml"})  # your own rules
```

**Serverless backends** (no long-lived process) use the signing route instead: Clikgate calls it with the request key shown once in Settings › Signing (`CLIKGATE_SIGNING_REQUEST_KEY`, `cgrk_…`), and requests without that key's signature are refused.

```python
# Django: urls.py
from clikgate.django import signing_view

urlpatterns = [path("clikgate/sign", signing_view())]

# Flask
from clikgate.flask import signing_view

app.add_url_rule("/clikgate/sign", "clikgate_sign", signing_view(clikgate), methods=["POST"])

# FastAPI and Starlette
from clikgate.fastapi import signing_endpoint

app.add_api_route("/clikgate/sign", signing_endpoint(clikgate), methods=["POST"])

# Anything else: (status, headers, body) from the method, headers, raw body and caller's address,
# or clikgate.signing.handler().wsgi as a WSGI application
status, headers, body = clikgate.signing.handler()(method, headers, raw_body, remote_address)
```

The route can be mounted whether or not keys are set: while signing is off it answers `503 signing_off`. `handler().before_body(method, headers, remote_address)` gives the answer that needs no body (wrong method, signing off, no request key, an address not on the list, no signature, a declared length over 4 MiB), so your own adapter never reads a body for a caller without the key.

Options, all in `signing={...}`:

| Option | |
|---|---|
| `key`, `backup_key`, `test_key` | The keys in code, for example from your secrets manager: one key or a list (during a key change). When any is given, none of the `CLIKGATE_SIGNING_*_KEY` variables is read. |
| the same three | Key vault references instead of keys: `gcp-kms://projects/…/cryptoKeys/…`, `aws-kms://arn:aws:kms:…`, `azure-kv://vault/key/version`. The key never leaves the vault; the SDK signs in with what the process runs as (a service account file or the metadata server, AWS's usual credentials, an Azure managed identity or client secret). `vault=` takes a function of your own instead. |
| `rules` | The path of your settings file (`clikgate-signing.yaml`), or the settings as a dict. Default: `CLIKGATE_SIGNING_RULES`, else the built-in rules (no web domain allowed until you list one; app paths without parameters; no requests for a PIN, password or OTP; no phone numbers or other contact details). |
| `request_key`, `allowed_ips`, `trusted_proxies` | For the signing route: the request key, the only addresses Clikgate may call from (`203.0.113.0/24`), and how many proxies of your own stand in front (for `X-Forwarded-For`, 0 to 9). Default: `CLIKGATE_SIGNING_REQUEST_KEY`, `CLIKGATE_SIGNING_ALLOWED_IPS`, `CLIKGATE_SIGNING_TRUSTED_PROXIES` (one digit; anything else is 0). |
| `approve` | For `mode: approval`: a function of the request. Keep what a person decided by `request["documents_sha256"]`, never by the request ID alone, and answer `request.approve(stored_hash, approver)` or `request.refuse(stored_hash, approver)` with the hash your own tool stored when the person decided, or `"pending"` until then. A decision counts only when that hash is the one of the documents in front of the signer now; a bare `"approved"` counts as pending. The settings file can name an approval webhook or approval links instead; `approvals_view` (Django, Flask) and `approvals_endpoint` (Starlette, FastAPI) serve the review page for links: serve it behind your own sign-in. |
| `on_decision` | Called with every decision (request ID, status, reason codes, key IDs, publisher), for your own audit log. Never with message text. |
| `enabled` | `False` keeps signing off whatever is set. |

When signing is on, the SDK logs one line, even with the default logger, which otherwise shows warnings only:

```
Clikgate signing is on: live key njqwrd5z7c3fhqdz (secret key), backup key j4ifijqjvixs2b3h (secret key), test key 2hiyfhg5v3ttnvud (secret key); keys from the environment; rules built-in; mode rules; outgoing connection
```

Keys appear only as key IDs, never as keys, here and in every `repr`, error and log line. `clikgate.signing.status()` returns the same as a dict.

**If the main key is lost or exposed**, revoke it with the backup key loaded. Apps stop trusting the main key with no app release, and this server signs with the backup key from then on. It can't be undone: put the backup key in `CLIKGATE_SIGNING_KEY` on your other signing servers.

```python
notice = clikgate.signing.revoke("live")  # sent to Clikgate; notice["sent"] is False if it couldn't be
clikgate.signing.submit_revocation(notice)  # sends the same notice again
```

The organisation is the one you pass (`revoke("live", "org_…")`), else `organization` of your settings, else the one your API key belongs to.

- `AsyncClikgate` signs the same way: the outgoing connection runs on its own thread with its own `httpx.Client`, made with the client's proxy settings.
- Set-up problems raise `ConfigurationError` from the constructor, never later: `signing_key_invalid`, `signing_key_wrong_slot`, `signing_key_not_listed`, `signing_rules_invalid`, `signing_approval_not_set_up`, `signing_request_key_invalid`, `signing_allowed_ips_invalid`, `signing_vault_unavailable`, `signing_unavailable` (keys are set but the `signing` extra isn't installed). A message never contains a key.
- Rules catch harmful links, actions, requests for secrets and contact details. A misleading message that breaks no rule can still be signed: turn on `mode: approval` so a person on your team sees every message before your server signs it. A signature is good for a limited time, and Clikgate asks for a new one before it runs out: a renewal of what your server already signed, with nothing changed but its end date, is signed without asking a person again. Set `approval.renew_unchanged: false` in the signing settings to be asked for every renewal. When a message is ended, your server signs a notice that takes it away from phones only for a version it signed itself: the request must carry that signed message, and without it the answer is `withdrawal_not_proven`. At most `limits.withdrawals_per_hour` such notices are signed in an hour (60 when left out), and `approval.withdrawals: true` has a person see each one in approval mode.

## Messages your server sends

A flow's email and SMS steps ask **your own server** to send, through your own provider. Clikgate says who (your customer ID), what (the content) and when; this SDK fills your variables here, finds the address here, calls your send function and answers with a fixed word. Addresses, phone numbers, names and filled values never go to Clikgate. The API key needs the scope `messages:send`; a test key gets Test messages only.

**Push** can go two ways. Clikgate sends it, with the Apple and Firebase keys you upload (`clikgate.push`); or your own server does, with a send function for `push` like the ones below. Choose the second when you don't want Clikgate to hold your push keys.

```python
from clikgate import Clikgate, outcome

clikgate = Clikgate()

clikgate.messages.set_variables([{"name": "first_name", "description": "The customer's first name"}])  # names only, never a value


@clikgate.messages.on_values
def values(request):  # request.customer_id, request.needed, request.channel
    user = User.objects.get(pk=request.customer_id)
    return {"first_name": user.first_name, "unsubscribe_url": stop_link(user)}


@clikgate.messages.on_contact
def contact(request):
    return User.objects.get(pk=request.customer_id).email


@clikgate.messages.on_send("email")
def send_email(message):
    email = message.email  # filled; the values in html are escaped
    answer = mailer.send(message.contact, email.subject, email.html, email.text, email.headers, idempotency_key=message.id)
    if answer.status_code == 429:
        return outcome.retry("rate_limited", 120)
    if answer.status_code >= 400:
        return outcome.failed("provider_rejected")  # nothing returned: accepted


clikgate.messages.connect()  # asks Clikgate for messages; no route, no open port
```

- **`connect()`** runs on daemon threads of your web server or worker, on as many servers as you like: each message goes to one of them. Up to 5 messages are handled at the same time (`concurrency`). It doesn't keep a process alive by itself; `clikgate.close()` and a normal exit of the process wait for the messages in hand. With a pre-forking server (gunicorn, uWSGI) each worker opens its own.
- **What your send function returns:** `None` or `outcome.accepted()`; `outcome.skipped("customer_not_found" | "no_contact" | "opted_out")`; `outcome.failed("provider_rejected" | "not_configured" | …)`; `outcome.retry("rate_limited" | "provider_unavailable", seconds)`. **Return `retry` only when it is certain that nothing was sent.** Returning `False`, raising, or taking longer than `send_timeout` is `failed` and never sent again: the provider may have taken the message.
- `message` has `id` (the same for every try of one message: use it as your provider's idempotency key), `customer_id`, `contact`, `flow_id`, `step_id`, `purpose`, `livemode` and the channel's content: `message.email` (`subject`, `from_name`, `html`, `text`, `provider_template_id`, `template_data`, `headers` with `List-Unsubscribe`), `message.sms` (`text`) or `message.push` (`title`, `body`, `image_url`, `deep_link`, `app_id`). Printed, it shows its ID and channel only.
- **Values:** texts and whole numbers (write a `Decimal` or a date as text yourself). A missing value, one longer than 1,000 characters and one that holds a link (`https://…`, but also a bare `shop.com` or `192.0.2.7`) take the fallback your team wrote; without one the message is skipped. So do values that make a link together, or with the text next to them, and in an email's HTML a value that isn't in the text or in a quoted `alt` or `title` (in a comment, one that could end it). `unsubscribe_url` is an `https` address of your own.
- **Your functions run on a thread of their own**, so that a slow one can be left behind. The context of the caller (`contextvars`, Flask's `current_app`) is there, and Django's database connections of that thread are closed after it. Give a provider's client a timeout shorter than `send_timeout`: a thread can't be stopped from outside.

**`AsyncClikgate`** has the same methods. Your functions can be `async`, or plain ones, which run on a thread. Call `clikgate.messages.connect()` (no `await`) while the event loop runs, in the lifespan of your application, and `await clikgate.close()` when it ends:

```python
@contextlib.asynccontextmanager
async def lifespan(app):
    clikgate.messages.connect()
    yield
    await clikgate.close()
```

**Provider connectors** are ready-made send functions, so you don't write the call to your provider yourself:

```python
from clikgate import connectors

clikgate.messages.on_send(
    "email", connectors.sendgrid(api_key=os.environ["SENDGRID_API_KEY"], from_email="hello@shop.example", from_name="Shop")
)
clikgate.messages.on_send(
    "sms", connectors.termii(api_key=os.environ["TERMII_API_KEY"], sender="Shop", base_url=os.environ["TERMII_BASE_URL"])
)
clikgate.messages.on_send(
    "push", connectors.fcm(service_account=os.environ["FIREBASE_SERVICE_ACCOUNT"], on_invalid_token=lambda gone: delete_token(gone.token))
)
```

| Channel | Connector | Options (`?`: can be left out) |
|---|---|---|
| Email | all four | `from_email`, `from_name?`, `reply_to?` |
| | `sendgrid` | `api_key`, `region?` (`"eu"`) |
| | `brevo` | `api_key` |
| | `ses` | `region`, `credentials?` (default: those of the place your server runs in), `configuration_set?` |
| | `smtp` | `host`, `port?`, `security?` (`"starttls"`, `"tls"`, `"none"`), `username?`, `password?` |
| SMS | `termii` | `api_key`, `sender`, `base_url` (from your Termii dashboard), `channel?` (`"dnd"`) |
| | `infobip` | `api_key`, `sender`, `base_url` |
| | `africas_talking` | `api_key`, `username`, `sender?` |
| | `twilio` | `account_sid`, `auth_token` (or `api_key` and `api_key_secret`), `sender` or `messaging_service_sid` |
| Push | `fcm` | `service_account` (the JSON file), `on_invalid_token?` |
| | `apns` | `key_id`, `team_id`, `p8`, `topic`, `environment?` (`"sandbox"`), `on_invalid_token?` |

- Push needs `pip install "clikgate[push]"` (`cryptography`, and `h2` for Apple). The others need nothing more.
- They need `on_contact`: one email address, one phone number **with its country code**, or one device token (or a list of up to 20).
- Each takes `timeout` (10 seconds, at most 15). Wrong options raise `ConfigurationError` when the connector is made.
- A message is handed over once. `retry` is only answered when it is certain that nothing was sent; a connection lost after that is `failed`, so nobody gets a message twice.
- When a message isn't accepted, your log has one warning with the provider's status and code (`twilio: 400 21610`), never its text: that often repeats the recipient.
- `fcm` and `apns` are for push from your own server: the push keys stay with you. Your app finds the link to open in the data field `deep_link`, and the message's ID in `clikgate_message_id`.
- Delivery news: point your provider's webhook at your own server and call `report_delivery`. SendGrid and SES return the message's ID as `clikgate_message_id`, Brevo as `X-Mailin-custom`, Infobip as `messageId`.
- A connector is a plain function, so you can wrap it, and it works with `AsyncClikgate` too, on a thread of its own.

**Rich push.** When a flow's push step uses a rich push design (a countdown, a big picture, a progress bar, a carousel, buttons), `message.push.rich` holds the design's IDs and the values your server filled for it; it is `None` for a plain push. `fcm` and `apns` send it as a rich push by themselves: Android gets a data message for the app's rich push add-on when every Android device of the person can draw it (else the plain alert), and an iPhone gets the alert with the add-on's keys. With a send function of your own, `clikgate.rich_push_data(message)` gives what the push carries:

```python
def send_push(message):
    data = {"clikgate_message_id": message.id}
    rich = clikgate.rich_push_data(message)  # None for a plain push
    if rich is not None:
        data.update(rich["data"])  # the add-on's fields; send Android a data message only when rich["data_only"]
        # APNs: add rich["apns"]["aps"] to "aps", put rich["apns"]["cg"] in "cg", apns-collapse-id rich["collapse_id"]
    my_push_service.send(message.contact, title=message.push.title, body=message.push.body, data=data)
```

`message.push.title` and `body` stay the plain push, which every phone without the add-on shows. The values are the person's own: don't log them.


**Serverless backends** use the webhook route instead. Add a webhook endpoint for `send_request.created` only, and put its secret in `CLIKGATE_WEBHOOK_SECRET` (or pass `secret=`). Call `clikgate.messages.declare()` once per deployment. Clikgate waits 10 seconds for the answer.

```python
path("clikgate/messages", messages_view())  # Django: clikgate.django
app.add_url_rule("/clikgate/messages", "clikgate_messages", messages_view(), methods=["POST"])  # Flask: clikgate.flask
app.add_api_route("/clikgate/messages", messages_endpoint(clikgate), methods=["POST"])  # FastAPI: clikgate.fastapi
status, headers, body = clikgate.messages.handler()(method, request_headers, raw_body)  # anything else; .wsgi is a WSGI app
```

If that endpoint gets other events too, verify them yourself and pass these on: `status, headers, body = clikgate.messages.handle_event(event)`. Never give it an event you didn't verify.

**Opt-outs and delivery news:**

```python
clikgate.messages.opt_out(str(user.id), "email")  # your unsubscribe page, a "STOP" text; opt_in() undoes it
status = clikgate.messages.get_opt_outs(str(user.id))  # {"email": True, "sms": False, "push": False, …}
clikgate.messages.report_opt_outs([{"customer_id": str(user.id), "channel": "sms", "at": stopped_at}])  # up to 500
clikgate.messages.report_delivery(
    [{"id": message_id, "status": "delivered"}]
)  # sent, delivered, opened, clicked, bounced, failed, unsubscribed
```

**`fill()`** is what messages are filled with, for your own use: `clikgate.messages.fill("<p>Hi {{first_name}}</p>", values, format="html")`. `format` has no default: `html` escapes the values; `text` and `line` (a subject) don't, so never put their result into HTML. It raises `MissingVariablesError` (`names`).

Options, all in `messages={...}`: `variable_style` (`"{{ }}"`, `"{ }"`, `"*| |*"` or `"% %"`: how variables are written in what your server gets; default `"{{ }}"`), `values_timeout` (2 seconds), `send_timeout` (60 seconds), `concurrency` (5).

- With [message signing](#message-signing) on, its rules also look at what is to be sent: content that asks for a PIN, password or OTP, or that leads to a web address that isn't one of your `web.domains` or `web.link_domains` (or a Clikgate link), is not sent (`content_refused`, `link_not_allowed`).
- The `send_request.failed` webhook says which message wasn't sent, and why (`event.as_send_request_failure()`). It isn't tried again.
- A webhook delivery that comes twice, to one server or to two, is one message: Clikgate lets one attempt start it.
- The SDK never logs customer IDs, contacts, values or content, and it logs an error of your functions by its class name only.
- Examples: [your own send function](https://github.com/clikgate/clikgate-sdks/blob/main/server/python/examples/messages/own_send_function.py), [provider connectors](https://github.com/clikgate/clikgate-sdks/blob/main/server/python/examples/messages/with_connectors.py) and [SMTP](https://github.com/clikgate/clikgate-sdks/blob/main/server/python/examples/messages/smtp_sender.py), with an unsubscribe page.

## Errors

Every error extends `ClikgateError` (`code`, `http_status`, `request_id`, `param`, `type`, `raw`): `ConfigurationError`, `AuthenticationError`, `PermissionError`, `InvalidRequestError`, `PrivateModeFieldRejectedError`, `NotFoundError`, `ConflictError`, `LinkLockedError`, `IdempotencyError`, `RateLimitError` (`retry_after`), `ServerError`, `NetworkError`, `TimeoutError`, `SignatureVerificationError`, `MissingVariablesError` (`names`) and `ClikgateServerOnlyError`. `PermissionError` and `TimeoutError` are Clikgate's own classes (import them from `clikgate`); they don't extend the built-ins of the same name.

Network errors, timeouts and HTTP 429, 500, 502, 503 and 504 are retried up to `max_retries` (3) with full-jitter backoff, honouring `Retry-After`. Each call sends a random `Idempotency-Key`, reused across its retries; the API ignores a second goal event with the same goal and reference, so a retry never double counts. A key of your own must be 1 to 255 visible ASCII characters (no spaces or line breaks), and a path ID can't be `.` or `..`: anything else is refused with `invalid_argument` before a request is sent.

## Options

`Clikgate(api_key=None, *, base_url, timeout=10.0, max_retries=3, send_mode="background", private_mode="auto", click_id_param, logger, on_error, http_client, proxy, batch_size=100, flush_interval=1.0, max_queue_size=10_000, shutdown_hooks=True, identity_secret, identity_secrets, signing, messages, clock, random)`.

- `logger` is `logging.getLogger("clikgate")` by default; warnings carry `extra={"clikgate_code": …}`.
- `proxy` takes an `http(s)://user:pass@host:port` URL, or `False` to ignore `HTTPS_PROXY`/`NO_PROXY`. `http_client` takes your own `httpx.Client` (mTLS, corporate CAs).
- An unknown option raises `ConfigurationError`.

Licence: MIT. Security: report vulnerabilities to support@clikgate.com; see the [trust centre](https://clikgate.com/trust).
