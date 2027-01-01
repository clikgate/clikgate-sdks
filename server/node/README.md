# @clikgate/node

The official Clikgate server SDK for Node.js and TypeScript. It:

- sends goals in three lines;
- keeps the click ID;
- verifies webhooks;
- has private mode built in.

It has zero runtime dependencies and supports Node 18+, with ESM, CommonJS and TypeScript types.

```bash
npm install @clikgate/node
```

```ts
import { Clikgate } from '@clikgate/node';
const clikgate = new Clikgate();                       // reads CLIKGATE_API_KEY (cg_live_… or cg_test_…)
clikgate.goal('account_opened', { clickId, reference: 'APP-55231', value: '2000000' });
```

Create one client and reuse it. `goal()` is the one method for every goal, Standard or Payment.

- **`goal()`** never throws. It queues the event and sends it in the background, in batches, with safe retries.
- **`goals.send()`** waits for the API and returns the result: `status` is a `GoalStatus` (`counted`, `waiting`,
  `received` or `refused`), with `reason`, `goal_kind` (`GoalKind`), `attributed_to`, … `received` means the name isn't ticked as a goal in the dashboard yet (or the goal is archived): it is stored, not counted, and shows in Measure › Seen from your app and website. Every status is a result, never an error, and none is retried. Goals work on every plan, up to the plan's allowance.

```ts
import { GoalStatus } from '@clikgate/node';
const event = await clikgate.goals.send('account_opened', { clickId, reference: 'APP-55231' });
if (event.status === GoalStatus.Refused) console.log('not counted:', event.reason);   // e.g. rejected_bot
```


### Match by hashed email or phone (ad networks)

When the business has turned on matching by hashed email or phone for an ad network destination, a goal can carry your own SHA-256 hashes: `hashedEmail`, `hashedPhoneE164` and `hashedPhoneDigits` (sent as `hashed_email`, `hashed_phone_e164`, `hashed_phone_digits`). `hashForAds` makes them on your server (offline, no client needed) and returns only the fields for the values you give:

```ts
import { hashForAds } from '@clikgate/node';

clikgate.goal('account_opened', {
  reference: 'APP-55231',
  clickId,
  ...hashForAds({ email: 'ada.obi@example.com', phone: '+234 803 123 4567' }),
});
```

The email is trimmed and lowercased. The phone must include its country code (`+234…` or `00234…`); a national number such as `0803 123 4567` is an `InvalidRequestError` (`invalid_argument`), and the SDK never guesses the country. A hashed value that isn't 64 lowercase hex characters is refused before sending (`invalid_hashed_identifier`). `conversions.create` takes the same wire fields. Hashed values are never logged.

In private mode, hash on your own server: Clikgate never hashes for you there.

## End to end

One Express app that uses only the typed methods: the identity token, the installation header, goals, payments, a
webhook and a referrer.

```ts
import express from 'express';
import { Clikgate, EventType, Provider, createIdentityToken, webhooks } from '@clikgate/node';
import { clikgateMiddleware } from '@clikgate/node/express';

const clikgate = new Clikgate();                      // CLIKGATE_API_KEY
const PROGRAM_ID = 'rpg_01J…';                        // your referral program
const app = express();

// Webhooks need the raw body: register this before express.json()
app.post('/webhooks/clikgate', express.raw({ type: 'application/json' }), async (req, res) => {
  const event = webhooks.verify(req.body, req.get('Clikgate-Signature'), process.env.CLIKGATE_WEBHOOK_SECRET!);
  const referral = event.asReferral();                // null for other event types
  if (referral && event.type === EventType.ReferralQualified) {
    const reward = referral.reward_snapshot?.referrer; // amount_minor 50000 → amount "500.00"
    await creditWallet(referral.referrer.customerId, reward?.amount, reward?.currency);
  }
  res.sendStatus(200);                                // deliveries are at-least-once: dedupe on event.id
});

app.use(express.json(), clikgateMiddleware(clikgate));

app.post('/login', async (req, res) => {
  const user = await signIn(req.body);                // your own sign-in check first
  // Path B: the app's Clikgate-Installation header; the customer ID is always your signed-in user
  if (req.clikgate.installation) await clikgate.identifyUser({ installation: req.clikgate.installation, customerId: user.id });
  // Path A: an identity token the app passes to the mobile SDK
  const referrer = await clikgate.referrals.getOrCreateReferrer(PROGRAM_ID, { customerId: user.id, displayName: user.firstName });
  res.json({ user, clikgateIdentityToken: createIdentityToken(user.id), referralCode: referrer.code, referralUrl: referrer.url });
});

app.post('/accounts', async (req, res) => {
  const account = await openAccount(req.body);
  clikgate.goal('account_opened', { clickId: req.clikgate.clickId, reference: account.id });   // never throws
  res.json(account);
});

app.post('/orders/:ref/verify', async (req, res) => {
  const verified = await paystack.verify(req.params.ref);   // your own verification with the gateway
  await clikgate.payments.fromPaystack(verified, { goal: 'order_paid' });
  // or: await clikgate.goals.send('order_paid', { reference: req.params.ref, provider: Provider.Paystack, value: '7500', currency: 'NGN' });
  res.sendStatus(204);
});
```

## Identify your users

Two ways to tell Clikgate which of your users is using the app. Full guide: https://clikgate.com/docs/identify-users. The customer ID is your own user ID from your database, never an email, phone number or ID number. Anonymous users don't need either path.

**Path A (default): identity token.** Create the identity secret in Developers › SDKs › your app › Set up identity › Identity secret and store it as `CLIKGATE_IDENTITY_SECRET` on your server only. `createIdentityToken(customerId, { appId? })` (also `clikgate.createIdentityToken()`, with the `identitySecret` / `identitySecrets` options) signs a token with no network call; return it in the responses the app already calls, and the app passes it to the mobile SDK's `identifyUser()`. Tokens last 30 days by default and are never force-refreshed. Throws `ClikgateServerOnlyError` in a browser or React Native.

```ts
import { createIdentityToken } from '@clikgate/node';
// sign-in and "current user" responses: one extra field
res.json({ user, clikgateIdentityToken: createIdentityToken(user.id) });   // reads CLIKGATE_IDENTITY_SECRET
createIdentityToken(user.id, { appId: 'app_…' });                          // several apps: CLIKGATE_IDENTITY_SECRETS
```

**Path B: the installation header, no secret or token.** The mobile SDK gives your app a `Clikgate-Installation` header (`<app_id>:<installation_id>`, not a secret), which the app sends to your server with its sign-in request and signed-in requests. After your own sign-in check succeeds, and at every signed-in app open, pass it to `identifyUser` with your signed-in user's ID. Your server never needs to know which Clikgate app ID belongs to which platform. Clikgate accepts installations active in the last 7 days.

- **The customer ID always comes from your own authenticated user.** The header only names the app installation. Call `identifyUser` only after your sign-in check succeeds, and never read the customer ID from the request.
- **A missing or invalid header is ignored** (`null`, never an error or a log line): skip the call. Parsing is strict: `app_…`, one colon, a lowercase UUID, at most 128 characters, trimmed.
- **`appId` is optional.** With only an installation ID, Clikgate finds the app. If the same installation ID is active in several of your apps (iOS apps sharing a Keychain access group can share one), the API answers `409 installation_in_several_apps`, a `ConflictError` with param `app_id`: send `appId` too.

```ts
import { clikgateMiddleware } from '@clikgate/node/express';
app.use(clikgateMiddleware(clikgate));                // also reads the Clikgate-Installation header
app.post('/login', async (req, res) => {
  const user = await signIn(req.body);                // your own sign-in check first
  if (req.clikgate.installation) {
    await clikgate.identifyUser({ installation: req.clikgate.installation, customerId: user.id });   // the parsed installation
  }
});

// Without the middleware: pass the raw header value (ignored when missing or invalid)
await clikgate.identifyUser({ installation: req.get('Clikgate-Installation'), customerId: user.id });
// Or parse it yourself: { appId, installationId } or null
const installation = parseInstallationHeader(req.get('Clikgate-Installation'));
```

## Customers from before Clikgate

Tell Clikgate who was already your customer before you added it, so they are never counted as a referral or a new customer. Send the account's creation date with the identity token (version 2) or from your server, and import the rest of your existing customers once. Use your own customer IDs, never emails or phone numbers: Clikgate stores a keyed fingerprint of each imported ID, not the ID itself. Not available in private mode. Guide: https://clikgate.com/docs/identify-users.

```ts
res.json({ user, clikgateIdentityToken: createIdentityToken(user.id, { customerSince: user.createdAt }) }); // version 2
await clikgate.identifyUser({ installation: req.get('Clikgate-Installation'), customerId: user.id, customerSince: user.createdAt });
const result = await clikgate.knownCustomers.import([{ customerId: 'u_10482', customerSince: '2024-03-02' }]); // batches of 10,000
console.log(result.accepted, result.refused_by_reason); // refused rows are counted by reason, never returned
```

## People: identify a user and label them

Link a click, an app installation or your customer ID to a person, and give them a label your team sees instead of the click ID (1-80 characters; Growth and up). From your server this is always verified. Goals take the same `label`, and `isFirst` from your server is what counts a new customer. Don't put information in labels that your customers wouldn't expect you to keep.

