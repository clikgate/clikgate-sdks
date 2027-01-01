# clikgate/clikgate-php

The official Clikgate server SDK for PHP. It:

- sends goals in three lines;
- keeps the click ID;
- verifies webhooks;
- has private mode built in.

It supports PHP 8.1+ and depends only on PSR interfaces and `php-http/discovery`. It sends with ext-curl when available, or with any PSR-18 client.

```bash
composer require clikgate/clikgate-php
```

```php
$clikgate = new \Clikgate\Clikgate();      // reads CLIKGATE_API_KEY (cg_live_… or cg_test_…)
$clikgate->goal('account_opened', ['clickId' => $clickId, 'reference' => 'APP-55231', 'value' => '2000000']);
```

Laravel: `composer require clikgate/clikgate-laravel` (provider, facade, `clikgate` middleware and queued sending). See its README.

- **`goal()`** is the one method for goals and payments. It never throws: failures go to the logger and `onError`.
- **`goals->send()`** waits for the API and returns the result (the wire JSON as an array): `status` is a `GoalStatus` value, `counted`, `waiting`, `received` or `refused` (with `reason`), plus `goal_kind`, `attributed_to`, … `received` means the name isn't ticked as a goal in the dashboard yet (or the goal is archived): it is stored, not counted, and shows in Measure › Seen from your app and website. Every status is a result, never an error, and none is retried. Goals work on every plan, up to the plan's allowance.

```php
use Clikgate\Enum\GoalKind;
use Clikgate\Enum\GoalStatus;
use Clikgate\Enum\Provider;

$event = $clikgate->goals->send('order_paid', ['reference' => 'T123456', 'value' => '7500', 'currency' => 'NGN', 'provider' => Provider::Paystack, 'clickId' => $clickId]);
$status = GoalStatus::tryFrom($event['status']);       // null for a status this release doesn't know
if (GoalStatus::Waiting === $status && GoalKind::Payment === GoalKind::tryFrom($event['goal_kind'] ?? '')) {
    // a Payment goal waiting for its confirmation
}
```

`GoalKind`, `GoalStatus` and `Provider` are backed enums generated from the API. `provider` also takes a provider-key string (`'acme_pay'`) for a gateway added after this release.


### Match by hashed email or phone (ad networks)

When the business has turned on matching by hashed email or phone for an ad network destination, a goal can carry your own SHA-256 hashes: the options `hashedEmail`, `hashedPhoneE164` and `hashedPhoneDigits` (wire `hashed_email`, `hashed_phone_e164`, `hashed_phone_digits`). `HashForAds::hash()` makes them on your server (offline, no client needed) and returns only the options for the values you give, ready to add to the options of `goal()` or `goals->send()`:

```php
use Clikgate\HashForAds;

$clikgate->goal('account_opened', [
    'reference' => 'APP-55231',
    'clickId' => $clickId,
] + HashForAds::hash('ada.obi@example.com', '+234 803 123 4567'));
```

The email is trimmed and lowercased. The phone must include its country code (`+234…` or `00234…`); a national number such as `0803 123 4567` is an `InvalidRequestException` (`invalid_argument`), and the SDK never guesses the country. A hashed value that isn't 64 lowercase hex characters is refused before sending (`invalid_hashed_identifier`). `conversions->create()` takes the same wire fields. Hashed values are never logged.

In private mode, hash on your own server: Clikgate never hashes for you there.

## End to end

One flow with the typed methods only: sign a user in, attribute their goals and payments, give them a referral code, and react to webhooks.

```php
use Clikgate\Clikgate;
use Clikgate\Enum\EventType;
use Clikgate\Enum\Provider;
use Clikgate\IdentityToken;
use Clikgate\Webhooks;

$clikgate = new Clikgate();   // reads CLIKGATE_API_KEY

// 1. Sign-in: after YOUR own sign-in check succeeds. The customer ID is your signed-in user's ID, never read from the request.
$customerId = (string) $user->id;
// Path A: return an identity token; the app passes it to the mobile SDK's identifyUser()
$response = ['user' => $user, 'clikgateIdentityToken' => IdentityToken::create($customerId, ['customerSince' => $user->created_at])];
// Path B: the app's Clikgate-Installation header, no secret (a missing or invalid header is ignored)
$clikgate->identifyUser(['installation' => $request->getHeaderLine('Clikgate-Installation'), 'customerId' => $customerId]);

// 2. Goals: one call, never throws
$clikgate->goal('account_opened', ['clickId' => $clickId, 'reference' => 'APP-55231', 'isFirst' => true]);

// 3. Payments: right after your own verification with the gateway
$clikgate->payments->confirm(['provider' => Provider::Paystack, 'reference' => 'T123456', 'status' => 'success', 'amount' => '7500', 'currency' => 'NGN', 'goal' => 'order_paid']);

// 4. Referrals: the user's referral code and link (created the first time)
$referrer = $clikgate->referrals->getOrCreateReferrer('rpg_01J…', ['customerId' => $customerId, 'displayName' => $user->first_name]);
echo $referrer->code, ' ', $referrer->url, $referrer->created ? ' (new)' : '';

// 5. Webhooks: verify the raw body, then read the typed object
$event = Webhooks::verify((string) file_get_contents('php://input'), $_SERVER['HTTP_CLIKGATE_SIGNATURE'] ?? null, (string) getenv('CLIKGATE_WEBHOOK_SECRET'));
$referral = $event->asReferral();   // null for other event types
if (null !== $referral && EventType::ReferralQualified === $event->type) {
    // Clikgate never pays rewards: grant yours, once per $event->id
    grantReward($referral->referrer->customerId, $referral->reward?->referrer?->amount);   // amount: '500.00' (normal units)
}
```

## Identify your users

Two ways to tell Clikgate which of your users is using the app. Full guide: https://clikgate.com/docs/identify-users. The customer ID is your own user ID from your database, never an email, phone number or ID number. Anonymous users don't need either path.

**Path A (default): identity token.** Create the identity secret in Developers › SDKs › your app › Set up identity › Identity secret and store it as `CLIKGATE_IDENTITY_SECRET` on your server only. `IdentityToken::create($customerId, ['appId' => …])` (also `$clikgate->createIdentityToken()`, with the `identitySecret` / `identitySecrets` options) signs a token with no network call; return it in the responses the app already calls, and the app passes it to the mobile SDK's `identifyUser()`. Tokens last 30 days by default and are never force-refreshed. Unlike the other server SDKs, it never throws a server-only error: PHP has no browser or mobile build.

```php
use Clikgate\IdentityToken;
// sign-in and "current user" responses: one extra field
return ['user' => $user, 'clikgateIdentityToken' => IdentityToken::create((string) $user->id)];   // reads CLIKGATE_IDENTITY_SECRET
IdentityToken::create((string) $user->id, ['appId' => 'app_…']);                                  // several apps: CLIKGATE_IDENTITY_SECRETS
```

**Path B: the installation header, no secret or token.** The mobile SDK gives your app a `Clikgate-Installation` header (`<app_id>:<installation_id>`, not a secret), which the app sends to your server with its sign-in request and signed-in requests. After your own sign-in check succeeds, and at every signed-in app open, pass it to `identifyUser` as `installation` with your signed-in user's ID. Your server never needs to know which Clikgate app ID belongs to which platform. Clikgate accepts installations active in the last 7 days.

- **The customer ID always comes from your own authenticated user.** The header only names the app installation. Call `identifyUser` only after your sign-in check succeeds, and never read the customer ID from the request.
- **A missing or invalid header is ignored** (`null`, never an error or a log line): skip the call. Parsing is strict: `app_…`, one colon, a lowercase UUID, at most 128 characters, trimmed.
- **`appId` is optional.** With only an installation ID, Clikgate finds the app. If the same installation ID is active in several of your apps (iOS apps sharing a Keychain access group can share one), the API answers `409 installation_in_several_apps`, a `ConflictException` with param `app_id`: send `appId` too.

```php
use Clikgate\Installation;

// After your own sign-in check: the header from the app, your user's ID (ignored when missing or invalid)
$installation = Installation::fromRequest($request);           // PSR-7, Symfony/Laravel, or null for $_SERVER
if ($installation !== null) {
    $clikgate->identifyUser(['installation' => $installation, 'customerId' => (string) $user->id]);   // the parsed installation
}
// Or pass the raw header value
$clikgate->identifyUser(['installation' => $request->getHeaderLine('Clikgate-Installation'), 'customerId' => (string) $user->id]);
```
## Customers from before Clikgate

Tell Clikgate who was already your customer before you added it, so they are never counted as a referral or a new customer. Send the account's creation date with the identity token (version 2) or from your server, and import the rest of your existing customers once. Use your own customer IDs, never emails or phone numbers: Clikgate stores a keyed fingerprint of each imported ID, not the ID itself. Not available in private mode. Guide: https://clikgate.com/docs/identify-users.

```php
$token = IdentityToken::create((string) $user->id, ['customerSince' => $user->created_at]); // version 2
$clikgate->identifyUser(['installation' => $request->getHeaderLine('Clikgate-Installation'), 'customerId' => (string) $user->id, 'customerSince' => $user->created_at]);
$result = $clikgate->knownCustomers->import([['customerId' => 'u_10482', 'customerSince' => '2024-03-02']]); // batches of 10,000
```

Non-ASCII customer IDs in version 2 tokens need the `intl` extension.

## People: identify a user and label them

Link a click, an app installation or your customer ID to a person, and give them a label your team sees instead of the click ID (1-80 characters; Growth and up). From your server this is always verified. Goals take the same `label`, and `isFirst` from your server is what counts a new customer. Don't put information in labels that your customers wouldn't expect you to keep.

```php
$clikgate->identifyUser(['clickId' => $order->clickId, 'customerId' => 'user_42', 'label' => 'Ada (VIP)']);
$clikgate->goal('account_opened', ['clickId' => $clickId, 'reference' => 'APP-55231', 'isFirst' => true, 'label' => 'Ada (VIP)']);
```

## Sending modes

| `sendMode` | What `goal()` does |
|---|---|
| `sync` (default) | Sends one request and waits (timeout 3 s per attempt, retried safely). |
| `after_response` | Collects events and sends them after `fastcgi_finish_request()` (PHP-FPM), else at shutdown, so the visitor never waits. |
| `background` | Queues events and sends a batch every `batchSize` events, on `flush()` and at shutdown. |

With Laravel, `CLIKGATE_QUEUE=redis` sends each goal from a queued job (recommended).

## Keep the click ID

The pattern is: capture it on landing, save it with your own record, then send the goal later from any job.

