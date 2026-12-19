# Clikgate.AspNetCore

ASP.NET Core (.NET 8 and 10) integration for the [`Clikgate`](https://www.nuget.org/packages/Clikgate) SDK.

```bash
dotnet add package Clikgate.AspNetCore
```

```csharp
builder.Services.AddClikgate();          // the "Clikgate" section (Clikgate:ApiKey, …) or CLIKGATE_API_KEY
var app = builder.Build();
app.UseClikgateClickId();                // keeps ?cgid=… in the first-party _cg_cgid cookie (with consent: see Consent below)

app.MapPost("/applications", (HttpContext ctx) => Save(ctx.GetClikgateClickId()));
app.MapPost("/applications/{id}/approve", (string id, IClikgateClient clikgate) =>
{
    clikgate.Goal("account_opened", new GoalOptions { Reference = id, Value = 2_000_000m });
    return Results.Ok();
});
```

- `IClikgateClient` is a singleton.
- It logs through `ILogger` (category `Clikgate`).
- Queued goals are flushed when the host stops.
- `app.MapClikgateKeep("/cg/keep")` maps the `/cg/keep` route (below).
- Every resource is on the injected client: `Goals`, `Payments`, `Links`, `Referrals`, `People`, `Installs`, `Codes`, `Privacy`, `Customers`, `Segments`, … The [Clikgate README](https://github.com/clikgate/clikgate-sdks/blob/main/server/dotnet/README.md#end-to-end-a-typed-backend) has an end-to-end example.
- `HttpContext.GetClikgateInstallation()` reads the app's `Clikgate-Installation` header for `IdentifyUserAsync`: an `Installation` or `null` when it is missing or invalid (never an error). Call `IdentifyUserAsync` only after your own sign-in check, with your signed-in user's ID; never read the customer ID from the request.

## Keep the click ID longer (Safari)

Safari, and every browser on iPhone, keeps a click ID saved by a script for up to 7 days (sometimes less). When your server saves it, it lasts as long as you choose, up to the browser's limit.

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
- **The cookie is readable by the page on purpose** (not `HttpOnly`): the web script needs to read it. It only holds the click ID.
- **Visitor context for goals:** `HttpContext.GetClikgateContext()` (or `clikgate.ClickIds.Context(url, header)`) returns a `ClickContext` with `ClickId`, `KeptBy` (`server_cookie`, `script_cookie`, `form` or null), `BrowserEngine` and `Platform`. The SDK reads the `User-Agent` to work these out; the User-Agent itself is never sent. Use `new GoalOptions { Reference = "APP-55231" }.WithContext(ctx.GetClikgateContext())`, or set `KeptBy`, `BrowserEngine` and `Platform` yourself. These three fields are allowed in private mode.

See the [Clikgate .NET README](https://github.com/clikgate/clikgate-sdks/tree/main/server/dotnet). Licence: MIT.

## Message signing

With the signing keys in the environment (`CLIKGATE_SIGNING_KEY`, `CLIKGATE_SIGNING_BACKUP_KEY`, `CLIKGATE_SIGNING_TEST_KEY`) or in `Clikgate:Signing:*`, the registered client signs in-app messages by itself over an outgoing connection, and logs one start-up line at Information level with the key IDs (never a key). A backend without a long-lived process maps the signing route instead, which answers only requests signed with the request key (`Clikgate:Signing:RequestKey` or `CLIKGATE_SIGNING_REQUEST_KEY`):

```csharp
app.MapClikgateSigning("/clikgate/sign");
```

Ed25519 keys need the `Clikgate.Signing` package. See "Message signing" in the [Clikgate README](https://github.com/clikgate/clikgate-sdks/blob/main/server/dotnet/README.md#message-signing-in-app-messages).

## Messages your server sends

A flow's email and SMS steps ask your own server to send, through your own provider. Its push step can too, when you don't want Clikgate to hold your push keys. Your functions are services, and each message has a scope of its own:

```csharp
builder.Services.AddScoped<IMessageValues, CustomerValues>();              // the values of your variables
builder.Services.AddScoped<IMessageContact, CustomerContact>();            // where a message goes
builder.Services.AddScoped<IMessageSender<EmailMessage>, EmailSender>();   // one for each channel you send: EmailMessage, SmsMessage, PushMessage
builder.Services.AddClikgateMessages();
```

```json
{ "Clikgate": { "Messages": { "Variables": { "first_name": "The customer's first name" }, "SendTimeout": "00:01:00", "Concurrency": 5 } } }
```

- The application asks Clikgate for messages from its start to its end, over an outgoing connection: no route and no open port. Before it stops, it sends and answers the messages in hand (at most 10 seconds, and never longer than the host's `ShutdownTimeout`).
- `Clikgate:Messages:*`: `Variables` (name and description), `Connect` (default `true`), `WebhookSecret`, `VariableStyle`, `ValuesTimeout`, `SendTimeout` and `Concurrency`. A setting that can't be read is a `ConfigurationException` when the application starts.
- Starting without any `IMessageSender<…>` is an error (`messages_no_sender`) unless `Connect` is `false`.
- **Serverless:** set `Connect` to `false` and map the webhook route, with the endpoint's secret in `Clikgate:Messages:WebhookSecret` or `CLIKGATE_WEBHOOK_SECRET`. It checks the signature over the raw body, so nothing may read the body before it. Antiforgery doesn't apply to it.

```csharp
app.MapClikgateMessages("/clikgate/messages");
```

What your functions return, and the rest, is in "Messages your server sends" in the [Clikgate README](https://github.com/clikgate/clikgate-sdks/blob/main/server/dotnet/README.md#messages-your-server-sends).

## Consent

The middleware reads and writes the click-ID cookie only when the visitor allowed attribution or doesn't need to. By default it uses the cookie when the web script marked it with `_cg_ok=1`, or when the visitor's country (`CF-IPCountry`, `CloudFront-Viewer-Country` or `X-Vercel-IP-Country`) is unknown or outside the EEA, the UK and Switzerland. With your own consent banner, set `new ClickIdMiddlewareOptions { Consent = ctx => … }`; a click ID in the query string or the `Clikgate-Click-Id` header is available either way.
