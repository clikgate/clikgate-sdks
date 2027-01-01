# Changelog: clikgate/clikgate-laravel

All notable changes to this package. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package uses [semantic versioning](https://semver.org/).

## [Unreleased]

- **Added:** `Clikgate::creatorProgramme()`. No config change.

## [2.8.0] - 2027-01-01

- **Added:** `Clikgate::referralCodes()`: custom referral codes from `clikgate/clikgate-php` (see its changelog): `create()`, `list()`, `listPage()`, `get()`, `update()`, `disable()`, `enable()`, `check()` and `suggest()`. Nothing changes in the configuration.
- **Added:** rich push from your own server, from `clikgate/clikgate-php` (see its changelog): a send function for `push` gets `$message->push->rich`, and `Clikgate\Messages\RichPush::data($message)` gives what the push carries for the app's rich push add-on. The `fcm` and `apns` connectors in `config/clikgate.php` send a rich push by themselves; no config change is needed.

## [2.7.0] - 2026-12-29

- **Changed:** needs `clikgate/clikgate-php` 2.7.0, which signs delivery settings and withdrawal notices and renews an unchanged message without a second approval (see its changelog). The settings come from the same signing settings file, so no code or config change is needed in a Laravel application.

## [2.6.0] - 2026-12-21

### Messages your server sends

- **Added:** a flow's email and SMS steps ask your own server to send; its push step can too, when you don't want Clikgate to hold your push keys (see `clikgate/clikgate-php` 2.6.0). `clikgate.messages` in the config names your variables and your invokable classes: `values`, `contact` and `send` by channel. `Clikgate::messages()` has `optOut()`, `optIn()`, `getOptOuts()`, `reportOptOuts()`, `reportDelivery()`, `fill()` and the rest.
- **Added:** `php artisan clikgate:messages {--once} {--wait=25}`, the worker, and `Route::clikgateMessages('/clikgate/messages')`, the webhook route for serverless hosts (secret: `CLIKGATE_WEBHOOK_SECRET`).
- **Added:** provider connectors in the config: `'send' => ['sms' => ['connector' => 'termii', 'api_key' => env('TERMII_API_KEY'), …]]` sends through your own account at SendGrid, Brevo, Amazon SES, any SMTP server, Termii, Infobip, Africa's Talking, Twilio, Firebase or Apple (see `Clikgate\Connectors` in `clikgate/clikgate-php` 2.6.0). Emails come from your `mail.from` address unless you give another.
- **Added:** `Clikgate\Laravel\Messages\MailSender`: sends the emails with Laravel's own Mail, through your default mailer or the one `clikgate.messages.mailer` names. Over SMTP an email is tried again only when it was certainly not taken; a connection lost on the way is `failed`.
- **Added:** `$event->asSendRequestFailure()` on `Clikgate::verifyWebhook()` results: the `send_request.failed` webhook (see `clikgate/clikgate-php` 2.6.0).

### One version of a flow in every report

- **Added:** `Clikgate::flows()`: `abTests()`, `breakdown()`, `export()` and `abTestBreakdown()` take `versionId` in their options: the numbers of one version of a flow. Left out, a report covers every version, and existing calls work as before.

## [2.5.0] - 2026-12-19

### Push sent by Clikgate

- **Added:** `Clikgate::push()` (`getSendingStatus`, `updateSending`, `setApnsCredentials`, `setFcmCredentials`, `listCredentials`, `deleteCredentials`, `testCredentials`) through the facade, and `Clikgate::flows()->pushResults()` (see `clikgate/clikgate-php` 2.5.0). `$event->asPushCredential()` works on `Clikgate::verifyWebhook()` results. Nothing changes in the configuration.

### Uninstalls reported by your server and cart events from your server

- **Added:** `Clikgate::installations()` (`reportUninstalled`, `reportStillInstalled`, `reportNoPushToken`, `reportPushResults`, `getCheckRequest`; the static helpers `Installations::pushResultFromApns()` and `pushResultFromFcm()`) and `Clikgate::carts()` (`reportEvents`) through the facade (see `clikgate/clikgate-php` 2.2.0). `$event->asUninstallCheckRequest()` works on `Clikgate::verifyWebhook()` results. Nothing changes in the configuration.

## [2.4.0] - not published separately (included in 2.5.0)

### Flows, website messages, discount code lists and customer imports

- **Added:** `Clikgate::flows()`, `Clikgate::websiteMessages()`, `Clikgate::discountCodeLists()` and `Clikgate::customerImports()` through the facade (see `clikgate/clikgate-php` 2.2.0). `$event->asFlowEntry()`, `asFlowConversion()`, `asFlowStepFailure()` and `asFlowAction()` work on `Clikgate::verifyWebhook()` results. Nothing changes in the configuration.

## [2.3.0] - 2026-12-18

### Customers and segments

- **Added:** `Clikgate::questionAnswers()` (answers to the question blocks of in-app messages), and through `Clikgate::customers()` and `Clikgate::segments()` the new `setTags`, `listTags`, `export` (with `ExportColumn` and the `tag` filter), `addMembers` and `removeMembers` and manual groups, and paged `lookup` / `lookupPage` of question answers (see `clikgate/clikgate-php` 2.2.0).

## [2.2.0] - 2026-12-18

### Consent before the click-ID cookie

- **Changed:** the `clikgate` middleware and `$request->clikgateClickId()` read and write the `_cg_<param>` cookie only when the visitor allowed attribution or doesn't need to (see `clikgate/clikgate-php` 2.2.0). Without a setting, the cookie is used when the web script marked it (`_cg_ok=1`), or when the visitor's country is unknown or outside the EEA, the UK and Switzerland. A click ID in the query string or the `Clikgate-Click-Id` header is not affected.
- **Added:** `cookie.consent` in `config/clikgate.php` (null, true, false, or an invokable class given the request) and `Clikgate::consentUsing(fn (Request $request): bool => …)` to tell the middleware from your own consent banner.
- **Changed:** `Route::clikgateKeep()` keeps a click ID with `_cg_ok=1` when the web script says `"attribution": "allowed"`. A web script from before this change sends no statement: consent is then unknown, and the edge rule decides on the request (the `_cg_ok=1` cookie, else the visitor's country): outside the EEA, the UK and Switzerland it keeps the click ID exactly as before (no `_cg_ok`); inside them it answers `400` and sets nothing. Any other value gets `400`. The provider excludes `_cg_ok` from `EncryptCookies`.

### Customers and segments

- **Added:** `Clikgate::customers()` and `Clikgate::segments()` through the facade (see `clikgate/clikgate-php` 2.2.0): the Customer Trail by your own customer ID and segments. `$event->asCustomerStatusChange()` and `$event->asSegmentMembership()` work on `Clikgate::verifyWebhook()` results. Nothing changes in the configuration.

### Message signing

- **Added:** message signing through the client (see `clikgate/clikgate-php` 2.2.0): `config/clikgate.php` gains `signing` (`key`, `backup_key`, `test_key`, `rules`, `request_key`, `allowed_ips`, `trusted_proxies`, `approve`, `enabled`), read from the `CLIKGATE_SIGNING_*` variables. Signing is on when the keys are set and off without them.
- **Added:** `php artisan clikgate:signer`, the worker that runs the outgoing connection, and `php artisan clikgate:signing-revoke live`.
- **Added:** `Route::clikgateSigning('/clikgate/sign')`, the signing route for serverless hosts, and `Route::clikgateSigningApprovals()`, the review page of approval links.
- **Added:** `Clikgate::signing()` and the `Clikgate\Laravel\Events\SigningDecided` event for every decision.
- **Changed:** follows the current signing core of `clikgate/clikgate-php` 2.2.0. The `approve` class is given a `Clikgate\Signing\ApprovalRequest` and answers `$request->approve($storedHash)`, `$request->refuse($storedHash)` or `'pending'` (a bare `'approved'` no longer counts). `Route::clikgateSigning()` answers `503 signing_off` while signing is off and reads no body before the request key's signature is there. The review page takes the signed-in user as the approver. `clikgate:signing-revoke` takes the organisation from the settings, then from Clikgate, when `--organization` isn't given. Settings given as an array take `limits.max_start_days` and the other settings of the current core.

### The default referral programme

- **Added:** `Clikgate::referrals()->getOrCreateDefaultReferrer(['customerId' => …, 'appId' => …])`, `archiveProgram`, `restoreProgram`, `pauseProgram`, `resumeProgram`, `makeDefaultProgram` and `$event->asAlreadyReferred()` come through the facade (see `clikgate/clikgate-php` 2.2.0).
- Requires `clikgate/clikgate-php` 2.2.0.
- **Note:** An existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically.

### Your own referral code

- **Added:** `Clikgate::referrals()->getOrCreateReferrer($programId, ['customerId' => …, 'code' => …])` passes `code` through: your own exact Clikgate code for a new referrer.

### Your customer ID on confirmed payments

- **Added:** `Clikgate::payments()->confirm([..., 'customerId' => …])` and the helpers' `customerId` option pass your customer ID through, so repeat payments from the same customer are recognised.

## [2.1.0] - 2026-11-21

### Typed models

- **Fixed:** `Clikgate::identifyUser(['installation' => $request->clikgateInstallation(), ...])` works: the parsed installation is accepted as well as the raw header.
- **Added:** `Clikgate::referrals()`, `Clikgate::privacy()`, `Clikgate::people()`, `Clikgate::installs()` and `Clikgate::codes()`, the new resources of `clikgate/clikgate-php` 2.1.0, which return typed models (`$referrer->customerId`, `$referral->reward?->referrer?->amount`).
- **Changed:** `Clikgate::verifyWebhook()` returns a `Clikgate\Model\WebhookEvent` with `asReferral()`, `asReferrer()`, `asGoalEvent()`, `asInstall()`, `asPayment()`, `asConversion()`, `asDeviceChange()`, and `$event->type` (compare it with the `EventType` string constants); array access (`$event['type']`) keeps working.
- **Changed:** link methods (`Clikgate::links()`) return `Link`, `LinkUpdateResult` and `Page` objects, not arrays. Array access (`$link['short_url']`) keeps working, but `is_array()` on a link result is now `false`, so code that checks it breaks: call `->toArray()` to get the array.
- Requires `clikgate/clikgate-php` 2.1.0.

## [2.0.3] - unreleased

### Identify users with the installation header

- **Added:** `$request->clikgateInstallation()`: the app's `Clikgate-Installation` header as a `Clikgate\Installation` (`->appId`, `->installationId`), or `null` when it is missing or invalid. Spread `$installation->toArray()` into `Clikgate::identifyUser()`, after your own sign-in check, with your signed-in user's ID (never a customer ID read from the request). `Clikgate::identifyUser()` also takes the raw header as `installation`, and `appId` is optional. Requires `clikgate/clikgate-php` 2.0.3.

## [2.0.1] - unreleased

### Existing users

- **Added:** `Clikgate::createIdentityToken($customerId, ['customerSince' => $user->created_at])` makes a version 2 token with the account date; `Clikgate::identifyUser()` takes `customerSince` and `customerSinceReplace`; `Clikgate::knownCustomers()` imports and removes existing customers. Requires `clikgate/clikgate-php` 2.0.1.

## [2.0.0] - unreleased

### Breaking: track() removed in favour of goal()

- **Removed:** `track()` and app events are gone from Clikgate in favour of one method, `goal()`, for anything that happens in an app, website or server. A name that isn't set up as a goal yet still arrives (status `received`) and shows in the dashboard under "Seen from your app and website", ready to be counted. This package now requires `clikgate/clikgate-php` ^2.0, which drops the generated app events resource: send goals with `Clikgate::goal()` or the queued goal sending.

### Breaking: Laravel 11 is no longer supported; Laravel 12+ required

- **Removed:** Laravel 11 support. Every Laravel 11.x release now has a security advisory (Laravel 11 has been end of life since 2026-03-12), so Composer refuses to install it. This version needs Laravel 12 or 13 (`illuminate/*` `^12.0 || ^13.0`); PHP 8.2+ as before.

### Strict goal names
- A queued goal (`SendGoal`) refused with `unknown_goal` (the organisation accepts only set-up goals) or `goal_archived` ends the job without failing it: it is never retried or kept as a failed job. With `LOG_LEVEL=debug` the SDK logs "Goal `{name}` isn't set up in Clikgate" (goal name only).

### Identity tokens
- `Clikgate::createIdentityToken($customerId, ['appId' => …])` with the new config keys `identity_secret` (`CLIKGATE_IDENTITY_SECRET`) and `identity_secrets` (`CLIKGATE_IDENTITY_SECRETS`, a JSON object of app IDs to secrets). A malformed `identity_secrets` only fails token creation (`invalid_identity_secrets`); the rest of the client keeps working. Guide: https://clikgate.com/docs/identify-users.
- `Clikgate::identifyUser([...])` on the facade, documented with path B (`appId` + `installationId` + `customerId`, no secret or token).
- From `clikgate/clikgate-php`: `GoalStatus::Received` and the app events resource removed from the generated API.

### Hashed email and phone for ad network matching
- `\Clikgate\HashForAds::hash()` and the goal options `hashedEmail`, `hashedPhoneE164`, `hashedPhoneDigits` (from `clikgate/clikgate-php`) work through the facade and `SendGoal`.

### Keeping the click ID
- **Added:** `Route::clikgateKeep('/cg/keep')`: the `/cg/keep` route for the web script's `data-server-endpoint="/cg/keep"` (controller `Clikgate\Laravel\Http\Controllers\KeepClickId`). It skips Laravel's CSRF middleware for that route only (it checks `Sec-Fetch-Site` / `Origin` itself) and uses `cookie.days`, `cookie.domain` and the new `cookie.keep_secure` (default true) from `config/clikgate.php`.
- **Changed:** the `clikgate` middleware also sets the `_cg_kept=s` marker (from `clikgate/clikgate-php`), and the provider excludes `_cg_kept` from `EncryptCookies`.
- `Clikgate::clickIds()->context($request)` and the goal options `keptBy`, `browserEngine`, `platform` work through the facade and `SendGoal`.

### Breaking
- With `clikgate/clikgate-php` (Unreleased), a goal event's `status` is the `GoalStatus` (`counted`, `waiting`,
  `refused`); the conversion state moved to `event_status`. See that package's changelog.

### Added
- The `provider` goal option and the `GoalKind`, `GoalStatus` and `Provider` enums of `clikgate/clikgate-php` work
  through the facade, the manager and `SendGoal`.
- `Clikgate::payments()`: the PHP SDK's `payments` resource (`confirm`, `fromPaystack`, `fromFlutterwave`, `fromMonnify`, `fromStripe`, `buildFrom*`) through the facade and the manager.

## [1.1.0] - unreleased

### Changed
- With `clikgate/clikgate-php` 1.1, each `SendGoal` attempt sends a random `Idempotency-Key`; the API dedupes goal events by goal and reference, so a queue retry still never counts twice.

## [1.0.0] - unreleased (first release)

### Added
- Auto-discovered `ClikgateServiceProvider` (client singleton from `config/clikgate.php`), the `Clikgate` facade, the `clikgate` middleware alias, the `$request->clikgateClickId()` macro, and the click-ID cookie excluded from `EncryptCookies`.
- Queued sending with `CLIKGATE_QUEUE` (`Clikgate\Laravel\Jobs\SendGoal`).
- Laravel 11, 12 and 13; PHP 8.2+.