```php
$clickId = $clikgate->clickIds->fromRequest($request);   // PSR-7, Symfony/Laravel, or null for the current request
saveApplication('APP-55231', $clickId);

// days later, when the account is approved:
$clikgate->goal('account_opened', ['clickId' => $application['click_id'], 'reference' => 'APP-55231', 'value' => '2000000', 'currency' => 'NGN']);
```

- **PSR-15** (Slim, Mezzio, …): `new \Clikgate\Psr15\ClikgateMiddleware($clikgate)` sets the request attribute `clikgate.click_id` and keeps a `?cgid=…` in the first-party `_cg_cgid` cookie (needs `psr/http-server-middleware`).
- **The app's installation** (`Clikgate-Installation` header, for `identifyUser`): the PSR-15 middleware also sets the attribute `clikgate.installation`; without it, `Installation::fromRequest($request)` or `Installation::parseHeader($value)`. Each is an `Installation` (`->appId`, `->installationId`) or `null`.
- **By hand:** `$response = $clikgate->clickIds->persist($response, $clickId, ['request' => $request])`. PSR-7 responses are immutable, so use the returned one.
- **From payment payloads** (Paystack, Flutterwave, Shopify, WooCommerce): `$clikgate->clickIds->fromPaymentMetadata($payload)`.

## Keep the click ID longer (Safari)

Safari, and every browser on iPhone, keeps a click ID saved by a script for up to 7 days (sometimes less). When your server saves it, it lasts as long as you choose, up to the browser's limit.

Two things make your server save it:

1. **Persist it from the query** when a visitor lands with `?cgid=…`: `ClikgateMiddleware` above does it, or `persist()` by hand. Both also set the `_cg_kept=s` marker, so goals report `kept_by: server_cookie`.
2. **The `/cg/keep` route** for pages your server doesn't render itself (a static or cached landing page): add `data-server-endpoint="/cg/keep"` to the web script, and the script posts the click ID from the page URL to that route once.

```html
<script src="https://sdk.clikgate.com/v1/static/clikgate.js" data-web-key="cgw_test_…" data-server-endpoint="/cg/keep" async></script>
```

```php
// Slim 4 (any PSR-15 stack): persist from the query on every page, and serve /cg/keep
$app->add(new \Clikgate\Psr15\ClikgateMiddleware($clikgate, ['days' => 90]));
$app->any('/cg/keep', $clikgate->clickIds->keepRoute(['days' => 90])); // POST only; it answers 405 itself
```

- **Same server only.** The route must be served by the same host as the website (same scheme, host and port), because the cookie is first-party. It accepts only a same-origin `POST` (`Sec-Fetch-Site: same-origin`, else an `Origin` equal to the host), a JSON body of at most 1 KB with the same valid click ID in `click_id` and `page_click_id` and the web script's consent statement `"attribution": "allowed"` (without it, from an older script, the visitor's country decides, as for the cookie), and answers `204` with `Cache-Control: no-store, private`. It never redirects and never echoes or logs what it receives.
- **The cookie name comes from your configuration** (`clickIdParam`, else `cgid`), never from the request. `days` is 1 to 400 (default 30); `Secure` is on unless you pass `'secure' => false`.
- **The cookie is readable by the page on purpose** (not `HttpOnly`): the web script needs to read it. It only holds the click ID.
- **Without PSR-15:** `$clikgate->clickIds->keepRouteCore(['days' => 90])->respond($method, $headers, $rawBody)` returns `['status' => …, 'headers' => [[name, value], …]]` to send yourself.
- **Visitor context for goals:** `$clikgate->clickIds->context($request)` returns `clickId`, `keptBy` (`server_cookie`, `script_cookie`, `form` or null), `browserEngine` and `platform`. The SDK reads the `User-Agent` to work these out; the User-Agent itself is never sent. Spread it into the goal options: `$clikgate->goal('account_opened', ['reference' => 'APP-55231', ...$clikgate->clickIds->context($request)])`. These three fields are allowed in private mode.

## Consent before the click-ID cookie

A website visit without consent never gets credit for a sale. The SDK reads the `_cg_cgid` cookie (`fromRequest()`, `context()`) and `ClikgateMiddleware` writes it only when the visitor allowed attribution or doesn't need to:

- **Without a `consent` option**, the cookie is used when the web script marked it (`_cg_ok=1`: it writes the marker when it keeps a click ID with attribution allowed), or when the visitor's country is unknown or outside the EEA, the UK and Switzerland. The country comes from your CDN: `CF-IPCountry`, `CloudFront-Viewer-Country` or `X-Vercel-IP-Country`.
- **With your own consent banner**, or a consent mode other than the default, pass `consent`:

```php
$allowed = ($request->getCookieParams()['consent'] ?? '') === 'all';
$clickId = $clikgate->clickIds->fromRequest($request, ['consent' => $allowed]);
$response = $clikgate->clickIds->persist($response, $clickId, ['request' => $request, 'consent' => $allowed]); // false writes nothing
$app->add(new \Clikgate\Psr15\ClikgateMiddleware($clikgate, ['consent' => fn (ServerRequestInterface $r): bool => ($r->getCookieParams()['consent'] ?? '') === 'all']));
```

- A click ID in the query string or the `Clikgate-Click-Id` header is always read: it is this request only, and the web script applies consent before it sends the header.
- Clikgate checks consent on its side too: a goal whose `consent` doesn't allow `attribution` is never credited to its click.

## Money

- `value` is in **normal units** (₦2,000,000 is `'2000000'`, never kobo) and is always sent as a decimal string.
- It accepts a `string` or an `int`. A `float` throws `\InvalidArgumentException`, because floats can't hold exact amounts.

## Payment goals

A goal is **Standard** or **Payment** (`GoalKind`), set in the goal's settings, never in the call. A Payment goal counts only when a trusted source confirms it:

- Your website or app *reports* the payment with `goal()` on the Payment goal, with `provider` and `reference` (never an amount). It waits for the confirmation (`status: waiting`).
- Your server *confirms* it, **right after your own verification with the gateway**: with the helpers below, or by sending the same Payment goal with the confirmed value, `$clikgate->goals->send('order_paid', ['reference' => 'T123456', 'value' => '7500', 'currency' => 'NGN', 'provider' => Provider::Paystack])`. It is counted at once with a `clickId`, and otherwise waits for the report.

Clikgate counts the goal with the confirmed amount. The SDK never calls a gateway and never takes a gateway key. Never pass data that came from the browser or the app.

```php
// Paystack: after your own GET https://api.paystack.co/transaction/verify/{reference}
$verify = json_decode($paystackBody, true);
if ('success' === ($verify['data']['status'] ?? null)) {
    // ...fulfil the order...
    $clikgate->payments->fromPaystack($verify, ['goal' => 'order_paid']);
}

// Flutterwave: after your own GET /v3/transactions/{id}/verify
$clikgate->payments->fromFlutterwave($flutterwaveVerifyBody);

// Monnify: after your own GET /api/v2/transactions/{transactionReference}
$clikgate->payments->fromMonnify($monnifyStatusBody);

// Stripe: a PaymentIntent you retrieved, or the Checkout Session from a webhook you verified
$clikgate->payments->fromStripe($stripe->paymentIntents->retrieve($id)->toArray());

// Any other gateway, or a refund: the generic call
$clikgate->payments->confirm(['provider' => Provider::Paystack, 'reference' => 'T_ref_001', 'status' => 'refunded', 'amount' => '2500', 'currency' => 'NGN']);
```

- The helpers read only the reference, status, amount, currency, time, test flag and `cg_click_id` metadata. They never read or send customer details or the whole response. The response can be the decoded array or the raw JSON text; JSON text keeps every digit exact.
- Amounts are exact decimals in normal units, and floats are never used: Paystack `750000` (kobo) is sent as `'7500'`, and Stripe `2000` USD as `'20'`.
- A helper returns the confirmation, or `null` when there is nothing to send (warning `unrecognised_payment_response`). `buildFromPaystack()` and the other `buildFrom*()` methods return the body without sending it.
- **Always send the click ID:** put `cg_click_id` in the gateway's metadata when you start each payment, so the gateway's own confirmation names the click. A report from a website or an app then can't claim someone else's payment. The helpers read it for you; `clickId` (a `confirm()` option and a helper option) passes one your server stored, and wins.
- `customerId` (a `confirm()` option and a helper option): your customer ID for the customer who paid, the same ID you send to `identifyUser()`, so repeat payments from the same customer are recognised and their first payment is counted once. 1-128 characters; refused in private mode (`PrivateModeFieldRejectedException` before sending, `422` from the API).
- `confirm()` checks `provider`, `reference`, `status` (`success`, `partial`, `pending`, `failed`, `refunded`, `reversed`), `amount` or `amountMinor`, `currency`, `aliases` (at most 5), `clickId`, `goal`, `test` and `occurredAt` locally, and throws `InvalidRequestException` before anything is sent.
- In private mode every one of those fields is allowed. Anything extra is refused.
- Payments need the Starter plan or above: on Free the API answers `403 plan_feature_unavailable` (`PermissionException`, `getRequiredPlan()` is `starter`).
- `provider` and `reference` are required on a Payment goal (`422 payment_goal_needs_confirmation`, with `missing`); the SDK can't check it, because the kind lives only in the goal's settings. `conversions->create([... 'goal' => ...])` on a Payment goal is the same confirmation and returns the goal event (`$result['object'] === 'goal_event'`).

## Webhooks

```php
use Clikgate\Enum\EventType;
use Clikgate\Webhooks;

$event = Webhooks::verify(file_get_contents('php://input'), $_SERVER['HTTP_CLIKGATE_SIGNATURE'] ?? null, getenv('CLIKGATE_WEBHOOK_SECRET'));
if (EventType::GoalCompleted === $event->type) {
    $goal = $event->asGoalEvent();   // Clikgate\Model\GoalEvent
}
```

- Pass the **raw** body. Deliveries are at-least-once: dedupe on `$event->id`.
- `$event` is a `Clikgate\Model\WebhookEvent` (`->id`, `->type`, `->apiVersion`, `->createdAt`, `->organizationId`, `->livemode`, `->data`). The typed accessors `asReferral()`, `asReferrer()`, `asGoalEvent()`, `asInstall()`, `asPayment()`, `asConversion()`, `asDeviceChange()` (`person.device_changed`), `asAlreadyReferred()` (`referral.already_referred`: the attempt's IDs and the `winningReferralId` and `winningProgramId` that got the credit), `asCustomerStatusChange()` (`customer.status_changed`), `asSegmentMembership()` (`segment.entered`, `segment.left`), `asFlowEntry()` (`flow.entered`, `flow.exited`), `asFlowConversion()` (`flow.converted`), `asFlowStepFailure()` (`flow.step_failed`), `asFlowAction()` (`flow.action`), `asUninstallCheckRequest()` (`installation.uninstall_check_requested`, see [Uninstalls reported by your server](#uninstalls-reported-by-your-server)), `asPushCredential()` (`app.push_credentials_invalid`, see [Push sent by Clikgate](#push-sent-by-clikgate)) and `asSendRequestFailure()` (`send_request.failed`: a message for your own server that wasn't sent, and why) return the model for their family of events (`referral.*`, …) and `null` for any other event. `Clikgate\Enum\EventType` holds every event type as a string constant, so compare `$event->type` with it directly. Array access keeps working: `$event['type']`, `$event['data']['object']`.
- Use `Webhooks::verifyAny($body, $header, [$newSecret, $oldSecret])` while you rotate your own secrets.