```ts
await clikgate.identifyUser({ clickId: order.clickId, customerId: 'user_42', label: 'Ada (VIP)' });
clikgate.goal('account_opened', { clickId, reference: 'APP-55231', isFirst: true, label: 'Ada (VIP)' });
```

## Keep the click ID

The pattern is: capture it on landing, save it with your own record, then send the goal later from any job.

```ts
import express from 'express';
import { clikgateMiddleware } from '@clikgate/node/express';

app.use(clikgateMiddleware(clikgate));      // keeps ?cgid=… in the _cg_cgid cookie (the web script's cookie)
app.post('/signup', (req, res) => {
  db.applications.insert({ id: 'APP-55231', clickId: req.clikgate.clickId });
});

// days later, when the account is approved:
clikgate.goal('account_opened', { clickId: application.clickId, reference: application.id, value: '2000000', currency: 'NGN' });
```

- **Fastify:** `await app.register(clikgatePlugin, { client: clikgate })` from `@clikgate/node/fastify`, then read `request.clikgate.clickId`.
- **Next.js 16+:** in `proxy.ts`, `export { clikgateProxy as proxy } from '@clikgate/node/next'`. Then read it with `getClickId(await cookies())`.
- **Without a framework:** `clikgate.clickIds.fromRequest(req)` and `clikgate.clickIds.persist(res, clickId)`.
- **The app's installation** (`Clikgate-Installation` header, for `identifyUser`): Express `req.clikgate.installation`, Fastify `request.clikgate.installation`, Next.js `getInstallation(await headers())` from `@clikgate/node/next`, and without a framework `installationFromRequest(req)` or `parseInstallationHeader(value)`. Each is `{ appId, installationId }` or `null`, and can be passed to `identifyUser` as `installation`, like the raw header.
- **From payment payloads** (Paystack, Flutterwave, Shopify, WooCommerce): `clikgate.clickIds.fromPaymentMetadata(payload)`.

### Consent before the click-ID cookie

A website visit without consent never gets credit for a sale. A click ID kept in a cookie follows a visitor across visits, so the SDK reads and writes the `_cg_<param>` cookie only when the visitor allowed attribution or doesn't need to:

- **By default (the edge rule):** the cookie is used when the web script marked it with `_cg_ok=1` (it does when the visitor allowed attribution), or when the visitor's country (`CF-IPCountry`, `CloudFront-Viewer-Country` or `X-Vercel-IP-Country`) is unknown or outside the EEA, the UK and Switzerland. Visitors elsewhere are handled exactly as before.
- **Your own consent banner, or consent required everywhere:** pass `consent`, a boolean or a function of the request.
- **Not affected:** a click ID in the query string (this request only, nothing stored) or in the `Clikgate-Click-Id` header (the web script already applied consent in the page).

```ts
const allows = (req) => req.cookies?.cookie_consent === 'all';           // however your banner stores it
app.use(clikgateMiddleware(clikgate, { consent: allows }));                // Express
await app.register(clikgatePlugin, { client: clikgate, consent: allows }); // Fastify
applyClikgate(request, response, { consent: allows });                     // Next.js proxy
getClickId(await cookies(), undefined, { consent, headers: await headers() }); // Next.js, reading it
clikgate.clickIds.fromRequest(req, { consent: allows(req) });             // without a framework
```

With `consent: true` the cookie is used, and the add-ons and `persist(res, id, { consent: true })` also write `_cg_ok=1`; with `false` it is neither read nor written (`persist` returns `false`). `cookieAllowed(req, consent)` and `edgeCountry(req)` give the same decision for your own code.

## Keep the click ID longer (Safari)

Safari, and every browser on iPhone, keeps a click ID saved by a script for up to 7 days (sometimes less). When your server saves it, it lasts as long as you choose, up to the browser's limit.

Add a `/cg/keep` route to your server and tell the web script about it with `data-server-endpoint="/cg/keep"`. When a click ID arrives in the page URL, the script makes one `POST` to that route, and your server sets the `_cg_<param>` cookie (30 days by default, `days` up to 400) plus a small `_cg_kept=s` marker, so goals report `keptBy: 'server_cookie'`.

