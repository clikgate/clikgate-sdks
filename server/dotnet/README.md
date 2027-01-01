# Clikgate (.NET)

The official Clikgate server SDK for .NET. It:

- sends goals in three lines;
- keeps the click ID;
- verifies webhooks;
- has private mode built in.

Targets: `netstandard2.0` (.NET Framework 4.6.2+, for banks still on it), `net8.0` and `net10.0`. It has no dependencies on .NET 8+, and only `System.Text.Json` on .NET Standard 2.0. It is async-first, with nullable reference types.

```bash
dotnet add package Clikgate
dotnet add package Clikgate.AspNetCore     # ASP.NET Core: AddClikgate(), UseClikgateClickId()
```

```csharp
using Clikgate;

var clikgate = new ClikgateClient();                       // reads CLIKGATE_API_KEY (cg_live_… or cg_test_…)
clikgate.Goal("account_opened", new GoalOptions { ClickId = clickId, Reference = "APP-55231", Value = 2_000_000m });
```

Create one client and reuse it. It is thread-safe.

- **`Goal()`** never throws. It queues the event, and a background worker sends it in batches with safe retries.
- **`GoalAsync()`** sends at once and awaits, and still never throws.
- **`Goals.SendAsync()`** awaits the API and returns the `GoalEvent`: `Status` is `GoalStatus.COUNTED`, `WAITING`, `RECEIVED` or `REFUSED` (with `Reason`), plus `GoalKind` (`GoalKind.STANDARD` or `GoalKind.PAYMENT`), `EventStatus`, `AttributedTo`, …. `received` means the name isn't ticked as a goal in the dashboard yet (or the goal is archived): it is stored, not counted, and shows in Measure › Seen from your app and website. Every status is a result, never an error, and none is retried. Goals work on every plan, up to the plan's allowance.

`Goal()` is the only goal method: there is no separate payment method. The goal's kind (Standard or Payment) is set in the goal's settings in the dashboard, never in the call.


### Match by hashed email or phone (ad networks)

If the business has turned on matching by hashed email or phone for an ad network destination, a goal can carry the customer's email and phone as SHA-256 hashes. `HashForAds.Hash(email, phone)` normalises and hashes them on your server (pure and offline; either argument may be null): the email is trimmed and lowercased, and the phone must include its country code (`+234 803 123 4567` or `00234…`; a national number such as `0803 123 4567` is refused with `invalid_argument`). Pass the result with `.WithHashed(…)`, or set `HashedEmail`, `HashedPhoneE164` and `HashedPhoneDigits` yourself (64 lowercase hex characters, else a local `invalid_hashed_identifier`).

```csharp
clikgate.Goal("account_opened", new GoalOptions { ClickId = clickId, Reference = "APP-55231" }
    .WithHashed(HashForAds.Hash(customer.Email, customer.Phone)));
```

In private mode, hash on your own server: Clikgate never hashes for you there. The hashes are never written to the SDK's logs or `OnError` context.

## Identify your users

Two ways to tell Clikgate which of your users is using the app. Full guide: https://clikgate.com/docs/identify-users. The customer ID is your own user ID from your database, never an email, phone number or ID number. Anonymous users don't need either path.

**Path A (default): identity token.** Create the identity secret in Developers › SDKs › your app › Set up identity › Identity secret and store it as `CLIKGATE_IDENTITY_SECRET` on your server only. `IdentityTokens.Create(customerId, appId)` (also `clikgate.CreateIdentityToken()`, with `ClikgateOptions.IdentitySecret` / `IdentitySecrets`; ASP.NET Core: `Clikgate:IdentitySecret`, `Clikgate:IdentitySecrets:<appId>`) signs a token with no network call; return it in the responses the app already calls, and the app passes it to the mobile SDK's `identifyUser()`. Tokens last 30 days by default and are never force-refreshed. Throws `ClikgateServerOnlyException` under MAUI or Xamarin and in browser (WebAssembly) builds.

```csharp
// sign-in and "current user" responses: one extra field
return Results.Ok(new { user, clikgateIdentityToken = IdentityTokens.Create(user.Id) });   // reads CLIKGATE_IDENTITY_SECRET
IdentityTokens.Create(user.Id, appId: "app_…");                                            // several apps: CLIKGATE_IDENTITY_SECRETS
```

**Path B: the installation header, no secret or token.** The mobile SDK gives your app a `Clikgate-Installation` header (`<app_id>:<installation_id>`, not a secret), which the app sends to your server with its sign-in request and signed-in requests. After your own sign-in check succeeds, and at every signed-in app open, pass it to `IdentifyUserAsync` as `Installation` with your signed-in user's ID. Your server never needs to know which Clikgate app ID belongs to which platform. Clikgate accepts installations active in the last 7 days.

- **The customer ID always comes from your own authenticated user.** The header only names the app installation. Call `IdentifyUserAsync` only after your sign-in check succeeds, and never read the customer ID from the request.
- **A missing or invalid header is ignored** (`null`, never an error or a log line): skip the call. Parsing is strict: `app_…`, one colon, a lowercase UUID, at most 128 characters, trimmed.
- **`AppId` is optional.** With only an installation ID, Clikgate finds the app. If the same installation ID is active in several of your apps (iOS apps sharing a Keychain access group can share one), the API answers `409 installation_in_several_apps`, a `ConflictException` with param `app_id`: send `AppId` too.

```csharp
// ASP.NET Core (Clikgate.AspNetCore): the header, parsed; null when missing or invalid
app.MapPost("/login", async (HttpContext ctx, Credentials credentials, IClikgateClient clikgate) =>
{
    var user = await SignInAsync(credentials);             // your own sign-in check first
    if (user is null) return Results.Unauthorized();
    if (ctx.GetClikgateInstallation() is { } installation)
        await clikgate.IdentifyUserAsync(IdentifyUserParams.For(installation, user.Id));
    return Results.Ok();
});

// Or pass the raw header value (ignored when missing or invalid)
await clikgate.IdentifyUserAsync(new IdentifyUserParams { Installation = Request.Headers["Clikgate-Installation"], CustomerId = user.Id });
```
## Customers from before Clikgate

Tell Clikgate who was already your customer before you added it, so they are never counted as a referral or a new customer. Send the account's creation date with the identity token (version 2) or from your server, and import the rest of your existing customers once. Use your own customer IDs, never emails or phone numbers: Clikgate stores a keyed fingerprint of each imported ID, not the ID itself. Not available in private mode. Guide: https://clikgate.com/docs/identify-users.

```csharp
var token = clikgate.CreateIdentityToken(user.Id, null, user.CreatedAt); // version 2 (a DateTimeOffset); null → version 1
await clikgate.IdentifyUserAsync(new IdentifyUserParams { Installation = Request.Headers["Clikgate-Installation"], CustomerId = user.Id, CustomerSince = user.CreatedAt });
var result = await clikgate.KnownCustomers.ImportAsync(new[] { new KnownCustomer("u_10482", new DateTimeOffset(2024, 3, 2, 0, 0, 0, TimeSpan.Zero)) }); // batches of 10,000
```

## People: identify a user and label them

Link a click, an app installation or your customer ID to a person, and give them a label your team sees instead of the click ID (1-80 characters; Growth and up). From your server this is always verified. Goals take the same `label`, and `isFirst` from your server is what counts a new customer. Don't put information in labels that your customers wouldn't expect you to keep.

```csharp
await clikgate.IdentifyUserAsync(new IdentifyUserParams { ClickId = order.ClickId, CustomerId = "user_42", Label = "Ada (VIP)" });
clikgate.Goal("account_opened", new GoalOptions { ClickId = clickId, Reference = "APP-55231", IsFirst = true, Label = "Ada (VIP)" });
```

## ASP.NET Core

```csharp
builder.Services.AddClikgate();           // binds the "Clikgate" configuration section
var app = builder.Build();
app.UseClikgateClickId();

app.MapPost("/applications", (HttpContext ctx) => Save(ctx.GetClikgateClickId()));
app.MapPost("/applications/{id}/approve", (string id, IClikgateClient clikgate) =>
    clikgate.Goal("account_opened", new GoalOptions { Reference = id, Value = 2_000_000m }));
```

`appsettings.json`:

```json
{ "Clikgate": { "ApiKey": "cg_live_…", "SendMode": "Background", "PrivateMode": "auto", "Timeout": "00:00:10" } }
```

- `AddClikgate(o => …)` overrides settings in code.
- The client is an `IClikgateClient` singleton. It logs through `ILogger` (category `Clikgate`, with the warning code as the `EventId` name).
- An `IHostedService` flushes queued goals in `StopAsync`.
- `AddClikgateMessages()` sends a flow's messages with your own services (see [Messages your server sends](#messages-your-server-sends)).
- The full example is in `examples/MinimalApi`.

## Keep the click ID

The pattern is: capture it on landing, save it with your own record, then send the goal later from any job.

- **ASP.NET Core:** `UseClikgateClickId()` and `HttpContext.GetClikgateClickId()`. The middleware keeps a `?cgid=…` in the first-party `_cg_cgid` cookie, which the web script also reads.
- **The app's installation** (`Clikgate-Installation` header, for `IdentifyUserAsync`): `HttpContext.GetClikgateInstallation()` from `Clikgate.AspNetCore` (no middleware needed), and by hand `Installation.ParseHeader(value)`. Each is an `Installation` (`AppId`, `InstallationId`) or `null`, never an error.
- **Elsewhere:**
  - `clikgate.ClickIds.FromRequest(url, name => headers[name])`
  - `clikgate.ClickIds.Persist((n, v) => response.AddHeader(n, v), clickId)`
  - `clikgate.ClickIds.FromPaymentMetadata(json)` for Paystack, Flutterwave, Shopify and WooCommerce payloads.

## Consent before the click-ID cookie

A website visit without consent never gets credit for a sale. A click ID kept in a cookie follows a visitor across visits, so the SDK reads and writes the `_cg_<param>` cookie only when the visitor allowed attribution or doesn't need to:

- **By default (the edge rule):** the cookie is used when the web script marked it with `_cg_ok=1` (it does that when it keeps a click ID with attribution allowed), or when the visitor's country is unknown or outside the EEA, the UK and Switzerland. The country comes from your CDN's header: `CF-IPCountry`, `CloudFront-Viewer-Country` or `X-Vercel-IP-Country`. Visitors elsewhere, and requests without a country header, are handled as before.
- **Your own consent banner, or consent required everywhere:** pass your decision.
- **Not affected:** a click ID in the query string (this request only, nothing stored) or in the `Clikgate-Click-Id` header (the web script already applied consent in the page).

```csharp
app.UseClikgateClickId(new ClickIdMiddlewareOptions
{
    Consent = ctx => ctx.Request.Cookies["cookie_consent"] == "all",   // however your banner stores it
});

var clickId = clikgate.ClickIds.FromRequest(url, name => headers[name], consent: allows);   // without the middleware
clikgate.ClickIds.Persist((n, v) => response.AddHeader(n, v), clickId, null, consent: true);   // also writes _cg_ok=1
```