## Private mode

- With `'privateMode' => 'auto'` (the default), the SDK reads your organisation's setting from `GET /v1/server-sdk/config` and caches it for 10 minutes (per PHP process).
- When private mode is on, only `goal`, `clickId`, `code`, `reference`, `value`, `currency`, `isFirst`, `occurredAt`, `provider`, `consent`, `keptBy`, `browserEngine` and `platform` are sent, plus `label` (the API accepts it only with "Allow labels in private mode" in Settings › Privacy & consent › Private mode) and the hashed email and phone (only while an ad network destination matches by them). Anything else (`metadata`, emails, customer IDs, …) is refused **before sending** with `PrivateModeFieldRejectedException`, which names the field, never its value.
- Payment confirmations allow their own fields (see Payments). References are redacted in logs. If the setting can't be loaded, the SDK assumes private mode is on.

## Links

```php
$link = $clikgate->links->create(['destination_url' => 'https://example.com/spring', 'og_title' => 'Spring sale']);
$result = $clikgate->links->update($link->id, ['destination_url' => 'https://example.com/summer']);
if (!$result->applied) { echo 'waiting for a second person: ', $result->changeRequest?->id; }
foreach ($clikgate->links->list(['limit' => 100]) as $link) { echo $link->shortUrl, "\n"; }
// Filter by your own link metadata (sent as metadata[seller_id]=sel_ada)
foreach ($clikgate->links->list(['metadata' => ['seller_id' => 'sel_ada']]) as $link) { echo $link->metadata['seller_id'], "\n"; }
$link = $clikgate->links->getByReference('order-1001');
$clikgate->links->pause($link->id);
$clikgate->links->resume($link->id);
$clikgate->links->archive($link->id);
```

`$clikgate->clicks->get($clickId)` returns one click: the click's time, link, campaign, country and device type, and whether it looks like a bot.

Link methods return `Clikgate\Model\Link` (and `LinkUpdateResult`, `Page`) with every field of the API's link as a readonly property. They implement `ArrayAccess`, so code written for the array results keeps working (`$link['short_url']`, `$result['change_request']['id']`); `->toArray()` gives the wire JSON. A locked link throws `LinkLockedException`. `$clikgate->api-><resource>-><operation>()` exposes every other API-key operation ("advanced"), generated from the OpenAPI document and sent through the same pipeline.

## Referrals, privacy, people, installs and codes

Typed resources; every result is a model in `Clikgate\Model` with camelCase properties and array access over the wire keys.

```php
$referrer = $clikgate->referrals->getOrCreateReferrer('rpg_01J…', ['customerId' => (string) $user->id]);
$found = $clikgate->referrals->findReferrer('rpg_01J…', ['code' => 'ADA42']);       // null when there is none
foreach ($clikgate->referrals->list(['programId' => 'rpg_01J…', 'status' => 'qualified']) as $referral) {
    echo $referral->id, ' ', $referral->referee->customerId, ' ', $referral->reward?->referrer?->amount, "\n";
}
$clikgate->referrals->completeStep('ref_01J…', ['goal' => 'first_order', 'occurredAt' => $order->paidAt, 'value' => '1500.50', 'currency' => 'NGN']);
$clikgate->referrals->qualify('ref_01J…', ['reason' => 'Checked by support']);
$jobs = $clikgate->referrals->importReferrers('rpg_01J…', [['customerId' => 'user-42', 'externalCode' => 'ADA-OLD']]); // batches of 1000
$clikgate->referrals->blockReferrer($referrer->id, ['reason' => 'Fake installs']);

// Your organisation's default programme, without its ID (it covers your website and every app)
$mine = $clikgate->referrals->getOrCreateDefaultReferrer(['customerId' => (string) $user->id, 'appId' => 'app_01J…']);
// Programmes: archive (never deleted), restore (comes back paused), pause, resume, make the default
$program = $clikgate->referrals->archiveProgram('rpg_01J…');
$clikgate->referrals->restoreProgram('rpg_01J…');
$clikgate->referrals->resumeProgram('rpg_01J…');                                       // or pauseProgram
$clikgate->referrals->makeDefaultProgram('rpg_01J…');                                  // ['appId' => …] for one app's default

$request = $clikgate->privacy->createRequest(['type' => 'erasure', 'subjectType' => 'customer_user', 'subjectId' => (string) $user->id]);
$person = $clikgate->people->setLabel('per_01J…', 'Ada (VIP)');
foreach ($clikgate->people->search('Ada') as $match) { echo $match->id, "\n"; }
$install = $clikgate->installs->getByCustomer((string) $user->id, ['appId' => 'app_01J…']);
$redemption = $clikgate->codes->redeem(['externalId' => 'POS-991', 'code' => 'ADA42', 'channel' => 'pos']);
```