- **Same server:** the route must be served by the same host as the website (the page's own origin, e.g. `https://shop.example.com/cg/keep`), not by another domain or subdomain. A cookie set by another host doesn't get the longer lifetime.
- **Readable by the page on purpose:** both cookies are not `HttpOnly`, because the web script reads them. They are `SameSite=Lax` and `Secure` (default `true` here; pass `secure: false` only for local `http://` development).
- **Locked down:** only a same-origin `POST` (`Sec-Fetch-Site: same-origin`, or an `Origin` equal to the request's host) with a valid click ID that matches the page URL's, is accepted. The web script calls the route only when the visitor allowed attribution or doesn't need to, and says so (`"attribution": "allowed"`); the route then also sets the `_cg_ok=1` consent marker. Without the statement (an older script) the visitor's country decides, as for the cookie; any other value is refused. Every answer is `Cache-Control: no-store, private` with an empty body; it never redirects, and the input is never echoed or logged. The cookie name comes from your configuration (`clickIdParam`, else `cgid`), never from the request.

```html
<script src="https://sdk.clikgate.com/v1/static/clikgate.js" data-web-key="cgw_live_…" data-server-endpoint="/cg/keep" async></script>
```

**Next.js (App Router):**

```ts
// app/cg/keep/route.ts
import { clikgate } from '@/lib/clikgate';
export const POST = clikgate.clickIds.keepRoute();            // or keepRoute({ days: 90 })

// proxy.ts (Next.js 16+; middleware.ts before): also keeps ?cgid=… from the query on any page
export { clikgateProxy as proxy } from '@clikgate/node/next';
export const config = { matcher: ['/((?!_next/|api/webhooks/).*)'] };
```

Without a client, `import { keepRoute } from '@clikgate/node/next'` and `export const POST = keepRoute()` uses the same parameter as the proxy (`clickIdParam`, else `CLIKGATE_CLICK_ID_PARAM`, else `cgid`).

**Express / Connect** (`app.all` so other methods get the route's own `405`; before or after `express.json()`, both work):

```ts
app.all('/cg/keep', clikgate.clickIds.keepRoute({ days: 90 }).express);
```

**Plain `node:http`:** `route.node(req, res)`. Any other framework: `route.handle({ method, headers, readBody })` returns `{ status, headers }`.

Then send what you know about how it was kept with the goal. `clickIds.context(req)` returns `{ clickId, keptBy, browserEngine, platform }`; the engine and platform are worked out from the `User-Agent` in the SDK (the User-Agent itself is never sent), and all three are allowed in private mode:

```ts
clikgate.goal('account_opened', { reference: application.id, ...clikgate.clickIds.context(req) });
```

`keptBy` is `server_cookie` (your server set the cookie), `script_cookie` (the web script did), `form` (the `Clikgate-Click-Id` header) or `null`; you can also pass `'payment_metadata'` or `'unknown'` yourself. `persist()` and the framework add-ons also write the `_cg_kept=s` marker.

## Money

- `value` is in **normal units** (₦2,000,000 is `'2000000'`, never kobo) and is always sent as a decimal string.
- It accepts a `string`, a `number` or a `bigint`. Pass strings like `'1500.50'` for exact values. A number with decimals works, but logs an `inexact_number` warning.

## Payment goals

A goal is **Standard** or **Payment** (`GoalKind.Standard` / `GoalKind.Payment`, set in the goal's settings in the
dashboard, never in the call). A Payment goal counts only when a trusted source confirms it, with the confirmed amount:

1. Your website or app **reports** it with the same `goal()` call, with `provider` and `reference` (never an amount).
   The result is `waiting` until the payment is confirmed.
2. Your server **confirms** it, right after its own verification with the gateway, in one of two ways:
   - send the Payment goal with the confirmed value: it is a trusted confirmation;
   - or pass the gateway's verified response to a helper below.

```ts
import { Provider } from '@clikgate/node';
// after your own verification with Paystack:
await clikgate.goals.send('order_paid', { reference: 'T123456', provider: Provider.Paystack, value: '7500', currency: 'NGN', clickId });
```

- `provider` is a `Provider` (every gateway in `GET /v1/payment-gateways`, plus `shopify`, `woocommerce` and
  `custom`). A provider key string works too, for a gateway added after your SDK release.
- `provider` and `reference` are required on a Payment goal (`422 payment_goal_needs_confirmation`, with `missing`,
  otherwise): the SDK can't check this itself, because the kind lives only in the goal's settings.
- With a `clickId` the goal counts at once. Without one, it is `waiting` until the website's or app's report arrives.
- A Payment goal needs a Starter plan or above (`PermissionError` `plan_feature_unavailable` on Free).

The helpers read the gateway's verified response. Call them **right after your own server has verified the payment
with the gateway**. Never pass data from the browser or the app. A helper sends only the reference, status, amount,
currency, time and `cg_click_id`. It never sends customer details, and it never needs your gateway key.

```ts
// Paystack: after your own GET /transaction/verify/{reference}
await clikgate.payments.fromPaystack(verifyResponse, { goal: 'order_paid' });
// Flutterwave: after your own GET /v3/transactions/{id}/verify
await clikgate.payments.fromFlutterwave(verifyResponse);
// Monnify: after your own GET /api/v2/transactions/{transactionReference}
await clikgate.payments.fromMonnify(statusResponse);
// Stripe: a PaymentIntent you retrieved, or the Checkout Session from a webhook you verified
await clikgate.payments.fromStripe(paymentIntent);

// Any other gateway, or a refund:
await clikgate.payments.confirm({ provider: Provider.Paystack, reference: 'T_ref_001', status: 'refunded', amount: '2500.00', currency: 'NGN' });
```

- Amounts are exact decimals, never floats: Paystack's `750000` kobo becomes `"7500"`.
- The helpers return `null` (and send nothing) when the response has no reference or no known status.
  `buildFromPaystack(...)` and the other builders return the body without sending it.
- **Always send the click ID:** put `cg_click_id` in the gateway's metadata when you start each payment, so the gateway's own confirmation names the click. A report from a website or an app then can't claim someone else's payment. The helpers read it for you; `clickId` (on `confirm` and as a helper option) passes one your server stored, and wins.
- `customerId` (on `confirm` and as a helper option): your customer ID for the customer who paid, the same ID you send to `identifyUser`, so repeat payments from the same customer are recognised and their first payment is counted once. 1-128 characters; refused in private mode (`PrivateModeFieldRejectedError` before sending, `422` from the API).
- Private mode allows every field these send.

## Webhooks

```ts
import { webhooks } from '@clikgate/node';
app.post('/webhooks/clikgate', express.raw({ type: 'application/json' }), (req, res) => {
  const event = webhooks.verify(req.body, req.get('Clikgate-Signature'), process.env.CLIKGATE_WEBHOOK_SECRET!);
  res.sendStatus(200);   // deliveries are at-least-once: dedupe on event.id
});
```

- Typed accessors read `event.data.object`: `asReferral()` (`referral.*`), `asReferrer()` (`referrer.*`),
  `asGoalEvent()` (`goal.completed`, `goal.reversed`), `asInstall()` (`install.*`), `asPayment()` (`payment.*`) and
  `asConversion()` (`conversion.*`), `asDeviceChange()` (`person.device_changed`), `asAlreadyReferred()`
  (`referral.already_referred`: the IDs of the attempt and the `winning_referral_id` and `winning_program_id` that got
  the credit), `asCustomerStatusChange()` (`customer.status_changed`), `asSegmentMembership()` (`segment.entered`,
  `segment.left`), `asFlowEntry()` (`flow.entered`, `flow.exited`), `asFlowConversion()` (`flow.converted`),
  `asFlowStepFailure()` (`flow.step_failed`), `asFlowAction()` (`flow.action`: what a flow's "Tell your server"
  step sends; never log its `details` or `customer_id`), `asUninstallCheckRequest()`
  (`installation.uninstall_check_requested`, see [Uninstalls reported by your server](#uninstalls-reported-by-your-server))
  `asPushCredential()` (`app.push_credentials_invalid`, see [Push sent by Clikgate](#push-sent-by-clikgate)) and
  `asSendRequestFailure()` (`send_request.failed`: a message for your own server that wasn't sent, and why). Each
  returns `null` for an event of another family, so the same handler
  can take every event. `event.data` stays the raw payload.
- `EventType` holds every event type as a string (`EventType.ReferralQualified === 'referral.qualified'`); `event.type`
  stays a plain string, so a type added later is never an error. `event.typed()` gives the same event as a union
  narrowed by `type`.
- Use `webhooks.verifyAny(body, header, [newSecret, oldSecret])` while you rotate your own secrets.
- Next.js route handlers: pass `await request.text()` as the body.

## Message signing

Your own server signs every in-app message before it can be published, and your apps show only messages your server signed. Not even Clikgate can add or change one. The formats and rules are in the [signing specification](https://github.com/clikgate/clikgate-sdks/blob/main/server/signing/SPEC.md); the signing code is built into this package, with no extra dependency.

**Turn it on** by setting the keys you created in Settings › In-app messages › Signing, where your app already reads `CLIKGATE_API_KEY`:

```bash
CLIKGATE_SIGNING_KEY=cgsk_live_…
CLIKGATE_SIGNING_BACKUP_KEY=cgsk_backup_…
CLIKGATE_SIGNING_TEST_KEY=cgsk_test_…
```

That's all. The client then connects out to Clikgate with your server API key, receives each signing request, applies your rules, signs here and sends the signature back. Nothing is opened for Clikgate to call in, and there is no route to write. Run it on as many servers as you like: each request is signed once. The connection never keeps your process alive, and `await clikgate.close()` stops it. Without keys, signing stays off and nothing changes.

```ts
const clikgate = new Clikgate();                                             // reads the keys from the environment
const clikgate = new Clikgate({ signing: { rules: './clikgate-signing.yaml' } });   // your own rules
```

**Serverless backends** (no long-lived process) use the signing route instead: Clikgate calls it with the request key shown once in Settings › Signing (`CLIKGATE_SIGNING_REQUEST_KEY`, `cgrk_…`), and requests without that key's signature are refused.

```ts
// Express: before express.json(), or with express.raw()
app.post('/clikgate/sign', clikgate.signing.handler().express);

// Next.js route handler (app/clikgate/sign/route.ts), or any runtime with Request and Response
export const POST = (request: Request) => clikgate.signing.handler()(request);

// A plain node:http server
http.createServer(clikgate.signing.handler().node);
```

Options, all in `signing: { … }`:

| Option | |
|---|---|
| `key`, `backupKey`, `testKey` | The keys in code, for example from your secrets manager: one key or a list (during a key change). When any is given, none of the `CLIKGATE_SIGNING_*_KEY` variables is read. |
| the same three | Key vault references instead of keys: `gcp-kms://projects/…/cryptoKeys/…`, `aws-kms://arn:aws:kms:…`, `azure-kv://vault/key/version`. The key never leaves the vault; the SDK signs in with what the process runs as (a service account file or the metadata server, AWS's usual credentials, an Azure managed identity or client secret). `vault` takes a function of your own instead. `await clikgate.signing.ready()` waits until vault keys are read. |
| `rules` | The path of your settings file (`clikgate-signing.yaml`), or the settings as an object. Default: `CLIKGATE_SIGNING_RULES`, else the built-in rules (no web domain allowed until you list one; app paths without parameters; no requests for a PIN, password or OTP; no phone numbers or other contact details). |
| `requestKey`, `allowedIps`, `trustedProxies` | For the signing route: the request key, the only addresses Clikgate may call from (`203.0.113.0/24`), and how many proxies of your own stand in front (for `X-Forwarded-For`). Default: `CLIKGATE_SIGNING_REQUEST_KEY`, `CLIKGATE_SIGNING_ALLOWED_IPS`, `CLIKGATE_SIGNING_TRUSTED_PROXIES`. |
| `approve` | For `mode: approval`: a function of the request that returns `request.approve(documentsSha256, approver?)`, `request.refuse(documentsSha256, approver?)` or `'pending'`. Keep each decision in your own tool with the `request.documents_sha256` the person saw, and answer with that stored hash: it counts only when it is the hash of the documents in front of the signer now, and a bare `'approved'` counts as pending. The settings file can name an approval webhook or approval links instead; `clikgate.signing.approvals.handler({ approver })` serves the review page for links, in the same three forms; put it behind your own sign-in and pass `approver` to name who is signed in. |
| `onDecision` | Called with every decision (request ID, status, reason codes, key IDs, publisher), for your own audit log. Never with message text. |
| `enabled` | `false` keeps signing off whatever is set. |

`handler()` can be mounted whether or not keys are set: with signing off it answers every POST `503 signing_off`.

When signing is on, the SDK logs one line once per process, even with the default logger, which otherwise shows warnings only:

```
Clikgate signing is on: live key njqwrd5z7c3fhqdz (secret key), backup key j4ifijqjvixs2b3h (secret key), test key 2hiyfhg5v3ttnvud (secret key); keys from the environment; rules built-in; mode rules; outgoing connection
```

Keys appear only as key IDs, never as keys, here and in every error, log line, `console.log` and `JSON.stringify` of the client. `clikgate.signing.status()` returns the same as an object.

**If the main key is lost or exposed**, revoke it with the backup key loaded. Apps stop trusting the main key with no app release, and this server signs with the backup key from then on. It can't be undone: put the backup key in `CLIKGATE_SIGNING_KEY` on your other signing servers.

```ts
const notice = await clikgate.signing.revoke('live');   // sent to Clikgate; notice.sent is false if it couldn't be
```

The notice names your organisation: the one you pass (`revoke('live', 'org_…')`), else `organization` of your settings, else the organisation of your API key as Clikgate reports it.

- Set-up problems throw `ConfigurationError` from the constructor, never later: `signing_key_invalid`, `signing_key_wrong_slot`, `signing_key_not_listed`, `signing_rules_invalid`, `signing_approval_not_set_up`, `signing_request_key_invalid`, `signing_allowed_ips_invalid`. A key vault key that can't be used is `signing_vault_unavailable`, from `ready()` and in the log. A message never contains a key.
- Rules catch harmful links, actions, requests for secrets and contact details. A misleading message that breaks no rule can still be signed: turn on `mode: approval` so a person on your team sees every message before your server signs it. A signature is good for a limited time, and Clikgate asks for a new one before it runs out: a renewal of what your server already signed, with nothing changed but its end date, is signed without asking a person again. Set `approval.renew_unchanged: false` in the signing settings to be asked for every renewal. When a message is ended, your server signs a notice that takes it away from phones only for a version it signed itself: the request must carry that signed message, and without it the answer is `withdrawal_not_proven`. At most `limits.withdrawals_per_hour` such notices are signed in an hour (60 when left out), and `approval.withdrawals: true` has a person see each one in approval mode.

## Messages your server sends

A flow's email and SMS steps ask **your own server** to send, through your own provider. Clikgate says who (your customer ID), what (the content) and when; this SDK fills your variables here, finds the address here, calls your send function and answers with a fixed word. Addresses, phone numbers, names and filled values never go to Clikgate. The API key needs the scope `messages:send`; a test key gets Test messages only.

**Push** can go two ways. Clikgate sends it, with the Apple and Firebase keys you upload (`clikgate.push`); or your own server does, with a send function for `push` like the ones below. Choose the second when you don't want Clikgate to hold your push keys.

```ts
import { Clikgate, outcome } from '@clikgate/node';
const clikgate = new Clikgate();

clikgate.messages.setVariables([{ name: 'first_name', description: "The customer's first name" }]);   // names only, never a value
clikgate.messages.onValues(async ({ customerId, needed }) => ({ first_name: (await db.customer(customerId)).firstName, unsubscribe_url: stopLink(customerId) }));
clikgate.messages.onContact(async ({ customerId, channel }) => (await db.customer(customerId)).email);

clikgate.messages.onSend('email', async (message) => {
  const { subject, html, text, headers } = message.email;   // filled; the values in html are escaped
  const answer = await mailer.send({ to: message.contact, subject, html, text, headers, idempotencyKey: message.id });
  if (answer.status === 429) return outcome.retry('rate_limited', 120);
  if (!answer.ok) return outcome.failed('provider_rejected');
});                                                          // nothing returned: accepted

clikgate.messages.connect();                                 // asks Clikgate for messages; no route, no open port
```

- **`connect()`** runs in the background of your web server or worker, on as many servers as you like: each message goes to one of them. Up to 5 messages are handled at the same time (`concurrency`). It doesn't keep a process alive by itself, and `await clikgate.close()` waits for the messages in hand.
- **What your send function returns:** nothing or `outcome.accepted()`; `outcome.skipped('customer_not_found' | 'no_contact' | 'opted_out')`; `outcome.failed('provider_rejected' | 'not_configured' | …)`; `outcome.retry('rate_limited' | 'provider_unavailable', seconds?)`. **Return `retry` only when it is certain that nothing was sent.** Returning `false`, throwing, or taking longer than `sendTimeout` is `failed` and never sent again: the provider may have taken the message.
- `message` has `id` (the same for every try of one message: use it as your provider's idempotency key), `customerId`, `contact`, `flowId`, `stepId`, `purpose`, `livemode` and the channel's content: `message.email` (`subject`, `fromName`, `html`, `text`, `providerTemplateId`, `templateData`, `headers` with `List-Unsubscribe`), `message.sms` (`text`) or `message.push` (`title`, `body`, `imageUrl`, `deepLink`, `appId`). Printed, it shows its ID and channel only.
- **Values:** texts and whole numbers. A missing value, one longer than 1,000 characters and one that holds a link (`https://…`, but also a bare `shop.com` or `192.0.2.7`) take the fallback your team wrote; without one the message is skipped. So do values that make a link together, or with the text next to them, and in an email's HTML a value that isn't in the text or in a quoted `alt` or `title` (in a comment, one that could end it). `unsubscribe_url` is an `https` address of your own.

**Provider connectors** are ready-made send functions, so you don't write the call to your provider yourself:

```ts
import { sendgrid, termii, fcm } from '@clikgate/node/connectors';
clikgate.messages.onSend('email', sendgrid({ apiKey: process.env.SENDGRID_API_KEY!, fromEmail: 'hello@shop.example', fromName: 'Shop' }));
clikgate.messages.onSend('sms', termii({ apiKey: process.env.TERMII_API_KEY!, sender: 'Shop', baseUrl: process.env.TERMII_BASE_URL! }));
clikgate.messages.onSend('push', fcm({ serviceAccount: process.env.FIREBASE_SERVICE_ACCOUNT!, onInvalidToken: ({ token }) => db.deleteToken(token) }));
```

| Channel | Connector | Options |
|---|---|---|
| Email | all four | `fromEmail`, `fromName?`, `replyTo?` |
| | `sendgrid` | `apiKey`, `region?` (`'eu'`) |
| | `brevo` | `apiKey` |
| | `ses` | `region`, `credentials?` (default: those of the place your server runs in), `configurationSet?` |
| | `smtp` | `host`, `port?`, `security?` (`'starttls'`, `'tls'`, `'none'`), `username?`, `password?` |
| SMS | `termii` | `apiKey`, `sender`, `baseUrl` (from your Termii dashboard), `channel?` (`'dnd'`) |
| | `infobip` | `apiKey`, `sender`, `baseUrl` |
| | `africasTalking` | `apiKey`, `username`, `sender?` |
| | `twilio` | `accountSid`, `authToken` (or `apiKey` and `apiKeySecret`), `sender` or `messagingServiceSid` |
| Push | `fcm` | `serviceAccount` (the JSON file), `onInvalidToken?` |
| | `apns` | `keyId`, `teamId`, `p8`, `topic`, `environment?` (`'sandbox'`), `onInvalidToken?` |

- They need `onContact`: one email address, one phone number **with its country code**, or one device token (or a list of up to 20).
- Each takes `timeout` (10 000 ms, at most 15 000). Wrong options throw `ConfigurationError` when the connector is made.
- A message is handed over once. `retry` is only answered when it is certain that nothing was sent; a connection lost after that is `failed`, so nobody gets a message twice.
- When a message isn't accepted, your log has one warning with the provider's status and code (`twilio: 400 21610`), never its text: that often repeats the recipient.
- `fcm` and `apns` are for push from your own server: the push keys stay with you. Your app finds the link to open in the data field `deep_link`, and the message's ID in `clikgate_message_id`.
- Delivery news: point your provider's webhook at your own server and call `reportDelivery`. SendGrid and SES return the message's ID as `clikgate_message_id`, Brevo as `X-Mailin-custom`, Infobip as `messageId`.
- A connector is a plain function, so you can wrap it: `onSend('sms', (message) => (message.contact.startsWith('+234') ? nigeria(message) : others(message)))`.

**Rich push.** When a flow's push step uses a rich push design (a countdown, a big picture, a progress bar, a carousel, buttons), `message.push.rich` holds the design's IDs and the values your server filled for it; it is `null` for a plain push. `fcm` and `apns` send it as a rich push by themselves: Android gets a data message for the app's rich push add-on when every Android device of the person can draw it (else the plain alert), and an iPhone gets the alert with the add-on's keys. With a send function of your own, `richPushData(message)` gives what the push carries:

```ts
import { richPushData } from '@clikgate/node';

clikgate.messages.onSend('push', async (message) => {
  const data: Record<string, string> = { clikgate_message_id: message.id };
  const rich = richPushData(message); // null for a plain push
  if (rich) Object.assign(data, rich.data); // the add-on's fields; send Android a data message only when rich.dataOnly
  // APNs: add rich.apns.aps to "aps", put rich.apns.cg in "cg", apns-collapse-id rich.collapseId
  await myPushService.send(message.contact, { title: message.push.title, body: message.push.body, data });
});
```

`message.push.title` and `body` stay the plain push, which every phone without the add-on shows. The values are the person's own: don't log them.


**Serverless backends** use the webhook route instead. Add a webhook endpoint for `send_request.created` only, and put its secret in `CLIKGATE_WEBHOOK_SECRET` (or pass `handler({ secret })`). Call `await clikgate.messages.declare()` once per deployment. Clikgate waits 10 seconds for the answer.

```ts
app.post('/clikgate/messages', clikgate.messages.handler().express);   // Express: before express.json()
export const POST = clikgate.messages.handler();                       // Next.js, or any runtime with Request and Response
http.createServer(clikgate.messages.handler().node);                   // a plain node:http server
```

If that endpoint gets other events too, verify them yourself and pass these on: `const answer = await clikgate.messages.handleEvent(event)`, then answer with its `status`, `headers` and `body`. Never give it an event you didn't verify.

**Opt-outs and delivery news:**

```ts
await clikgate.messages.optOut(user.id, 'email');            // your unsubscribe page, a "STOP" text; optIn() undoes it
const status = await clikgate.messages.getOptOuts(user.id);  // { email: true, sms: false, push: false }
await clikgate.messages.reportOptOuts([{ customerId: user.id, channel: 'sms', at: new Date('2026-03-01') }]);   // up to 500
await clikgate.messages.reportDelivery([{ id: message.id, status: 'delivered' }]);   // sent, delivered, opened, clicked, bounced, failed, unsubscribed
```

**`fill()`** is what messages are filled with, for your own use: `clikgate.messages.fill('<p>Hi {{first_name}}</p>', values, { format: 'html' })`. `format` has no default: `html` escapes the values; `text` and `line` (a subject) don't, so never put their result into HTML. It throws `MissingVariablesError` (`names`).

Options, all in `messages: { … }`: `variableStyle` (`'{{ }}'`, `'{ }'`, `'*| |*'` or `'% %'`: how variables are written in what your server gets; default `'{{ }}'`), `valuesTimeout` (2000 ms), `sendTimeout` (60 000 ms), `concurrency` (5).

- With [message signing](#message-signing) on, its rules also look at what is to be sent: content that asks for a PIN, password or OTP, or that leads to a web address that isn't one of your `web.domains` or `web.link_domains` (or a Clikgate link), is not sent (`content_refused`, `link_not_allowed`).
- The `send_request.failed` webhook says which message wasn't sent, and why (`event.asSendRequestFailure()`). It isn't tried again.
- A webhook delivery that comes twice, to one server or to two, is one message: Clikgate lets one attempt start it.
- The SDK never logs customer IDs, contacts, values or content, and it logs an error of your functions by its class name only.
- Examples: [your own send function](https://github.com/clikgate/clikgate-sdks/blob/main/server/node/examples/messages/own-send-function.mjs), [provider connectors](https://github.com/clikgate/clikgate-sdks/blob/main/server/node/examples/messages/connectors.mjs) and [SMTP](https://github.com/clikgate/clikgate-sdks/blob/main/server/node/examples/messages/smtp.mjs), with an unsubscribe page.

## Serverless

In a serverless function, call `await clikgate.flush()` before returning. Alternatively use `new Clikgate({ sendMode: 'sync' })` with `await clikgate.goals.send(…)`.

## Private mode

- With `privateMode: 'auto'` (the default), the SDK reads your organisation's setting from `GET /v1/server-sdk/config` and caches it for 10 minutes.
- When private mode is on, only `goal`, `clickId`, `code`, `reference`, `value`, `currency`, `provider`, `isFirst`, `occurredAt`, `consent`, `keptBy`, `browserEngine` and `platform` are sent, plus `label` (the API accepts it only when an Owner allows labels in private mode) and the three hashed identifiers (accepted only while an ad network destination matches by hashed email or phone). Anything else (`metadata`, emails, customer IDs, …) is refused **before sending** with `PrivateModeFieldRejectedError`, which names the field, never its value.
- References are redacted in logs.
- If the setting can't be loaded, the SDK assumes private mode is on.

## Links

```ts
const link = await clikgate.links.create({ destination_url: 'https://example.com/spring', og_title: 'Spring sale', og_image_url: 'https://example.com/og.png' });
link.warnings;          // e.g. [{ code: 'no_preview', … }]
link.domain_badge;      // 'premium' on ciz.to links

const result = await clikgate.links.update(link.id, { destination_url: 'https://example.com/summer' });
if (!result.applied) console.log('waiting for a second approver:', result.change_request.id);

for await (const l of clikgate.links.list({ status: 'active' })) console.log(l.short_url);

// Filter by your own link metadata (sent as metadata[seller_id]=sel_ada); analytics take it too.
for await (const l of clikgate.links.list({ metadata: { seller_id: 'sel_ada' } })) console.log(l.metadata);
const ada = await clikgate.api.analytics.analyticsSummary({ from: '2026-10-01T00:00:00Z', to: '2026-11-01T00:00:00Z', metadata: { seller_id: 'sel_ada' } });
```

- With a `cg_test_` key, links use `dev.ciz.to`. Their destination may be one of Clikgate's test pages: `clikgate-test:inspect`, `clikgate-test:checkout`, `clikgate-test:app-open` or `clikgate-test:store`.
- A locked link throws `LinkLockedError`.
- `links.create` and `links.update` take `LinkCreateParams` / `LinkUpdateParams` (the API's fields, typed); plain
  objects still work. `Link` has every field of the API's link.
- `links.archive(id)`, `links.pause(id)`, `links.resume(id)` and `links.getByReference('order-1001')` return the link.
- `clicks.get(clickId)` returns one click: the click's time, link, campaign, country and device type, and whether it looks like a bot.

## Referrals

```ts
const referrer = await clikgate.referrals.getOrCreateReferrer(programId, { customerId: user.id, displayName: user.firstName });
referrer.code; referrer.url; referrer.created;          // created: true when it was just made
const existing = await clikgate.referrals.findReferrer(programId, { code: 'ADA42' });   // null when there is none

for await (const referral of clikgate.referrals.list({ programId, status: 'qualified' })) {
  console.log(referral.referee.customerId, referral.reward_snapshot?.referrer?.amount);
}
await clikgate.referrals.completeStep(referralId, { goal: 'first_order', occurredAt: order.paidAt, value: '1500.50', currency: 'NGN' });
await clikgate.referrals.qualify(referralId, { reason: 'Checked by support' });         // or disqualify
const jobs = await clikgate.referrals.importReferrers(programId, [{ customerId: 'user-42', externalCode: 'ADA-OLD' }]);
await clikgate.referrals.blockReferrer(referrer.id, { reason: 'Fake installs' });       // unblockReferrer, updateReferrer

// Your organisation's default programme, without its ID (it covers your website and every app)
const mine = await clikgate.referrals.getOrCreateDefaultReferrer({ customerId: user.id, appId: 'app_01J…' });

// Programmes: archive (never deleted), restore (comes back paused), pause, resume, make the default
const program = await clikgate.referrals.archiveProgram(programId);
await clikgate.referrals.restoreProgram(programId);
await clikgate.referrals.resumeProgram(programId);                                       // or pauseProgram
await clikgate.referrals.makeDefaultProgram(programId);                                  // { appId } for one app's default
```

- **The default programme.** Every organisation has a default programme in Live and one in Test (`is_default`). It
  covers your website and every app. `getOrCreateDefaultReferrer` puts the referrer in it; with `appId`, that app's
  own default programme is used when it has one, and the referrer's link opens that app (`getOrCreateReferrer` takes
  `appId` too). A new referrer in a paused or archived programme is a `ConflictError` (`program_paused`,
  `program_archived`), and so is `no_destination` while your organisation has neither a website nor an app; an app
  that isn't in the programme is an `InvalidRequestError` (`unknown_app`).
- **Programmes.** `archiveProgram` keeps the programme's links and codes working, takes no new referrers or referrals,
  and lets in-flight referrals finish. The default (your organisation's or an app's) can't be archived
  (`ConflictError`, `default_program`): make another programme the default first. `restoreProgram` brings it back
  paused. Each returns a `ReferralProgram` with `is_default`, `default_for_app_id`, `locked` (the plan doesn't include
  referrals), `archived_at` and `qualification` (`null` while no rule is set: referrals are recorded but never
  qualify, and `qualify` is a `ConflictError`, `qualification_not_set`).
- **One new user, one programme.** A new user is credited in the first programme whose link or code they used. A later
  attempt in another programme is a referral with status `already_referred`, plus `winning_referral_id` and
  `winning_program_id`; it earns nothing. An existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically.

- `getOrCreateReferrer` options: `code` is your own Clikgate code for a new referrer instead of a generated one. It is
  3-32 letters, digits, `-` or `_`, stored as you send it, and unique in your organisation ignoring case. A code
  that is taken is a `ConflictError` (`409 code_taken`); a bad format is an `InvalidRequestError` (`422 invalid_code`),
  and so is a code that ends in a hyphen and one letter, such as `ADA-w`, which is kept for share links (`422 reserved_link_ending`). `externalCode` (2-64 characters)
  is an extra code from an older referral system that keeps working alongside the Clikgate code. Both apply only when
  the referrer is created: an existing referrer is returned unchanged. `updateReferrer(id, { externalCode })`
  replaces the extra code later; the Clikgate `code` can't be changed.
- Results are typed (`Referrer`, `Referral`, `ReferralProgram`, `RewardInfo`, `Job`) with the API's keys. The SDK adds `customerId` next
  to `customer_user_id` on referrers and on a referral's `referrer` and `referee`.
- Reward sides keep `amount_minor` (minor units) and gain `amount`, the same value in normal units as a decimal string
  with the currency's digits (`50000` NGN is `"500.00"`, `1500` JPY is `"1500"`). Clikgate never pays rewards.
- `importReferrers` sends 1000 rows per request and returns one job per request.

## Custom referral codes

```ts
// A code for a person (your customer ID), a partner or a campaign, with its own short link and QR code
const code = await clikgate.referralCodes.create({
  programId,
  owner: { type: 'person', customerId: user.id, displayName: user.firstName },
  code: 'LAGOSFAIR',                                    // or generate: true for an 8-character code
  validUntil: new Date('2027-02-01T00:00:00Z'),
  maxUses: 500,
  platforms: ['ios', 'android'],
  countries: ['NG'],
});
code.url; code.qr_path; code.locked;                     // locked: true after the first use

const check = await clikgate.referralCodes.check('LAGOSFAIR');   // { available, reason, suggestions }
const { code: free } = await clikgate.referralCodes.suggest();   // one free 8-character code

for await (const c of clikgate.referralCodes.list({ programId, origin: 'custom', status: 'active' })) {
  console.log(c.code, c.uses, c.stats?.confirmed_revenue);
}
await clikgate.referralCodes.update(code.id, { maxUses: 1000, validUntil: null });   // null clears
await clikgate.referralCodes.disable(code.id);                                        // or enable
```

- **Owners.** `{ type: 'person', customerId, displayName? }` (found or made as a referrer of the programme),
  `{ type: 'person', referrerId }`, `{ type: 'partner', partnerId }`, `{ type: 'campaign', name }` (a new campaign
  owner) or `{ type: 'campaign', referrerId }`. Customer IDs only: an owner is never found by email or phone, and
  customer IDs and display names are never logged.
- **Codes.** Pass a `code` (4-20 letters and digits; kept in upper case) or `generate: true`. A code in use is a
  `ConflictError` (`code_taken`, with 3 free codes in `error.raw.suggestions`). `code` and `programId` change only
  before the first use (`code_locked`); the programme's own codes (`origin: 'program'`) are listed but read-only
  (`program_code_read_only`). A disabled code answers like an unknown code; codes are never deleted.
- Custom referral codes must be turned on for your organisation (else a `PermissionError`,
  `custom_referral_codes_unavailable`). Too many new codes in one day is a `RateLimitError` (`daily_code_limit`).

## Creator programme: decisions and rewards

```ts
import express from 'express';
import { webhooks, EventType, RejectReason, DeliveryFailReason } from '@clikgate/node';

app.post('/webhooks/clikgate', express.raw({ type: 'application/json' }), async (req, res) => {
  const event = webhooks.verify(req.body, req.get('Clikgate-Signature'), process.env.CLIKGATE_WEBHOOK_SECRET!);

  const earning = event.asCreatorCommission();             // partner_earning.* (null for other events)
  if (earning && event.type === EventType.PartnerEarningDecisionNeeded) {
    if (await kycPassed(earning.customer_id)) await clikgate.creatorProgramme.approve(earning.program_id, earning.id);
    else await clikgate.creatorProgramme.hold(earning.program_id, earning.id, { days: 30, reasonCode: RejectReason.Other, note: 'Waiting for KYC' });
  }

  const reward = event.asCreatorReward();                  // partner_reward.*
  if (reward && event.type === EventType.PartnerRewardDeliveryRequested) {
    const user = reward.external_user_id ?? (await findUserByCreatorEmail(reward.partner?.email));
    if (!user) await clikgate.creatorProgramme.markDeliveryFailed(reward.program_id, reward.earning_id, { reason: DeliveryFailReason.UserNotFound });
    else {
      const grant = await grantOnce(reward.idempotency_key!, user, reward.reward_key!, reward.quantity ?? 1);   // give it once per key
      await clikgate.creatorProgramme.markDelivered(reward.program_id, reward.earning_id, { reference: grant.id });
    }
  }
  res.sendStatus(200);
});

await clikgate.creatorProgramme.linkUser(programId, partnerId, { externalUserId: user.id });   // or unlinkUser
for await (const e of clikgate.creatorProgramme.listEarnings(programId, { status: 'awaiting_decision' })) console.log(e.id);
```

- **Decisions:** `approve`, `reject` and `reverse` (a `reasonCode` from `RejectReason` and an optional `note`, up to
  300 characters, that creators never see), `hold` (1 to 90 more days, at most 90 extra in all, else `422
  hold_extension_limit`). Clikgate's own checks come first (`409 clikgate_checks_flagged`); an approved earning is
  reversed, not rejected (`409 earning_approved_use_reverse`); after an earning is paid or its reward given, `reverse`
  is `409 settled_use_adjustment`: use `addStatementAdjustment(programId, partnerId, { month: '2026-12', text })` instead.
- **Delivery:** `markDelivered` (idempotent), `markDeliveryFailed` (`DeliveryFailReason`), `retryDelivery` (the same
  `idempotency_key` again) and `markGiven` for a reward given by hand. Without a linked user the reward event carries
  the creator's `partner` (`id`, `code`, `display_name`, `email`) for your server to match.
- **Settings:** `getDecisionSettings` / `updateDecisionSettings` (`decisionMode` `manual`, `automatic` or `business`,
  `decisionTimeoutDays`, `decisionTimeoutAction`, `deliveryOverdueHours`), `getMilestones` / `updateMilestones`
  (replaces the list; `[]` removes them all). Also `getLinkedUser` and `listStatementAdjustments(programId, partnerId,
  '2026-12')`.
- **Events:** `asCreatorReward()` (`partner_reward.*`), `asCreatorCommission()` (`partner_earning.*`),
  `asCreatorUserLink()` (`partner.user_linked` / `partner.user_unlinked`), `asCreator()` (other `partner.*`) and
  `asCreatorMilestone()` (`partner_milestone.reached`).
- **Reads:** `listEarnings` / `listEarningsPage` (status or the work lists `awaiting_decision`, `waiting_for_link`,
  `delivery_failed`, `delivery_overdue`), `listCreators` / `listCreatorsPage`, `getCreator`, and `addCreator` with an
  optional `externalUserId`. `createTestReward(programId)` (test key) makes a test in-app reward to try it all.
- API keys need the `partners` scope, plus `partners:decide` for decisions, delivery, links and adjustments; creator
  rewards automation must be turned on for your organisation (else `creator_rewards_automation_unavailable`). External
  user IDs, emails and notes are never logged. Clikgate records; you give: nothing here moves money.

## Privacy, people, installs and codes

```ts
await clikgate.privacy.createRequest({ type: 'erasure', subjectType: 'customer_user', subjectId: user.id });
const person = await clikgate.people.get('per_01J…');
for await (const p of clikgate.people.search('Ada')) console.log(p.id, p.label);       // the text is sent in the body
await clikgate.people.setLabel(person.id, 'Ada (VIP)');
const install = await clikgate.installs.getByCustomer(user.id, { appId: 'app_01J…' });  // or getByInstallation
const redemption = await clikgate.codes.redeem({ externalId: 'POS-991', code: 'ADA42', channel: 'pos', agentId: 'agent-9' });
```

## Uninstalls reported by your server

Your server already sends pushes with its own Apple push key and Firebase service account. When Apple or Firebase
answers that a device is gone, the app was uninstalled: tell Clikgate. No push key or device token goes to Clikgate,
and no method takes one. Store the installation ID next to each device token: read the `Clikgate-Installation` header
(`installationFromRequest(req)`) on the call where your app registers its push token.

```ts
import { installations } from '@clikgate/node';

// After each push your server sends
if (installations.pushResultFromApns(res.status, body) === 'unregistered') {
  await clikgate.installations.reportUninstalled(installationId, { appId, provider: 'apns' });
}
const result = installations.pushResultFromFcm(error?.code);   // null or '' is delivered
if (result === 'unregistered') await clikgate.installations.reportUninstalled(installationId, { appId, provider: 'fcm' });

// Clikgate asks about installations your pushes don't reach (answer before respond_by)
const request = event.asUninstallCheckRequest();   // installation.uninstall_check_requested
if (request) {
  const { results } = await clikgate.installations.reportPushResults(
    request.installations.map((i) => ({ appId: request.app_id, installationId: i.installation_id, result: 'still_installed', provider: 'fcm', checkRequestId: request.id })),
  );
  console.log(results.map((r) => r.outcome));   // applied, duplicate, stale, unknown_installation, route_off
}
const checked = await clikgate.installations.getCheckRequest('ucr_01J…');   // status, answered_count, installations

// Turn the routes on or off for one app (only what you give changes), and see what arrived
await clikgate.installations.updateUninstallTracking(appId, { enabled: true, serverReports: true, serverCheckRequests: true, clikgatePush: 'off' });
const tracking = await clikgate.installations.getUninstallTracking(appId);   // routes, last_report_at, answer_rate_7d
```

- `reportUninstalled`, `reportStillInstalled` and `reportNoPushToken(installationId, { appId, checkRequestId? })` send
  one result and return its outcome; `reportPushResults(items)` sends up to 500 (the SDK never splits a batch).
  `observedAt` (when the provider answered) is a `Date` or an RFC 3339 string; unset, it is now.
- `pushResultFromApns(status, body?)`: `200` is `delivered`, `410` with reason `Unregistered` is `unregistered`.
  `pushResultFromFcm(error?)` takes the error code (`UNREGISTERED`, `NOT_FOUND`,
  `messaging/registration-token-not-registered`) or the FCM HTTP v1 error body. Anything else is `other`
  (`PushResult.Other`): never report it.
- The same uninstall reported again is `duplicate`, never a second uninstall; `Install.uninstall_source` says which
  route saw it (`clikgate_push` or `server_report`). The API key needs the `installs:write` scope.
- No items, an empty `installationId` or `appId` (`invalid_argument`) and more than 500 items (`too_many_items`) throw
  `InvalidRequestError` before anything is sent. The SDK never logs installation IDs or puts them in its errors.

## Push sent by Clikgate

This is one of two ways to send push. When you don't want Clikgate to hold your push keys, your own server sends it: see [Messages your server sends](#messages-your-server-sends).

Let Clikgate send your app's flow push messages. Upload the app's Apple push key (`.p8`) or Firebase service account
once, then turn sending on. The same keys serve Clikgate's uninstall checks (`clikgatePush` in
`updateUninstallTracking`); the two switches are separate. The keys are encrypted at rest and never returned, and the
SDK never logs them, the service account or a device token, or puts them in its errors.

```ts
import { readFileSync } from 'node:fs';
import { PushProvider } from '@clikgate/node';

// Upload the keys (each replaces the app's stored key for that provider)
await clikgate.push.setApnsCredentials(appId, { keyId, teamId, topic: 'com.shop.app', p8: readFileSync('AuthKey.p8', 'utf8') });
await clikgate.push.setFcmCredentials(appId, { projectId: 'shop-prod', serviceAccountJson: readFileSync('service-account.json', 'utf8') });

// Check a key with one silent push to your own test device
const test = await clikgate.push.testCredentials(appId, { provider: PushProvider.Fcm, token: testDeviceToken });
console.log(test.result, test.provider_reason);   // accepted, unregistered, bad_token, auth_error, rate_limited, error

// Turn sending on, and see the switches, the keys and the last 7 days
await clikgate.push.updateSending(appId, { clikgateSends: true });
const status = await clikgate.push.getSendingStatus(appId);   // can_turn_on, credentials, devices_with_token, last_7_days

const { data: keys } = await clikgate.push.listCredentials(appId);   // provider, status, last_error; never the key
await clikgate.push.deleteCredentials(appId, PushProvider.Apns);

// Delivery counts per push step of a flow
const { data: steps } = await clikgate.flows.pushResults('flw_01J…');   // or { stepId }
for (const step of steps) console.log(step.step_id, step.delivered, step.failed_by_reason);

// Apple or Firebase refused the stored key: upload a new one
const refused = event.asPushCredential();   // app.push_credentials_invalid
if (refused) console.log(refused.provider, refused.last_error, event.data.provider_reason);
```

- `setApnsCredentials(appId, { keyId, teamId, topic, p8, environment? })`: `topic` is the app's bundle ID and
  `environment` is `production` or `sandbox` (unset: `production` for live keys, `sandbox` for test keys).
  `setFcmCredentials(appId, { projectId, serviceAccountJson })` takes the service account file's text or the parsed
  file, sent as given. Both return the stored `PushCredential` (`status` `untested`, `valid` or `invalid`).
- `updateSending(appId, { clikgateSends })` sends only the settings you give and returns the stored
  `PushSendingSettings`. Turning it on needs a stored key that isn't marked invalid, or the API answers
  `push_credentials_missing`. Turning it off keeps the keys; device tokens are deleted 30 days after both switches
  are off (`tokens_delete_at`).
- `testCredentials(appId, { provider, token, validateOnly? })`: `validateOnly` (Firebase only) asks Firebase to check
  the push without delivering it. `result` and `provider` are plain strings, so a value added later works.
- `getSendingStatus` needs the `apps:read` scope, `flows.pushResults` `flows:read`, and the other methods
  `apps:manage`. An empty `appId`, `flowId`, `provider`, `token`, `keyId`, `teamId`, `topic`, `p8`, `projectId` or
  `serviceAccountJson`, no setting in `updateSending`, or a `clikgateSends` that isn't a boolean throws
  `InvalidRequestError` (`invalid_argument`) before anything is sent. The API's refusals `invalid_apns_key`,
  `topic_mismatch`, `invalid_service_account` and `validate_only_not_supported` are `InvalidRequestError`s too; an
  unknown app, flow or stored key is a `NotFoundError`.

## Cart events from your server

```ts
await clikgate.carts.reportEvents({
  customerId: user.id,   // or clickId when there is no customer ID (and in private mode)
  events: [{ eventId: 'cart-7f3a9c21', type: 'add_to_cart', productId: 'sku_123', quantity: 2, unitAmountMinor: 450000, currency: 'NGN' }],
});
```

- They go where the website's cart events go: the Customer Trail, the customer's cart and the flows that start on cart
  events. Cart events are never goals, never charged and never on a meter.
- `type` is `add_to_cart`, `remove_from_cart`, `cart_viewed` or `checkout_started`; `productId` is needed for
  `add_to_cart` and `remove_from_cart`. At most 50 events; `eventId` (8 to 64 letters, digits, `-` or `_`) makes a
  resend safe. `occurredAt` defaults to now; events older than 7 days are dropped.
- The answer (`CartEventsResult`) has `accepted`, `duplicates`, `dropped` and `not_stored` (why nothing was stored:
  `cart_signals_off`, `no_person`, `unknown_person`, `consent_denied`). Pass `consent` as on goals. The API key needs
  `conversions:write`. The SDK never logs the customer ID.

## Customers and segments

The Customer Trail, by your own customer ID (the one you identify users with): how each customer first arrived, what
they did since and what they have paid so far (confirmed payments only). Segments are groups of customers defined by
rules; membership updates by itself. Growth plan and above.

```ts
const customer = await clikgate.customers.get(user.id);          // the ID is sent in the body, never in a URL
console.log(customer.status.name, customer.paid_so_far, customer.first_arrived_from.channel, customer.segments);

for await (const c of clikgate.customers.list({ filters: { status: ['repeat'], first_seen_from: '2026-09-01' }, sort: '-paid_minor' })) {
  console.log(c.customer_id, c.confirmed_payments);
}

const timeline = await clikgate.customers.timeline(user.id, { limit: 50 });   // newest first
const older = await clikgate.customers.timeline(user.id, { before: timeline.next_cursor! });

await clikgate.customers.setAttributes(user.id, { plan: 'gold', orders_this_year: 3, trial_source: null });  // null removes one
const deletion = await clikgate.customers.delete(user.id);       // trail, attributes and segment memberships
await clikgate.customers.getDeletion(deletion.id);

const segment = await clikgate.segments.create({
  name: 'Ready to buy again',
  rules: { match: 'all', conditions: [{ type: 'status', values: ['first_time_buyer'] }, { type: 'goal', goal_key: 'added_to_cart', when: { type: 'last_days', days: 30 } }] },
});
const { data: segments, limit, used } = await clikgate.segments.list();
for await (const member of clikgate.segments.members(segment.id)) console.log(member.customer_id, member.joined_at);
const summary = await clikgate.segments.summary(segment.id);    // size history, joined and left, where it is used
await clikgate.segments.update(segment.id, { description: null });
await clikgate.segments.delete(segment.id);
```

- **Attributes:** up to 50 per customer; names like `plan` (`^[a-z][a-z0-9_]{0,39}$`), values text (up to 100
  characters), numbers or true/false. The API refuses (`InvalidRequestError`, code `attribute_not_allowed`) values
  that look like an email address, a phone number, a BVN or NIN, a card or bank account number, and names such as
  `name`, `first_name`, `email`, `phone`, `address`, `bvn` or `dob`. Never store names or contact details.
- `segment.size` is always the exact number, 0 to 9 too (`size_text` says it in words: "3 customers now");
  `membersPage(...).total` is exact as well.
- Webhooks: `event.asCustomerStatusChange()` (`customer.status_changed`) and `event.asSegmentMembership()`
  (`segment.entered`, `segment.left`) give the customer ID, the status or segment ID and the time. `customer_id` is
  `null` once the customer was deleted.
- Errors: `PermissionError` with `customer_trail_unavailable` or `segments_unavailable` while the feature is off for
  your organisation, and `segment_limit_reached`; `NotFoundError` with `customer_not_found`; `ConflictError` with
  `segment_in_use`.

### Tags, manual groups and exports

```ts
const tagged = await clikgate.customers.setTags(user.id, { add: ['vip'], remove: ['trial'] });   // tagged.tags
const { data: tags } = await clikgate.customers.listTags();      // [{ tag, customers, customers_text }], most used first
for await (const c of clikgate.customers.list({ filters: { tag: ['vip'] } })) console.log(c.customer_id);

const group = await clikgate.segments.create({ name: 'Beta testers', kind: 'manual' });          // no rules
const change = await clikgate.segments.addMembers(group.id, [user.id, otherUser.id]);           // up to 1000 IDs
console.log(change.changed, change.unchanged, change.not_found, change.size_text);
await clikgate.segments.removeMembers(group.id, [user.id]);

import { ExportColumn } from '@clikgate/node';
const csv = await clikgate.customers.export({
  viewId: 'ctv_01J…',
  filters: { status: ['repeat'], tag: ['vip'] },
  columns: [ExportColumn.CustomerId, ExportColumn.Status, ExportColumn.PaidSoFarMinor, ExportColumn.Currency],
});
await fs.promises.writeFile('repeat-customers.csv', csv);
```

- **Tags:** up to 50 per customer, 40 characters each (letters, digits, spaces and `-_.:`). The API refuses tags that
  look like an email address, a phone number or another contact detail (`InvalidRequestError`, `tag_not_allowed`).
- **Manual groups** (`kind: 'manual'`) have no rules; your server adds and removes people by customer ID. A rules
  segment answers `ConflictError` (`not_a_manual_group`). IDs not in the Customer Trail are counted in `not_found`.
- **Tag filter:** `filters.tag` (up to 20 tags) finds the customers with any of them, compared without case, in
  `list`, `listPage` and `export`. `listTags()` gives up to 200 tags in use; `customers` is `null` under 10.
- **Exports** return the CSV text. `ExportColumn` lists every column (generated from the API's column list); an
  unknown or repeated column is `InvalidRequestError` (`invalid_columns`). Every export is recorded in your
  organisation's audit log.
- Errors: `InvalidRequestError` with `invalid_tag`, `tag_not_allowed`, `no_tags`, `too_many_tags`,
  `invalid_columns` or `manual_group_rules`; `ConflictError` with `not_a_manual_group`. `KnownErrorCode` lists them.

## Question answers

What people answered in the question blocks of your in-app messages: choices, ratings 1 to 5, short text (masked) and
skips.

```ts
for await (const answer of clikgate.questionAnswers.list('iam_01J…', { questionId: 'q_size' })) {
  console.log(answer.option_ids, answer.rating, answer.customer_id);   // newest first
}
const page = await clikgate.questionAnswers.listPage('iam_01J…', { limit: 200 });
for await (const a of clikgate.questionAnswers.lookup(user.id, { messageId: 'iam_01J…' })) console.log(a.question_id);   // one customer's answers
const firstPage = await clikgate.questionAnswers.lookupPage(user.id, { limit: 50 });   // next: { startingAfter: firstPage.next_cursor }

const summary = await clikgate.questionAnswers.summary('iam_01J…');
for (const q of summary.questions) {
  console.log(q.question_id, q.responses_text, q.average_rating, q.options.map((o) => `${o.option_id}: ${o.count_text}`));
}
await fs.promises.writeFile('answers.csv', await clikgate.questionAnswers.export('iam_01J…'));
```

- Groups of 1 to 9 people are `null` and shown as "Fewer than 10"; a number hidden only so that a small group can't
  be worked out by subtraction has `withheld: true` ("Hidden"). Answers from people Clikgate doesn't know are counted
  apart, as totals only (`anonymous`).
- `text` is masked (`[phone]`, `[email]`, `[number]`) and `null` when your key may not see it. The CSV's `text`
  column is filled only for Owners and Admins.
- Errors: `PermissionError` with `question_blocks_unavailable` while question blocks are off for your organisation
  (`tap_to_reveal_unavailable` for the Reveal block, from `api.*` in-app message calls); `InvalidRequestError` with
  `private_mode` for `lookup` in private mode, and `invalid_cursor` for a cursor the API can't read.

## Flows, website messages, discount codes and customer imports

Flows are journeys people move through (waits, messages, splits, actions); website messages are the bars, pop-ups,
corners and inline messages the web script shows on your website. Build both in the dashboard; from your server, add
people, publish, pause and read the results. Both need the plan that includes them.

```ts
// People in flows, by your own customer IDs (1 to 10,000 per call; sent in the body, never logged)
const added = await clikgate.flows.addPeople('flw_01J…', [user.id]);
console.log(added.accepted, added.unknown);
await clikgate.flows.addSegment('flw_01J…', 'seg_01J…');
await clikgate.flows.removePeople('flw_01J…', [user.id]);

for await (const flow of clikgate.flows.list({ status: 'live' })) console.log(flow.name, flow.people_in_flow_text);
const check = await clikgate.flows.check('flw_01J…');
if (check.ok) await clikgate.flows.publish('flw_01J…', { movePolicy: 'stay', note: 'Shorter wait' });

const results = await clikgate.flows.results('flw_01J…', { from: '2026-11-01', to: '2026-11-30' });
console.log(results.totals.converted, results.totals.hidden, results.lift?.verdict);
const map = await clikgate.flows.performance('flw_01J…');           // every step and arrow
const { tests } = await clikgate.flows.abTests('flw_01J…');
const byCountry = await clikgate.flows.breakdown('flw_01J…', 'country');
await fs.promises.writeFile('flow.csv', await clikgate.flows.export('flw_01J…', { report: 'steps' }));

// Website messages
const message = await clikgate.websiteMessages.create({ name: 'Free delivery bar', format: 'top_bar', content: { blocks: [] } });
await clikgate.websiteMessages.publish(message.id);
const stats = await clikgate.websiteMessages.results(message.id);
console.log(stats.totals.views, stats.totals.click_rate, stats.verdict);
const checks = await clikgate.websiteMessages.checks(message.id);     // ready, problems: path, code, message, severity
for await (const m of clikgate.websiteMessages.list({ q: 'delivery' })) console.log(m.name);

// Discount codes a flow step gives out, each once
const list = await clikgate.discountCodeLists.create({ name: 'December 10% off', lowCodesAlert: 50 });
const upload = await clikgate.discountCodeLists.addCodes(list.id, codes);
console.log(upload.added, upload.duplicates, upload.refused_rows);   // row numbers, never codes

// Your existing customers and their past payments
const imp = await clikgate.customerImports.importRows([
  { customer_id: user.id, customer_since: user.createdAt, payments: [{ amount_minor: 250000, currency: 'NGN', paid_at: order.paidAt }] },
]);
console.log((await clikgate.customerImports.get(imp.id)).processed_rows);
```

- Every count of people is `null` when it is 1 to 9 ("Fewer than 10"), or when it is hidden so that a small group
  can't be worked out by subtraction ("Hidden"); `hidden` maps each such field to `fewer_than_10` or `withheld`, and
  the `*_text` fields give the words to show.
- `from` and `to` are days (`'YYYY-MM-DD'` in your organisation's time zone, or a `Date`, whose UTC day is sent); the
  default is the last 30 days. Breakdown categories: `source`, `campaign`, `partner`, `agent`, `segment`, `platform`,
  `app_language`, `country`, `has_app`, `paid_before`, `customer_kind`.
- **One version of a flow:** `versionId` (`flv_…`, from `flows.versions`) in `results`, `performance`, `abTests`, `breakdown` and `export`,
  e.g. `flows.abTests(flowId, { versionId })`. In `abTestBreakdown` it comes after the request options:
  `flows.abTestBreakdown(flowId, stepId, 'platform', {}, { versionId })`. The default is every version.
- Also: `flows.get`, `create`, `update`, `archive`, `approve`, `reject`, `pause`, `resume`, `duplicate`, `versions`,
  `getVersion`, `restoreVersion`, `removeEveryone`, `abTestBreakdown`, `pickAbTestWinner`;
  `websiteMessages.listPage`, `get`, `update`, `archive`, `versions`, `checks`, `approve`, `reject`, `pause`, `end`,
  `duplicate`, `pickWinner`, `abBreakdown`; `discountCodeLists.list`, `get`, `update`, `delete`;
  `customerImports.list`.
- The SDK never logs customer IDs, discount codes, imported attributes or payments, or CSV contents.
- Errors: `PermissionError` with `flows_unavailable`, `website_messages_unavailable`, `publish_not_allowed` or
  `plan_required`; `ConflictError` with `flow_not_live`, `flow_not_manual`, `flow_not_paused`, `live_flow_limit` or
  `not_waiting_for_approval`; `InvalidRequestError` with `people_missing`, `period_invalid`, `period_too_long`,
  `too_many_codes` or `attribute_not_allowed`.

## Errors

Every error extends `ClikgateError`, with `code`, `httpStatus`, `requestId` and `param`:

| Error | When |
|---|---|
| `AuthenticationError` | 401 |
| `PermissionError` | 403: `plan_limit_reached` and `plan_feature_unavailable` (`requiredPlan`), `test_link_limit_reached` (`limit`), `cli_scope`, … |
| `InvalidRequestError` | 4xx and local validation: `invalid_value`, `invalid_provider`, `unknown_provider`, `domain_mode_mismatch`, `test_destination_not_allowed` (`allowed`, `docUrl`), … |
| `PrivateModeFieldRejectedError` | private mode refused a field (`field`) |
| `NotFoundError` | 404 |
| `ConflictError` / `LinkLockedError` | 409 |
| `IdempotencyError` | 409 `idempotency_*` |
| `RateLimitError` | 429, with `retryAfter` |
| `ServerError` | 5xx |
| `NetworkError` / `TimeoutError` | the connection failed, or timed out |
| `SignatureVerificationError` | webhook verification failed |
| `MissingVariablesError` | `messages.fill()`: variables without a value or a fallback (`names`) |
| `ConfigurationError` | thrown by the constructor |

- **Retries:** network errors, timeouts and HTTP 429, 500, 502, 503 and 504 are retried up to `maxRetries` (default 3), with full-jitter backoff and `Retry-After`.
- **No double counting:** each goal call sends a random `Idempotency-Key`, reused across its retries, and the API ignores a second event with the same goal and reference, so a retry or a resend never counts twice. A key of your own must be 1 to 255 visible ASCII characters (no spaces or line breaks), and a path ID can't be `.` or `..`: anything else is refused with `invalid_argument` before a request is sent.

## Options

| Option | Default |
|---|---|
| `apiKey` | `CLIKGATE_API_KEY` |
| `baseUrl` | `CLIKGATE_BASE_URL`, else `https://api.clikgate.com` |
| `timeout` | 10 000 ms |
| `maxRetries` | 3 |
| `sendMode` | `'background'` (or `'sync'`) |
| `privateMode` | `'auto'` |
| `clickIdParam` | from config, else `cgid` |
| `logger` | `console`, warnings and errors only |
| `onError` | — (background failures) |
| `httpClient` | built-in (a `fetch`-compatible function for mTLS or tracing) |
| `proxy` | `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` (or an explicit URL, or `false`) |
| `batchSize` / `flushInterval` / `maxQueueSize` | 100 / 1000 ms / 10 000 |
| `shutdownHooks` | `true` |
| `messages` | see [Messages your server sends](#messages-your-server-sends) |

## Everything else

`clikgate.api.<resource>.<operation>()` covers every API-key operation, generated from the OpenAPI spec (for example `clikgate.api.campaigns.listCampaigns()`). It uses the same transport, retries and errors.

The behaviour of all five Clikgate server SDKs is defined in [`server/SPEC.md`](https://github.com/clikgate/clikgate-sdks/blob/main/server/SPEC.md) and checked by the shared conformance suite.

## Development

```bash
npm ci
npm run lint && npm run typecheck && npm run typecheck:examples
npm test                 # unit tests + the conformance suite against the local mock server
npm run build            # dist/esm, dist/cjs (+ .d.ts)
npm run check:package    # exports resolve from import and require, and the tarball is clean
npm run generate         # regenerate src/generated from server/openapi (needs Java 11+)
```

Licence: MIT. Security: report vulnerabilities to support@clikgate.com; see the [trust centre](https://clikgate.com/trust).