With `consent: false` the cookie is never read, and `Persist` writes nothing and returns `false`. Clikgate checks consent on its side too: a goal whose `Consent` doesn't allow `attribution` is never credited to its click.

## Keep the click ID longer (Safari)

Safari, and every browser on iPhone, keeps a click ID saved by a script for up to 7 days (sometimes less). When your server saves it, it lasts as long as you choose, up to the browser's limit.

1. **Persist it from the query** when a visitor lands with `?cgid=…`: `UseClikgateClickId()` does it (also `Persist()` by hand), and adds the `_cg_kept=s` marker so goals report `kept_by: server_cookie`.
2. **The `/cg/keep` route**, for pages your server doesn't render itself (a static or cached landing page): add `data-server-endpoint="/cg/keep"` to the web script, and it posts the click ID from the page URL to that route once.

```csharp
builder.Services.AddClikgate();
var app = builder.Build();
app.UseClikgateClickId(new ClickIdMiddlewareOptions { Days = 90 });   // persists ?cgid=… on every page, with _cg_kept=s
app.MapClikgateKeep("/cg/keep", new Clikgate.CookieOptions { Days = 90 }); // POST /cg/keep for the web script
```

```html
<script src="https://sdk.clikgate.com/v1/static/clikgate.js" data-web-key="cgw_test_…" data-server-endpoint="/cg/keep" async></script>
```

- **Same server only.** The route must be served by the same host as the website (same scheme, host and port), because the cookie is first-party. It accepts only a same-origin `POST` (`Sec-Fetch-Site: same-origin`, else an `Origin` equal to the host), a JSON body of at most 1 KB with the same valid click ID in `click_id` and `page_click_id` and the web script's consent statement `"attribution": "allowed"` (without it, from an older script, the visitor's country decides, as for the cookie), and answers `204` with `Cache-Control: no-store, private` (`400`, `403` or `405` otherwise, always empty). It never redirects and never echoes or logs what it receives.
- **Antiforgery:** ASP.NET Core's antiforgery checks don't apply here: they cover form posts, and this minimal-API endpoint reads a JSON body itself and checks the origin. Nothing to switch off.
- **The cookie name comes from your configuration** (`ClickIdParam`, else `cgid`), never from the request. `Days` is 1 to 400 (default 30; anything else throws `InvalidRequestException` `invalid_argument` at startup); `Secure` is on unless you set `Secure = false`.
- **The cookie is readable by the page on purpose** (not `HttpOnly`): the web script needs to read it. It only holds the click ID. The route also sets the `_cg_kept=s` and `_cg_ok=1` markers.
- **Elsewhere:** `clikgate.ClickIds.KeepRoute(options).Respond(method, header, body)` returns a `KeepResponse` (status and headers to send); read at most `ClikgateKeepRoute.MaxBody + 1` bytes of the body.
- **Visitor context for goals:** `HttpContext.GetClikgateContext()` (or `clikgate.ClickIds.Context(url, header)`) returns a `ClickContext` with `ClickId`, `KeptBy` (`server_cookie`, `script_cookie`, `form` or null), `BrowserEngine` and `Platform`. The SDK reads the `User-Agent` to work these out; the User-Agent itself is never sent. Use `new GoalOptions { Reference = "APP-55231" }.WithContext(ctx.GetClikgateContext())`, or set `KeptBy`, `BrowserEngine` and `Platform` yourself. These three fields are allowed in private mode.

## Money

- `Value` is in **normal units** (₦2,000,000 is `2_000_000m`, never kobo) and is always sent as a decimal string.
- It accepts a `decimal` (with its scale kept), a `long`/`int`, or a decimal `string`.
- There are no `double` or `float` conversions.

## Webhooks

```csharp
var ev = Webhooks.Verify(rawBodyBytes, request.Headers["Clikgate-Signature"], secret);
```

- Pass the **raw** body bytes.
- Deliveries are at-least-once: dedupe on `ev.Id`.
- Use `Webhooks.VerifyAny(body, header, [newSecret, oldSecret])` while you rotate your own secrets.

## Message signing (in-app messages)

Your own server signs every in-app message before it can be published, and your app shows only messages that carry a signature from your keys. Clikgate stores and delivers signed messages but holds no signing key, so only messages your own server signed can appear in your app. Turn on approval in the settings file so a person on your team sees every message before your server signs it. A signature is good for a limited time, and Clikgate asks for a new one before it runs out: a renewal of what your server already signed, with nothing changed but its end date, is signed without asking a person again. Set `approval.renew_unchanged: false` in the signing settings to be asked for every renewal. When a message is ended, your server signs a notice that takes it away from phones only for a version it signed itself: the request must carry that signed message, and without it the answer is `withdrawal_not_proven`. At most `limits.withdrawals_per_hour` such notices are signed in an hour (60 when left out), and `approval.withdrawals: true` has a person see each one in approval mode.

**1. On by itself.** Put the three secret keys from Settings › In-app messages › Signing in the environment of the server that already runs this SDK. Nothing else to write: the client signs over an outgoing connection with its own API key, and opens no port and no route.

```bash
CLIKGATE_SIGNING_KEY=cgsk_live_…
CLIKGATE_SIGNING_BACKUP_KEY=cgsk_backup_…
CLIKGATE_SIGNING_TEST_KEY=cgsk_test_…
```

With several servers running, each request is signed once. Without these keys, signing stays off. Keys made in the dashboard are usually Ed25519, which .NET doesn't have built in: add the `Clikgate.Signing` package (Bouncy Castle) next to `Clikgate`, and the client finds it by itself. ECDSA P-256 keys need nothing more on .NET 8 and later.

```bash
dotnet add package Clikgate.Signing
```

**2. Keys in code**, for example from your own secrets manager. Keys given in code win, and then no key variable is read. One option may hold several keys (a key change), separated by commas, spaces, tabs or line breaks:

```csharp
var clikgate = new ClikgateClient(new ClikgateOptions { Signing = { Key = secrets["live"], BackupKey = secrets["backup"], TestKey = secrets["test"] } });
```

With ASP.NET Core, `Clikgate:Signing:Key`, `BackupKey`, `TestKey`, `Rules`, `RequestKey`, `AllowedIps`, `TrustedProxies` and `Enabled` are read from configuration. `Rules` also takes the settings as a dictionary; a null value in it is a setting that wasn't given.

**3. Key vault references** in place of keys, in the same three variables or options: `gcp-kms://projects/…/cryptoKeys/…`, `aws-kms://<key ARN>` or `aws-kms://REGION/alias/NAME`, `azure-kv://<vault>/keys/<name>/<version>`. The key never leaves the vault: the SDK sends it a digest and checks every signature it returns. It signs in with what the process runs as (a service account file or the metadata server; the AWS environment, web identity, container or instance credentials; an Azure managed identity, workload identity or client secret).

**4. Rules.** Without a settings file the built-in rules apply (no web domain, app paths without parameters, no custom action; requests for a PIN, OTP or password and contact details are refused). Give your own `clikgate-signing.yaml` with `CLIKGATE_SIGNING_RULES` or in code:

```csharp
new ClikgateOptions { Signing = { Rules = "./clikgate-signing.yaml" } };
```

In approval mode, `Signing.Approve` answers from your own approval tool, or the settings file's `approval.webhook` / `approval.links` ask your people; `app.MapClikgateSigningApprovals("/clikgate/approvals")` serves the review page of the links (serve it behind your own sign-in: the signed-in user's name goes into the decision). Every decision names the exact documents it is for: when a person decides, keep `view.DocumentsSha256` in your tool, and answer with that stored hash, never one taken from the request in front of you:

```csharp
Signing = { Approve = view => Task.FromResult(myTool.Find(view.Id) is { } d ? view.Approve(d.DocumentsSha256, d.Approver) : ApprovalAnswer.Pending()) }
```

`view.Refuse(storedHash, …)` refuses. An answer counts only when the stored hash is the hash of the documents in front of the signer now, so a decision never moves to other documents. A preview (a draft on one paired phone) is signed for half an hour from the moment it is signed: the signer writes its end, and the answer carries the signed texts.

**5. The signing route**, for a backend without a long-lived process. Set `CLIKGATE_SIGNING_REQUEST_KEY` (the request key from Settings › Signing; `CLIKGATE_SIGNING_ALLOWED_IPS` optionally limits the callers, and `CLIKGATE_SIGNING_TRUSTED_PROXIES`, one digit, says how many proxies of your own stand in front) and map the route:

```csharp
app.MapClikgateSigning("/clikgate/sign");
```

Elsewhere, `clikgate.Signing.Handler().HandleAsync(method, header, body, remoteAddress)` returns the status, headers and body to send. The route answers only requests signed with the request key. With signing off it still exists and answers every POST `503 signing_off`, so mapping it never fails because the keys aren't set.

**6. Revocation.** If the main key leaks, revoke it where the backup key is loaded. The backup key takes over at once, with no app release; then put the backup key in `CLIKGATE_SIGNING_KEY` on every signing server:

```csharp
await clikgate.Signing.RevokeAsync(SigningKeyRole.Live);
```

It sends the notice to Clikgate and returns it with `Sent`; if sending failed, `clikgate.Signing.SubmitRevocationAsync(notice)` sends it again. The organisation is the argument, else `organization` of the settings, else the one your API key belongs to.

**Limits.** A published message is signed for at most `limits.max_days` (90) days and at most `limits.max_start_days` (30) days before it starts (`window_too_long`, `start_too_far`), with five minutes of room for clocks that differ: Clikgate asks again nearer the time.

**7. One start-up line** at Information level (`ILogger`, or `Trace` by default), when the client starts to take requests, says signing is on and which keys and rules are loaded, by key ID, never the key. It is logged once per process; the settings file's path is shown whole. Up to three warnings follow it, each with its code: `signing_automatic_mode`, `signing_app_paths_open` (no app pages listed) and `signing_wildcard_without_link_domains` (a wildcard web domain and no `web.link_domains`). The line ends with `outgoing connection`, or `outgoing connection and signing route` when a request key is set:

```
Clikgate signing is on: live key njqwrd5z7c3fhqdz (secret key), backup key j4ifijqjvixs2b3h (secret key), test key 2hiyfhg5v3ttnvud (secret key); keys from the environment; rules built-in; mode rules; outgoing connection
```

- `clikgate.Signing.Status()` lists the loaded keys by key ID, where they came from, the rules, the mode and the version of the text rules' tables; `Signing.OnDecision` receives every decision for your own audit log (never the message text); `Signing.Enabled = false` keeps signing off.
- A set-up that can't work fails in the constructor with a `ConfigurationException` (`signing_key_invalid`, `signing_key_wrong_slot`, `signing_rules_invalid`, `signing_request_key_invalid`, `signing_allowed_ips_invalid`, `signing_approval_not_set_up`, `signing_vault_unavailable`, `signing_unavailable`, …). No message, log line, `ToString()` or JSON of the options or of the signer ever contains a key: configuration errors go through the redaction rule of the specification.
- On .NET Framework (the .NET Standard 2.0 build), sign in to Google Cloud KMS with your own access token, and P-256 secret keys need `Clikgate.Signing` too.
- The formats, the settings file and the rules are in [`../signing/SPEC.md`](../signing/SPEC.md); this SDK passes every file of [`../conformance/vectors/signing`](../conformance/vectors/signing).

