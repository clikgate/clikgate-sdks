# clikgate/clikgate-laravel

Laravel integration for [`clikgate/clikgate-php`](https://github.com/clikgate/clikgate-php): an auto-discovered service provider, the `Clikgate` facade, the `clikgate` middleware, `$request->clikgateClickId()`, `$request->clikgateInstallation()`, queued goal sending, message signing and the messages your server sends. Laravel 12 and 13.

```bash
composer require clikgate/clikgate-laravel
```

Set `CLIKGATE_API_KEY=cg_live_…` (or `cg_test_…`) in `.env`. To change other settings, publish the config with `php artisan vendor:publish --tag=clikgate-config`.

```php
use Clikgate\Laravel\Facades\Clikgate;

Clikgate::goal('account_opened', ['clickId' => $application->click_id, 'reference' => $application->reference, 'value' => '2000000']);
```

## End to end

One flow with the typed methods only.

```php
use Clikgate\Enum\EventType;
use Clikgate\Enum\Provider;
use Clikgate\Laravel\Facades\Clikgate;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;

// 1. Sign-in: after YOUR own sign-in check. The customer ID is the signed-in user's ID, never read from the request.
Route::post('/login', function (Request $request) {
    if (!Auth::attempt($request->only('email', 'password'))) {
        abort(401);
    }
    $user = Auth::user();
    $customerId = (string) $user->id;
    // Path B: the app's Clikgate-Installation header, no secret (null when missing or invalid: skip the call)
    if (null !== $installation = $request->clikgateInstallation()) {
        Clikgate::identifyUser(['installation' => $installation, 'customerId' => $customerId]);
    }
    // Path A: an identity token the app passes to the mobile SDK; 4. and the user's referral code and link
    $referrer = Clikgate::referrals()->getOrCreateReferrer('rpg_01J…', ['customerId' => $customerId, 'displayName' => $user->name]);

    return ['user' => $user, 'clikgateIdentityToken' => Clikgate::createIdentityToken($customerId, ['customerSince' => $user->created_at]), 'referralCode' => $referrer->code, 'referralUrl' => $referrer->url];
});

// 2. Goals (queued with CLIKGATE_QUEUE) and 3. payments, right after your own verification with the gateway
Clikgate::goal('account_opened', ['clickId' => $request->clikgateClickId(), 'reference' => 'APP-55231', 'isFirst' => true]);
Clikgate::payments()->confirm(['provider' => Provider::Paystack, 'reference' => 'T123456', 'status' => 'success', 'amount' => '7500', 'currency' => 'NGN', 'goal' => 'order_paid']);

// 5. Webhooks: the raw body, then the typed object
Route::post('/webhooks/clikgate', function (Request $request) {
    // config/services.php: 'clikgate' => ['webhook_secret' => env('CLIKGATE_WEBHOOK_SECRET')] (the secret from Developers › Webhooks)
    $event = Clikgate::verifyWebhook($request->getContent(), $request->header('Clikgate-Signature'), (string) config('services.clikgate.webhook_secret'));
    $referral = $event->asReferral();   // null for other event types
    if (null !== $referral && EventType::ReferralQualified === $event->type) {
        // Clikgate never pays rewards: grant yours, once per $event->id
        grantReward($referral->referrer->customerId, $referral->reward?->referrer?->amount);   // '500.00'
    }

    return response()->noContent();
});
```

## Keep the click ID

```php
// bootstrap/app.php
->withMiddleware(function (Middleware $middleware) {
    $middleware->web(append: ['clikgate']);
})

// a controller: save it with your own record
Application::create(['reference' => 'APP-55231', 'click_id' => $request->clikgateClickId()]);
```

- The middleware keeps a `?cgid=…` in the first-party `_cg_cgid` cookie, which the web script also reads.
- The provider excludes that cookie from `EncryptCookies`, so the web script can read it.
- `$request->clikgateInstallation()` reads the app's `Clikgate-Installation` header (for `identifyUser`): an `Installation` (`->appId`, `->installationId`) or `null` when it is missing or invalid. Pass it to `identifyUser` as `installation` as it is. It works with or without the middleware.

## Keep the click ID longer (Safari)

Safari, and every browser on iPhone, keeps a click ID saved by a script for up to 7 days (sometimes less). When your server saves it, it lasts as long as you choose, up to the browser's limit.

1. **Persist it from the query:** the `clikgate` middleware above does it on every page of the `web` group, with the `_cg_kept=s` marker (goals then report `kept_by: server_cookie`).
2. **The `/cg/keep` route**, for pages Laravel doesn't render (a static or cached landing page): register it, and add `data-server-endpoint="/cg/keep"` to the web script.

```php
// routes/web.php
Route::clikgateKeep('/cg/keep');
```

```html
<script src="https://sdk.clikgate.com/v1/static/clikgate.js" data-web-key="cgw_test_…" data-server-endpoint="/cg/keep" async></script>
```

- **Same server only.** The route must be served by the same host as the website (same scheme, host and port), because the cookie is first-party.
- **CSRF:** the macro removes Laravel's CSRF middleware (`ValidateCsrfToken`) from this one route, because the web script has no CSRF token. The route checks the origin itself (`Sec-Fetch-Site: same-origin`, else an `Origin` equal to the host), accepts only a JSON body of at most 1 KB with the same valid click ID in `click_id` and `page_click_id` and the web script's consent statement `"attribution": "allowed"` (without it, from an older script, the visitor's country decides; see "Consent"), and changes nothing but the click-ID cookie and its `_cg_kept` and `_cg_ok` markers. Every answer is empty with `Cache-Control: no-store, private`; it never redirects and never echoes or logs what it receives.
- **Settings:** `cookie.days` (1 to 400, default 30) and `cookie.domain` in `config/clikgate.php`. `Secure` is always on unless `cookie.keep_secure` is false. The cookie name comes from `click_id_param` (else `cgid`), never from the request.
- **The cookie is readable by the page on purpose** (not `HttpOnly`, and excluded from `EncryptCookies`): the web script needs to read it. It only holds the click ID.
- **Visitor context for goals:** `Clikgate::clickIds()->context($request)` returns `clickId`, `keptBy`, `browserEngine` and `platform`, worked out in the SDK from the cookie and the `User-Agent` (the User-Agent itself is never sent): `Clikgate::goal('account_opened', ['reference' => $application->reference, ...Clikgate::clickIds()->context($request)])`. Allowed in private mode.
- **Hashed email and phone for ad networks:** when the business has turned on matching by hashed email or phone for a destination, add `\Clikgate\HashForAds::hash($email, $phone)` to a goal's options (`hashedEmail`, `hashedPhoneE164`, `hashedPhoneDigits`; see the `clikgate/clikgate-php` README). In private mode, hash on your own server: Clikgate never hashes for you there.

## Consent before the click-ID cookie

A website visit without consent never gets credit for a sale. The `clikgate` middleware and `$request->clikgateClickId()` read and write the `_cg_cgid` cookie only when the visitor allowed attribution or doesn't need to:

- **Without a setting**, the cookie is used when the web script marked it (`_cg_ok=1`), or when the visitor's country (`CF-IPCountry`, `CloudFront-Viewer-Country` or `X-Vercel-IP-Country` from your CDN) is unknown or outside the EEA, the UK and Switzerland.
- **With your own consent banner**, tell the middleware:

```php
// AppServiceProvider::boot()
Clikgate::consentUsing(fn (Request $request): bool => $request->cookie('consent') === 'all');
```

- **Or in the config:** set `cookie.consent` in `config/clikgate.php` to `true`, `false`, or an invokable class of yours given the request.
- A click ID in the query string or the `Clikgate-Click-Id` header is always available.

## Identify your users

Full guide: https://clikgate.com/docs/identify-users. **Path A (default):** set `CLIKGATE_IDENTITY_SECRET` (Developers › SDKs › your app › Set up identity › Identity secret) on the server only, and add one field to your sign-in and "current user" responses; the app passes it to the mobile SDK's `identifyUser()`. For several apps, `CLIKGATE_IDENTITY_SECRETS` is a JSON object of app IDs to secrets.

```php
return response()->json(['user' => $user, 'clikgateIdentityToken' => Clikgate::createIdentityToken((string) $user->id)]);
Clikgate::createIdentityToken((string) $user->id, ['appId' => 'app_…']);   // several apps
```

**Path B: the installation header, no secret or token.** The mobile SDK gives your app a `Clikgate-Installation` header (`<app_id>:<installation_id>`, not a secret), which the app sends to your server with its sign-in request and signed-in requests. After your own sign-in check succeeds, and at every signed-in app open, pass it to `Clikgate::identifyUser()` as `installation` with your signed-in user's ID. Your server never needs to know which Clikgate app ID belongs to which platform. Clikgate accepts installations active in the last 7 days.

- **The customer ID always comes from your own authenticated user.** The header only names the app installation. Call `Clikgate::identifyUser()` only after your sign-in check succeeds, and never read the customer ID from the request.
- **A missing or invalid header is ignored** (`null`, never an error or a log line): skip the call. Parsing is strict: `app_…`, one colon, a lowercase UUID, at most 128 characters, trimmed.
- **`appId` is optional.** With only an installation ID, Clikgate finds the app. If the same installation ID is active in several of your apps (iOS apps sharing a Keychain access group can share one), the API answers `409 installation_in_several_apps`, a `ConflictException` with param `app_id`: send `appId` too.

```php
// After your own sign-in check (Auth::attempt), with the signed-in user's ID
if (Auth::attempt($credentials) && ($installation = $request->clikgateInstallation()) !== null) {
    Clikgate::identifyUser(['installation' => $installation, 'customerId' => (string) Auth::id()]);
}
```
## Customers from before Clikgate

Tell Clikgate who was already your customer before you added it, so they are never counted as a referral or a new customer. Send the account's creation date with the identity token (version 2) or from your server, and import the rest of your existing customers once. Use your own customer IDs, never emails or phone numbers: Clikgate stores a keyed fingerprint of each imported ID, not the ID itself. Not available in private mode. Guide: https://clikgate.com/docs/identify-users.

```php
Clikgate::createIdentityToken((string) $user->id, ['customerSince' => $user->created_at]); // version 2
Clikgate::knownCustomers()->import([['customerId' => 'u_10482', 'customerSince' => '2024-03-02']]);
```

## Queued sending (recommended)

Set `CLIKGATE_QUEUE=redis` (any queue connection) and, optionally, `CLIKGATE_QUEUE_NAME`.

- `Clikgate::goal()` then dispatches a `Clikgate\Laravel\Jobs\SendGoal` job, and the queue retries it on network errors, timeouts and HTTP 429, 500, 502, 503 and 504.
- Each send uses a random `Idempotency-Key` (reused across the HTTP retries inside one attempt), and the API ignores a second event with the same goal and reference, so a queue retry never counts twice.
- Without a queue, `goal()` uses `CLIKGATE_SEND_MODE`: `sync` (the default), `after_response` or `background`.

## Message signing

Your own server signs every in-app message before it can be published, and your apps show only messages your server signed. Not even Clikgate can add or change one.

Put the keys you created in Settings › In-app messages › Signing in `.env`. Without them, signing stays off.

```bash
CLIKGATE_SIGNING_KEY=cgsk_live_…
CLIKGATE_SIGNING_BACKUP_KEY=cgsk_backup_…
CLIKGATE_SIGNING_TEST_KEY=cgsk_test_…
```

**A provider connector** takes the place of a send function: name it with its options, and nothing is left to write.

```php
'send' => [
    'email' => ['connector' => 'sendgrid', 'api_key' => env('SENDGRID_API_KEY')],             // from your mail.from address and name
    'sms' => ['connector' => 'termii', 'api_key' => env('TERMII_API_KEY'), 'sender' => 'Shop', 'base_url' => env('TERMII_BASE_URL')],
    'push' => ['connector' => 'fcm', 'service_account' => env('FIREBASE_SERVICE_ACCOUNT'), 'on_invalid_token' => App\Clikgate\ForgetToken::class],
],
```

There are `sendgrid`, `brevo`, `ses` and `smtp` for email, `termii`, `infobip`, `africas_talking` and `twilio` for SMS, and `fcm` and `apns` for push. Their options are those of the [PHP SDK](https://github.com/clikgate/clikgate-php#messages-your-server-sends), written with underscores. They need `contact`, which gives the email address, the phone number with its country code, or the device tokens. `on_invalid_token` is a class whose `__invoke(InvalidToken $gone)` deletes `$gone->token`. `clikgate:messages` says which option is wrong before it starts. The options work with `config:cache`: read `env()` in the config file only, and for `ses` name the keys under `credentials`, since a cached configuration doesn't load your `.env` file.

Then run the worker next to your queue workers (Supervisor, a container). It connects out to Clikgate with your API key, signs each request and sends the signature back. Nothing is opened for Clikgate to call in, and each request is signed once however many servers run it.

```bash
php artisan clikgate:signer            # until stopped; --once for the scheduler, --wait=25 for long polls
```

On a serverless host (Laravel Vapor, for example), use the signing route instead, with the request key shown once in Settings › Signing (`CLIKGATE_SIGNING_REQUEST_KEY=cgrk_…`). Requests without that key's signature are refused, and the route needs no CSRF token. The route can stay in your routes file whatever the keys: while signing is off it answers `503 signing_off`.

```php
// routes/web.php
Route::clikgateSigning('/clikgate/sign');
```

`config/clikgate.php` (`signing`):

| Key | |
|---|---|
| `key`, `backup_key`, `test_key` | The keys, from `CLIKGATE_SIGNING_KEY`, `…_BACKUP_KEY`, `…_TEST_KEY`. A list during a key change (or several keys in one value, separated by commas). A key vault reference works in place of a key: `gcp-kms://projects/…/cryptoKeys/…`, `aws-kms://arn:aws:kms:…`, `azure-kv://vault/key/version`; the key never leaves the vault. |
| `rules` | The path of your settings file (`base_path('clikgate-signing.yaml')`), or the settings as an array of the same shape (`web`, `app`, `text`, `limits` with `max_days` and `max_start_days`, `approval`, …). Default `CLIKGATE_SIGNING_RULES`, else the built-in rules (no web domain until you list one, no requests for a PIN, password or OTP, no contact details, a signature good for at most 90 days). |
| `request_key`, `allowed_ips`, `trusted_proxies` | For `Route::clikgateSigning()`: the request key, the only addresses Clikgate may call from, and how many proxies of your own stand in front (`CLIKGATE_SIGNING_TRUSTED_PROXIES`, one digit). |
| `approve` | For `mode: approval`: an invokable class of yours, resolved from the container, given a `Clikgate\Signing\ApprovalRequest` and returning `$request->approve($storedHash, $who)`, `$request->refuse($storedHash, $who)` or `'pending'`, where `$storedHash` is the `documentsSha256` your tool kept when the person decided (it counts only when it is the hash of the documents in front of the signer now). Every decision names the exact documents it is for: keep yours by `$request->documentsSha256`, never by the request ID alone; a bare `'approved'` counts for nothing. With approval links in the settings file instead, serve the review page with `Route::clikgateSigningApprovals('/clikgate/approvals')->middleware('auth')`: the signed-in user's email goes into the decision. |
| `enabled` | `false` (`CLIKGATE_SIGNING_ENABLED=false`) keeps signing off. |

- Every decision dispatches `Clikgate\Laravel\Events\SigningDecided` (request ID, status, reason codes, key IDs, publisher; never message text), for your own audit log.
- When a process first takes requests (the worker starts, or the signing route is first used), one line goes to your log: `Clikgate signing is on: live key njqwrd5z7c3fhqdz (secret key), …; keys from the environment; rules built-in; mode rules; outgoing connection`. Keys appear only as key IDs. `Clikgate::signing()->status()` returns the same.
- **If the main key is lost or exposed:** `php artisan clikgate:signing-revoke live` (or `Clikgate::signing()->revoke('live')`) with the backup key in the environment. Apps stop trusting the main key with no app release. It can't be undone: put the backup key in `CLIKGATE_SIGNING_KEY` on every signing server. The notice names your organisation: `--organization`, else `organization` in your settings, else the one Clikgate reports for your API key.
- A set-up problem (a key in the wrong slot, a settings file that doesn't read) throws `ConfigurationException` when the client is made, and the message never contains a key. See the PHP SDK's Message signing section for the codes and the PHP extensions it uses.
- Rules catch harmful links, actions, requests for secrets and contact details. A misleading message that breaks no rule can still be signed: turn on `mode: approval` so a person on your team sees every message before your server signs it. A signature is good for a limited time, and Clikgate asks for a new one before it runs out: a renewal of what your server already signed, with nothing changed but its end date, is signed without asking a person again. Set `approval.renew_unchanged: false` in the signing settings to be asked for every renewal. When a message is ended, your server signs a notice that takes it away from phones only for a version it signed itself: the request must carry that signed message, and without it the answer is `withdrawal_not_proven`. At most `limits.withdrawals_per_hour` such notices are signed in an hour (60 when left out), and `approval.withdrawals: true` has a person see each one in approval mode.

## Messages your server sends

A flow's email and SMS steps ask **your own server** to send, through your own provider: Laravel's Mail, or anything you call yourself. Clikgate says who (your customer ID), what and when; your variables are filled and the address is found here. Addresses, phone numbers, names and filled values never go to Clikgate. The API key needs the scope `messages:send`; a test key gets Test messages only.

**Push** can go two ways. Clikgate sends it, with the Apple and Firebase keys you upload (`Clikgate::push()`); or your own server does, with a send function for `push` like the ones below. Choose the second when you don't want Clikgate to hold your push keys.

Name your classes in `config/clikgate.php`. Each has an `__invoke()` method and is made by the container:

```php
'messages' => [
    'variables' => ['first_name' => "The customer's first name"],        // names only, never a value
    'values' => App\Clikgate\CustomerValues::class,
    'contact' => App\Clikgate\CustomerContact::class,
    'send' => [
        'email' => Clikgate\Laravel\Messages\MailSender::class,          // Laravel's own Mail
        'sms' => App\Clikgate\SendSms::class,                            // your own send function
    ],
],
```

```php
final class CustomerValues
{
    public function __invoke(ValuesRequest $request): array              // ->customerId, ->needed, ->channel
    {
        return [
            'first_name' => User::find($request->customerId)?->first_name,
            'unsubscribe_url' => URL::signedRoute('messages.stop', ['user' => $request->customerId, 'channel' => $request->channel]),
        ];
    }
}

final class CustomerContact
{
    public function __invoke(ContactRequest $request): ?string           // null: the customer has none, and the message is skipped
    {
        $user = User::find($request->customerId);

        return 'email' === $request->channel ? $user?->email : $user?->phone;
    }
}

final class SendSms
{
    public function __construct(private SmsGateway $gateway) {}

    public function __invoke(SmsMessage $message): ?SendOutcome
    {
        $answer = $this->gateway->send($message->contact, $message->sms->text, idempotencyKey: $message->id);
        if (429 === $answer->status()) {
            return SendOutcome::retry('rate_limited', 120);              // only when it is certain that nothing was sent
        }

        return $answer->successful() ? null : SendOutcome::failed('provider_rejected');   // nothing returned: accepted
    }
}
```

**Provider connectors** send through your own account at a provider, so you don't write that class yourself. Give the connector's name and its options in `send`; emails come from your `mail.from` address unless you give `from_email`:

```php
'send' => [
    'email' => ['connector' => 'sendgrid', 'api_key' => env('SENDGRID_API_KEY')],
    'sms' => ['connector' => 'termii', 'api_key' => env('TERMII_API_KEY'), 'sender' => 'Shop', 'base_url' => env('TERMII_BASE_URL')],
    'push' => ['connector' => 'fcm', 'service_account' => env('FIREBASE_SERVICE_ACCOUNT')],
],
```

Email: `sendgrid`, `brevo`, `ses`, `smtp`. SMS: `termii`, `infobip`, `africas_talking`, `twilio`. Push: `fcm`, `apns`. The options are those of the [PHP SDK's table](https://github.com/clikgate/clikgate-php#messages-your-server-sends), in snake_case. They need `contact`, whose phone numbers must have their country code.

Then run the worker next to your queue workers (Supervisor, a container):

```bash
php artisan clikgate:messages          # until stopped; --once for the scheduler, --wait=0 to not wait for work
```

- **One worker sends its messages one after another:** run several for more at the same time (Supervisor's `numprocs`), on as many servers as you like; each message goes to one of them. Told to stop, it finishes the message in hand: set `stopwaitsecs` longer than a poll and a send (90). Restart it when you deploy, like your queue workers. It is another process than `clikgate:signer`.
- **`MailSender`** sends through your default mailer, or the one `messages.mailer` names, from your `mail.from.address`, with the sender's name your team wrote (else `mail.from.name`) and the `List-Unsubscribe` header. The content is sent as it is, never read as a Blade view. Over SMTP each email has a connection of its own, and only what was certainly not taken is tried again: no connection, or the server's own "not now". A connection lost on the way is `failed`, so nobody gets an email twice; with other mail transports every error is `failed`. Set the mailer's `timeout` (15, for example) below `send_timeout`.
- The `send_request.failed` webhook says which message wasn't sent, and why (`$event->asSendRequestFailure()`).
- **What a send function returns**, what is in `$message`, and what counts as a value: see [Messages your server sends](https://github.com/clikgate/clikgate-php#messages-your-server-sends) in the PHP SDK. An exception or `false` is `failed` and never sent again; any other value counts as accepted.
- You can also set functions in a service provider: `Clikgate::messages()->onSend('push', fn (PushMessage $message) => …)`.
- **Rich push:** when a flow's push step uses a rich push design, `$message->push->rich` holds it (null for a plain push). The `fcm` and `apns` connectors send it as a rich push by themselves. In a send function of your own, `Clikgate\Messages\RichPush::data($message)` gives the add-on's data fields (`->data`, and `->dataOnly` for whether Android gets a data message), the APNs keys (`->apns`) and the collapse ID (`->collapseId`); see "Rich push" under [Messages your server sends](https://github.com/clikgate/clikgate-php#messages-your-server-sends) in the PHP SDK.

**On a serverless host** (Laravel Vapor, for example), use the webhook route instead. Add a webhook endpoint for `send_request.created` only, put its secret in `CLIKGATE_WEBHOOK_SECRET`, and call `Clikgate::messages()->declare()` once per deployment. The route needs no CSRF token: what isn't signed with the secret is refused. Clikgate waits 10 seconds for the answer.

```php
// routes/web.php
Route::clikgateMessages('/clikgate/messages');
```

**Opt-outs.** A link in an email is also opened by scanners, so opening it changes nothing: the button does.

```php
Route::get('/messages/stop/{user}/{channel}', fn () => view('messages.stop'))->name('messages.stop')->middleware('signed');
Route::post('/messages/stop/{user}/{channel}', function (string $user, string $channel) {
    Clikgate::messages()->optOut($user, $channel);                       // optIn() undoes it

    return view('messages.stopped');
})->middleware('signed');
```

`Clikgate::messages()` also has `getOptOuts()`, `reportOptOuts()`, `reportDelivery()` and `fill()`. The other settings are `variable_style`, `values_timeout` (2 seconds), `send_timeout` (60 seconds) and `concurrency` (how many messages one poll may bring). With [message signing](#message-signing) on, its rules also look at what is to be sent. Your classes are in [`examples/messages`](https://github.com/clikgate/clikgate-sdks/tree/main/server/php-laravel/examples/messages).

## Everything else

- `Clikgate::payments()->fromPaystack($verifyResponse)` (and `fromFlutterwave`, `fromMonnify`, `fromStripe`, `confirm([...])`): confirm a payment **right after your own verification with the gateway**, never with data from the browser or the app (see the PHP SDK's Payments section).
- `Clikgate::goal('order_paid', ['reference' => 'T123456', 'provider' => Provider::Paystack])` reports a payment on a Payment goal; results carry `status` (`GoalStatus`: `counted`, `waiting`, `received`, `refused`). See the PHP SDK's Payment goals section.
- `Clikgate::goals()->send(…)`, `Clikgate::links()`, `Clikgate::clickIds()` and `Clikgate::api()`. Link methods return typed models (`$link->shortUrl`) that keep array access (`$link['short_url']`).
- `Clikgate::referrals()->getOrCreateReferrer('rpg_01J…', ['customerId' => $customerId, 'code' => 'ADA2024'])` creates the user's referrer with your own code instead of a generated one (2.1.1 or newer; 3-32 letters, digits, `-` or `_`, stored exactly as you send it and unique in your organisation ignoring case; errors: `ConflictException` `code_taken` (409), `InvalidRequestException` `invalid_code` or `reserved_link_ending` (422)). It applies only when the referrer is created: later calls for the same user return the same referrer and code. `externalCode` keeps a code from an older referral system working alongside it.
- `Clikgate::referrals()->getOrCreateDefaultReferrer(['customerId' => $customerId])` creates the user's referrer in your organisation's default programme, without its ID (2.2.0 or newer); `archiveProgram`, `restoreProgram`, `pauseProgram`, `resumeProgram` and `makeDefaultProgram` manage programmes.
- `Clikgate::referrals()`, `Clikgate::privacy()`, `Clikgate::people()`, `Clikgate::installs()` and `Clikgate::codes()`: typed resources (see the PHP SDK's "Referrals, privacy, people, installs and codes" section).
- `Clikgate::customers()` and `Clikgate::segments()`: the Customer Trail by your own customer ID (`get`, `list`, `timeline`, `setAttributes`, `setTags`, `listTags`, `export`, `delete`, `getDeletion`) and segments and manual groups (`list`, `get`, `create`, `update`, `delete`, `members`, `addMembers`, `removeMembers`, `summary`); see the PHP SDK's "Customers and segments" section. Customer IDs are sent in the request body, never in a URL.
- `Clikgate::questionAnswers()`: answers to the question blocks of your in-app messages (`list`, `listPage`, `lookup`, `lookupPage`, `summary`, `export`); see the PHP SDK's "Question answers" section.
- `Clikgate::referralCodes()`: custom referral codes for a person (by your customer ID), a partner or a campaign (`Clikgate::referralCodes()->create(['programId' => $programId, 'owner' => ['type' => 'person', 'customerId' => (string) $user->id], 'code' => 'LAGOSFAIR'])`, `list`, `listPage`, `get`, `update`, `disable`, `enable`, `check`, `suggest`); see the PHP SDK's "Custom referral codes" section. Customer IDs are sent in the request body and never logged.
- `Clikgate::creatorProgramme()`: your server's part in your creator programme: decide on earnings (`Clikgate::creatorProgramme()->approve($programId, $earningId)`, `reject`, `hold`, `reverse`), confirm in-app rewards (`markDelivered`, `markDeliveryFailed`, `retryDelivery`, `markGiven`), link creators to users of your app (`linkUser`, `unlinkUser`), add statement adjustment notes and list earnings and creators; see the PHP SDK's "Creator programme decisions and rewards" section. External user IDs, notes and emails are never logged.
- `Clikgate::flows()`, `Clikgate::websiteMessages()`, `Clikgate::discountCodeLists()` and `Clikgate::customerImports()`: flows (`Clikgate::flows()->addPeople($flowId, [(string) $user->id])`, `results`, `publish`, `pause`, `export`, …; reports take `['versionId' => $versionId]` for one version of the flow), website messages (`Clikgate::websiteMessages()->results($messageId)`, …), discount code lists for flow steps and imports of your existing customers; see the PHP SDK's "Flows, website messages, discount codes and customer imports" section. Customer IDs and discount codes are sent in the request body and never logged.
- `Clikgate::installations()` and `Clikgate::carts()`: uninstalls reported by your server (`Clikgate::installations()->reportUninstalled($installationId, ['appId' => $appId, 'provider' => 'apns'])`, `reportPushResults`, `getCheckRequest`; read Apple's and Firebase's answers with `Installations::pushResultFromApns()` and `pushResultFromFcm()`) and cart events from your server (`Clikgate::carts()->reportEvents(['customerId' => (string) $user->id, 'events' => [...]])`); see the PHP SDK's "Uninstalls reported by your server" and "Cart events from your server" sections. Installation IDs and customer IDs are never logged.
- `Clikgate::push()`: push sent by Clikgate (`Clikgate::push()->setApnsCredentials($appId, ['keyId' => $keyId, 'teamId' => $teamId, 'topic' => 'com.shop.app', 'p8' => $p8])`, `Clikgate::push()->updateSending($appId, ['clikgateSends' => true])`, `getSendingStatus`, `setFcmCredentials`, `listCredentials`, `deleteCredentials`, `testCredentials`) and flow push results (`Clikgate::flows()->pushResults($flowId)`); see the PHP SDK's "Push sent by Clikgate" section. The push keys and device tokens are never logged.
- `Clikgate::verifyWebhook($request->getContent(), $request->header('Clikgate-Signature'), $secret)` returns a `Clikgate\Model\WebhookEvent`: `asReferral()`, `asReferrer()`, `asGoalEvent()`, `asInstall()`, `asPayment()`, `asConversion()`, `asDeviceChange()`, `asCustomerStatusChange()`, `asSegmentMembership()`, `asFlowEntry()`, `asFlowConversion()`, `asFlowStepFailure()`, `asUninstallCheckRequest()`, `asPushCredential()`, `asSendRequestFailure()`, `asAlreadyReferred()` (an existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically); compare `$event->type` with the `EventType` string constants; `$event['type']` keeps working.
- `app(\Clikgate\Clikgate::class)` gives the client itself.

See [`clikgate/clikgate-php`](https://github.com/clikgate/clikgate-php#readme). The full example is in `examples/routes/web.php`.

Licence: MIT. Security: report vulnerabilities to support@clikgate.com; see the [trust centre](https://clikgate.com/trust).