- Reward amounts: `amountMinor` is the integer the API sends (minor units); `amount` is the same amount in normal units as an exact decimal string with the currency's decimals (`50000` NGN is `'500.00'`, `1500` JPY is `'1500'`).
- `getOrCreateReferrer()` params: `code` is your own exact Clikgate code for a new referrer instead of a generated one (3-32 letters, digits, `-` or `_`, stored exactly as you send it and unique in your organisation ignoring case: a taken code throws `ConflictException` `code_taken` (409), another format `InvalidRequestException` `invalid_code` (422), and a code that ends like a share link ending, a hyphen and one letter such as `ADA-w`, `InvalidRequestException` `reserved_link_ending` (422)); `externalCode` (2-64 characters) is an extra code from an older referral system that keeps working alongside the Clikgate code. Both apply only when the referrer is created: an existing referrer is returned unchanged. `updateReferrer($id, ['externalCode' => …])` replaces the extra code later; the Clikgate `code` can't be changed. Laravel: `Clikgate::referrals()->getOrCreateReferrer(...)` takes the same params.
- **The default programme.** Every organisation has a default referral programme in Live and one in Test (`is_default`), covering your website and every app (`$program->isDefault`). `getOrCreateDefaultReferrer()` puts the referrer in it; with `appId`, that app's own default programme is used when it has one, and the referrer's link opens that app (`getOrCreateReferrer()` takes `appId` too). A new referrer in a paused or archived programme throws `ConflictException` (`program_paused`, `program_archived`), and so does `no_destination` while your organisation has neither a website nor an app; an app outside the programme throws `InvalidRequestException` (`unknown_app`).
- **Programmes.** `archiveProgram()` keeps the programme's links and codes working, takes no new referrers or referrals and lets in-flight referrals finish. The default (your organisation's or an app's) can't be archived (`ConflictException`, `default_program`): make another programme the default first. `restoreProgram()` brings it back paused. Each returns a `Clikgate\Model\ReferralProgram` with `isDefault`, `defaultForAppId`, `locked` (the plan doesn't include referrals), `archivedAt` and `qualification` (`null` while no rule is set: referrals are recorded but never qualify, and `qualify()` throws `ConflictException` `qualification_not_set`).
- **One new user, one programme.** A new user is credited in the first programme whose link or code they used. A later attempt in another programme is a referral with status `already_referred`, plus `winningReferralId` and `winningProgramId`; it earns nothing. An existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically.
- `findReferrer()` returns `null` only for a 404; every other error throws. The installs lookups currently need `appId`.

## Custom referral codes

Codes you make by hand in a referral programme: for one of your customers (by your own customer ID), for a partner (a
creator or an agent) or for a campaign with no person (radio, events, posters). Each has its own short link and QR code,
optional dates, a use limit, platforms and countries. They need custom referral codes turned on for your organisation
(else `PermissionException` `custom_referral_codes_unavailable`).

```php
$check = $clikgate->referralCodes->check('LAGOSFAIR');            // ->available, ->reason, ->suggestions
$code = $clikgate->referralCodes->create([
    'programId' => 'rpg_01J…',
    'owner' => ['type' => 'person', 'customerId' => (string) $user->id],
    'code' => 'LAGOSFAIR',                                         // or 'generate' => true
    'validUntil' => new DateTimeImmutable('2027-02-01'),
    'maxUses' => 500,
    'platforms' => ['ios', 'android'],
    'countries' => ['NG'],
]);
echo $code->code, ' ', $code->url, ' ', $code->qrPath;

$radio = $clikgate->referralCodes->create(['programId' => 'rpg_01J…', 'owner' => ['type' => 'campaign', 'name' => 'Radio Lagos'], 'generate' => true]);
foreach ($clikgate->referralCodes->list(['programId' => 'rpg_01J…', 'origin' => 'custom']) as $c) {
    echo $c->code, ' ', $c->stats?->signUps, "\n";
}
$clikgate->referralCodes->update($code->id, ['maxUses' => 1000, 'validUntil' => null]);   // null clears
$clikgate->referralCodes->disable($code->id);                                              // enable() turns it back on
echo $clikgate->referralCodes->suggest()->code;                                            // one free 8-character code
```

- **Owners:** `['type' => 'person', 'customerId' => …, 'displayName' => …]` (found or made as a referrer of the programme; sent as `customer_user_id`), `['type' => 'person', 'referrerId' => 'rfr_…']`, `['type' => 'partner', 'partnerId' => 'prt_…']`, `['type' => 'campaign', 'name' => …]` (a new campaign owner) or `['type' => 'campaign', 'referrerId' => 'rfr_…']`. Customer IDs only: an owner is never found by email or phone.
- **Codes:** a typed `code` is 4-20 letters and digits (kept in upper case), or `generate => true`. A code in use throws `ConflictException` `code_taken` (three free codes in `suggestions` of the raw error); another format is `InvalidRequestException` `invalid_code`.
- **Limits:** `validFrom` / `validUntil` take a `DateTimeInterface` or an RFC 3339 string; `maxUses` is 1 to 10,000,000; empty `platforms` (`ios`, `android`, `web`) or `countries` (ISO 3166-1 alpha-2) mean every one; `label` is up to 80 characters.
- **`update()`** sends only the keys given; `null` for `validFrom`, `validUntil`, `maxUses` or `label` clears it. `code` and `programId` change only before the first use (`ConflictException` `code_locked`); the programme's own codes (`origin` `program`) are read-only here (`program_code_read_only`): change them through the referrer.
- **`list()` / `listPage()`** filter by `programId`, `origin` (`custom`, `program`), `status` (`active`, `disabled`), `ownerType`, `referrerId`, `partnerId` and `q`; `listPage()` also takes `limit`, `startingAfter` and `endingBefore` and returns a `ReferralCodePage`.
- **Models:** `ReferralCode` (with `owner` a `ReferralCodeOwnerInfo`, `createdBy` a `ReferralCodeCreator`, `stats` a `ReferralCodeStats` with `confirmedRevenue` as `ReferralCodeRevenue` in minor units), `ReferralCodePage`, `ReferralCodeCheck` and `ReferralCodeSuggestion`.
- An empty code ID, programme ID, owner, owner `customerId` or `check()` code is refused before anything is sent (`invalid_argument`). Customer IDs and owner display names are never logged.

## Creator programme decisions and rewards

Let your server take part in your creator programme: approve, reject or hold an earning when the programme's decision
mode is "Business decides", confirm an in-app reward you gave (or say you couldn't), link a creator to a user of your
app, and add an adjustment note to a creator's next statement. Clikgate records; you give: nothing here moves money,
issues credit or holds value.

```php
use Clikgate\Enum\DeliveryFailReason;
use Clikgate\Enum\RejectReason;

$event = Webhooks::verify($rawBody, $signature, $secret);
if (null !== ($reward = $event->asCreatorReward()) && EventType::PartnerRewardDeliveryRequested === $event->type) {
    $user = $reward->externalUserId ?? findUserByCreatorEmail($reward->partner?->email);
    if (null === $user) {
        $clikgate->creatorProgramme->markDeliveryFailed($reward->programId, $reward->earningId, ['reason' => DeliveryFailReason::UserNotFound]);
    } else {
        $grant = grantOnce($reward->idempotencyKey, $user, $reward->rewardKey, $reward->quantity);
        $clikgate->creatorProgramme->markDelivered($reward->programId, $reward->earningId, ['reference' => $grant->id]);
    }
}
if (null !== ($commission = $event->asCreatorCommission()) && EventType::PartnerEarningDecisionNeeded === $event->type) {
    kycPassed($commission->customerId)
        ? $clikgate->creatorProgramme->approve($commission->programId, $commission->earningId)
        : $clikgate->creatorProgramme->hold($commission->programId, $commission->earningId, ['days' => 30, 'reasonCode' => RejectReason::Other, 'note' => 'Waiting for KYC']);
}

foreach ($clikgate->creatorProgramme->listEarnings('ppg_01J…', ['status' => 'awaiting_decision']) as $earning) {
    echo $earning->id, ' ', $earning->rewardLabel ?? $earning->amountMinor, "\n";
}
$clikgate->creatorProgramme->linkUser('ppg_01J…', 'prt_01J…', ['externalUserId' => (string) $user->id]);
$clikgate->creatorProgramme->addStatementAdjustment('ppg_01J…', 'prt_01J…', ['month' => '2026-12', 'text' => 'Bonus counted twice; corrected here.', 'amountMinor' => -500000]);
```

- **Methods:** `listEarnings()` / `listEarningsPage()` (`status`, including the work lists `awaiting_decision`, `waiting_for_link`, `delivery_failed` and `delivery_overdue`; `partnerId`, `rewardType`), `listCreators()` / `listCreatorsPage()` (`status`, `search`, `groupId`), `getCreator()`, `addCreator()` (with `externalUserId`), `approve()`, `reject()`, `hold()`, `reverse()`, `markDelivered()`, `markDeliveryFailed()`, `retryDelivery()`, `markGiven()`, `linkUser()`, `unlinkUser()`, `addStatementAdjustment()`, `listStatementAdjustments()`, `createTestReward()`, `getLinkedUser()`, `getDecisionSettings()` / `updateDecisionSettings()` and `getMilestones()` / `updateMilestones()`.
- **Who may call.** Reads need API scope `partners`; decisions, delivery, links and adjustments need `partners` and `partners:decide`. Every call except listing earnings and creators, fetching and adding a creator needs creator rewards automation turned on for your organisation (else `PermissionException` `creator_rewards_automation_unavailable`). Decisions and delivery calls act on your key's own environment (a test key on test earnings). User links and statement adjustments take live keys only (`live_mode_required`); `createTestReward()` takes test keys only (`InvalidRequestException` `test_mode_required`).
- **Clikgate's own checks come first.** An earning Clikgate's checks flagged or are holding can't be approved or held (`ConflictException` `clikgate_checks_flagged`); a rejected or reversed one can't be decided again (`earning_not_decidable`). An approved earning is reversed, not rejected (`earning_approved_use_reverse`); reversing needs an approved one (`earning_not_approved_use_reject`, already reversed: `earning_not_reversible`). After it is paid or given, rejecting or reversing is refused (`settled_use_adjustment`): add a statement adjustment note instead. Delivery calls need an approved earning (`earning_not_approved`), and a reward already given can't be marked failed (`reward_given`). A hold adds 1 to 90 days, at most 90 extra days in all (`InvalidRequestException` `hold_extension_limit`, param `days`).
- **Settings** (live keys, API scope `partners:manage`): `updateDecisionSettings()` sends only the fields you give (`decisionMode` `manual`, `automatic` or `business`; `decisionTimeoutDays` 1 to 90; `decisionTimeoutAction` `keep_waiting`, `approve` or `reject`; `deliveryOverdueHours` 1 to 720). `updateMilestones()` replaces the whole list (up to 20; `[]` removes them all); each milestone is in wire form, `['trigger' => 'paid_order', 'count' => 10, 'amount_minor' => 1000000]` or with a `reward` (`type` `in_app` or `gift`, `label`, `reward_key`, `quantity`, `value_minor`, `delivery`) instead of `amount_minor`.
- **Reason codes:** `duplicate_customer`, `refunded`, `account_closed`, `terms_broken`, `not_eligible`, `other`; delivery failures: `user_not_found`, `account_closed`, `not_eligible`, `other`. Notes are up to 300 characters and creators never see them.
- **Delivery:** `partner_reward.delivery_requested` carries an `idempotency_key` that stays the same on every retry: store it and give the reward once. Confirming delivery is idempotent; a retry sends the same request again.
- **Linking** uses your own user ID (1 to 128 characters), never an email or phone number. Without a link, the reward event carries the creator's ID, code, name and email so your server can match the creator itself.
- **Adjustment notes** (`month` `YYYY-MM`, text up to 300 characters, an optional signed amount in minor units) are shown on the statement only: nothing is collected or paid.
- External user IDs, customer IDs, emails, notes and adjustment texts are never logged.
- **Webhooks:** `asCreatorReward()` (`partner_reward.*`), `asCreatorCommission()` (`partner_earning.*`), `asCreator()` (other `partner.*`), `asCreatorUserLink()` (`partner.user_linked`, `partner.user_unlinked`) and `asCreatorMilestone()` (`partner_milestone.*`) give `CreatorReward`, `CreatorCommission` (both the `partner_commission` and the `partner_earning` shape), `Creator`, `CreatorUserLink` and `CreatorMilestone`.

## Uninstalls reported by your server

Your server already sends pushes with its own Apple push key and Firebase service account. When Apple or Firebase
answers that a device is gone, the app was uninstalled: tell Clikgate. No push key or device token goes to Clikgate,
and no method takes one. Store the installation ID next to each device token: read the `Clikgate-Installation` header
(`Installation::fromRequest($request)`) on the call where your app registers its push token.

```php
use Clikgate\Enum\PushResult;
use Clikgate\Installations;

// After each push your server sends
if (PushResult::Unregistered === Installations::pushResultFromApns($status, $body)) {
    $clikgate->installations->reportUninstalled($installationId, ['appId' => $appId, 'provider' => 'apns']);
}
$result = Installations::pushResultFromFcm($errorCode);   // null or '' is delivered
if (PushResult::Unregistered === $result) {
    $clikgate->installations->reportUninstalled($installationId, ['appId' => $appId, 'provider' => 'fcm']);
}

// Clikgate asks about installations your pushes don't reach (answer before respondBy)
$request = $event->asUninstallCheckRequest();   // installation.uninstall_check_requested
if (null !== $request) {
    $results = $clikgate->installations->reportPushResults(array_map(
        static fn($i): array => ['appId' => $request->appId, 'installationId' => $i->installationId, 'result' => 'still_installed', 'provider' => 'fcm', 'checkRequestId' => $request->id],
        $request->installations,
    ));
    foreach ($results->results as $r) { echo $r->outcome, "\n"; }   // applied, duplicate, stale, unknown_installation, route_off
}
$checked = $clikgate->installations->getCheckRequest('ucr_01J…');   // status, answeredCount, installations

// Turn the routes on or off for one app (only what you give changes), and see what arrived
$clikgate->installations->updateUninstallTracking($appId, ['enabled' => true, 'serverReports' => true, 'serverCheckRequests' => true, 'clikgatePush' => 'off']);
$tracking = $clikgate->installations->getUninstallTracking($appId);   // routes, lastReportAt, answerRate7d
```

- `reportUninstalled`, `reportStillInstalled` and `reportNoPushToken($installationId, ['appId' => …, 'checkRequestId' => …])`
  send one result and return its `PushResultOutcome`; `reportPushResults($items)` sends up to 500 (`PushResults`; the
  SDK never splits a batch). Items: `appId`, `installationId`, `result` (`unregistered`, `still_installed` or
  `no_push_token`), and optionally `observedAt`, `provider` (`apns` or `fcm`) and `checkRequestId`. `observedAt` (when
  the provider answered) is a `DateTimeInterface` or an RFC 3339 string (sent as given); unset, it is now.
- `Installations::pushResultFromApns($status, $body)`: `200` is `delivered`, `410` with reason `Unregistered` is
  `unregistered`. `Installations::pushResultFromFcm($error)` takes the error code (`UNREGISTERED`, `NOT_FOUND`,
  `messaging/registration-token-not-registered`) or the FCM HTTP v1 error body as an array. Anything else is `other`
  (`PushResult::Other`): never report it. Both are static, need no client and never throw.
- The same uninstall reported again is `duplicate`, never a second uninstall; `Install->uninstallSource` says which
  route saw it (`clikgate_push` or `server_report`). The API key needs the `installs:write` scope.
- No items, an empty `installationId` or `appId` (`invalid_argument`, with `getIndex()` for items) and more than 500
  items (`too_many_items`) throw `InvalidRequestException` before anything is sent. The SDK never logs installation IDs
  or puts them in its errors.

## Push sent by Clikgate

This is one of two ways to send push. When you don't want Clikgate to hold your push keys, your own server sends it: see [Messages your server sends](#messages-your-server-sends).

Let Clikgate send your app's flow push messages: upload the app's Apple push key (APNs `.p8`) or Firebase service
account once, then turn sending on. The same keys serve Clikgate's uninstall checks (`clikgatePush` in
`updateUninstallTracking()`); `updateSending()` is the separate switch for flow push messages, off until you turn it
on. The keys are encrypted at rest and never returned: a `PushCredential` says which key is stored and whether it
works.

```php
use Clikgate\Enum\PushProvider;

// Upload the keys (a key is replaced, never added twice)
$clikgate->push->setApnsCredentials($appId, ['keyId' => 'ABC123DEFG', 'teamId' => 'DEF123GHIJ', 'topic' => 'com.shop.app', 'p8' => $p8]);
$clikgate->push->setFcmCredentials($appId, ['projectId' => 'shop-prod', 'serviceAccountJson' => file_get_contents($serviceAccountFile)]);

// Check a key with your own test device, then turn sending on
$test = $clikgate->push->testCredentials($appId, ['provider' => PushProvider::Fcm, 'token' => $testDeviceToken]);
echo $test->result;   // accepted, unregistered, bad_token, auth_error, rate_limited or error
$clikgate->push->updateSending($appId, ['clikgateSends' => true]);

$status = $clikgate->push->getSendingStatus($appId);   // clikgateSends, credentials, canTurnOn, devicesWithToken, last7Days
foreach ($clikgate->push->listCredentials($appId)->data as $key) { echo $key->provider, ' ', $key->status, "\n"; }
$clikgate->push->deleteCredentials($appId, PushProvider::Apns);

// Delivery counts per push step of a flow (stepId narrows it to one step)
foreach ($clikgate->flows->pushResults('flw_01J…')->data as $step) {
    echo $step->stepId, ': ', $step->delivered, ' delivered, ', $step->failed, ' failed', "\n";   // failedByReason
}

// Apple or Firebase refused a stored key (app.push_credentials_invalid): upload a new one
$credential = $event->asPushCredential();   // status invalid, lastError; provider_reason and http_status stay in $event->data
```

- `setApnsCredentials($appId, ['keyId' => …, 'teamId' => …, 'topic' => …, 'p8' => …, 'environment' => …])`: `keyId`
  and `teamId` are Apple's 10-character IDs, `topic` the app's bundle ID, `p8` the private key text and
  `environment` `production` or `sandbox` (unset: the API picks `production` for live keys and `sandbox` for test
  keys). The API refuses a key it can't read (`invalid_apns_key`) and an iOS app's topic that isn't its bundle ID
  (`topic_mismatch`).
- `setFcmCredentials($appId, ['projectId' => …, 'serviceAccountJson' => …])`: the service account file from the
  Firebase console, as its text (a string) or parsed (an array), sent as given. The API refuses one it can't use
  (`invalid_service_account`).
- `updateSending($appId, ['clikgateSends' => true])` changes only the settings you give and returns the stored
  `PushSendingSettings`. Turning it on needs a stored key that isn't marked invalid (otherwise
  `push_credentials_missing`); turning it off keeps the keys, and device tokens are deleted 30 days after both
  switches are off (`tokensDeleteAt` in the status).