## Messages your server sends

A flow's email and SMS steps ask **your own server** to send, through your own provider. Clikgate says who (your customer ID), what (the content) and when; this SDK fills your variables here, finds the address here, calls your send function and answers with a fixed word. Addresses, phone numbers, names and filled values never go to Clikgate. The API key needs the scope `messages:send`; a test key gets Test messages only.

**Push** can go two ways. Clikgate sends it, with the Apple and Firebase keys you upload (`client.Push`); or your own server does, with a send function for `MessageChannel.Push` like the ones below. Choose the second when you don't want Clikgate to hold your push keys.

```csharp
using Clikgate.Messaging;

clikgate.Messages.SetVariables(new MessageVariable("first_name", "The customer's first name"));   // names only, never a value

clikgate.Messages.OnValues(async (request, ct) =>                // request.CustomerId, Needed, Channel
{
    var user = await users.FindAsync(request.CustomerId, ct);
    return new Dictionary<string, object?> { ["first_name"] = user?.FirstName, ["unsubscribe_url"] = StopLink(request.CustomerId) };
});

clikgate.Messages.OnContact(async (request, ct) => (await users.FindAsync(request.CustomerId, ct))?.Email);

clikgate.Messages.OnSend(MessageChannel.Email, async (message, ct) =>
{
    var email = message.Email;                                   // filled; the values in the HTML are escaped
    var status = await mailer.SendAsync(message.ContactText!, email.Subject, email.Html, email.Text, email.Headers, message.Id, ct);
    return status == 429 ? SendOutcome.Retry(OutcomeCodes.RateLimited, TimeSpan.FromMinutes(2))
        : status < 400 ? SendOutcome.Accepted()
        : SendOutcome.Failed(OutcomeCodes.ProviderRejected);
});

clikgate.Messages.Connect();                                     // asks Clikgate for messages; no route, no open port
```

- **`Connect()`** runs on the thread pool of your web application or worker, on as many servers as you like: each message goes to one of them. Up to 5 messages are handled at the same time (`Concurrency`). It doesn't keep the process alive by itself. `CloseAsync(timeout)` and disposing the client wait for the messages in hand; `Messages.DisconnectAsync(timeout)` stops the messages only.
- **What your send function returns:** `SendOutcome.Accepted()`; `Skipped(CustomerNotFound | NoContact | OptedOut)`; `Failed(ProviderRejected | NotConfigured | …)`; `Retry(RateLimited | ProviderUnavailable, after)`. The codes are constants of `OutcomeCodes`. **Return `Retry` only when it is certain that nothing was sent.** An exception, or taking longer than `SendTimeout`, is `failed` and never sent again: the provider may have taken the message. A function that returns a `bool` says whether the provider took it (`false` is `failed`), and one that returns nothing is `accepted` when it completes.
- `message` has `Id` (the same for every try of one message: use it as your provider's idempotency key), `CustomerId`, `Contact` (whatever your contact function returned; `ContactText` when it is a text), `FlowId`, `StepId`, `Purpose`, `Livemode` and the channel's content: `Email` (`Subject`, `FromName`, `Html`, `Text`, `ProviderTemplateId`, `TemplateData`, `Headers` with `List-Unsubscribe`), `Sms` (`Text`) or `Push` (`Title`, `Body`, `ImageUrl`, `DeepLink`, `AppId`). `ToString()` shows its ID and channel only.
- **The contact function** skips the message (`no_contact`) with null or something empty; a `SendOutcome` ends it with that.
- **Values:** texts and whole numbers (write a `decimal` or a date as text yourself). An `HtmlString` counts as its text and is escaped like any other value. A missing value, one longer than 1,000 characters and one that holds a link (`https://…`, but also a bare `shop.com` or `192.0.2.7`) take the fallback your team wrote; without one the message is skipped. So do values that make a link together, or with the text next to them, and in HTML a value that stands anywhere but in text or a quoted `alt` or `title` (in a comment, one that could end it). `unsubscribe_url` is an `https` address of your own.
- **Your functions run outside any request**, so there is no `HttpContext`. One that passes its time has its `CancellationToken` cancelled and is left behind: pass the token on, and give a provider's client a timeout shorter than `SendTimeout`. While 50 of them hang, no new message is taken.

**Your provider.** This SDK has no ready-made provider connectors: write your own send function, as above, with your provider's client or HTTP API. It must answer `failed` when it can't tell whether the provider took the message.

**Rich push.** When a flow's push step uses a rich push design (a countdown, a big picture, a progress bar, a carousel, buttons), `message.Push.Rich` (a `RichPush`) holds the design's IDs and the values your server filled for it; it is null for a plain push. `RichPush.Data(message)` gives what the push carries for the app's rich push add-on:

```csharp
clikgate.Messages.OnSend(MessageChannel.Push, async (message, ct) =>
{
    var data = new Dictionary<string, string> { ["clikgate_message_id"] = message.Id };
    var rich = RichPush.Data(message);                            // null for a plain push
    if (rich is not null)
    {
        foreach (var pair in rich.Data) data[pair.Key] = pair.Value; // the add-on's fields; send Android a data message only when rich.DataOnly
    }
    // APNs: add rich.Aps to "aps", put rich.Cg in "cg", apns-collapse-id rich.CollapseId
    await myPushService.SendAsync(message.ContactText!, message.Push.Title, message.Push.Body, data, ct);
});
```

- **Android:** when `rich.DataOnly`, send a data message (no `notification`) with `rich.Data`, so it reaches the add-on in the background; otherwise some Android device of the person can't draw it, so send the plain alert. **iPhone:** always the alert (`message.Push.Title`, `Body`), with `rich.Aps` added to `aps` and `rich.Cg` as `cg`. The push's end is the earlier of `message.ExpiresAt` and `rich.ExpiresAt` (Unix seconds, null without one).
- `message.Push.Title` and `Body` stay the plain push, which every phone without the add-on shows. The values are your customer's own: don't log them (`ToString()` of `RichPush` and `RichPushData` shows nothing).

**In ASP.NET Core**, your functions are services, each message with a scope of its own (a `DbContext` works as usual). The application connects when it starts and sends the messages in hand before it stops:

```csharp
builder.Services.AddScoped<IMessageValues, CustomerValues>();              // GetAsync(request, ct)
builder.Services.AddScoped<IMessageContact, CustomerContact>();            // FindAsync(request, ct)
builder.Services.AddScoped<IMessageSender<EmailMessage>, EmailSender>();   // SendAsync(message, ct)
builder.Services.AddClikgateMessages(o => o.Variables.Add(new MessageVariable("first_name", "The customer's first name")));
```

**Serverless backends** use the webhook route instead. Add a webhook endpoint for `send_request.created` only, and put its secret in `CLIKGATE_WEBHOOK_SECRET` (or give it to the route). Call `Messages.DeclareAsync()` once per deployment. Clikgate waits 10 seconds for the answer.

```csharp
app.MapClikgateMessages("/clikgate/messages");                                                      // Clikgate.AspNetCore, with Clikgate:Messages:Connect = false
var answer = await clikgate.Messages.Handler().HandleAsync(method, name => headers[name], rawBody);   // anything else: answer.Status, Headers, Body
```

If that endpoint gets other events too, verify them yourself and pass these on: `clikgate.Messages.HandleEventAsync(ev)`. Never give it an event you didn't verify.

**Opt-outs and delivery news:**

```csharp
await clikgate.Messages.OptOutAsync(user.Id, MessageChannel.Email);      // your unsubscribe page, a "STOP" text; OptInAsync undoes it
var status = await clikgate.Messages.GetOptOutsAsync(user.Id);           // status.Email, Sms, Push
await clikgate.Messages.ReportOptOutsAsync([new OptOutItem { CustomerId = user.Id, Channel = MessageChannel.Sms, At = stoppedAt }]);   // up to 500
await clikgate.Messages.ReportDeliveryAsync([new DeliveryReport { Id = messageId, Status = DeliveryStatus.Delivered }]);   // Sent, Delivered, Opened, Clicked, Bounced, Failed, Unsubscribed
```

**`Fill()`** is what messages are filled with, for your own use: `clikgate.Messages.Fill("<p>Hi {{first_name}}</p>", values, FillFormat.Html)`. `Html` escapes the values; `Text` and `Line` (a subject) don't, so never put their result into HTML. It throws `MissingVariablesException` (`Names`). `new FillOptions { Variables = …, Style = … }` sets the variables and their fallbacks.

Options, in `ClikgateOptions.Messages` (or `Clikgate:Messages:*`): `VariableStyle` (a constant of `VariableStyles`: `"{{ }}"`, `"{ }"`, `"*| |*"` or `"% %"`, how variables are written in what your server gets; default `"{{ }}"`), `ValuesTimeout` (2 seconds), `SendTimeout` (60 seconds), `Concurrency` (5).

- With [message signing](#message-signing-in-app-messages) on, its rules also look at what is to be sent: content that asks for a PIN, password or OTP, or that leads to a web address that isn't one of your `web.domains` or `web.link_domains` (or a Clikgate link), is not sent (`content_refused`, `link_not_allowed`).
- The `send_request.failed` webhook says which message wasn't sent, and why (`ev.AsSendRequestFailure()`). It isn't tried again.
- A webhook delivery that comes twice, to one server or to two, is one message: Clikgate lets one attempt start it.
- The SDK never logs customer IDs, contacts, values or content, and it logs an error of your functions by its class name only.
- An `HttpClient` of your own with a `Timeout` under 35 seconds works too: Clikgate is then asked to answer sooner.
- The example in [`examples/Messages`](examples/Messages) has a send function of your own for texts, emails over SMTP and an unsubscribe page.

## Private mode

- With `PrivateMode.Auto` (the default), the SDK reads your organisation's setting from `GET /v1/server-sdk/config` and caches it for 10 minutes.
- When private mode is on, only `goal`, `ClickId`, `Code`, `Reference`, `Value`, `Currency`, `Provider`, `IsFirst`, `OccurredAt`, `Consent`, `KeptBy`, `BrowserEngine` and `Platform` are sent, plus `Label` (the API accepts it only with "Allow labels in private mode" in Settings › Privacy & consent › Private mode) and the hashed email and phone (only while an ad network destination matches by them). Anything else (`Metadata`, emails, customer IDs, …) is refused **before sending** with `PrivateModeFieldRejectedException`, which names the field, never its value.
- References are redacted in logs. If the setting can't be loaded, the SDK assumes private mode is on.

## Payment goals

A **Payment goal** counts only when a trusted source confirms the payment, with the confirmed amount:

- Your **website or app** reports it with `goal()` and the payment's `provider` and `reference` (never an amount);
  the result is `WAITING` until it is confirmed.
- Your **server** confirms it **right after its own verification with the gateway**: send the same Payment goal with
  `Goals.SendAsync()` and the confirmed value, or pass the gateway's verified response to a helper below.

```csharp
var ev = await clikgate.Goals.SendAsync("order_paid", new GoalOptions
{
    Reference = "T123456", Provider = Provider.PAYSTACK, Value = 7500m, Currency = "NGN", ClickId = clickId,
});
if (ev.Status == GoalStatus.WAITING) { /* counted once the website's or app's report arrives */ }
```

Never send data from the browser or the app this way, and never give Clikgate a gateway secret key. `Provider` has a
constant for every gateway (`Provider.PAYSTACK`, `Provider.MTN_MOMO`, …); `Provider.FromString("…")` or a plain string
names a gateway added after your SDK release (the API checks it). Payment goals and confirmations need Starter or
above: on Free the API answers `403 plan_feature_unavailable` (`PermissionException`, `RequiredPlan` is `starter`).

`Provider` and `Reference` are required on a Payment goal (`422 payment_goal_needs_confirmation`, with `missing`); the SDK can't check it, because the kind lives only in the goal's settings. `Conversions.CreateAsync(...)` on a Payment goal is the same confirmation and answers the goal event: check `IsGoalEvent` and read `AsGoalEvent()`.

```csharp
// after your own GET https://api.paystack.co/transaction/verify/{reference} returned successfully
await clikgate.Payments.FromPaystackAsync(verifyResponseJson);   // JsonElement or the raw JSON text

await clikgate.Payments.FromFlutterwaveAsync(verifyJson);        // GET /v3/transactions/{id}/verify
await clikgate.Payments.FromMonnifyAsync(statusJson);            // GET /api/v2/transactions/{transactionReference}
await clikgate.Payments.FromStripeAsync(paymentIntent.ToJson()); // a PaymentIntent or Checkout Session you retrieved or verified

// any other gateway, or a refund:
await clikgate.Payments.ConfirmAsync(new PaymentConfirmParams
{
    Provider = Provider.PAYSTACK, Reference = reference, Status = "refunded", Amount = 2500m, Currency = "NGN",
});
```

- The helpers read only the reference, status, amount, currency and time, plus the test flag and `cg_click_id`.
  They never read customer details. Amounts stay exact: they are read from the JSON text, never through `double`.
- A helper returns null and sends nothing when the response has no reference or an unknown status. Use
  `PaymentHelpers.BuildFromPaystack(...)` to see the body without sending it.
- **Always send the click ID:** put `cg_click_id` in the gateway's metadata when you start each payment, so the gateway's own confirmation names the click. A report from a website or an app then can't claim someone else's payment. The helpers read it for you; `ClickId` (on `PaymentConfirmParams` and `PaymentHelperOptions`) passes one your server stored, and wins.
- `CustomerId` (on `PaymentConfirmParams` and `PaymentHelperOptions`): your customer ID for the customer who paid, the same ID you send to `IdentifyUserAsync`, so repeat payments from the same customer are recognised and their first payment is counted once. 1-128 characters; refused in private mode (`PrivateModeFieldRejectedException` before sending, `422` from the API).
- Pass `new PaymentHelperOptions { Goal = "order_paid", ClickId = clickId }` to choose the goal or the click.
- Private mode allows every confirmation field. Anything extra is refused before it is sent.

## End to end: a typed backend

Every call below returns a typed object: no `JsonNode` results and no casts. The example is an ASP.NET Core minimal API with `Clikgate.AspNetCore` (`IClikgateClient` from dependency injection, `GetClikgateInstallation()`).

```csharp
const string referralProgramId = "rpg_01J…";   // Grow › Referrals › Programs › your program

builder.Services.AddClikgate();
var app = builder.Build();
app.UseClikgateClickId();

// 1. Sign-in: return an identity token (path A) and, if the app sent its installation header, identify the user (path B).
app.MapPost("/login", async (HttpContext ctx, Credentials credentials, IClikgateClient clikgate) =>
{
    var user = await auth.SignInAsync(credentials);   // your own sign-in check first
    if (ctx.GetClikgateInstallation() is { } installation)
    {
        await clikgate.IdentifyUserAsync(IdentifyUserParams.For(installation, user.Id));
    }
    return Results.Ok(new { user, clikgateIdentityToken = clikgate.CreateIdentityToken(user.Id) });
});

// 2. "Invite friends": the user's referral code and link, created on first call.
app.MapGet("/me/referral", async (ClaimsPrincipal me, IClikgateClient clikgate, CancellationToken ct) =>
{
    var referrer = await clikgate.Referrals.GetOrCreateReferrerAsync(referralProgramId, me.UserId(), ct);
    return Results.Ok(new { referrer.Code, referrer.Url, referrer.Stats.Qualified });
});

// 3. A goal, from your server.
app.MapPost("/orders/{id}/placed", (string id, IClikgateClient clikgate) =>
    clikgate.Goal("first_order", new GoalOptions { Reference = id, Value = 1500.50m, Currency = "NGN" }));

// 4. A payment your server verified with the gateway.
app.MapPost("/paystack/verified", async (JsonElement paystackVerifyBody, IClikgateClient clikgate) =>
{
    var confirmation = await clikgate.Payments.FromPaystackAsync(paystackVerifyBody);   // null: not a payment to report
    if (confirmation is not null) logger.LogInformation("payment {Reference} is {Status}", confirmation.Reference, confirmation.Status);
});

// 5. Webhooks: verify the raw bytes, then read the typed object.
app.MapPost("/webhooks/clikgate", async (HttpRequest req) =>
{
    using var ms = new MemoryStream();
    await req.Body.CopyToAsync(ms);
    var webhookEvent = Webhooks.Verify(ms.ToArray(), req.Headers["Clikgate-Signature"], secret);
    if (webhookEvent.Type == EventType.REFERRAL_QUALIFIED && webhookEvent.AsReferral() is { } referral)
    {
        await rewards.CreditAsync(referral.Referrer!.CustomerId, referral.Referee!.CustomerId, referral.Id);
    }
    return Results.Ok();
});
```

- `GetOrCreateReferrerAsync(programId, customerId, ct)` is the short form of `GetOrCreateReferrerAsync(programId, new GetOrCreateReferrerParams { CustomerId = …, DisplayName = …, ExternalCode = …, Code = … })`. `referrer.Created` is true when this call created it.
- `Code` gives a new referrer your own referral code instead of one Clikgate makes up: 3-32 characters of letters, digits, `_` or `-`, stored as you send it. It must be unique across your organisation (ignoring case), among referrers and link codes. It applies only when the referrer is created: an existing referrer keeps their code. The API answers `409 code_taken` (`ConflictException`), `422 invalid_code`, or `422 reserved_link_ending` when it ends in a hyphen and one letter, which is kept for share links (both `InvalidRequestException`). `ExternalCode` (your own code, 2-64 characters) can also be changed later with `UpdateReferrerAsync`.
- `AsReferral()`, `AsReferrer()`, `AsGoalEvent()`, `AsInstall()`, `AsPayment()`, `AsConversion()`, `AsDeviceChange()`, `AsAlreadyReferred()` (`referral.already_referred`: the attempt's IDs and the referral and programme that got the credit), `AsCustomerStatusChange()` (`customer.status_changed`), `AsSegmentMembership()` (`segment.entered`, `segment.left`), `AsFlowEntry()` (`flow.entered`, `flow.exited`), `AsFlowConversion()` (`flow.converted`), `AsFlowStepFailure()` (`flow.step_failed`), `AsFlowAction()` (`flow.action`), `AsUninstallCheckRequest()` (`installation.uninstall_check_requested`, see [Uninstalls reported by your server](#uninstalls-reported-by-your-server)), `AsPushCredential()` (`app.push_credentials_invalid`, see [Push sent by Clikgate](#push-sent-by-clikgate)) and `AsSendRequestFailure()` (`send_request.failed`: a message for your own server that wasn't sent, and why) read `data.object` typed. Like the `as` operator, each returns null when the event belongs to another family. `EventType` members are `const string`s, so they also work in `switch`.
- Money in responses: `AmountMinor` stays the wire's minor units, and `Amount` is the same amount as an exact `decimal` in normal units (`50000` NGN is `500.00`, `1500` JPY is `1500`).
- The new results are records: two results with the same JSON are equal, and `Raw` keeps every field.

## Referrals, people, installs, codes and privacy

```csharp
var byCode = await clikgate.Referrals.FindReferrerAsync(referralProgramId, new FindReferrerParams { Code = "ADA42" });   // null when none
await foreach (var r in clikgate.Referrals.ListAsync(new ListReferralsParams { ProgramId = referralProgramId, Status = "qualified" }))
    Console.WriteLine(r.Referee?.CustomerId);
await clikgate.Referrals.CompleteStepAsync(referralId, new CompleteStepParams { Goal = "first_deposit", OccurredAt = deposit.CreatedAt, Value = 15_000m, Currency = "NGN" });
await clikgate.Referrals.QualifyAsync(referralId, "Checked by support");
var jobs = await clikgate.Referrals.ImportReferrersAsync(referralProgramId, [new ReferrerImport { CustomerId = "user_1" }, new ReferrerImport { CustomerId = "user_2", DisplayName = "Ada" }]);

// Your organisation's default programme, without its ID (it covers your website and every app)
var mine = await clikgate.Referrals.GetOrCreateDefaultReferrerAsync(new GetOrCreateReferrerParams { CustomerId = user.Id, AppId = "app_01J…" });
// Programmes: archive (never deleted), restore (comes back paused), pause, resume, make the default
var program = await clikgate.Referrals.ArchiveProgramAsync(referralProgramId);
await clikgate.Referrals.RestoreProgramAsync(referralProgramId);
await clikgate.Referrals.ResumeProgramAsync(referralProgramId);              // or PauseProgramAsync
await clikgate.Referrals.MakeDefaultProgramAsync(referralProgramId);         // appId: … for one app's default

var person = await clikgate.People.SetLabelAsync("per_01J…", "Ada (VIP)");
await foreach (var p in clikgate.People.SearchAsync("ada")) Console.WriteLine(p.Id);
var install = await clikgate.Installs.GetByCustomerAsync(user.Id);
var redemption = await clikgate.Codes.RedeemAsync(new RedeemCodeParams { ExternalId = "POS-991", Code = "ADA42", Channel = "pos" });
var erasure = await clikgate.Privacy.CreateRequestAsync(new CreatePrivacyRequestParams { Type = "erasure", SubjectType = "customer_user", SubjectId = user.Id });
```

- `Referrals`: `GetOrCreateReferrerAsync`, `GetReferrerAsync`, `FindReferrerAsync` (null on `404`), `GetAsync`, `ListAsync` (`IAsyncEnumerable`, lazy) and `ListPageAsync`, `QualifyAsync`, `DisqualifyAsync`, `CompleteStepAsync` (`OccurredAt` is required, as the API needs it), `ImportReferrersAsync` (sent in batches of 1,000, one `Job` each), `BlockReferrerAsync`, `UnblockReferrerAsync`, `UpdateReferrerAsync`, `GetOrCreateDefaultReferrerAsync`, and for programmes `PauseProgramAsync`, `ResumeProgramAsync`, `ArchiveProgramAsync`, `RestoreProgramAsync`, `MakeDefaultProgramAsync`.
- **The default programme.** Every organisation has a default referral programme in Live and one in Test (`is_default`), covering your website and every app (`program.IsDefault`). `GetOrCreateDefaultReferrerAsync` puts the referrer in it; with `AppId`, that app's own default programme is used when it has one, and the referrer's link opens that app (`GetOrCreateReferrerAsync` takes `AppId` too). A new referrer in a paused or archived programme throws `ConflictException` (`program_paused`, `program_archived`), and so does `no_destination` while your organisation has neither a website nor an app; an app outside the programme throws `InvalidRequestException` (`unknown_app`).
- **Programmes.** `ArchiveProgramAsync` keeps the programme's links and codes working, takes no new referrers or referrals and lets in-flight referrals finish. The default (your organisation's or an app's) can't be archived (`ConflictException`, `default_program`): make another programme the default first. `RestoreProgramAsync` brings it back paused. Each returns a `ReferralProgram` with `IsDefault`, `DefaultForAppId`, `Locked` (the plan doesn't include referrals), `ArchivedAt` and `Qualification` (null while no rule is set: referrals are recorded but never qualify, and `QualifyAsync` throws `ConflictException` `qualification_not_set`).
- **One new user, one programme.** A new user is credited in the first programme whose link or code they used. A later attempt in another programme is a referral with status `already_referred`, plus `WinningReferralId` and `WinningProgramId`; it earns nothing. An existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically.
- `People`: `GetAsync`, `SearchAsync` (lazy) and `SearchPageAsync`, `SetLabelAsync`. `Installs`: `GetByCustomerAsync`, `GetByInstallationAsync`. `Codes`: `RedeemAsync` (with the optional `Subject`, `AgentId` and `Location`). `Privacy`: `CreateRequestAsync`, `GetRequestAsync`. All are on `IClikgateClient`.

## Custom referral codes

Codes you make by hand inside a referral programme: for a person (by your own customer ID), for a partner (a creator
or agent), or for a campaign with no person (radio, events, posters). Each has its own short link and QR code, optional
dates, a use limit, platforms and countries. Custom referral codes must be turned on for your organisation.

```csharp
// A code for one of your customers (found or made as a referrer of the programme)
var code = await clikgate.ReferralCodes.CreateAsync(new CreateReferralCodeParams
{
    ProgramId = referralProgramId,
    Owner = ReferralCodeOwner.Customer(user.Id, "Ada"),
    Code = "LAGOSFAIR",                                   // or Generate = true for an 8-character code
    ValidUntil = new DateTimeOffset(2027, 2, 1, 0, 0, 0, TimeSpan.Zero),
    MaxUses = 500,
    Platforms = ["ios", "android"],
    Countries = ["NG"],
    Label = "Lagos trade fair",
});
Console.WriteLine($"{code.Code} {code.Url} {code.QrPath}");

// A campaign with no person, a partner, an existing referrer
await clikgate.ReferralCodes.CreateAsync(new CreateReferralCodeParams { ProgramId = referralProgramId, Owner = ReferralCodeOwner.Campaign("Radio Lagos"), Code = "RADIOLAGOS" });
await clikgate.ReferralCodes.CreateAsync(new CreateReferralCodeParams { ProgramId = referralProgramId, Owner = ReferralCodeOwner.Partner("prt_01J…"), Generate = true });

// Ask first: nothing is made
var check = await clikgate.ReferralCodes.CheckAsync("LAGOSFAIR");     // Available, Reason (taken | invalid), Suggestions
var free = await clikgate.ReferralCodes.SuggestAsync();               // one free 8-character code

await foreach (var c in clikgate.ReferralCodes.ListAsync(new ListReferralCodesParams { ProgramId = referralProgramId, Origin = "custom", Status = "active" }))
    Console.WriteLine($"{c.Code} {c.Uses} {c.Stats?.SignUps}");

await clikgate.ReferralCodes.UpdateAsync(code.Id!, new UpdateReferralCodeParams { MaxUses = 1000, ValidUntil = null });   // null clears
await clikgate.ReferralCodes.DisableAsync(code.Id!);                  // EnableAsync turns it back on
```

- **Every method:** `CreateAsync`, `ListAsync` (`IAsyncEnumerable`, lazy) and `ListPageAsync` (`ReferralCodePage`, with
  `StartingAfter` / `EndingBefore`), `GetAsync`, `UpdateAsync`, `DisableAsync`, `EnableAsync`, `CheckAsync`,
  `SuggestAsync`. `ReferralCodes` is on `IClikgateClient`.
- **Owners:** `ReferralCodeOwner.Customer(customerId, displayName: null)` (sent as `customer_user_id`),
  `.Referrer(referrerId)`, `.Partner(partnerId)`, `.Campaign(name)` (a new campaign owner) and
  `.CampaignReferrer(referrerId)` (an existing one). An owner is found by your customer ID only, never by email or
  phone. Customer IDs and owner names are never logged.
- **Codes:** a typed `Code` is 4-20 letters and digits in any case (the API keeps it in upper case); `Generate = true`
  makes an 8-character one. Neither or both is `InvalidRequestException` `code_or_generate`, a code the API can't take
  is `invalid_code`, and a code in use is `ConflictException` `code_taken` (suggestions in the error's raw body).
- **Limits:** `ValidFrom` / `ValidUntil` take a `DateTimeOffset`, a `DateTime` (UTC or local) or an RFC 3339 string.
  `MaxUses` is 1 to 10,000,000, `Platforms` are `ios`, `android`, `web` and `Countries` ISO 3166-1 alpha-2 codes
  (empty: every platform or country), `Label` up to 80 characters.
- **Updates** send only the properties you set; `ValidFrom`, `ValidUntil`, `MaxUses` or `Label` set to null clears it.
  `Code` and `ProgramId` change only before the code's first use (`ConflictException` `code_locked`), and the
  programme's own codes (`Origin == "program"`) are changed through the referrer (`program_code_read_only`).
- **Disabled codes** answer like unknown codes everywhere they are used; a code is never deleted or given to anyone
  else.
- **Models:** `ReferralCode` (with `Owner` (`ReferralCodeOwnerInfo`), `CreatedBy` (`ReferralCodeCreator`), `Stats`
  (`ReferralCodeStats` with `ConfirmedRevenue`, a list of `ReferralCodeRevenue` in minor units)), `ReferralCodePage`,
  `ReferralCodeCheck` and `ReferralCodeSuggestion`; every model keeps the whole answer in `Raw`.
- **Errors:** `PermissionException` `custom_referral_codes_unavailable`; `ConflictException` `program_paused`,
  `program_archived`, `partner_in_other_program` or `owner_code_limit`; `RateLimitException` `daily_code_limit` (retried,
  then thrown); `InvalidRequestException` `invalid_validity`, `invalid_platforms`, `invalid_countries`,
  `invalid_update` or `invalid_owner`. Local checks (`invalid_argument`, nothing sent): an empty code ID, an empty
  `ProgramId` or no `Owner` on create, an empty customer ID, an empty code for `CheckAsync`.

## Creator programme decisions and rewards

Let your server take part in your creator programme: approve, reject or hold an earning when the programme's decision
mode is "Business decides", confirm an in-app reward you gave (or say you couldn't), link a creator to a user of your
app, and add an adjustment note to a creator's next statement. Clikgate records; you give: nothing here moves money,
issues credit or holds value.

```csharp
var ev = Webhooks.Verify(body, signature, secret);
if (ev.Type == EventType.PARTNER_REWARD_DELIVERY_REQUESTED && ev.AsCreatorReward() is { } reward)
{
    var user = reward.ExternalUserId ?? await FindUserByCreatorEmailAsync(reward.Partner?.Email);
    if (user is null)
    {
        await clikgate.CreatorProgramme.MarkDeliveryFailedAsync(reward.ProgramId!, reward.EarningId!, new MarkDeliveryFailedParams { Reason = DeliveryFailReason.USER_NOT_FOUND });
    }
    else
    {
        var grant = await GrantOnceAsync(reward.IdempotencyKey!, user, reward.RewardKey, reward.Quantity);
        await clikgate.CreatorProgramme.MarkDeliveredAsync(reward.ProgramId!, reward.EarningId!, new MarkDeliveredParams { Reference = grant.Id });
    }
}
if (ev.Type == EventType.PARTNER_EARNING_DECISION_NEEDED && ev.AsCreatorCommission() is { } commission)
{
    if (await KycPassedAsync(commission.CustomerId))
        await clikgate.CreatorProgramme.ApproveAsync(commission.ProgramId!, commission.EarningId!);
    else
        await clikgate.CreatorProgramme.HoldAsync(commission.ProgramId!, commission.EarningId!, new HoldEarningParams { Days = 30, ReasonCode = RejectReason.OTHER, Note = "Waiting for KYC" });
}

await foreach (var earning in clikgate.CreatorProgramme.ListEarningsAsync("ppg_01J…", new ListCreatorEarningsParams { Status = "awaiting_decision" }))
    Console.WriteLine(earning.Id);
await clikgate.CreatorProgramme.LinkUserAsync("ppg_01J…", "prt_01J…", new LinkCreatorUserParams { ExternalUserId = user.Id });
await clikgate.CreatorProgramme.AddStatementAdjustmentAsync("ppg_01J…", "prt_01J…", new AddStatementAdjustmentParams { Month = "2026-12", Text = "Bonus counted twice; corrected here.", AmountMinor = -500000 });
```

- **Methods:** `ListEarningsAsync` / `ListEarningsPageAsync` (`Status`, including the work lists `awaiting_decision`, `waiting_for_link`, `delivery_failed` and `delivery_overdue`; `PartnerId`, `RewardType`), `ListCreatorsAsync` / `ListCreatorsPageAsync` (`Status`, `Search`, `GroupId`), `GetCreatorAsync`, `AddCreatorAsync` (with `ExternalUserId`), `ApproveAsync`, `RejectAsync`, `HoldAsync`, `ReverseAsync`, `MarkDeliveredAsync`, `MarkDeliveryFailedAsync`, `RetryDeliveryAsync`, `MarkGivenAsync`, `LinkUserAsync`, `UnlinkUserAsync`, `AddStatementAdjustmentAsync`, `ListStatementAdjustmentsAsync`, `CreateTestRewardAsync`, `GetLinkedUserAsync`, `GetDecisionSettingsAsync` / `UpdateDecisionSettingsAsync` (`UpdateDecisionSettingsParams`) and `GetMilestonesAsync` / `UpdateMilestonesAsync` (`CreatorMilestoneInput`, `CreatorMilestoneRewardInput`).
- **Who may call.** Reads need API scope `partners`; decisions, delivery, links and adjustments need `partners` and `partners:decide`. Every call except listing earnings and creators, fetching and adding a creator needs creator rewards automation turned on for your organisation (else `PermissionException` `creator_rewards_automation_unavailable`). Decisions and delivery calls act on your key's own environment (a test key on test earnings). User links and statement adjustments take live keys only (`live_mode_required`); `CreateTestRewardAsync` takes test keys only (`InvalidRequestException` `test_mode_required`).
- **Clikgate's own checks come first.** An earning Clikgate's checks flagged or are holding can't be approved or held (`ConflictException` `clikgate_checks_flagged`); a rejected or reversed one can't be decided again (`earning_not_decidable`). An approved earning is reversed, not rejected (`earning_approved_use_reverse`); reversing needs an approved one (`earning_not_approved_use_reject`, already reversed: `earning_not_reversible`). After it is paid or given, rejecting or reversing is refused (`settled_use_adjustment`): add a statement adjustment note instead. Delivery calls need an approved earning (`earning_not_approved`), and a reward already given can't be marked failed (`reward_given`). A hold adds 1 to 90 days, at most 90 extra days in all (`InvalidRequestException` `hold_extension_limit`, param `days`).
- **Settings** (live keys, API scope `partners:manage`): `UpdateDecisionSettingsAsync` sends only the fields you set (`DecisionMode` `manual`, `automatic` or `business`; `DecisionTimeoutDays` 1 to 90; `DecisionTimeoutAction` `keep_waiting`, `approve` or `reject`; `DeliveryOverdueHours` 1 to 720). `UpdateMilestonesAsync` replaces the whole list (up to 20; an empty list removes them all); give each milestone `AmountMinor` or a `Reward`.
- **Reason codes:** `duplicate_customer`, `refunded`, `account_closed`, `terms_broken`, `not_eligible`, `other`; delivery failures: `user_not_found`, `account_closed`, `not_eligible`, `other`. Notes are up to 300 characters and creators never see them.
- **Delivery:** `partner_reward.delivery_requested` carries an `idempotency_key` that stays the same on every retry: store it and give the reward once. Confirming delivery is idempotent; a retry sends the same request again.
- **Linking** uses your own user ID (1 to 128 characters), never an email or phone number. Without a link, the reward event carries the creator's ID, code, name and email so your server can match the creator itself.
- **Adjustment notes** (`month` `YYYY-MM`, text up to 300 characters, an optional signed amount in minor units) are shown on the statement only: nothing is collected or paid.
- External user IDs, customer IDs, emails, notes and adjustment texts are never logged.
- **Webhooks:** `AsCreatorReward()` (`partner_reward.*`), `AsCreatorCommission()` (`partner_earning.*`), `AsCreator()` (other `partner.*`), `AsCreatorUserLink()` (`partner.user_linked`, `partner.user_unlinked`) and `AsCreatorMilestone()` (`partner_milestone.*`) give `CreatorReward`, `CreatorCommission` (both the `partner_commission` and the `partner_earning` shape), `Creator`, `CreatorUserLink` and `CreatorMilestone`.

## Uninstalls reported by your server

Your server already sends pushes with its own Apple push key and Firebase service account. When Apple or Firebase
answers that a device is gone, the app was uninstalled: tell Clikgate. No push key or device token goes to Clikgate,
and no method takes one. Store the installation ID next to each device token: read the `Clikgate-Installation` header
(`Installation.ParseHeader(Request.Headers["Clikgate-Installation"])`) on the call where your app registers its push
token.

```csharp
// After each push your server sends
if (Installations.PushResultFromApns((int)apnsResponse.StatusCode, apnsBody) == PushResult.UNREGISTERED)
{
    await clikgate.Installations.ReportUninstalledAsync(installationId, new ReportPushResultParams { AppId = appId, Provider = "apns" });
}
if (Installations.PushResultFromFcm(fcmErrorCode) == PushResult.UNREGISTERED)   // null or "" is delivered
{
    await clikgate.Installations.ReportUninstalledAsync(installationId, new ReportPushResultParams { AppId = appId, Provider = "fcm" });
}

// Clikgate asks about installations your pushes don't reach (answer before RespondBy)
if (ev.AsUninstallCheckRequest() is { } request)   // installation.uninstall_check_requested
{
    var results = await clikgate.Installations.ReportPushResultsAsync(request.Installations.Select(i => new PushResultItem
    {
        AppId = request.AppId, InstallationId = i.InstallationId, Result = "still_installed", Provider = "fcm", CheckRequestId = request.Id,
    }).ToList());
    foreach (var r in results.Results) Console.WriteLine(r.Outcome);   // applied, duplicate, stale, unknown_installation, route_off
}
var checkedRequest = await clikgate.Installations.GetCheckRequestAsync("ucr_01J…");   // Status, AnsweredCount, Installations

// Turn the routes on or off for one app (only what you set changes), and see what arrived
await clikgate.Installations.UpdateUninstallTrackingAsync(appId, new UpdateUninstallTrackingParams { Enabled = true, ServerReports = true, ServerCheckRequests = true, ClikgatePush = ClikgatePushChoice.Off });
var tracking = await clikgate.Installations.GetUninstallTrackingAsync(appId);   // Routes, LastReportAt, AnswerRate7d
```

- `ReportUninstalledAsync`, `ReportStillInstalledAsync` and `ReportNoPushTokenAsync(installationId, new ReportPushResultParams { AppId = …, CheckRequestId = … })`
  send one result and return its `PushResultOutcome`; `ReportPushResultsAsync(items)` sends up to 500 `PushResultItem`s
  (`PushResults`; the SDK never splits a batch). Items: `AppId`, `InstallationId`, `Result` (`unregistered`,
  `still_installed` or `no_push_token`), and optionally `ObservedAt`, `Provider` (`apns` or `fcm`) and
  `CheckRequestId`. `ObservedAt` (when the provider answered) is a `DateTimeOffset`, a `DateTime` (UTC or local) or an
  RFC 3339 string (sent as given); unset, it is now.
- `Installations.PushResultFromApns(status, body)`: `200` is `delivered`, `410` with reason `Unregistered` is
  `unregistered`; `body` is a string, bytes, a `JsonNode`, a `JsonElement` or a dictionary.
  `Installations.PushResultFromFcm(error)` takes the error code (`UNREGISTERED`, `NOT_FOUND`,
  `messaging/registration-token-not-registered`) or the FCM HTTP v1 error body. Anything else is `other`
  (`PushResult.OTHER`): never report it. Both are static, need no client and never throw.
- The same uninstall reported again is `duplicate`, never a second uninstall; `Install.UninstallSource` says which
  route saw it (`clikgate_push` or `server_report`). The API key needs the `installs:write` scope.
- No items, an empty installation ID or `AppId` (`invalid_argument`, with `Index` for items) and more than 500 items
  (`too_many_items`) throw `InvalidRequestException` before anything is sent. The SDK never logs installation IDs or
  puts them in its errors.

## Push sent by Clikgate

This is one of two ways to send push. When you don't want Clikgate to hold your push keys, your own server sends it: see [Messages your server sends](#messages-your-server-sends).

Clikgate can send your app's flow push messages. Upload the app's Apple push key (`.p8`) or Firebase service account
once (the same keys serve Clikgate's uninstall checks), then turn sending on. The keys are encrypted at rest and never
returned.

```csharp
await clikgate.Push.SetApnsCredentialsAsync(appId, new ApnsCredentialsParams { KeyId = "ABC123DEFG", TeamId = "DEF123GHIJ", Topic = "com.shop.app", P8 = File.ReadAllText("AuthKey_ABC123DEFG.p8") });
await clikgate.Push.SetFcmCredentialsAsync(appId, new FcmCredentialsParams { ProjectId = "shop-prod", ServiceAccountJson = File.ReadAllText("service-account.json") });

// Check a key with your own test device, then turn sending on
var test = await clikgate.Push.TestCredentialsAsync(appId, new TestPushCredentialsParams { Provider = PushProvider.Fcm, Token = testDeviceToken });
Console.WriteLine($"{test.Result} {test.ProviderReason}");   // accepted, unregistered, bad_token, auth_error, rate_limited, error
await clikgate.Push.UpdateSendingAsync(appId, new UpdatePushSendingParams { ClikgateSends = true });

var status = await clikgate.Push.GetSendingStatusAsync(appId);   // ClikgateSends, CanTurnOn, Credentials, DevicesWithToken, Last7Days
var keys = await clikgate.Push.ListCredentialsAsync(appId);      // Data: Provider, Status, LastError, never the key
await clikgate.Push.DeleteCredentialsAsync(appId, PushProvider.Apns);

// Delivery counts per push step of a flow
var results = await clikgate.Flows.PushResultsAsync("flw_01J…");   // or PushResultsAsync(flowId, stepId)
foreach (var step in results.Data) Console.WriteLine($"{step.StepId} {step.Delivered} {step.Failed} {step.Opened}");

// Apple or Firebase refused a stored key: upload a new one
if (ev.AsPushCredential() is { } refused)   // app.push_credentials_invalid
{
    Console.WriteLine($"{refused.Provider} {refused.LastError}");
}
```

- `UpdateSendingAsync` sends only the settings you set (no setting is `invalid_argument`, param `settings`) and returns
  the stored `PushSendingSettings`. Turning it on needs a stored key that isn't marked invalid
  (`push_credentials_missing`, an `InvalidRequestException`). Turning it off keeps the keys; device tokens are deleted
  30 days after both this switch and Clikgate's uninstall checks are off (`status.TokensDeleteAt`).
- `ApnsCredentialsParams.Environment` is `production` or `sandbox`; unset, the API picks `production` for live keys and
  `sandbox` for test keys. A key is replaced, never added twice. The API refuses a key it can't read
  (`invalid_apns_key`), an iOS app's topic that isn't its bundle ID (`topic_mismatch`) and a service account it can't
  use (`invalid_service_account`).
- `FcmCredentialsParams.ServiceAccountJson` is the file's text or the parsed file (a `JsonObject`, a `JsonElement` or a
  dictionary), sent as given. `TestPushCredentialsParams.ValidateOnly` asks Firebase to check the push without
  delivering it (Firebase only: `validate_only_not_supported` for `apns`).
- Providers (`PushProvider.Apns`, `PushProvider.Fcm`), statuses (`untested`, `valid`, `invalid`) and test results are
  plain strings, so a value added later works. No stored key for a provider is a `NotFoundException`.
- The key needs `apps:read` for `GetSendingStatusAsync`, `apps:manage` for the other `Push` methods and `flows:read`
  for `PushResultsAsync`. An empty app ID, flow ID, provider, token or required field is `invalid_argument` (param:
  its wire name) before anything is sent. The SDK never logs the p8 key, the service account or the device token,
  never puts them in its errors, and the parameter records' `ToString()` hides them.

## Cart events from your server

```csharp
var result = await clikgate.Carts.ReportEventsAsync(new ReportCartEventsParams
{
    CustomerId = user.Id,   // or ClickId when there is no customer ID (and in private mode)
    Events = [new CartEvent { EventId = "cart-7f3a9c21", Type = "add_to_cart", ProductId = "sku_123", Quantity = 2, UnitAmountMinor = 450000, Currency = "NGN" }],
});
Console.WriteLine(result.Accepted);
```

- They go where the website's cart events go: the Customer Trail, the customer's cart and the flows that start on cart
  events. Cart events are never goals, never charged and never on a meter.
- `Type` is `add_to_cart`, `remove_from_cart`, `cart_viewed` or `checkout_started`; `ProductId` is needed for
  `add_to_cart` and `remove_from_cart`. At most 50 events; `EventId` (8 to 64 letters, digits, `-` or `_`) makes a
  resend safe. `OccurredAt` defaults to now; events older than 7 days are dropped.
- The answer (`CartEventsResult`) has `Accepted`, `Duplicates`, `Dropped` and `NotStored` (why nothing was stored:
  `cart_signals_off`, `no_person`, `unknown_person`, `consent_denied`). Pass `Consent` as on goals. In private mode
  the API refuses `CustomerId` (`PrivateModeFieldRejectedException`): send `ClickId` there. The API key needs
  `conversions:write`. No events throws `InvalidRequestException` (`invalid_argument`) before anything is sent. The
  SDK never logs the customer ID.

## Customers and segments

The Customer Trail, by your own customer ID (the one you identify users with): how each customer first arrived, what
they did since and what they have paid so far (confirmed payments only). Segments are groups of customers defined by
rules; membership updates by itself. Growth plan and above.

```csharp
var customer = await clikgate.Customers.GetAsync(user.Id);   // the ID is sent in the body, never in a URL
Console.WriteLine($"{customer.Status?.Name} {customer.PaidSoFar?.AmountMinor} {customer.FirstArrivedFrom?.Channel}");

await foreach (var c in clikgate.Customers.ListAsync(new ListCustomersParams
{
    Filters = new CustomerFilters { Status = ["repeat"], FirstSeenFrom = "2026-09-01" },
    Sort = "-paid_minor",
}))
{
    Console.WriteLine($"{c.CustomerId} {c.ConfirmedPayments}");
}

var timeline = await clikgate.Customers.TimelineAsync(user.Id, new CustomerTimelineParams { Limit = 50 });   // newest first
var older = await clikgate.Customers.TimelineAsync(user.Id, new CustomerTimelineParams { Before = timeline.NextCursor });

await clikgate.Customers.SetAttributesAsync(user.Id, new Dictionary<string, object?> { ["plan"] = "gold", ["orders_this_year"] = 3, ["trial_source"] = null });
var deletion = await clikgate.Customers.DeleteAsync(user.Id);   // trail, attributes and segment memberships
await clikgate.Customers.GetDeletionAsync(deletion.Id!);

var segment = await clikgate.Segments.CreateAsync(new CreateSegmentParams
{
    Name = "Came through referrals",
    Rules = new Dictionary<string, object?> { ["match"] = "all", ["conditions"] = new[] { new Dictionary<string, object?> { ["type"] = "referred", ["value"] = true } } },
});
var segments = await clikgate.Segments.ListAsync();   // Data, Limit, Used
await foreach (var member in clikgate.Segments.MembersAsync(segment.Id!)) Console.WriteLine(member.CustomerId);
var summary = await clikgate.Segments.SummaryAsync(segment.Id!);   // size history, joined and left, where it is used
await clikgate.Segments.UpdateAsync(segment.Id!, new UpdateSegmentParams { Description = null });   // null clears it
await clikgate.Segments.DeleteAsync(segment.Id!);
```

- **Attributes:** up to 50 per customer; names like `plan` (`^[a-z][a-z0-9_]{0,39}$`), values text (up to 100
  characters), numbers or true/false; a null value removes one. The API refuses (`InvalidRequestException`, code
  `attribute_not_allowed`) values that look like an email address, a phone number, a BVN or NIN, a card or bank account
  number, and names such as `name`, `first_name`, `email`, `phone`, `address`, `bvn` or `dob`. Never store names or
  contact details.
- `Segment.Size` is always the exact number, 0 to 9 too (`SizeText` says it in words: "3 customers now");
  `SegmentMemberPage.Total` is exact as well.
- Webhooks: `ev.AsCustomerStatusChange()` (`customer.status_changed`) and `ev.AsSegmentMembership()`
  (`segment.entered`, `segment.left`). `CustomerId` is null once the customer was deleted.
- Errors: `PermissionException` with `customer_trail_unavailable` or `segments_unavailable` while the feature is off
  for your organisation, and `segment_limit_reached`; `NotFoundException` with `customer_not_found`;
  `ConflictException` with `segment_in_use`.

### Tags, manual groups and exports

```csharp
var tagged = await clikgate.Customers.SetTagsAsync(user.Id, add: ["vip"], remove: ["trial"]);   // tagged.Tags
var tags = await clikgate.Customers.ListTagsAsync();   // Data: Tag, Customers, CustomersText, most used first
await foreach (var c in clikgate.Customers.ListAsync(new ListCustomersParams { Filters = new CustomerFilters { Tag = ["vip"] } }))
{
    Console.WriteLine(c.CustomerId);
}

var group = await clikgate.Segments.CreateAsync(new CreateSegmentParams { Name = "Beta testers", Kind = "manual" });   // no rules
var change = await clikgate.Segments.AddMembersAsync(group.Id!, [user.Id, other.Id]);   // up to 1000 IDs
Console.WriteLine($"{change.Changed} {change.Unchanged} {change.NotFound} {change.SizeText}");
await clikgate.Segments.RemoveMembersAsync(group.Id!, [user.Id]);

var csv = await clikgate.Customers.ExportAsync(new ExportCustomersParams
{
    ViewId = "ctv_01J…",
    Filters = new CustomerFilters { Status = ["repeat"], Tag = ["vip"] },
    Columns = [ExportColumn.CUSTOMER_ID, ExportColumn.STATUS, ExportColumn.PAID_SO_FAR_MINOR, ExportColumn.CURRENCY],
});
await File.WriteAllTextAsync("repeat-customers.csv", csv);
```

- **Tags:** up to 50 per customer, 40 characters each (letters, digits, spaces and `-_.:`). The API refuses tags that
  look like an email address, a phone number or another contact detail (`InvalidRequestException`,
  `tag_not_allowed`).
- **Manual groups** (`Kind = "manual"`) have no rules; your server adds and removes people by customer ID. A rules
  segment answers `ConflictException` (`not_a_manual_group`). IDs not in the Customer Trail are counted in
  `NotFound`. `Segment.Kind` is `rules` or `manual`.
- **Tag filter:** `CustomerFilters.Tag` (up to 20 tags) finds the customers with any of them, compared without case,
  in `ListAsync`, `ListPageAsync` and `ExportAsync`. `ListTagsAsync()` gives up to 200 tags in use; `Customers` is
  null under 10.
- **Exports** return the CSV text. `ExportColumn` lists every column (generated from the API's column list);
  `ColumnNames` takes wire strings instead. An unknown or repeated column is `InvalidRequestException`
  (`invalid_columns`). Every export is recorded in your organisation's audit log.
- Errors: `InvalidRequestException` with `invalid_tag`, `tag_not_allowed`, `no_tags`, `too_many_tags`,
  `invalid_columns` or `manual_group_rules`; `ConflictException` with `not_a_manual_group`.
- `SegmentSummary.Last7Days` and `Last30Days`: `joined` and `left` are always the exact numbers.

## Question answers

What people answered in the question blocks of your in-app messages: choices, ratings 1 to 5, short text (masked) and
skips.

```csharp
await foreach (var answer in clikgate.QuestionAnswers.ListAsync("iam_01J…", questionId: "q_size"))   // newest first
{
    Console.WriteLine($"{string.Join(",", answer.OptionIds)} {answer.Rating} {answer.CustomerId}");
}
var page = await clikgate.QuestionAnswers.ListPageAsync("iam_01J…", limit: 200);
await foreach (var a in clikgate.QuestionAnswers.LookupAsync(user.Id, messageId: "iam_01J…"))   // one customer's answers, every page
{
    Console.WriteLine(a.QuestionId);
}
var first = await clikgate.QuestionAnswers.LookupPageAsync(user.Id, limit: 50);   // next: startingAfter: first.NextCursor

var summary = await clikgate.QuestionAnswers.SummaryAsync("iam_01J…");
foreach (var q in summary.Questions)
{
    Console.WriteLine($"{q.QuestionId} {q.ResponsesText} {q.AverageRating}");
    foreach (var o in q.Options) Console.WriteLine($"{o.OptionId}: {o.CountText}");
}
await File.WriteAllTextAsync("answers.csv", await clikgate.QuestionAnswers.ExportAsync("iam_01J…"));
```

- Groups of 1 to 9 people are null and shown as "Fewer than 10"; a number hidden only so that a small group can't
  be worked out by subtraction has `Withheld` true ("Hidden"). Answers from people Clikgate doesn't know are counted
  apart, as totals only (`Anonymous`).
- `Text` is masked (`[phone]`, `[email]`, `[number]`) and null when your key may not see it. The CSV's `text` column
  is filled only for Owners and Admins.
- Errors: `PermissionException` with `question_blocks_unavailable` while question blocks are off for your
  organisation (`tap_to_reveal_unavailable` for the Reveal block, from `Api` in-app message calls);
  `InvalidRequestException` with `private_mode` for `LookupAsync` in private mode, and `invalid_cursor` for a cursor
  the API can't read.

## Flows, website messages, discount codes and customer imports

Flows are journeys people move through (waits, messages, splits, actions); build them in the dashboard's flow editor
and work with them from your server. Website messages are the bars, pop-ups, corners and inline messages the web script
shows on your website. Flows and website messages need the plan that includes them.

```csharp
// People in flows: your own customer IDs, sent in the body (1 to 10,000 per call), never logged
var added = await clikgate.Flows.AddPeopleAsync("flw_01J…", new[] { user.Id });   // added.Accepted, added.Unknown
await clikgate.Flows.AddSegmentAsync("flw_01J…", "seg_01J…");
await clikgate.Flows.RemovePeopleAsync("flw_01J…", new[] { user.Id });

await foreach (var flow in clikgate.Flows.ListAsync(new ListFlowsParams { Status = "live", From = new DateOnly(2026, 11, 17) }))
{
    Console.WriteLine($"{flow.Name} {flow.PeopleInFlowText} {flow.Conversions}");
}
var results = await clikgate.Flows.ResultsAsync("flw_01J…", new FlowReportParams { From = "2026-11-17", To = "2026-12-16" });
Console.WriteLine($"{results.Totals?.Converted} {results.Lift?.Verdict}");
var map = await clikgate.Flows.PerformanceAsync("flw_01J…");   // steps and arrows
var byCountry = await clikgate.Flows.BreakdownAsync("flw_01J…", "country");
await File.WriteAllTextAsync("flow-steps.csv", await clikgate.Flows.ExportAsync("flw_01J…", new FlowExportParams { Report = "steps" }));

var check = await clikgate.Flows.CheckAsync("flw_01J…");
if (check.Ok) await clikgate.Flows.PublishAsync("flw_01J…", new PublishFlowParams { MovePolicy = "stay", Note = "Shorter wait" });

// Website messages
var bar = await clikgate.WebsiteMessages.CreateAsync(new CreateWebsiteMessageParams
{
    Name = "Free delivery bar",
    Format = "top_bar",
    Content = new Dictionary<string, object?> { ["blocks"] = new[] { new Dictionary<string, object?> { ["type"] = "text", ["text"] = "Free delivery over {{amount}}" } } },
    Domains = ["shop.example.ng"],
});
await clikgate.WebsiteMessages.PublishAsync(bar.Id!);
var shown = await clikgate.WebsiteMessages.ResultsAsync(bar.Id!);   // Totals.Views, Totals.ClickRate, Variants, Pages

// Discount codes a flow step gives out, each once (never logged; answers give row numbers, never codes)
var list = await clikgate.DiscountCodeLists.CreateAsync(new DiscountCodeListParams { Name = "December 10% off", LowCodesAlert = 50 });
var upload = await clikgate.DiscountCodeLists.AddCodesAsync(list.Id!, codes);   // Added, Duplicates, Refused, RefusedByReason

// Your existing customers and their past payments
var import = await clikgate.CustomerImports.ImportRowsAsync(new[]
{
    new ImportRow(user.Id) { CustomerSince = user.CreatedAt, Payments = [new ImportPayment(250000, "NGN", paidAt)] },
});
var progress = await clikgate.CustomerImports.GetAsync(import.Id!);   // Status, ProcessedRows, CustomersAdded, Refused
```

- **Every method:** `Flows`: `ListAsync`/`ListPageAsync`, `GetAsync`, `CreateAsync`, `UpdateAsync`, `ArchiveAsync`,
  `CheckAsync`, `PublishAsync`, `ApproveAsync`, `RejectAsync`, `PauseAsync`, `ResumeAsync`, `DuplicateAsync`,
  `VersionsAsync`, `GetVersionAsync`, `RestoreVersionAsync`, `AddPeopleAsync`, `AddSegmentAsync`, `RemovePeopleAsync`,
  `RemoveEveryoneAsync`, `ResultsAsync`, `PerformanceAsync`, `AbTestsAsync`, `AbTestBreakdownAsync`,
  `PickAbTestWinnerAsync`, `BreakdownAsync`, `ExportAsync`. `WebsiteMessages`: `ListAsync`/`ListPageAsync`, `GetAsync`,
  `CreateAsync`, `UpdateAsync`, `ArchiveAsync`, `VersionsAsync`, `ChecksAsync`, `PublishAsync`, `ApproveAsync`,
  `PauseAsync`, `EndAsync`, `DuplicateAsync`, `RejectAsync`, `PickWinnerAsync`, `ResultsAsync`, `AbBreakdownAsync`.
  `DiscountCodeLists`: `ListAsync`, `GetAsync`, `CreateAsync`, `UpdateAsync`, `DeleteAsync`, `AddCodesAsync`.
  `CustomerImports`: `ImportRowsAsync`, `ListAsync` (the 20 newest), `GetAsync`.
- **Periods:** `From` and `To` take a `YYYY-MM-DD` string, a `DateOnly` (.NET 6 and later) or a `DateTime`, in your
  organisation's time zone; the default is the last 30 days.
- **Categories** (`BreakdownAsync`, `AbTestBreakdownAsync`, `AbBreakdownAsync`): `source`, `campaign`, `partner`,
  `agent`, `segment`, `platform`, `app_language`, `country`, `has_app`, `paid_before`, `customer_kind`.
- **One version of a flow:** `new FlowReportParams { VersionId = "flv_…" }` in `ResultsAsync`, `PerformanceAsync`, `AbTestsAsync`
  and `BreakdownAsync` (in place of a `ReportPeriod`), `new FlowExportParams { VersionId = … }` in `ExportAsync`, and
  `AbTestBreakdownAsync(flowId, stepId, "platform", versionId, requestOptions, cancellationToken)`. The default is every version.
- **Small numbers:** every count of people is an `int?` that is null when 1 to 9 ("Fewer than 10") or hidden so that a
  small group can't be worked out by subtraction ("Hidden"); rates made from a hidden count are null too. `Hidden` maps
  each such field to `fewer_than_10` or `withheld`, and the `*Text` properties give the words to show.
- **Definitions:** `Definition`, `Canvas` and the website message maps (`Content`, `Trigger`, `Audience`, `Schedule`,
  `Limits`, `Experiment`) are sent and returned as given. Every model keeps the whole answer in `Raw`.
- People are added only to live flows that start by hand; the flow's entry checks still apply. `ImportRow.Attributes`
  follow the Customer Trail rules (no names or contact details). `CustomerSince` and `PaidAt` take a `DateTimeOffset`
  or an RFC 3339 string.
- Local checks (`InvalidRequestException`, `invalid_argument`, nothing sent): an empty ID, reason, path key, variant or
  category, an empty `customerIds`, `codes` or `rows`.
- Errors: `PermissionException` with `flows_unavailable`, `website_messages_unavailable`, `publish_not_allowed` or
  `plan_required`; `ConflictException` with `flow_not_live`, `flow_not_manual`, `flow_not_paused`, `live_flow_limit`
  or `not_waiting_for_approval`; `InvalidRequestException` with `people_missing`, `period_invalid`,
  `period_too_long`, `too_many_codes` or `attribute_not_allowed`.
- **Website messages:** `ListWebsiteMessagesParams.Q` finds messages whose name contains the text, in any case.
  `VersionsAsync` gives a `WebsiteMessageVersionList` of `WebsiteMessageVersion` (`Version`, `Snapshot`,
  `PublishedBy`, `ApprovedBy`, `CreatedAt`); `ChecksAsync` gives `WebsiteMessageChecks` (`Ready`, `ApprovalRequired`,
  `LanguageSummary`, `Problems` of `WebsiteMessageProblem`: `Path`, `Code`, `Message`, `Severity` `error` or
  `warning`; errors block publishing).
- Webhooks: `ev.AsFlowEntry()` (`flow.entered`, `flow.exited`: `ExitReason` and `EndedAt` on `flow.exited`, `Control`
  on `flow.entered`), `ev.AsFlowConversion()` (`flow.converted`), `ev.AsFlowStepFailure()` (`flow.step_failed`) and
  `ev.AsFlowAction()` (`flow.action`, what a "Tell your server" step sends: `EventName`, `FlowId`, `StepId`,
  `EntryId`, `Details` as given, `InQuietHours`, `Test`, `CustomerId`). `flow.action` goes only to the endpoint the
  step names; answer with a 2xx status, or the flow retries and then sends `flow.step_failed`. Don't log `Details` or
  `CustomerId`. `CustomerId` is null for people Clikgate doesn't know by customer ID, and in private mode. Test runs of
  a flow send no events.

## Links and the rest of the API

```csharp
var link = await clikgate.Links.CreateAsync(new LinkCreateParams { DestinationUrl = "https://example.com/spring", OgTitle = "Spring sale" });
var r = await clikgate.Links.UpdateAsync(link.Id!, new LinkUpdateParams { DestinationUrl = "https://example.com/summer" });
if (!r.Applied) Console.WriteLine("waiting for a second person: " + r.ChangeRequest!.Id);
await foreach (var l in clikgate.Links.ListAsync()) Console.WriteLine(l.ShortUrl);
// Filter by your own link metadata (sent as metadata[seller_id]=sel_ada); analytics take it too.
var bySeller = new Dictionary<string, object?> { ["metadata"] = new Dictionary<string, string> { ["seller_id"] = "sel_ada" } };
await foreach (var l in clikgate.Links.ListAsync(bySeller)) Console.WriteLine(l.Metadata["seller_id"]);
```

- `LinkCreateParams` and `LinkUpdateParams` are records with a property per API field (a property set to null in `LinkUpdateParams` clears that field). The dictionary overloads still work.
- `Links.PauseAsync(id)`, `ResumeAsync(id)`, `ArchiveAsync(id)` and `GetByReferenceAsync(externalReference)` return the `Link`, which has a property for every field.
- `Clicks.GetAsync(clickId)` returns one click: the click's time, link, campaign, country and device type, and whether it looks like a bot.
- A locked link throws `LinkLockedException`.
- `clikgate.Api.<Resource>.<Operation>Async(…)` exposes every other API-key operation ("advanced"), generated from the OpenAPI document. It returns `JsonNode`, and is sent through the same pipeline.

## Errors and options

- **Errors.** Every exception extends `ClikgateException`, with `Code`, `HttpStatus`, `RequestId`, `Param`, `Type` and `Raw`. The classes are:
  - `ConfigurationException`, `AuthenticationException`, `PermissionException`;
  - `InvalidRequestException` and `PrivateModeFieldRejectedException`;
  - `NotFoundException`, `ConflictException`, `LinkLockedException`, `IdempotencyException`;
  - `RateLimitException` (`RetryAfter`), `ServerException`;
  - `ClikgateNetworkException`, `ClikgateTimeoutException`;
  - `SignatureVerificationException`, `MissingVariablesException` (`Names`).
- **Retries.** Network errors, timeouts and HTTP 429, 500, 502, 503 and 504 are retried with full-jitter backoff, honouring `Retry-After`. A `RequestOptions.IdempotencyKey` of your own must be 1 to 255 visible ASCII characters (no spaces or line breaks), and a path ID can't be `.` or `..`: anything else is refused with `invalid_argument` before a request is sent.
- **Options** (`ClikgateOptions`):
  - `ApiKey`, `BaseUrl`, `Timeout`, `MaxRetries`, `SendMode`, `PrivateMode`, `ClickIdParam`;
  - `Logger` (an `IClikgateLogger`; the default is `Trace`), `OnError`;
  - `HttpClient`: bring your own, e.g. from `IHttpClientFactory`, with mTLS. Turn off `AllowAutoRedirect`;
  - `Proxy`, `NoProxy`, `BatchSize`, `FlushInterval`, `MaxQueueSize`, `ShutdownHooks`;
  - `Signing` and `Messages` (see their sections);
  - `Clock` and `Random`, for tests.

Licence: MIT. Security: report vulnerabilities to support@clikgate.com; see the [trust centre](https://clikgate.com/trust).