- `testCredentials($appId, ['provider' => …, 'token' => …, 'validateOnly' => …])` sends one silent check push with the
  stored key to a device push token of your own test device and returns Apple's or Firebase's answer
  (`PushTestResult`: `result`, `httpStatus`, `providerReason`, `latencyMs`). `validateOnly` (Firebase only; refused
  for `apns` with `validate_only_not_supported`) asks Firebase to check the push without delivering it.
- `deleteCredentials($appId, $provider)` removes one provider's key (`PushProvider::Apns` or `PushProvider::Fcm`) and
  returns nothing. Providers, statuses and results are plain strings, so a value added later works.
- `getSendingStatus` needs the `apps:read` scope; `updateSending` and the credential methods need `apps:manage`;
  `flows->pushResults()` needs `flows:read`.
- An empty `appId`, `flowId`, `provider` or `token`, an empty `keyId`, `teamId`, `topic`, `p8`, `projectId` or
  `serviceAccountJson`, no setting in `updateSending` and a `clikgateSends` that isn't a boolean throw
  `InvalidRequestException` (`invalid_argument`, `getParam()` the wire name) before anything is sent. The `p8` key,
  the service account and device tokens are never logged or put in the SDK's errors.

## Cart events from your server

```php
$result = $clikgate->carts->reportEvents([
    'customerId' => (string) $user->id,   // or clickId when there is no customer ID (and in private mode)
    'events' => [['eventId' => 'cart-7f3a9c21', 'type' => 'add_to_cart', 'productId' => 'sku_123', 'quantity' => 2, 'unitAmountMinor' => 450000, 'currency' => 'NGN']],
]);
echo $result->accepted;
```

- They go where the website's cart events go: the Customer Trail, the customer's cart and the flows that start on cart
  events. Cart events are never goals, never charged and never on a meter.
- `type` is `add_to_cart`, `remove_from_cart`, `cart_viewed` or `checkout_started`; `productId` is needed for
  `add_to_cart` and `remove_from_cart`. At most 50 events; `eventId` (8 to 64 letters, digits, `-` or `_`) makes a
  resend safe. `occurredAt` defaults to now; events older than 7 days are dropped.
- The answer (`CartEventsResult`) has `accepted`, `duplicates`, `dropped` and `notStored` (why nothing was stored:
  `cart_signals_off`, `no_person`, `unknown_person`, `consent_denied`). Pass `consent` as on goals. In private mode
  the API refuses `customerId` (`PrivateModeFieldRejectedException`): send `clickId` there. The API key needs
  `conversions:write`. The SDK never logs the customer ID.

## Customers and segments

The Customer Trail, by your own customer ID (the one you identify users with): how each customer first arrived, what they did since and what they have paid so far (confirmed payments only). Segments are groups of customers defined by rules; membership updates by itself. Growth plan and above.

```php
$customer = $clikgate->customers->get((string) $user->id);      // the ID is sent in the body, never in a URL
echo $customer->status['name'], ' ', $customer->paidSoFar['amount_minor'], ' ', $customer->firstArrivedFrom['channel'];

foreach ($clikgate->customers->list(['filters' => ['status' => ['repeat'], 'first_seen_from' => '2026-09-01'], 'sort' => '-paid_minor']) as $c) {
    echo $c->customerId, ' ', $c->confirmedPayments, "\n";
}

$timeline = $clikgate->customers->timeline((string) $user->id, ['limit' => 50]);   // newest first
$older = $clikgate->customers->timeline((string) $user->id, ['before' => $timeline->nextCursor]);

$clikgate->customers->setAttributes((string) $user->id, ['plan' => 'gold', 'orders_this_year' => 3, 'trial_source' => null]);  // null removes one
$deletion = $clikgate->customers->delete((string) $user->id);    // trail, attributes and segment memberships
$clikgate->customers->getDeletion($deletion->id);

$segment = $clikgate->segments->create([
    'name' => 'Ready to buy again',
    'rules' => ['match' => 'all', 'conditions' => [
        ['type' => 'status', 'values' => ['first_time_buyer']],
        ['type' => 'goal', 'goal_key' => 'added_to_cart', 'when' => ['type' => 'last_days', 'days' => 30]],
    ]],
]);
$list = $clikgate->segments->list();                              // ->data, ->limit, ->used
foreach ($clikgate->segments->members($segment->id) as $member) { echo $member->customerId, ' ', $member->joinedAt, "\n"; }
$summary = $clikgate->segments->summary($segment->id);           // size history, joined and left, where it is used
$clikgate->segments->update($segment->id, ['description' => null]);
$clikgate->segments->delete($segment->id);
```

- **Attributes:** up to 50 per customer; names like `plan` (`^[a-z][a-z0-9_]{0,39}$`), values text (up to 100 characters), numbers or true/false. The API refuses (`InvalidRequestException`, code `attribute_not_allowed`) values that look like an email address, a phone number, a BVN or NIN, a card or bank account number, and names such as `name`, `first_name`, `email`, `phone`, `address`, `bvn` or `dob`. Never store names or contact details.
- `$segment->size` is always the exact number, 0 to 9 too (`sizeText` says it in words: "3 customers now"); `membersPage(...)->total` is exact as well.
- Webhooks: `$event->asCustomerStatusChange()` (`customer.status_changed`) and `$event->asSegmentMembership()` (`segment.entered`, `segment.left`) give the customer ID, the status or segment ID and the time. `customerId` is `null` once the customer was deleted.
- Errors: `PermissionException` with `customer_trail_unavailable` or `segments_unavailable` while the feature is off for your organisation, and `segment_limit_reached`; `NotFoundException` with `customer_not_found`; `ConflictException` with `segment_in_use`.

### Tags, manual groups and exports

```php
$tagged = $clikgate->customers->setTags((string) $user->id, ['add' => ['vip'], 'remove' => ['trial']]);   // $tagged->tags
$tags = $clikgate->customers->listTags()->data;     // TagCount: ->tag, ->customers, ->customersText; most used first
foreach ($clikgate->customers->list(['filters' => ['tag' => ['vip']]]) as $c) { echo $c->customerId, "\n"; }

$group = $clikgate->segments->create(['name' => 'Beta testers', 'kind' => 'manual']);                    // no rules
$change = $clikgate->segments->addMembers($group->id, [(string) $user->id, (string) $other->id]);      // up to 1000 IDs
echo $change->changed, ' ', $change->unchanged, ' ', $change->notFound, ' ', $change->sizeText;
$clikgate->segments->removeMembers($group->id, [(string) $user->id]);

use Clikgate\Enum\ExportColumn;

$csv = $clikgate->customers->export([
    'viewId' => 'ctv_01J…',
    'filters' => ['status' => ['repeat'], 'tag' => ['vip']],
    'columns' => [ExportColumn::CustomerId, ExportColumn::Status, ExportColumn::PaidSoFarMinor, ExportColumn::Currency],
]);
file_put_contents('repeat-customers.csv', $csv);
```

- **Tags:** up to 50 per customer, 40 characters each (letters, digits, spaces and `-_.:`). The API refuses tags that look like an email address, a phone number or another contact detail (`InvalidRequestException`, `tag_not_allowed`).
- **Manual groups** (`'kind' => 'manual'`) have no rules; your server adds and removes people by customer ID. A rules segment answers `ConflictException` (`not_a_manual_group`). IDs not in the Customer Trail are counted in `notFound`.
- **Tag filter:** `'filters' => ['tag' => [...]]` (up to 20 tags) finds the customers with any of them, compared without case, in `list()`, `listPage()` and `export()`. `listTags()` gives up to 200 tags in use; `customers` is `null` under 10.
- **Exports** return the CSV text. `ExportColumn` lists every column (generated from the API's column list; plain strings work too); an unknown or repeated column is `InvalidRequestException` (`invalid_columns`). Every export is recorded in your organisation's audit log.
- Errors: `InvalidRequestException` with `invalid_tag`, `tag_not_allowed`, `no_tags`, `too_many_tags`, `invalid_columns` or `manual_group_rules`; `ConflictException` with `not_a_manual_group`.

## Question answers

What people answered in the question blocks of your in-app messages: choices, ratings 1 to 5, short text (masked) and skips.

```php
foreach ($clikgate->questionAnswers->list('iam_01J…', ['questionId' => 'q_size']) as $answer) {   // newest first
    echo implode(',', $answer->optionIds), ' ', $answer->rating, ' ', $answer->customerId, "\n";
}
$page = $clikgate->questionAnswers->listPage('iam_01J…', ['limit' => 200]);
foreach ($clikgate->questionAnswers->lookup((string) $user->id, ['messageId' => 'iam_01J…']) as $a) { echo $a->questionId, "\n"; }   // one customer's answers, every page
$firstPage = $clikgate->questionAnswers->lookupPage((string) $user->id, ['limit' => 50]);   // next: ['startingAfter' => $firstPage->nextCursor]

$summary = $clikgate->questionAnswers->summary('iam_01J…');
foreach ($summary->questions as $q) {
    echo $q->questionId, ' ', $q->responsesText, ' ', $q->averageRating, "\n";
    foreach ($q->options as $o) { echo '  ', $o->optionId, ': ', $o->countText, "\n"; }
}
file_put_contents('answers.csv', $clikgate->questionAnswers->export('iam_01J…'));
```

- Groups of 1 to 9 people are `null` and shown as "Fewer than 10"; a number hidden only so that a small group can't be worked out by subtraction has `withheld` true ("Hidden"). Answers from people Clikgate doesn't know are counted apart, as totals only (`anonymous`).
- `text` is masked (`[phone]`, `[email]`, `[number]`) and `null` when your key may not see it. The CSV's `text` column is filled only for Owners and Admins.
- Errors: `PermissionException` with `question_blocks_unavailable` while question blocks are off for your organisation (`tap_to_reveal_unavailable` for the Reveal block, from `api()` in-app message calls); `InvalidRequestException` with `private_mode` for `lookup` in private mode, and `invalid_cursor` for a cursor the API can't read.

## Flows, website messages, discount codes and customer imports

Flows are journeys people move through (waits, messages, splits, actions); you build the steps in the dashboard's flow
editor, and your server adds people, publishes, pauses and reads the results. Website messages are the bars, pop-ups,
corners and inline messages the web script shows on your website. Flows and website messages need the plan that
includes them.

```php
// People in a flow that starts by hand: your own customer IDs, 1 to 10,000 per call.
$result = $clikgate->flows->addPeople('flw_01J…', [(string) $user->id]);
echo $result->accepted, ' asked for, ', $result->unknown, ' unknown';
$clikgate->flows->addSegment('flw_01J…', 'seg_01J…');
$clikgate->flows->removePeople('flw_01J…', [(string) $user->id]);

foreach ($clikgate->flows->list(['status' => 'live']) as $flow) {
    echo $flow->name, ' ', $flow->peopleInFlowText, "\n";       // "Fewer than 10" when 1 to 9
}

$check = $clikgate->flows->check('flw_01J…', ['move_policy' => 'move_at_next_step']);
if ($check->ok) {
    $clikgate->flows->publish('flw_01J…', ['move_policy' => 'move_at_next_step', 'note' => 'Shorter wait']);
}

$results = $clikgate->flows->results('flw_01J…', ['from' => '2026-11-17', 'to' => new DateTimeImmutable('today')]);
echo $results->totals?->converted ?? 'Fewer than 10';
$map = $clikgate->flows->performance('flw_01J…');            // steps and arrows; ->biggestDropStepId
$byCountry = $clikgate->flows->breakdown('flw_01J…', 'country');
file_put_contents('flow-steps.csv', $clikgate->flows->export('flw_01J…', ['report' => 'steps']));

$bar = $clikgate->websiteMessages->create([
    'name' => 'Free delivery bar',
    'format' => 'top_bar',
    'content' => ['blocks' => [['type' => 'text', 'text' => 'Free delivery over {{amount}}']]],
    'trigger' => ['type' => 'page_load'],
    'domains' => ['shop.example.ng'],
]);
$clikgate->websiteMessages->publish($bar->id);
echo $clikgate->websiteMessages->results($bar->id)->totals?->clicks;

$list = $clikgate->discountCodeLists->create(['name' => 'December 10% off', 'low_codes_alert' => 50]);
$upload = $clikgate->discountCodeLists->addCodes($list->id, ['XMAS-7Q2A', 'XMAS-9KD3']);   // ->added, ->duplicates, ->refusedRows

$import = $clikgate->customerImports->importRows([
    ['customer_id' => 'CUS-1042', 'customer_since' => new DateTimeImmutable('2024-03-01'), 'attributes' => ['plan' => 'gold'],
     'payments' => [['amount_minor' => 250000, 'currency' => 'NGN', 'paid_at' => '2026-11-02T10:00:00Z']]],
]);
echo $clikgate->customerImports->get($import->id)->status;   // queued, running, done, failed or refused
```

- **Flows:** `list()` / `listPage()` (`status`, `q`, `from`, `to`, `limit`, `startingAfter`, `endingBefore`; the page carries the period totals), `get`, `create` (`name`, `description`, `definition`, `template_key`), `update` (`name`, `description`, `definition`, `canvas`), `archive`, `check`, `publish`, `approve`, `reject($flowId, $reason)`, `pause`, `resume`, `duplicate`, `versions`, `getVersion`, `restoreVersion`, `addPeople`, `addSegment`, `removePeople`, `removeEveryone`, `results` / `performance` (`versionId`, `from`, `to`), `abTests`, `abTestBreakdown($flowId, $stepId, $category)`, `pickAbTestWinner($flowId, $stepId, $pathKey)`, `breakdown($flowId, $category)` and `export` (`report`: `results`, `steps` or `ab_tests`). `definition` and `canvas` are arrays sent and returned as given.
- **Website messages:** `list()` / `listPage()` (`status`, `q` (name contains, any case), `limit`, `startingAfter`, `endingBefore`), `get`, `create` and `update` (the wire fields: `name`, `format`, `place_key`, `content`, `translations`, `default_language`, `placeholder_fallbacks`, `trigger`, `audience`, `schedule`, `limits`, `experiment`, `show_on_checkout`, `domains`, and on `create` also `template_id` and `design_mode`), `archive`, `versions` (`WebsiteMessageVersionList` of `WebsiteMessageVersion`), `checks` (`WebsiteMessageChecks` with `WebsiteMessageProblem`s: `path`, `code`, `message`, `severity`), `publish`, `approve`, `reject`, `pause`, `end`, `duplicate`, `pickWinner($messageId, $variant)`, `results` and `abBreakdown($messageId, $category)`.
- **One version of a flow:** `versionId` (`flv_…`, from `versions`) in the options of `results`, `performance`, `abTests`, `breakdown` and `export`, e.g. `$clikgate->flows->abTests($flowId, ['versionId' => $versionId])`. In `abTestBreakdown` the options are the last argument: `abTestBreakdown($flowId, $stepId, 'platform', options: ['versionId' => $versionId])`. The default is every version.
- **Periods:** `from` and `to` are dates (`YYYY-MM-DD` or a `DateTimeInterface`) in your organisation's time zone; the default is the last 30 days. Categories: `source`, `campaign`, `partner`, `agent`, `segment`, `platform`, `app_language`, `country`, `has_app`, `paid_before`, `customer_kind`.
- **Small numbers:** counts of 1 to 9 people are `null` ("Fewer than 10"), and a number hidden only so that a small group can't be worked out by subtraction is `null` too ("Hidden"); `hidden` maps each such field to `fewer_than_10` or `withheld`, and the `*Text` fields give the words to show.
- **Discount codes:** 1 to 10,000 per call, 1 to 64 characters each (letters, digits, `-`, `_`, `.`). Duplicates are skipped and counted; codes that look like an email address or a phone number are refused (`refusedByReason['looks_personal']`). The answer gives row numbers, never codes.
- **Customer imports:** 1 to 10,000 rows per call; `attributes` follow the Customer Trail rules. The import runs in the background.
- **Never logged:** customer IDs, discount codes, attributes, imported payment amounts and CSV contents.
- Webhooks: `$event->asFlowEntry()` (`flow.entered`, `flow.exited`), `asFlowConversion()` (`flow.converted`) `asFlowStepFailure()` (`flow.step_failed`) and `asFlowAction()` (`flow.action`, what a "Tell your server" step sends: `eventName`, `details`, `inQuietHours`, `test`). `customerId` is `null` for people Clikgate doesn't know by customer ID, and in private mode. Test runs of a flow send no events.
- Errors: `PermissionException` with `flows_unavailable`, `website_messages_unavailable`, `publish_not_allowed` or `plan_required`; `ConflictException` with `flow_not_live`, `flow_not_manual`, `flow_not_paused`, `live_flow_limit` or `not_waiting_for_approval`; `InvalidRequestException` with `people_missing`, `period_invalid`, `period_too_long`, `too_many_codes` or `attribute_not_allowed`. Empty IDs and empty lists are refused before anything is sent (`invalid_argument`).

## Message signing

Your own server signs every in-app message before it can be published, and your apps show only messages your server signed. Not even Clikgate can add or change one. The formats and rules are in the [signing specification](https://github.com/clikgate/clikgate-sdks/blob/main/server/signing/SPEC.md).

**Turn it on** by setting the keys you created in Settings › In-app messages › Signing, where your app already reads `CLIKGATE_API_KEY`:

```bash
CLIKGATE_SIGNING_KEY=cgsk_live_…
CLIKGATE_SIGNING_BACKUP_KEY=cgsk_backup_…
CLIKGATE_SIGNING_TEST_KEY=cgsk_test_…
```

Without keys, signing stays off and nothing changes. Clikgate's signing requests then reach your server one of two ways:

- **The worker (recommended).** PHP-FPM has no long-lived process, so run `vendor/bin/clikgate-signer` next to your app (systemd, Supervisor, a container), with the same environment. It connects out to Clikgate with your server API key, signs each request and sends the signature back. Nothing is opened for Clikgate to call in. Run it on as many servers as you like: each request is signed once. `--once` polls once (for a scheduler); `--wait=25` makes each poll wait up to 25 seconds for work.
- **The signing route**, for serverless backends: a PSR-15 handler that Clikgate calls with the request key shown once in Settings › Signing (`CLIKGATE_SIGNING_REQUEST_KEY`, `cgrk_…`). Requests without that key's signature are refused. Mounting it never fails: while signing is off it answers `503 signing_off`.

```php
$clikgate = new \Clikgate\Clikgate();                                  // reads the keys from the environment
$app->post('/clikgate/sign', $clikgate->signing->handler());             // Slim, Mezzio, … (the signing route)
```

Options, all under `'signing' => [...]`:

| Option | |
|---|---|
| `key`, `backupKey`, `testKey` | The keys in code, for example from your secrets manager: one key, several in one text (separated by commas, spaces or line breaks, as in the variables) or a list (during a key change). When any is given, none of the `CLIKGATE_SIGNING_*_KEY` variables is read. |
| the same three | Key vault references instead of keys: `gcp-kms://projects/…/cryptoKeys/…`, `aws-kms://arn:aws:kms:…`, `azure-kv://vault/key/version`. The key never leaves the vault; the SDK signs in with what the process runs as (a service account file or the metadata server, AWS's usual credentials, an Azure managed identity or client secret). |
| `rules` | The path of your settings file (`clikgate-signing.yaml`), or the settings as an array of the same shape (a `null` value is a setting you didn't give). Default: `CLIKGATE_SIGNING_RULES`, else the built-in rules (no web domain allowed until you list one; app paths without parameters; no requests for a PIN, password or OTP; no phone numbers or other contact details; a signature lets a message show for at most 90 days, `limits.max_days`, and is made at most 30 days before it starts, `limits.max_start_days`). |
| `requestKey`, `allowedIps`, `trustedProxies` | For the signing route: the request key, the only addresses Clikgate may call from (`203.0.113.0/24`), and how many proxies of your own stand in front (for `X-Forwarded-For`). Default: `CLIKGATE_SIGNING_REQUEST_KEY`, `CLIKGATE_SIGNING_ALLOWED_IPS`, `CLIKGATE_SIGNING_TRUSTED_PROXIES`. |
| `approve` | For `mode: approval`: `fn (ApprovalRequest $request): array\|string` returning `$request->approve($storedHash, $who)`, `$request->refuse($storedHash, $who)` or `'pending'`, where `$storedHash` is the `documentsSha256` your tool kept when the person decided (it counts only when it is the hash of the documents in front of the signer now). Every decision names the exact documents it is for (`documents_sha256`): keep your decisions by that hash, never by the request ID alone. A bare `'approved'` counts for nothing. The settings file can name an approval webhook or approval links instead; `$clikgate->signing->approvalsHandler()` serves the review page for links (serve it behind your own sign-in, and pass a callable that names who is signed in). |
| `onDecision` | Called with every decision (request ID, status, reason codes, key IDs, publisher), for your own audit log. Never with message text. |
| `enabled` | `false` keeps signing off whatever is set. |

When signing is on, the SDK logs one line, even with the default logger, which otherwise shows warnings only:

```
Clikgate signing is on: live key njqwrd5z7c3fhqdz (secret key), backup key j4ifijqjvixs2b3h (secret key), test key 2hiyfhg5v3ttnvud (secret key); keys from the environment; rules built-in; mode rules; outgoing connection
```

Keys appear only as key IDs, never as keys. `$clikgate->signing->status()` returns the same as an array. The line is logged once per process, when it starts taking requests: when the worker starts (`outgoing connection`, or `outgoing connection and signing route` when a request key is set), or when the route's handler is first made under PHP-FPM (`signing route`).

**If the main key is lost or exposed**, revoke it with the backup key loaded. Apps stop trusting the main key with no app release, and this server signs with the backup key from then on. It can't be undone: put the backup key in `CLIKGATE_SIGNING_KEY` on your other signing servers.

```php
$notice = $clikgate->signing->revoke('live');      // or: vendor/bin/clikgate-signer revoke live
```

The notice names your organisation: the one you pass (`revoke('live', 'org_…')`), else `organization` of your signing settings, else the one Clikgate reports for your API key. It is sent to Clikgate at once; when that fails, `$notice['sent']` is false and `$clikgate->signing->submitRevocation($notice)` sends it again.

- Needs `ext-sodium` for Ed25519 keys and `ext-openssl` for P-256 keys. They ship with most PHP builds; when one is missing, the constructor throws `ConfigurationException` `signing_unavailable` naming it. The rules read text with their own fixed tables (the same in every Clikgate SDK), never with the runtime's Unicode data, so `ext-intl` isn't needed.
- Set-up problems throw `ConfigurationException` from the constructor, never later: `signing_key_invalid`, `signing_key_wrong_slot`, `signing_key_not_listed`, `signing_rules_invalid`, `signing_approval_not_set_up`, `signing_request_key_invalid`, `signing_allowed_ips_invalid`, `signing_vault_unavailable`, `signing_unavailable`. A message never contains a key.
- Rules catch harmful links, actions, requests for secrets and contact details. A misleading message that breaks no rule can still be signed: turn on `mode: approval` so a person on your team sees every message before your server signs it. A signature is good for a limited time, and Clikgate asks for a new one before it runs out: a renewal of what your server already signed, with nothing changed but its end date, is signed without asking a person again. Set `approval.renew_unchanged: false` in the signing settings to be asked for every renewal. When a message is ended, your server signs a notice that takes it away from phones only for a version it signed itself: the request must carry that signed message, and without it the answer is `withdrawal_not_proven`. At most `limits.withdrawals_per_hour` such notices are signed in an hour (60 when left out), and `approval.withdrawals: true` has a person see each one in approval mode.

## Messages your server sends

A flow's email and SMS steps ask **your own server** to send, through your own provider. Clikgate says who (your customer ID), what (the content) and when; this SDK fills your variables here, finds the address here, calls your send function and answers with a fixed word. Addresses, phone numbers, names and filled values never go to Clikgate. The API key needs the scope `messages:send`; a test key gets Test messages only.

**Push** can go two ways. Clikgate sends it, with the Apple and Firebase keys you upload (`$clikgate->push`); or your own server does, with a send function for `push` like the ones below. Choose the second when you don't want Clikgate to hold your push keys.

```php
<?php // clikgate-messages.php
use Clikgate\Messages\{ContactRequest, EmailMessage, SendOutcome, ValuesRequest};

require __DIR__ . '/vendor/autoload.php';
$clikgate = new \Clikgate\Clikgate();
$clikgate->messages
    ->setVariables([['name' => 'first_name', 'description' => "The customer's first name"]])   // names only, never a value
    ->onValues(fn (ValuesRequest $request) => [                                                // $request->customerId, ->needed, ->channel
        'first_name' => $users->find($request->customerId)->firstName,
        'unsubscribe_url' => stopLink($request->customerId),
    ])
    ->onContact(fn (ContactRequest $request) => $users->find($request->customerId)->email)
    ->onSend('email', function (EmailMessage $message) use ($mailer): ?SendOutcome {
        $email = $message->email;                                                              // filled; the values in html are escaped
        $answer = $mailer->send($message->contact, $email->subject, $email->html, $email->text, $email->headers, idempotencyKey: $message->id);
        if (429 === $answer->status) {
            return SendOutcome::retry('rate_limited', 120);
        }

        return $answer->status >= 400 ? SendOutcome::failed('provider_rejected') : null;       // nothing returned: accepted
    });

return $clikgate;
```

```bash
vendor/bin/clikgate-messages clikgate-messages.php     # asks Clikgate for messages; no route, no open port
```

- **The worker.** PHP-FPM has no long-lived process, so run `vendor/bin/clikgate-messages` next to your app (systemd, Supervisor, a container), with the same environment. It is a process of its own, next to `clikgate-signer` when you sign messages too. **One worker sends its messages one after another:** run several for more at the same time, on as many servers as you like; each message goes to one of them. `--once` polls once, for a scheduler; `--wait=0` doesn't wait for work. Told to stop (SIGTERM, with `ext-pcntl`), it finishes the message in hand and answers it: give your process manager a stop time longer than a poll and a send (90 seconds with the defaults). Restart it when you deploy. In a script of your own: `$clikgate->messages->worker()->run()`.
- **What your send function returns:** nothing or `SendOutcome::accepted()`; `SendOutcome::skipped('customer_not_found' | 'no_contact' | 'opted_out')`; `SendOutcome::failed('provider_rejected' | 'not_configured' | …)`; `SendOutcome::retry('rate_limited' | 'provider_unavailable', $seconds)`. **Return `retry` only when it is certain that nothing was sent.** Throwing, or taking longer than `sendTimeout`, is `failed` and never sent again: the provider may have taken the message. Returning `false` is `failed` too; any other value counts as accepted.
- `$message` has `id` (the same for every try of one message: use it as your provider's idempotency key), `customerId`, `contact`, `flowId`, `stepId`, `purpose`, `livemode` and the channel's content: `$message->email` (`subject`, `fromName`, `html`, `text`, `providerTemplateId`, `templateData`, `headers` with `List-Unsubscribe`), `$message->sms` (`text`) or `$message->push` (`title`, `body`, `imageUrl`, `deepLink`, `appId`). Printed or made into JSON, it shows its ID and channel only; its content, dumped, shows nothing.
- **Values:** texts and whole numbers (write a decimal or a date as text yourself). A missing value, one longer than 1,000 characters and one that holds a link (`https://…`, but also a bare `shop.com` or `192.0.2.7`) take the fallback your team wrote; without one the message is skipped. So do values that make a link together, or with the text next to them, and in an email's HTML a value that isn't in the text or in a quoted `alt` or `title` (in a comment, one that could end it). `unsubscribe_url` is an `https` address of your own.
- **Timeouts:** PHP can't stop a function from outside, so the time your functions take is measured when they return. Give your provider's client a timeout of its own, shorter than `sendTimeout`.

**Provider connectors** are ready-made send functions, so you don't write the call to your provider yourself:

```php
use Clikgate\Connectors;
use Clikgate\Connectors\InvalidToken;

$clikgate->messages
    ->onSend('email', Connectors::sendgrid(['apiKey' => getenv('SENDGRID_API_KEY'), 'fromEmail' => 'hello@shop.example', 'fromName' => 'Shop']))
    ->onSend('sms', Connectors::termii(['apiKey' => getenv('TERMII_API_KEY'), 'sender' => 'Shop', 'baseUrl' => getenv('TERMII_BASE_URL')]))
    ->onSend('push', Connectors::fcm(['serviceAccount' => getenv('FIREBASE_SERVICE_ACCOUNT'), 'onInvalidToken' => fn (InvalidToken $gone) => $tokens->delete($gone->token)]));
```

| Channel | Connector | Options |
|---|---|---|
| Email | all four | `fromEmail`, `fromName?`, `replyTo?` |
| | `sendgrid` | `apiKey`, `region?` (`'eu'`) |
| | `brevo` | `apiKey` |
| | `ses` | `region`, `credentials?` (`accessKeyId`, `secretAccessKey`, `sessionToken?`, or a function; default: those of the place your server runs in), `configurationSet?` |
| | `smtp` | `host`, `port?`, `security?` (`'starttls'`, `'tls'`, `'none'`), `username?`, `password?` |
| SMS | `termii` | `apiKey`, `sender`, `baseUrl` (from your Termii dashboard), `channel?` (`'dnd'`) |
| | `infobip` | `apiKey`, `sender`, `baseUrl` |
| | `africasTalking` | `apiKey`, `username`, `sender?` |
| | `twilio` | `accountSid`, `authToken` (or `apiKey` and `apiKeySecret`), `sender` or `messagingServiceSid` |
| Push | `fcm` | `serviceAccount` (the JSON file's text), `onInvalidToken?` |
| | `apns` | `keyId`, `teamId`, `p8`, `topic`, `environment?` (`'sandbox'`), `onInvalidToken?` |

- They need `onContact`: one email address, one phone number **with its country code**, or one device token (or a list of up to 20).
- Each takes `timeout` (10 seconds, at most 15, for each call). Wrong options throw `ConfigurationException` when the connector is made. No provider library is needed, but `ext-curl` is (not for `smtp`), and `ext-openssl` for push and for a secure `smtp`.
- A message is handed over once. `retry` is only answered when it is certain that nothing was sent; a connection lost after that is `failed`, so nobody gets a message twice.
- When a message isn't accepted, your log has one warning with the provider's status and code (`twilio: 400 21610`), never its text: that often repeats the recipient.
- `fcm` and `apns` are for push from your own server: the push keys stay with you. Your app finds the link to open in the data field `deep_link`, and the message's ID in `clikgate_message_id`. Use `apns` in the worker, not in a webhook route under PHP-FPM: Apple refuses a server that signs in anew for each message. It needs a curl with HTTP/2.
- Delivery news: point your provider's webhook at your own server and call `reportDelivery()`. SendGrid and SES return the message's ID as `clikgate_message_id`, Brevo as `X-Mailin-custom`, Infobip as `messageId`.
- A connector is called like a function, so you can wrap it: `onSend('sms', fn (SmsMessage $message) => str_starts_with($message->contact, '+234') ? $nigeria($message) : $others($message))`.

**Rich push.** When a flow's push step uses a rich push design (a countdown, a big picture, a progress bar, a carousel, buttons), `$message->push->rich` (a `RichPush`) holds the design's IDs and the values your server filled for it; it is null for a plain push. `fcm` and `apns` send it as a rich push by themselves: Android gets a data message for the app's rich push add-on when every Android device of the person can draw it (else the plain alert), and an iPhone gets the alert with the add-on's keys. With a send function of your own, `RichPush::data($message)` gives what the push carries:

```php
use Clikgate\Messages\PushMessage;
use Clikgate\Messages\RichPush;

$clikgate->messages->onSend('push', function (PushMessage $message) use ($myPushService) {
    $data = ['clikgate_message_id' => $message->id];
    $rich = RichPush::data($message); // null for a plain push
    if (null !== $rich) {
        $data += $rich->data; // the add-on's fields; send Android a data message only when $rich->dataOnly
    }
    // APNs: add $rich->apns['aps'] to "aps", put $rich->apns['cg'] in "cg", apns-collapse-id $rich->collapseId
    $myPushService->send($message->contact, ['title' => $message->push->title, 'body' => $message->push->body, 'data' => $data]);
});
```

`$message->push->title` and `body` stay the plain push, which every phone without the add-on shows. The values are your customer's own: don't log them (a dump of `RichPush` or of `RichPush::data()` shows nothing).

**Serverless backends** use the webhook route instead. Add a webhook endpoint for `send_request.created` only, and put its secret in `CLIKGATE_WEBHOOK_SECRET` (or pass it). Call `$clikgate->messages->declare()` once per deployment. Clikgate waits 10 seconds for the answer.

```php
$app->post('/clikgate/messages', $clikgate->messages->handler());        // Slim, Mezzio, … (PSR-15)

$answer = $clikgate->messages->route()->handle($_SERVER['REQUEST_METHOD'], getallheaders(), file_get_contents('php://input'));   // anything else
http_response_code($answer->status);
foreach ($answer->headers as $name => $value) {
    header("{$name}: {$value}");
}
echo $answer->body;
```

If that endpoint gets other events too, verify them yourself and pass these on: `$answer = $clikgate->messages->handleEvent($event)`. Never give it an event you didn't verify.

**Opt-outs and delivery news:**

```php
$clikgate->messages->optOut((string) $user->id, 'email');                // your unsubscribe page, a "STOP" text; optIn() undoes it
$status = $clikgate->messages->getOptOuts((string) $user->id);           // $status->email, ->sms, ->push
$clikgate->messages->reportOptOuts([['customerId' => (string) $user->id, 'channel' => 'sms', 'at' => $stoppedAt]]);   // up to 500; without `at`: now
$clikgate->messages->reportDelivery([['id' => $messageId, 'status' => 'delivered']]);   // sent, delivered, opened, clicked, bounced, failed, unsubscribed
```

**`fill()`** is what messages are filled with, for your own use: `$clikgate->messages->fill('<p>Hi {{first_name}}</p>', $values, ['format' => 'html'])`. `format` has no default: `html` escapes the values; `text` and `line` (a subject) don't, so never put their result into HTML. It throws `MissingVariablesException` (`getNames()`).

Options, all under `'messages' => [...]`: `variableStyle` (`'{{ }}'`, `'{ }'`, `'*| |*'` or `'% %'`: how variables are written in what your server gets; default `'{{ }}'`), `valuesTimeout` (2 seconds), `sendTimeout` (60 seconds), `concurrency` (how many messages one poll may bring, default 5).

- With [message signing](#message-signing) on, its rules also look at what is to be sent: content that asks for a PIN, password or OTP, or that leads to a web address that isn't one of your `web.domains` or `web.link_domains` (or a Clikgate link), is not sent (`content_refused`, `link_not_allowed`). The worker also tells Clikgate those two lists of domains, so your team hears about such a link when they publish.
- The `send_request.failed` webhook says which message wasn't sent, and why (`$event->asSendRequestFailure()`). It isn't tried again.
- A webhook delivery that comes twice, to one server or to two, is one message: Clikgate lets one attempt start it.
- The SDK never logs customer IDs, contacts, values or content, and it logs an exception of your functions by its class name only.
- With your own PSR-18 client, its timeout must be longer than a poll (35 seconds), or run the worker with `--wait=0`.
- Examples: [your own send function](https://github.com/clikgate/clikgate-sdks/blob/main/server/php/examples/messages/own-send-function.php), [provider connectors](https://github.com/clikgate/clikgate-sdks/blob/main/server/php/examples/messages/connectors.php) and [SMTP](https://github.com/clikgate/clikgate-sdks/blob/main/server/php/examples/messages/smtp.php), with an [unsubscribe page](https://github.com/clikgate/clikgate-sdks/blob/main/server/php/examples/messages/stop.php).

## Errors

Every exception extends `Clikgate\Exception\ClikgateException` (`getErrorCode()`, `getHttpStatus()`, `getRequestId()`, `getParam()`, `getErrorType()`, `getRaw()`): `ConfigurationException`, `AuthenticationException`, `PermissionException`, `InvalidRequestException`, `PrivateModeFieldRejectedException`, `NotFoundException`, `ConflictException`, `LinkLockedException`, `IdempotencyException`, `RateLimitException` (`getRetryAfter()`), `ServerException`, `ClikgateNetworkException`, `ClikgateTimeoutException`, `SignatureVerificationException` and `MissingVariablesException` (`getNames()`).

Network errors, timeouts and HTTP 429, 500, 502, 503 and 504 are retried up to `maxRetries` (3) with full-jitter backoff, honouring `Retry-After`. Each call sends a random `Idempotency-Key`, reused across its retries; the API ignores a second goal event with the same goal and reference, so a retry never double counts. A key of your own must be 1 to 255 visible ASCII characters (no spaces or line breaks), and a path ID can't be `.` or `..`: anything else is refused with `invalid_argument` before a request is sent.

## Options

`new Clikgate([...])` takes `apiKey`, `baseUrl`, `timeout` (seconds, default 3), `maxRetries`, `sendMode`, `privateMode`, `clickIdParam`, `logger` (PSR-3), `onError`, `httpClient` (PSR-18), `proxy` (`http(s)://user:pass@host:port` or `false`), `batchSize` (default 100), `flushInterval` (accepted so options match the other SDKs; PHP has no timers, so batches are sent by size, `flush()` and at shutdown), `maxQueueSize` (default 10,000), `shutdownHooks`, `identitySecret` / `identitySecrets` (see Identify your users; by default they are read from `CLIKGATE_IDENTITY_SECRET` / `CLIKGATE_IDENTITY_SECRETS`), `signing` (see Message signing) and `messages` (see Messages your server sends). An unknown option throws `ConfigurationException`.

A PSR-18 `httpClient` of your own must not follow redirects (Guzzle: `'allow_redirects' => false`; Symfony: `'max_redirects' => 0`): a followed 307 or 308 sends the request body to the new address. The built-in client never follows one.

- With the built-in transport (ext-curl), `timeout` and `proxy` apply, and libcurl reads `https_proxy`/`HTTPS_PROXY`/`NO_PROXY`.
- With your own PSR-18 client, configure its timeout and proxy on that client.
- Message signing bounds every answer it reads from Clikgate, an approval tool or an image host (a lease answer is at most 4 MiB for each request asked for and 64 KiB more, other answers 1 MiB). The built-in curl transport stops receiving at the bound. With your own PSR-18 client the SDK reads the body stream in chunks and stops at the bound, which keeps memory bounded only when the client streams bodies (Symfony's `Psr18Client` does, Guzzle does with `'stream' => true`); a client that buffers whole bodies has read the answer before the SDK sees it, and a too-large answer is then refused but was held in memory.

Licence: MIT. Security: report vulnerabilities to support@clikgate.com; see the [trust centre](https://clikgate.com/trust).
