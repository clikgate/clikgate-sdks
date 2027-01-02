# com.clikgate:clikgate-java

The official Clikgate server SDK for Java and Kotlin. It:

- sends goals in three lines;
- keeps the click ID;
- verifies webhooks;
- has private mode built in.

It supports Java 8+ (bytecode 52, for banks still on Java 8) and has one runtime dependency, Jackson databind. Nullability is annotated with JSpecify, so Kotlin sees real nullable types.

```xml
<dependency>
  <groupId>com.clikgate</groupId>
  <artifactId>clikgate-java</artifactId>
  <version>2.9.0</version>
</dependency>
```

Gradle: `implementation("com.clikgate:clikgate-java:2.9.0")`.

```java
Clikgate clikgate = Clikgate.fromEnv();   // reads CLIKGATE_API_KEY (cg_live_… or cg_test_…)
clikgate.goal("account_opened", Goal.builder().clickId(clickId).reference("APP-55231").value(new BigDecimal("2000000")).build());
```

Create one client and reuse it. It is thread-safe.

- **`goal()`** never throws. It queues the event, and a daemon thread sends it in batches with safe retries. A JVM shutdown hook flushes the queue (`Spring` closes the bean instead).
- **`goals().send()`** waits for the API and returns the `GoalEvent`: `getStatus()` is `GoalStatus.COUNTED`, `WAITING`, `RECEIVED` or `REFUSED` (with `getReason()`), plus `getGoalKind()` (`GoalKind.STANDARD` or `GoalKind.PAYMENT`), `getEventStatus()`, `getAttributedTo()`, …. `received` means the name isn't ticked as a goal in the dashboard yet (or the goal is archived): it is stored, not counted, and shows in Measure › Seen from your app and website. Every status is a result, never an error, and none is retried. Goals work on every plan, up to the plan's allowance.

`goal()` is the only goal method: there is no separate payment method. The goal's kind (Standard or Payment) is set in the goal's settings in the dashboard, never in the call.

| Artifact | For |
|---|---|
| `com.clikgate:clikgate-java` | the SDK (Java 8+) |
| `com.clikgate:clikgate-spring-boot-starter` | Spring Boot 4 (Java 17+): a `Clikgate` bean from `clikgate.*`, the filter, `@ClikgateClickId`, `ClikgateContext` |
| `com.clikgate:clikgate-servlet-jakarta` | `com.clikgate.servlet.jakarta.ClikgateFilter` (Jakarta Servlet 5+) |
| `com.clikgate:clikgate-servlet-javax` | `com.clikgate.servlet.javax.ClikgateFilter` (Servlet 3.1/4, Java EE) |

## Match by hashed email or phone (ad networks)

If the business has turned on matching by hashed email or phone for an ad network destination, a goal can carry the customer's email and phone as SHA-256 hashes. `HashForAds.hash(email, phone)` normalises and hashes them on your server (pure and offline; either argument may be null): the email is trimmed and lowercased, and the phone must include its country code (`+234 803 123 4567` or `00234…`; a national number such as `0803 123 4567` is refused with `invalid_argument`). Pass the result with `.hashed(…)`, or set `hashedEmail()`, `hashedPhoneE164()` and `hashedPhoneDigits()` yourself (64 lowercase hex characters, else a local `invalid_hashed_identifier`).

```java
clikgate.goal("account_opened", Goal.builder()
    .clickId(clickId)
    .reference("APP-55231")
    .hashed(HashForAds.hash(customer.getEmail(), customer.getPhone()))
    .build());
```

In private mode, hash on your own server: Clikgate never hashes for you there. The hashes are never written to the SDK's logs or `onError` context.

## Identify your users

Two ways to tell Clikgate which of your users is using the app. Full guide: https://clikgate.com/docs/identify-users. The customer ID is your own user ID from your database, never an email, phone number or ID number. Anonymous users don't need either path.

**Path A (default): identity token.** Create the identity secret in Developers › SDKs › your app › Set up identity › Identity secret and store it as `CLIKGATE_IDENTITY_SECRET` on your server only. `IdentityTokens.create(customerId[, appId])` (also `clikgate.createIdentityToken()`, with the builder's `identitySecret(...)` / `identitySecrets(...)`; Spring Boot: `clikgate.identity-secret`, `clikgate.identity-secrets.<appId>`) signs a token with no network call; return it in the responses the app already calls, and the app passes it to the mobile SDK's `identifyUser()`. Tokens last 30 days by default and are never force-refreshed. Throws `ClikgateServerOnlyException` in an Android app (when `android.os.Build` loads).

```java
// sign-in and "current user" responses: one extra field
response.put("clikgateIdentityToken", IdentityTokens.create(user.getId()));   // reads CLIKGATE_IDENTITY_SECRET
IdentityTokens.create(user.getId(), "app_…");                                  // several apps: CLIKGATE_IDENTITY_SECRETS
```

**Path B: the installation header, no secret or token.** The mobile SDK gives your app a `Clikgate-Installation` header (`<app_id>:<installation_id>`, not a secret), which the app sends to your server with its sign-in request and signed-in requests. After your own sign-in check succeeds, and at every signed-in app open, pass it to `identifyUser` as `installation` with your signed-in user's ID. Your server never needs to know which Clikgate app ID belongs to which platform. Clikgate accepts installations active in the last 7 days.

- **The customer ID always comes from your own authenticated user.** The header only names the app installation. Call `identifyUser` only after your sign-in check succeeds, and never read the customer ID from the request.
- **A missing or invalid header is ignored** (`null`, never an error or a log line): skip the call. Parsing is strict: `app_…`, one colon, a lowercase UUID, at most 128 characters, trimmed.
- **`appId` is optional.** With only an installation ID, Clikgate finds the app. If the same installation ID is active in several of your apps (iOS apps sharing a Keychain access group can share one), the API answers `409 installation_in_several_apps`, a `ConflictException` with param `app_id`: send `appId` too.

```java
// Spring Boot (the starter): the header, parsed; null when missing or invalid
@PostMapping("/login")
Session login(@RequestBody Credentials credentials, @ClikgateInstallation Installation installation) {
  User user = auth.signIn(credentials);   // your own sign-in check first
  if (installation != null) {
    clikgate.identifyUser(IdentifyUserParams.builder().installation(installation).customerId(user.getId()).build());
  }
  return Session.of(user);
}

// Servlets (Spring Boot 2/3, Jakarta EE, Java EE): ClikgateInstallations from clikgate-servlet-jakarta or -javax
Installation installation = ClikgateInstallations.from(request);
// Or pass the raw header value (ignored when missing or invalid)
clikgate.identifyUser(IdentifyUserParams.builder().installation(request.getHeader("Clikgate-Installation")).customerId(user.getId()).build());
```
## Customers from before Clikgate

Tell Clikgate who was already your customer before you added it, so they are never counted as a referral or a new customer. Send the account's creation date with the identity token (version 2) or from your server, and import the rest of your existing customers once. Use your own customer IDs, never emails or phone numbers: Clikgate stores a keyed fingerprint of each imported ID, not the ID itself. Not available in private mode. Guide: https://clikgate.com/docs/identify-users.

```java
String token = clikgate.createIdentityToken(user.getId(), null, user.getCreatedAt()); // version 2 (an Instant); null → version 1
clikgate.identifyUser(IdentifyUserParams.builder().installation(request.getHeader("Clikgate-Installation")).customerId(user.getId()).customerSince(user.getCreatedAt()).build());
KnownCustomersImportResult result = clikgate.knownCustomers().importCustomers(
    Collections.singletonList(KnownCustomer.of("u_10482", LocalDate.of(2024, 3, 2)))); // batches of 10,000
```

## People: identify a user and label them

Link a click, an app installation or your customer ID to a person, and give them a label your team sees instead of the click ID (1-80 characters; Growth and up). From your server this is always verified. Goals take the same `label`, and `isFirst` from your server is what counts a new customer. Don't put information in labels that your customers wouldn't expect you to keep.

```java
clikgate.identifyUser(IdentifyUserParams.builder().clickId(order.clickId()).customerId("user_42").label("Ada (VIP)").build());
clikgate.goal("account_opened", Goal.builder().clickId(clickId).reference("APP-55231").isFirst(true).label("Ada (VIP)").build());
```

## Keep the click ID

The pattern is: capture it on landing, save it with your own record, then send the goal later from any job.

```java
// Spring Boot: the starter registers the filter
@PostMapping("/applications")
Application create(@RequestBody Form form, @ClikgateClickId String clickId) {
  return repository.save(new Application(form, clickId));
}

// days later, when the account is approved:
clikgate.goal("account_opened", Goal.builder().clickId(app.getClickId()).reference(app.getReference()).value(2_000_000L).currency("NGN").build());
```

- **Spring, anywhere in the request thread:** `ClikgateContext.currentClickId()`.
- **Servlet without Spring:** register `new ClikgateFilter(clikgate)` and read `ClikgateFilter.clickId(request)` (the request attribute `clikgate.click_id`).
- **The app's installation** (`Clikgate-Installation` header, for `identifyUser`): Spring Boot `@ClikgateInstallation Installation installation` (the starter), servlets `ClikgateInstallations.from(request)` (`clikgate-servlet-jakarta` / `clikgate-servlet-javax`, for Spring Boot 2/3 too), and by hand `Installation.parseHeader(value)`. Each is an `Installation` (`getAppId()`, `getInstallationId()`) or `null`, never an error.
- **The filter** keeps a `?cgid=…` in the first-party `_cg_cgid` cookie, which the web script also reads.
- **By hand:** `clikgate.clickIds().fromRequest(url, request::getHeader)` and `clikgate.clickIds().persist(response::addHeader, clickId, CookieOptions.defaults())`.
- **From payment payloads** (Paystack, Flutterwave, Shopify, WooCommerce): `clikgate.clickIds().fromPaymentMetadata(json)`.

### Consent before the cookie

A website visit without consent never gets credit for a sale, so the SDK uses the `_cg_<param>` cookie only when the visitor allowed attribution or doesn't need to. By default the cookie is used when the web script marked it (`_cg_ok=1`, written when it keeps a click ID with consent), or when the visitor's country (from `CF-IPCountry`, `CloudFront-Viewer-Country` or `X-Vercel-IP-Country`) is unknown or outside the EEA, the UK and Switzerland. A click ID in the query string or the `Clikgate-Click-Id` header is always available.

If you run your own consent banner, or your organisation requires consent everywhere, tell the SDK:

```java
new ClikgateFilter(clikgate).consent(request -> myBanner.allowsMarketing(request)); // per request
String clickId = clikgate.clickIds().fromRequest(url, request::getHeader, allowed);   // true, false, or null for the default
clikgate.clickIds().persist(response::addHeader, clickId, CookieOptions.defaults(), true); // also writes _cg_ok=1
```

## Keep the click ID longer (Safari)

Safari, and every browser on iPhone, keeps a click ID saved by a script for up to 7 days (sometimes less). When your server saves it, it lasts as long as you choose, up to the browser's limit.

1. **Persist it from the query** when a visitor lands with `?cgid=…`: the filter does it (also `persist()` by hand), and adds the `_cg_kept=s` marker so goals report `kept_by: server_cookie`.
2. **The `/cg/keep` route**, for pages your server doesn't render itself (a static or cached landing page): add `data-server-endpoint="/cg/keep"` to the web script, and it posts the click ID from the page URL to that route once.

```html
<script src="https://sdk.clikgate.com/v1/static/clikgate.js" data-web-key="cgw_test_…" data-server-endpoint="/cg/keep" async></script>
```

**Servlet** (`clikgate-servlet-jakarta` or `clikgate-servlet-javax`):

```java
servletContext.addFilter("clikgate", new ClikgateFilter(clikgate, true, 90, null)).addMappingForUrlPatterns(null, false, "/*");
servletContext.addServlet("clikgate-keep", new ClikgateKeepServlet(clikgate, CookieOptions.defaults().days(90))).addMapping("/cg/keep");
```

**Spring Boot** (the starter):

```properties
# application.properties: the filter persists ?cgid=… on every page (on by default); the route is off unless enabled
clikgate.cookie.days=90
clikgate.keep-route.enabled=true      # POST /cg/keep (clikgate.keep-route.path to change it)
```

```java
// With Spring Security: the web script has no CSRF token, so exclude the route from CSRF and permit it
@Bean
SecurityFilterChain security(HttpSecurity http) throws Exception {
  http.csrf(csrf -> csrf.ignoringRequestMatchers("/cg/keep"))
      .authorizeHttpRequests(auth -> auth.requestMatchers("/cg/keep").permitAll().anyRequest().authenticated());
  return http.build();
}
```

- **Same server only.** The route must be served by the same host as the website (same scheme, host and port), because the cookie is first-party. It accepts only a same-origin `POST` (`Sec-Fetch-Site: same-origin`, else an `Origin` equal to the host), a JSON body of at most 1 KB with the same valid click ID in `click_id` and `page_click_id` and the web script's consent statement `"attribution": "allowed"` (then it also sets `_cg_ok=1`; without it, from an older script, the visitor's country decides, as for the cookie), and answers `204` with `Cache-Control: no-store, private` (`400`, `403` or `405` otherwise, always empty). It never redirects and never echoes or logs what it receives.
- **The cookie name comes from your configuration** (`clickIdParam`, else `cgid`), never from the request. `days` is 1 to 400 (default 30); `Secure` is on unless you turn it off.
- **The cookie is readable by the page on purpose** (not `HttpOnly`): the web script needs to read it. It only holds the click ID.
- **Elsewhere:** `clikgate.clickIds().keepRoute(options).respond(method, request::getHeader, body)` returns the status and headers to send (read at most `KeepRoute.MAX_BODY + 1` bytes of the body).
- **Visitor context for goals:** `ClikgateFilter.context(clikgate, request)` (or `clikgate.clickIds().context(url, request::getHeader)`) returns a `ClickContext` with the click ID, `getKeptBy()` (`server_cookie`, `script_cookie`, `form` or null), `getBrowserEngine()` and `getPlatform()`. The SDK reads the `User-Agent` to work these out; the User-Agent itself is never sent. Pass it with `Goal.builder().reference("APP-55231").context(ctx)`, or set `keptBy(...)`, `browserEngine(...)`, `platform(...)` yourself. These three fields are allowed in private mode.

## Spring Boot

```properties
clikgate.api-key=${CLIKGATE_API_KEY}
clikgate.send-mode=background     # or sync
clikgate.private-mode=auto        # auto, true or false
clikgate.timeout=10s
clikgate.cookie.days=30
```

Other properties:

- `clikgate.base-url`, `clikgate.max-retries`, `clikgate.click-id-param`, `clikgate.proxy`;
- `clikgate.batch-size`, `clikgate.flush-interval`, `clikgate.max-queue-size`;
- `clikgate.cookie.persist`, `clikgate.cookie.domain`, `clikgate.filter.enabled`, `clikgate.filter.order`;
- `clikgate.keep-route.enabled` (default false), `clikgate.keep-route.path` (`/cg/keep`), `clikgate.keep-route.secure` (true): the `/cg/keep` route above;
- `clikgate.signing.key`, `clikgate.signing.backup-key`, `clikgate.signing.test-key`, `clikgate.signing.rules`, `clikgate.signing.request-key`, `clikgate.signing.allowed-ips`, `clikgate.signing.enabled`, and `clikgate.signing.path` for the signing route (see Message signing);
- `clikgate.messages.variables`, `clikgate.messages.variable-style`, `clikgate.messages.values-timeout`, `clikgate.messages.send-timeout`, `clikgate.messages.concurrency`, `clikgate.messages.connect`, `clikgate.messages.mail.from`, `clikgate.messages.mail.from-name`, and `clikgate.messages.path` with `clikgate.messages.webhook-secret` for the messages route (see Messages your server sends);
- `clikgate.enabled=false` turns the auto-configuration off.

An `OnError` bean, if you define one, receives background failures. The full example is in `examples/spring-boot`.

## Payment goals

A **Payment goal** counts only when a trusted source confirms the payment, with the confirmed amount:

- Your **website or app** reports it with `goal()` and the payment's `provider` and `reference` (never an amount);
  the result is `WAITING` until it is confirmed.
- Your **server** confirms it **right after its own verification with the gateway**, in one of two ways:
  - send the same Payment goal with `goals().send()` and the confirmed value:

    ```java
    GoalEvent e = clikgate.goals().send("order_paid", Goal.builder()
        .reference("T123456").provider(Provider.PAYSTACK).value(new BigDecimal("7500")).currency("NGN").clickId(clickId).build());
    if (e.getStatus() == GoalStatus.WAITING) { /* counted once the website's or app's report arrives */ }
    ```

  - or pass the gateway's verified response to a helper. It reads only the reference, status, amount, currency and
    time (plus `cg_click_id` from the metadata) and sends them to `POST /v1/payments/confirmations`.

Never send data from the browser or the app this way. The SDK never calls the gateway and never takes a gateway key.
`Provider` has a constant for every gateway (`Provider.PAYSTACK`, `Provider.MTN_MOMO`, …); `Provider.fromString("…")`
or a plain string names a gateway added after your SDK release (the API checks it).

```java
// Paystack: after your own GET https://api.paystack.co/transaction/verify/{reference}
String verifyBody = paystackVerify(reference);            // the raw JSON, a Map or a Jackson JsonNode
clikgate.payments().fromPaystack(verifyBody);

// Flutterwave (GET /v3/transactions/{id}/verify), Monnify (GET /api/v2/transactions/{transactionReference})
clikgate.payments().fromFlutterwave(flutterwaveVerifyBody);
clikgate.payments().fromMonnify(monnifyStatusBody, PaymentHelperOptions.builder().goal("order_paid").build());

// Stripe: a PaymentIntent you retrieved, or the Checkout Session from a webhook you verified
clikgate.payments().fromStripe(PaymentIntent.retrieve(id).toJson());

// Any other gateway, or a refund:
clikgate.payments().confirm(PaymentConfirmParams.builder()
    .provider(Provider.PAYSTACK).reference("T_ref_001").status("refunded")
    .amount(new BigDecimal("2500")).currency("NGN").build());
```

- **Results:** each call returns the `PaymentConfirmation` (`getMatchStatus()`, `isDuplicate()`, ...). A helper
  returns `null` and sends nothing when the response isn't a transaction it recognises, and it warns
  `unrecognised_payment_response`.
- **Exact amounts:** amounts are exact decimals. Gateway minor units (Paystack, Stripe) are divided by moving the
  decimal point, and floats are read through their shortest text. `amount` takes a `BigDecimal`, a
  `long` or a decimal string, and `amountMinor` a `Long`.
- **Private mode:** every confirmation field is allowed. Only `extra(...)` fields are refused.
- **Plans:** payment goals and confirmations need Starter or above; on Free the API answers `403 plan_feature_unavailable` (`PermissionException`, `getRequiredPlan()` is `starter`).
- **Required:** `provider` and `reference` on a Payment goal (`422 payment_goal_needs_confirmation`, with `missing`); the SDK can't check it, because the kind lives only in the goal's settings. `conversions().create(...)` on a Payment goal is the same confirmation and answers the goal event: check `isGoalEvent()` and read `asGoalEvent()`.
- **Pure builders:** `buildFromPaystack(...)` (and the other gateways) return the body without sending it.
- **Always send the click ID:** put `cg_click_id` in the gateway's metadata when you start each payment, so the gateway's own confirmation names the click. A report from a website or an app then can't claim someone else's payment. The helpers read it for you; `PaymentHelperOptions.builder().clickId(...)` passes one your server stored, and wins.
- **Your customer ID:** `PaymentConfirmParams.builder().customerId(...)` and `PaymentHelperOptions.builder().customerId(...)` send your customer ID for the customer who paid (the same ID you send to `identifyUser`), so repeat payments from the same customer are recognised and their first payment is counted once. 1-128 characters; refused in private mode (`PrivateModeFieldRejectedException` before sending, `422` from the API).

## Money

- `value` is in **normal units** (₦2,000,000 is `2000000`, never kobo) and is always sent as a decimal string.
- It accepts a `BigDecimal` (sent with `toPlainString()`, keeping the scale), a `long`, or a decimal `String`.
- There are no `double` or `float` overloads.

## Webhooks

```java
WebhookEvent event = Webhooks.verify(rawBody, request.getHeader("Clikgate-Signature"), System.getenv("CLIKGATE_WEBHOOK_SECRET"));
```

- Pass the **raw** body bytes (`@RequestBody byte[]` in Spring).
- Deliveries are at-least-once: dedupe on `event.getId()`.
- Use `Webhooks.verifyAny(body, header, Arrays.asList(newSecret, oldSecret))` while you rotate your own secrets.

## Message signing (in-app messages)

Your own server signs every in-app message before it can be published, and your app shows only messages that carry a signature from your keys. Clikgate stores and delivers signed messages but holds no signing key, so only messages your own server signed can appear in your app. Turn on approval in the settings file so a person on your team sees every message before your server signs it. A signature is good for a limited time, and Clikgate asks for a new one before it runs out: a renewal of what your server already signed, with nothing changed but its end date, is signed without asking a person again. Set `approval.renew_unchanged: false` in the signing settings to be asked for every renewal. When a message is ended, your server signs a notice that takes it away from phones only for a version it signed itself: the request must carry that signed message, and without it the answer is `withdrawal_not_proven`. At most `limits.withdrawals_per_hour` such notices are signed in an hour (60 when left out), and `approval.withdrawals: true` has a person see each one in approval mode.

**1. On by itself.** Put the three secret keys from Settings › In-app messages › Signing in the environment of the server that already runs this SDK. Nothing else to write: the client signs over an outgoing connection with its own API key, and opens no port and no route.

```bash
CLIKGATE_SIGNING_KEY=cgsk_live_…
CLIKGATE_SIGNING_BACKUP_KEY=cgsk_backup_…
CLIKGATE_SIGNING_TEST_KEY=cgsk_test_…
```

With several servers running, each request is signed once. Without these keys, signing stays off.

**2. Keys in code**, for example from your own secrets manager. Keys given in code win, and then no key variable is read:

```java
Clikgate clikgate = Clikgate.builder()
    .signing(s -> s.key(secrets.get("live")).backupKey(secrets.get("backup")).testKey(secrets.get("test")))
    .build();
```

**3. Key vault references** in place of keys, in the same three variables or slots: `gcp-kms://projects/…/cryptoKeys/…`, `aws-kms://<key ARN>` or `aws-kms://REGION/alias/NAME`, `azure-kv://<vault>/keys/<name>/<version>`. The key never leaves the vault: the SDK sends it a digest and checks every signature it returns. It signs in with what the process runs as (a service account file or the metadata server; the AWS environment, web identity, container or instance credentials; an Azure managed identity, workload identity or client secret).

**4. Rules.** Without a settings file the built-in rules apply (no web domain, app paths without parameters, no custom action; requests for a PIN, OTP or password and contact details are refused). Give your own `clikgate-signing.yaml` with `CLIKGATE_SIGNING_RULES` or in code:

```java
Clikgate.builder().signing(s -> s.rules("./clikgate-signing.yaml")).build();
```

In approval mode, `s.approve(request -> …)` answers from your own approval tool with `request.approve(storedHash, "ada@payease.com")`, `request.refuse(storedHash, …)` or `ApprovalAnswer.pending()`. `storedHash` is the `request.getDocumentsSha256()` your tool kept when the person decided: a decision counts only for the exact documents it was made for, never for other documents under the same request ID. Or the settings file's `approval.webhook` / `approval.links` ask your people; `clikgate.signing().approvalsHandler()` serves the review page of the links (put it behind your own sign-in: the servlet and the starter pass the signed-in user as the approver).

**5. The signing route**, for a backend without a long-lived process. Set `CLIKGATE_SIGNING_REQUEST_KEY` (the request key from Settings › Signing; `CLIKGATE_SIGNING_ALLOWED_IPS` optionally limits the callers, and `CLIKGATE_SIGNING_TRUSTED_PROXIES` says how many proxies of your own stand in front) and mount the route:

```java
servletContext.addServlet("clikgate-sign", new ClikgateSigningServlet(clikgate)).addMapping("/clikgate/sign");
```

`ClikgateSigningServlet` is in `clikgate-servlet-jakarta` and `clikgate-servlet-javax`; elsewhere call `clikgate.signing().handler().handle(…)` with the method, headers, raw body and caller address (call `beforeBody(…)` first to answer without reading a body). The route answers only requests signed with the request key. Mounting it never fails: without signing keys it answers every POST `503 signing_off`.

**6. Revocation.** If the main key leaks, revoke it where the backup key is loaded. The backup key takes over at once, with no app release; then put the backup key in `CLIKGATE_SIGNING_KEY` on every signing server:

```java
clikgate.signing().revoke(SigningKeyRole.LIVE);
```

**7. One start-up line** at INFO says signing is on and which keys and rules are loaded, by key ID, never the key:

```
Clikgate signing is on: live key njqwrd5z7c3fhqdz (secret key), backup key j4ifijqjvixs2b3h (secret key), test key 2hiyfhg5v3ttnvud (secret key); keys from the environment; rules built-in; mode rules; outgoing connection
```

- `clikgate.signing().status()` lists the loaded keys by key ID, where they came from, the rules and the mode; `s.onDecision(record -> …)` receives every decision for your own audit log (never the message text); `s.enabled(false)` keeps signing off.
- A set-up that can't work fails at `build()` with a `ConfigurationException` (`signing_key_invalid`, `signing_key_wrong_slot`, `signing_rules_invalid`, `signing_request_key_invalid`, `signing_allowed_ips_invalid`, `signing_approval_not_set_up`, `signing_vault_unavailable`, `signing_unavailable`, …). No message or log line ever contains a key.
- Keys are Ed25519 or ECDSA P-256. ECDSA works on every Java version; Ed25519 uses the JDK's own provider on Java 15 and later, and on Java 8 to 14 needs Bouncy Castle (`org.bouncycastle:bcprov-jdk18on`) on the classpath. The SDK never adds a dependency for it.
- The formats, the settings file and the rules are in [`../signing/SPEC.md`](../signing/SPEC.md); this SDK passes every file of [`../conformance/vectors/signing`](../conformance/vectors/signing).

## Messages your server sends

A flow's email and SMS steps ask **your own server** to send, through your own provider. Clikgate says who (your customer ID), what (the content) and when; this SDK fills your variables here, finds the address here, calls your send function and answers with a fixed word. Addresses, phone numbers, names and filled values never go to Clikgate. The API key needs the scope `messages:send`; a test key gets Test messages only.

**Push** can go two ways. Clikgate sends it, with the Apple and Firebase keys you upload (`clikgate.push()`); or your own server does, with a send function for push messages like the ones below. Choose the second when you don't want Clikgate to hold your push keys.

```java
Messages messages = clikgate.messages();

messages.setVariables(MessageVariable.of("first_name", "The customer's first name"));   // names only, never a value

messages.onValues(request -> {                                 // getCustomerId(), getNeeded(), getChannel()
  User user = users.find(request.getCustomerId());
  Map<String, Object> values = new HashMap<>();
  values.put("first_name", user.getFirstName());
  values.put("unsubscribe_url", stopLink(user));
  return values;
});

messages.onContact(request -> users.find(request.getCustomerId()).getEmail());

messages.onSend(MessageChannel.EMAIL, message -> {
  EmailContent email = message.getEmail();                     // filled; the values in the HTML are escaped
  int status = mailer.send(message.getContactText(), email.getSubject(), email.getHtml(), email.getText(), email.getHeaders(), message.getId());
  if (status == 429) return SendOutcome.retry(SendOutcome.RATE_LIMITED, Duration.ofMinutes(2));
  return status < 400 ? SendOutcome.accepted() : SendOutcome.failed(SendOutcome.PROVIDER_REJECTED);
});

messages.connect();                                            // asks Clikgate for messages; no route, no open port
```

- **`connect()`** runs on daemon threads of your web server or worker, on as many servers as you like: each message goes to one of them. Up to 5 messages are handled at the same time (`concurrency`). It doesn't keep a JVM alive by itself; `clikgate.close()` (10 seconds, or the `Duration` you give) and the JVM's shutdown hook (5 seconds) wait for the messages in hand. `messages.disconnect(timeout)` stops the messages only.
- **What your send function returns:** `null` or `SendOutcome.accepted()`; `SendOutcome.skipped(CUSTOMER_NOT_FOUND | NO_CONTACT | OPTED_OUT)`; `SendOutcome.failed(PROVIDER_REJECTED | NOT_CONFIGURED | …)`; `SendOutcome.retry(RATE_LIMITED | PROVIDER_UNAVAILABLE, after)`. The codes are constants of `SendOutcome`. **Return `retry` only when it is certain that nothing was sent.** An exception, or taking longer than `sendTimeout`, is `failed` and never sent again: the provider may have taken the message. A provider client that answers `false` doesn't throw: return `SendOutcome.failed(…)` for it yourself.
- `message` has `getId()` (the same for every try of one message: use it as your provider's idempotency key), `getCustomerId()`, `getContact()` (whatever your contact function returned; `getContactText()` when it is a text), `getFlowId()`, `getStepId()`, `getPurpose()`, `isLivemode()` and the channel's content: `getEmail()` (`getSubject`, `getFromName`, `getHtml`, `getText`, `getProviderTemplateId`, `getTemplateData`, `getHeaders` with `List-Unsubscribe`), `getSms()` (`getText`) or `getPush()` (`getTitle`, `getBody`, `getImageUrl`, `getDeepLink`, `getAppId`). `toString()` shows its ID and channel only.
- **The contact function** may also return an `Optional`. Null, empty or an empty `Optional` skips the message (`no_contact`); a `SendOutcome` ends it with that.
- **Values:** texts and whole numbers (write a `BigDecimal` or a date as text yourself). A missing value, one longer than 1,000 characters and one that holds a link (`https://…`, but also a bare `shop.com` or `192.0.2.7`) take the fallback your team wrote; without one the message is skipped. So do values that make a link together, or with the text next to them, and in an email's HTML a value that isn't in the text or in a quoted `alt` or `title` (in a comment, one that could end it). `unsubscribe_url` is an `https` address of your own.
- **Your functions run on a thread of their own**, so that a slow one can be left behind: `ThreadLocal`s of yours (a security context, the MDC) aren't there. One that passes its time is interrupted, and may still go on: give a provider's client a timeout shorter than `sendTimeout`. While 50 of them hang, no new message is taken.

**Your provider.** This SDK has no ready-made provider connectors: write your own send function, as above, with your provider's client or HTTP API. It must answer `failed` when it can't tell whether the provider took the message.

**Rich push.** When a flow's push step uses a rich push design (a countdown, a big picture, a progress bar, a carousel, buttons), `message.getPush().getRich()` (a `RichPush`) holds the design's IDs and the values your server filled for it; it is `null` for a plain push. `RichPush.data(message)` gives what the push carries for the app's rich push add-on:

```java
messages.onSend(MessageChannel.PUSH, message -> {
  PushContent push = message.getPush();
  Map<String, String> data = new HashMap<>();
  data.put("clikgate_message_id", message.getId());
  RichPushData rich = RichPush.data(message);                  // null for a plain push
  if (rich != null) data.putAll(rich.getData());               // the add-on's fields; send Android a data message only when rich.isDataOnly()
  // APNs: add rich.getAps() to "aps", put rich.getCg() in "cg", apns-collapse-id rich.getCollapseId()
  myPushService.send(message.getContactText(), push.getTitle(), push.getBody(), data);
  return SendOutcome.accepted();
});
```

- **Android:** when `rich.isDataOnly()`, send a data message (no `notification`) with `rich.getData()`, so it reaches the add-on in the background; otherwise some Android device of the person can't draw it, so send the plain alert. **iPhone:** always the alert (`push.getTitle()`, `push.getBody()`), with `rich.getAps()` added to `aps` and `rich.getCg()` as `cg`. The push's end is the earlier of `message.getExpiresAt()` and `rich.getExpiresAt()` (Unix seconds, `null` without one).
- `push.getTitle()` and `getBody()` stay the plain push, which every phone without the add-on shows. The values are your customer's own: don't log them (`toString()` of `RichPush` and `RichPushData` shows nothing).

**Serverless backends** use the webhook route instead. Add a webhook endpoint for `send_request.created` only, and put its secret in `CLIKGATE_WEBHOOK_SECRET` (or give it to `handler(secret)`). Call `messages.declare()` once per deployment. Clikgate waits 10 seconds for the answer.

```java
servletContext.addServlet("clikgate-messages", new ClikgateMessagesServlet(clikgate)).addMapping("/clikgate/messages");   // clikgate-servlet-jakarta or -javax
MessagesRoute.Response answer = clikgate.messages().handler().handle(method, headers, rawBody);                           // anything else
```

If that endpoint gets other events too, verify them yourself and pass these on: `clikgate.messages().handleEvent(event)`. Never give it an event you didn't verify.

**Opt-outs and delivery news:**

```java
messages.optOut(user.getId(), MessageChannel.EMAIL);                 // your unsubscribe page, a "STOP" text; optIn() undoes it
MessageOptOutStatus status = messages.getOptOuts(user.getId());      // isEmail(), isSms(), isPush()
messages.reportOptOuts(Arrays.asList(OptOut.builder().customerId(user.getId()).channel(MessageChannel.SMS).at(stoppedAt).build()));   // up to 500
messages.reportDelivery(Arrays.asList(DeliveryReport.builder().id(messageId).status(DeliveryReport.DELIVERED).build()));   // SENT, DELIVERED, OPENED, CLICKED, BOUNCED, FAILED, UNSUBSCRIBED
```

**`fill()`** is what messages are filled with, for your own use: `messages.fill("<p>Hi {{first_name}}</p>", values, FillFormat.HTML)`. `HTML` escapes the values; `TEXT` and `LINE` (a subject) don't, so never put their result into HTML. It throws `MissingVariablesException` (`getNames()`). `FillOptions.of(format).variables(…).style(…)` sets the variables and their fallbacks.

Options, in `Clikgate.builder().messages(m -> m…)`: `variableStyle` (`"{{ }}"`, `"{ }"`, `"*| |*"` or `"% %"`: how variables are written in what your server gets; default `"{{ }}"`), `valuesTimeout` (2 seconds), `sendTimeout` (60 seconds), `concurrency` (5).

- With [message signing](#message-signing-in-app-messages) on, its rules also look at what is to be sent: content that asks for a PIN, password or OTP, or that leads to a web address that isn't one of your `web.domains` or `web.link_domains` (or a Clikgate link), is not sent (`content_refused`, `link_not_allowed`).
- The `send_request.failed` webhook says which message wasn't sent, and why (`event.asSendRequestFailure()`). It isn't tried again.
- A webhook delivery that comes twice, to one server or to two, is one message: Clikgate lets one attempt start it.
- The SDK never logs customer IDs, contacts, values or content, and it logs an error of your functions by its class name only.
- With Spring Boot, your functions are beans and `JavaMailSender` can send the emails: see [the starter](https://github.com/clikgate/clikgate-sdks/blob/main/server/java-spring-boot-starter/README.md#messages-your-server-sends).
- Examples: [your own send function](https://github.com/clikgate/clikgate-sdks/blob/main/server/java/examples/messages/src/main/java/com/example/clikgate/OwnSendFunction.java) and [SMTP](https://github.com/clikgate/clikgate-sdks/blob/main/server/java/examples/messages/src/main/java/com/example/clikgate/SmtpSender.java), with an unsubscribe page.

## Private mode

- With `PrivateMode.AUTO` (the default), the SDK reads your organisation's setting from `GET /v1/server-sdk/config` and caches it for 10 minutes.
- When private mode is on, only `goal`, `clickId`, `code`, `reference`, `value`, `currency`, `provider`, `isFirst`, `occurredAt`, `consent`, `keptBy`, `browserEngine` and `platform` are sent, plus `label` (the API takes it only after "Allow labels in private mode" in Settings › Privacy & consent › Private mode) and the hashed email and phone (the API takes them only while an ad network destination matches by them). Anything else (`metadata`, emails, customer IDs, …) is refused **before sending** with `PrivateModeFieldRejectedException`, which names the field, never its value.
- Payment confirmations (`payments()`) may send all their fields (`provider`, `reference`, `status`, `amount`, `amountMinor`, `currency`, `occurredAt`, `aliases`, `clickId`, `goal`, `test`); only `extra(...)` fields are refused.
- References are redacted in logs. If the setting can't be loaded, the SDK assumes private mode is on.

## End to end: a typed backend

Every call below returns a typed model with getters: no `Map` results and no casts. The example is a Spring Boot controller (the starter gives the `Clikgate` bean and `@ClikgateInstallation`); without Spring, read the header with `ClikgateInstallations.from(request)` from `clikgate-servlet-jakarta` or `clikgate-servlet-javax`.

```java
@RestController
class AppController {
  private static final String PROGRAM = "rpg_01J…";   // Grow › Referrals › Programs › your program
  private final Clikgate clikgate;

  AppController(Clikgate clikgate) {
    this.clikgate = clikgate;
  }

  // 1. Sign-in: return an identity token (path A) and, if the app sent its installation header, identify the user (path B).
  @PostMapping("/login")
  Map<String, Object> login(@RequestBody Credentials credentials, @ClikgateInstallation Installation installation) {
    User user = auth.signIn(credentials);   // your own sign-in check first
    if (installation != null) {
      clikgate.identifyUser(IdentifyUserParams.builder().installation(installation).customerId(user.getId()).build());
    }
    return Map.of("user", user, "clikgateIdentityToken", clikgate.createIdentityToken(user.getId()));
  }

  // 2. "Invite friends": the user's referral code and link, created on first call.
  @GetMapping("/me/referral")
  Map<String, Object> referral(@AuthenticationPrincipal User user) {
    Referrer referrer = clikgate.referrals().getOrCreateReferrer(PROGRAM, user.getId());
    return Map.of("code", referrer.getCode(), "url", referrer.getUrl(), "qualified", referrer.getStats().getQualified());
  }

  // 3. A goal, from your server.
  @PostMapping("/orders/{id}/placed")
  void orderPlaced(@PathVariable String id) {
    clikgate.goal("first_order", Goal.builder().reference(id).value(new BigDecimal("1500.50")).currency("NGN").build());
  }

  // 4. A payment your server verified with the gateway.
  @PostMapping("/paystack/verified")
  void paid(@RequestBody String paystackVerifyBody) {
    PaymentConfirmation confirmation = clikgate.payments().fromPaystack(paystackVerifyBody);   // null: not a payment to report
    if (confirmation != null) {
      log.info("payment {} is {}", confirmation.getReference(), confirmation.getStatus());
    }
  }

  // 5. Webhooks: verify the raw bytes, then read the typed object.
  @PostMapping("/webhooks/clikgate")
  void webhook(@RequestBody byte[] body, @RequestHeader("Clikgate-Signature") String signature) {
    WebhookEvent event = Webhooks.verify(body, signature, System.getenv("CLIKGATE_WEBHOOK_SECRET"));
    if (EventType.REFERRAL_QUALIFIED.equals(event.getType())) {
      Referral referral = event.asReferral();   // non-null: the type is referral.qualified
      rewards.credit(referral.getReferrer().getCustomerId(), referral.getReferee().getCustomerId(), referral.getId());
    }
  }
}
```

- `getOrCreateReferrer(programId, customerId)` is the short form of `getOrCreateReferrer(programId, GetOrCreateReferrerParams.builder().customerId(…).displayName(…).externalCode(…).code(…).build())`. `referrer.isCreated()` is true when this call created it.
- `code(…)` gives a new referrer your own referral code instead of one Clikgate makes up: 3-32 characters, letters, digits, `_` and `-`, stored as sent. It must be unique in your organisation, ignoring case. It applies only when the referrer is created; an existing referrer keeps theirs. A taken code throws `ConflictException` (`409 code_taken`), and an invalid one `InvalidRequestException` (`422 invalid_code`, or `422 reserved_link_ending` when it ends like a share link).
- `event.asReferral()`, `asReferrer()`, `asGoalEvent()`, `asInstall()`, `asPayment()`, `asConversion()`, `asDeviceChange()`, `asAlreadyReferred()` (`referral.already_referred`: the attempt's IDs and the referral and programme that got the credit), `asCustomerStatusChange()` (`customer.status_changed`), `asSegmentMembership()` (`segment.entered`, `segment.left`), `asFlowEntry()` (`flow.entered`, `flow.exited`), `asFlowConversion()` (`flow.converted`), `asFlowStepFailure()` (`flow.step_failed`), `asFlowAction()` (`flow.action`), `asUninstallCheckRequest()` (`installation.uninstall_check_requested`, see [Uninstalls reported by your server](#uninstalls-reported-by-your-server)), `asPushCredential()` (`app.push_credentials_invalid`, see [Push sent by Clikgate](#push-sent-by-clikgate)) and `asSendRequestFailure()` (`send_request.failed`: a message for your own server that wasn't sent, and why) read `data.object` typed. Each returns `null` (`@Nullable`) when the event belongs to another family, never a wrong object. `EventType` constants are strings, so they also work with `equals` and in a `switch`.
- Money in responses: `amountMinor` stays the wire's minor units, and `getAmount()` is the same amount as an exact `BigDecimal` in normal units (`50000` NGN is `500.00`, `1500` JPY is `1500`).

## Referrals, people, installs, codes and privacy

```java
Referrer byCode = clikgate.referrals().findReferrer(PROGRAM, FindReferrerParams.byCode("ADA42"));   // null when none
for (Referral r : clikgate.referrals().list(ListReferralsParams.builder().programId(PROGRAM).status("qualified").build())) {
  System.out.println(r.getReferee().getCustomerId());
}
clikgate.referrals().completeStep(referralId, CompleteStepParams.builder().goal("first_deposit").occurredAt(deposit.getCreatedAt()).value(15000).currency("NGN").build());
clikgate.referrals().qualify(referralId, "Checked by support");
List<Job> jobs = clikgate.referrals().importReferrers(PROGRAM, Arrays.asList(ReferrerImport.of("user_1"), ReferrerImport.of("user_2").displayName("Ada")));

// Your organisation's default programme, without its ID (it covers your website and every app)
Referrer mine = clikgate.referrals().getOrCreateDefaultReferrer(GetOrCreateReferrerParams.builder().customerId(user.getId()).appId("app_01J…").build());
// Programmes: archive (never deleted), restore (comes back paused), pause, resume, make the default
ReferralProgram program = clikgate.referrals().archiveProgram(PROGRAM);
clikgate.referrals().restoreProgram(PROGRAM);
clikgate.referrals().resumeProgram(PROGRAM);                         // or pauseProgram
clikgate.referrals().makeDefaultProgram(PROGRAM);                    // makeDefaultProgram(PROGRAM, appId) for one app's default

Person person = clikgate.people().setLabel("per_01J…", "Ada (VIP)");
for (PersonSummary p : clikgate.people().search("ada")) System.out.println(p.getId());
Install install = clikgate.installs().getByCustomer(user.getId());
CodeRedemption redemption = clikgate.codes().redeem(RedeemCodeParams.builder().externalId("POS-991").code("ADA42").channel("pos").build());
PrivacyRequest erasure = clikgate.privacy().createRequest(
    CreatePrivacyRequestParams.builder().type("erasure").subjectType("customer_user").subjectId(user.getId()).build());
```

- `referrals()`: `getOrCreateReferrer`, `getReferrer`, `findReferrer` (null on `404`), `get`, `list` (lazy) and `listPage`, `qualify`, `disqualify`, `completeStep` (`occurredAt` is required, as the API needs it), `importReferrers` (sent in batches of 1,000, one `Job` each), `blockReferrer`, `unblockReferrer`, `updateReferrer`, `getOrCreateDefaultReferrer`, and for programmes `pauseProgram`, `resumeProgram`, `archiveProgram`, `restoreProgram`, `makeDefaultProgram`.
- **The default programme.** Every organisation has a default referral programme in Live and one in Test (`is_default`), covering your website and every app (`program.isDefault()`). `getOrCreateDefaultReferrer` puts the referrer in it; with `.appId(...)`, that app's own default programme is used when it has one, and the referrer's link opens that app (`getOrCreateReferrer` takes `.appId(...)` too). A new referrer in a paused or archived programme throws `ConflictException` (`program_paused`, `program_archived`), and so does `no_destination` while your organisation has neither a website nor an app; an app outside the programme throws `InvalidRequestException` (`unknown_app`).
- **Programmes.** `archiveProgram` keeps the programme's links and codes working, takes no new referrers or referrals and lets in-flight referrals finish. The default (your organisation's or an app's) can't be archived (`ConflictException`, `default_program`): make another programme the default first. `restoreProgram` brings it back paused. Each returns a `ReferralProgram` with `isDefault()`, `getDefaultForAppId()`, `isLocked()` (the plan doesn't include referrals), `getArchivedAt()` and `getQualification()` (null while no rule is set: referrals are recorded but never qualify, and `qualify` throws `ConflictException` `qualification_not_set`).
- **One new user, one programme.** A new user is credited in the first programme whose link or code they used. A later attempt in another programme is a referral with status `already_referred`, plus `getWinningReferralId()` and `getWinningProgramId()`; it earns nothing. An existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically.
- `people()`: `get`, `search` (lazy) and `searchPage`, `setLabel`. `installs()`: `getByCustomer`, `getByInstallation`. `codes()`: `redeem` (with the optional `subject`, `agentId` and `location`). `privacy()`: `createRequest`, `getRequest`.

## Custom referral codes

Codes you make by hand inside a referral programme: for a person (by your customer ID), a partner (a creator or an
agent), or a campaign with no person (radio, events, posters). Each has its own short link and QR code, optional
dates, a use limit, platforms and countries. Needs custom referral codes turned on for your organisation (else
`PermissionException` `custom_referral_codes_unavailable`); API keys need `links:read` to read and `links:write` to
write.

```java
ReferralCode code = clikgate.referralCodes().create(CreateReferralCodeParams.builder()
    .programId(PROGRAM)
    .owner(ReferralCodeOwner.customer(user.getId()))         // found or made as a referrer of the programme
    .code("LAGOSFAIR")                                       // or .generate(true) for an 8-character code
    .validUntil(Instant.parse("2027-02-01T00:00:00Z"))
    .maxUses(500)
    .platforms("ios", "android")
    .countries("NG")
    .label("Lagos trade fair")
    .build());
String share = code.getUrl();                                // the code's short link; getQrPath() for its QR code

ReferralCodeCheck check = clikgate.referralCodes().check("RADIOLAGOS");   // nothing is made
if (!check.isAvailable()) System.out.println(check.getReason() + " " + check.getSuggestions());
String free = clikgate.referralCodes().suggest().getCode();

for (ReferralCode c : clikgate.referralCodes().list(ListReferralCodesParams.builder().programId(PROGRAM).origin("custom").build())) {
  System.out.println(c.getCode() + " " + c.getUses());
}
clikgate.referralCodes().update(code.getId(), UpdateReferralCodeParams.builder().maxUses(1000).validUntil(null).build());   // null clears
clikgate.referralCodes().disable(code.getId());               // enable(id) turns it back on
```

- `referralCodes()`: `create`, `list` (lazy) and `listPage` (`ReferralCodePage`), `get`, `update`, `disable`,
  `enable`, `check` and `suggest`. Each returns a typed model: `ReferralCode` (with `getOwner()`
  `ReferralCodeOwnerInfo`, `getCreatedBy()` `ReferralCodeCreator`, null for programme codes, and `getStats()`
  `ReferralCodeStats`, null when not sent), `ReferralCodeCheck` or `ReferralCodeSuggestion`. Revenue
  (`getConfirmedRevenue()`, `ReferralCodeRevenue`) stays in minor units and counts confirmed payments only.
- **Owners:** `ReferralCodeOwner.customer(customerId)` or `customer(customerId, displayName)` (sent as
  `customer_user_id`), `referrer(referrerId)`, `partner(partnerId)`, `campaign(name)` (a new campaign owner) and
  `campaignReferrer(referrerId)` (an existing one). A person is found by your customer ID only, never by email or
  phone, and the SDK never logs customer IDs or display names.
- **Codes:** a typed `code` is 4-20 letters and digits in any case (kept in upper case), or `generate(true)`. Neither
  or both is `InvalidRequestException` `code_or_generate`; a code the API can't take is `invalid_code`; a code in use
  is `ConflictException` `code_taken`, with three free codes in `e.getRaw().get("suggestions")`.
- **Limits:** `validFrom` / `validUntil` take an `Instant` (or an RFC 3339 string with `validFromRfc3339` /
  `validUntilRfc3339`); `maxUses` is 1 to 10,000,000; `platforms` are `ios`, `android`, `web` and `countries` ISO
  3166-1 alpha-2 codes (empty: every platform or country); `label` is up to 80 characters.
- **`update`** sends only the fields you set; `validFrom(null)`, `validUntil(null)`, `maxUses(null)` and `label(null)`
  clear them. `code` and `programId` change only before the first use (`ConflictException` `code_locked`, and
  `isLocked()` is true after it). The programme's own codes (`origin` `program`) are read-only here
  (`program_code_read_only`): change them through the referrer.
- **`disable` / `enable`** are idempotent. A disabled code answers like an unknown code everywhere; it is never
  deleted or given to anyone else.
- Other errors: `ConflictException` with `owner_code_limit`, `partner_in_other_program`, `program_paused` or
  `program_archived`; `RateLimitException` with `daily_code_limit`; `InvalidRequestException` with `invalid_owner`,
  `invalid_validity`, `invalid_platforms`, `invalid_countries` or `invalid_update`.
- Local checks throw `InvalidRequestException` (`invalid_argument`, nothing sent) for an empty code ID, an empty
  `programId` or a missing `owner` in `create`, an empty customer ID, and an empty code in `check`; `getParam()`
  names the argument.

## Creator programme decisions and rewards

Let your server take part in your creator programme: approve, reject or hold an earning when the programme's decision
mode is "Business decides", confirm an in-app reward you gave (or say you couldn't), link a creator to a user of your
app, and add an adjustment note to a creator's next statement. Clikgate records; you give: nothing here moves money,
issues credit or holds value.

```java
WebhookEvent event = Webhooks.verify(body, signature, secret);
CreatorReward reward = event.asCreatorReward();
if (EventType.PARTNER_REWARD_DELIVERY_REQUESTED.equals(event.getType()) && reward != null) {
  String user = reward.getExternalUserId() != null ? reward.getExternalUserId() : findUserByCreatorEmail(reward.getPartner());
  if (user == null) {
    clikgate.creatorProgramme().markDeliveryFailed(reward.getProgramId(), reward.getEarningId(),
        MarkDeliveryFailedParams.builder().reason(DeliveryFailReason.USER_NOT_FOUND).build());
  } else {
    Grant grant = grantOnce(reward.getIdempotencyKey(), user, reward.getRewardKey(), reward.getQuantity());
    clikgate.creatorProgramme().markDelivered(reward.getProgramId(), reward.getEarningId(), MarkDeliveredParams.builder().reference(grant.getId()).build());
  }
}
CreatorCommission commission = event.asCreatorCommission();
if (EventType.PARTNER_EARNING_DECISION_NEEDED.equals(event.getType()) && commission != null) {
  if (kycPassed(commission.getCustomerId())) {
    clikgate.creatorProgramme().approve(commission.getProgramId(), commission.getEarningId());
  } else {
    clikgate.creatorProgramme().hold(commission.getProgramId(), commission.getEarningId(),
        HoldEarningParams.builder().days(30).reasonCode(RejectReason.OTHER).note("Waiting for KYC").build());
  }
}

for (CreatorEarning e : clikgate.creatorProgramme().listEarnings("ppg_01J…", ListCreatorEarningsParams.builder().status("awaiting_decision").build())) { ... }
clikgate.creatorProgramme().linkUser("ppg_01J…", "prt_01J…", LinkCreatorUserParams.builder().externalUserId(user.getId()).build());
clikgate.creatorProgramme().addStatementAdjustment("ppg_01J…", "prt_01J…",
    AddStatementAdjustmentParams.builder().month("2026-12").text("Bonus counted twice; corrected here.").amountMinor(-500000L).build());
```

- **Methods:** `listEarnings` / `listEarningsPage` (`status`, including the work lists `awaiting_decision`, `waiting_for_link`, `delivery_failed` and `delivery_overdue`; `partnerId`, `rewardType`), `listCreators` / `listCreatorsPage` (`status`, `search`, `groupId`), `getCreator`, `addCreator` (with `externalUserId`), `approve`, `reject`, `hold`, `reverse`, `markDelivered`, `markDeliveryFailed`, `retryDelivery`, `markGiven`, `linkUser`, `unlinkUser`, `addStatementAdjustment`, `listStatementAdjustments`, `createTestReward`, `getLinkedUser`, `getDecisionSettings` / `updateDecisionSettings` (`UpdateDecisionSettingsParams`) and `getMilestones` / `updateMilestones` (`CreatorMilestoneInput`, `CreatorMilestoneRewardInput`). `RejectReason` and `DeliveryFailReason` (in `com.clikgate.model`) hold the reason codes as strings.
- **Who may call.** Reads need API scope `partners`; decisions, delivery, links and adjustments need `partners` and `partners:decide`. Every call except listing earnings and creators, fetching and adding a creator needs creator rewards automation turned on for your organisation (else `PermissionException` `creator_rewards_automation_unavailable`). Decisions and delivery calls act on your key's own environment (a test key on test earnings). User links and statement adjustments take live keys only (`live_mode_required`); `createTestReward` takes test keys only (`InvalidRequestException` `test_mode_required`).
- **Clikgate's own checks come first.** An earning Clikgate's checks flagged or are holding can't be approved or held (`ConflictException` `clikgate_checks_flagged`); a rejected or reversed one can't be decided again (`earning_not_decidable`). An approved earning is reversed, not rejected (`earning_approved_use_reverse`); reversing needs an approved one (`earning_not_approved_use_reject`, already reversed: `earning_not_reversible`). After it is paid or given, rejecting or reversing is refused (`settled_use_adjustment`): add a statement adjustment note instead. Delivery calls need an approved earning (`earning_not_approved`), and a reward already given can't be marked failed (`reward_given`). A hold adds 1 to 90 days, at most 90 extra days in all (`InvalidRequestException` `hold_extension_limit`, param `days`).
- **Settings** (live keys, API scope `partners:manage`): `updateDecisionSettings` sends only the fields you set (`decisionMode` `manual`, `automatic` or `business`; `decisionTimeoutDays` 1 to 90; `decisionTimeoutAction` `keep_waiting`, `approve` or `reject`; `deliveryOverdueHours` 1 to 720). `updateMilestones` replaces the whole list (up to 20; an empty list removes them all); give each milestone `amountMinor` or a `reward`.
- **Reason codes:** `duplicate_customer`, `refunded`, `account_closed`, `terms_broken`, `not_eligible`, `other`; delivery failures: `user_not_found`, `account_closed`, `not_eligible`, `other`. Notes are up to 300 characters and creators never see them.
- **Delivery:** `partner_reward.delivery_requested` carries an `idempotency_key` that stays the same on every retry: store it and give the reward once. Confirming delivery is idempotent; a retry sends the same request again.
- **Linking** uses your own user ID (1 to 128 characters), never an email or phone number. Without a link, the reward event carries the creator's ID, code, name and email so your server can match the creator itself.
- **Adjustment notes** (`month` `YYYY-MM`, text up to 300 characters, an optional signed amount in minor units) are shown on the statement only: nothing is collected or paid.
- External user IDs, customer IDs, emails, notes and adjustment texts are never logged.
- **Webhooks:** `asCreatorReward()` (`partner_reward.*`), `asCreatorCommission()` (`partner_earning.*`), `asCreator()` (other `partner.*`), `asCreatorUserLink()` (`partner.user_linked`, `partner.user_unlinked`) and `asCreatorMilestone()` (`partner_milestone.*`) give `CreatorReward`, `CreatorCommission` (both the `partner_commission` and the `partner_earning` shape), `Creator`, `CreatorUserLink` and `CreatorMilestone`, or `null` for another family.

## Uninstalls reported by your server

Your server already sends pushes with its own Apple push key and Firebase service account. When Apple or Firebase
answers that a device is gone, the app was uninstalled: tell Clikgate. No push key or device token goes to Clikgate,
and no method takes one. Store the installation ID next to each device token: read the `Clikgate-Installation` header
(`Installation.parseHeader(request.getHeader(Installation.HEADER))`) on the call where your app registers its push
token.

```java
// After each push your server sends
if (PushResult.UNREGISTERED.equals(Installations.pushResultFromApns(response.statusCode(), response.body()))) {
  clikgate.installations().reportUninstalled(installationId, ReportPushResultParams.builder().appId(appId).provider("apns").build());
}
String result = Installations.pushResultFromFcm(errorCode);   // null or "" is delivered

// Clikgate asks about installations your pushes don't reach (answer before getRespondBy())
UninstallCheckRequest request = event.asUninstallCheckRequest();   // installation.uninstall_check_requested
if (request != null) {
  List<PushResult> items = new ArrayList<>();
  for (UninstallCheckInstallation i : request.getInstallations()) {
    items.add(PushResult.builder().appId(request.getAppId()).installationId(i.getInstallationId()).result("still_installed").provider("fcm").checkRequestId(request.getId()).build());
  }
  PushResults results = clikgate.installations().reportPushResults(items);   // each getOutcome(): applied, duplicate, stale, unknown_installation, route_off
}
UninstallCheckRequest checked = clikgate.installations().getCheckRequest("ucr_01J…");   // getStatus(), getAnsweredCount(), getInstallations()

// Turn the routes on or off for one app (only what you set changes), and see what arrived
clikgate.installations().updateUninstallTracking(appId, UpdateUninstallTrackingParams.builder()
    .enabled(true).serverReports(true).serverCheckRequests(true)
    .clikgatePush(UpdateUninstallTrackingParams.CLIKGATE_PUSH_OFF).build());
UninstallTrackingStatus tracking = clikgate.installations().getUninstallTracking(appId);   // getRoutes(), getLastReportAt()
```

- `reportUninstalled`, `reportStillInstalled` and `reportNoPushToken(installationId, ReportPushResultParams)` send one
  result and return its `PushResultOutcome`; `reportPushResults(List<PushResult>)` sends up to 500
  (`Installations.MAX_ITEMS`; the SDK never splits a batch) and returns `PushResults`. `observedAt` (when the provider
  answered) is an `Instant`, an `OffsetDateTime` (sent in UTC) or an RFC 3339 string (sent as given); unset, it is
  now. `reportNoPushToken` doesn't send `provider`.
- `Installations.pushResultFromApns(status, body)` (body a `String`, `byte[]`, parsed `Map` or none): `200` is
  `delivered`, `410` with reason `Unregistered` is `unregistered`. `Installations.pushResultFromFcm(error)` takes the
  error code (`UNREGISTERED`, `NOT_FOUND`, `messaging/registration-token-not-registered`) or the FCM HTTP v1 error
  body as a `Map`. Anything else is `other` (`PushResult.OTHER`): never report it.
- The same uninstall reported again is `duplicate`, never a second uninstall; `Install.getUninstallSource()` says
  which route saw it (`clikgate_push` or `server_report`). The API key needs the `installs:write` scope.
- No items, an empty installation ID, `appId` or `result` (`invalid_argument`, `getIndex()` set for items) and more
  than 500 items (`too_many_items`) throw `InvalidRequestException` before anything is sent. The SDK never logs
  installation IDs or puts them in its errors, and `toString()` of the items and results leaves them out.

## Push sent by Clikgate

This is one of two ways to send push. When you don't want Clikgate to hold your push keys, your own server sends it: see [Messages your server sends](#messages-your-server-sends).

Upload the app's Apple push key (`.p8`) or Firebase service account once and Clikgate sends the app's flow push
messages. The same keys serve Clikgate's uninstall checks (`updateUninstallTracking(…clikgatePush…)`); this switch is
only for flow push messages and stays off until you turn it on. Clikgate keeps no names, emails or phone numbers for
this, only the device push token the app's SDK registers. The keys are encrypted at rest and never returned.

```java
// Upload the keys (a stored key is replaced, never added twice)
PushCredential apns = clikgate.push().setApnsCredentials(appId, ApnsCredentialsParams.builder()
    .keyId("ABC123DEFG").teamId("DEF123GHIJ").topic("com.shop.app").p8(p8)   // p8: the .p8 file's text
    .build());                                                              // environment(...) unset: the API picks
String serviceAccount = new String(Files.readAllBytes(Paths.get("service-account.json")), StandardCharsets.UTF_8);
clikgate.push().setFcmCredentials(appId, FcmCredentialsParams.builder().projectId("shop-prod").serviceAccountJson(serviceAccount).build());

// Check a key with your own test device, then turn sending on
PushTestResult test = clikgate.push().testCredentials(appId, TestPushCredentialsParams.builder()
    .provider(PushProvider.FCM).token(testDeviceToken).validateOnly(true).build());   // getResult(): accepted, unregistered, …
clikgate.push().updateSending(appId, UpdatePushSendingParams.builder().clikgateSends(true).build());

PushSendingStatus status = clikgate.push().getSendingStatus(appId);   // canTurnOn(), getCredentials(), getLast7Days()
for (PushCredential key : clikgate.push().listCredentials(appId).getData()) {
  System.out.println(key.getProvider() + " " + key.getStatus() + " " + key.getLastError());
}
clikgate.push().deleteCredentials(appId, PushProvider.APNS);

// Delivery counts per push step of a flow
for (FlowPushStepResult step : clikgate.flows().pushResults(flowId).getData()) {   // pushResults(flowId, stepId) for one step
  System.out.println(step.getStepId() + " " + step.getDelivered() + " " + step.getFailedByReason());
}

// Apple or Firebase refused a stored key: upload a new one
PushCredential refused = event.asPushCredential();   // app.push_credentials_invalid; null for other events
```

- `getSendingStatus` needs the `apps:read` scope, `flows().pushResults` `flows:read`, and `updateSending` and the
  credential methods `apps:manage` (`PermissionException` otherwise).
- `updateSending` sends only the settings you set and returns the stored `PushSendingSettings`. Turning it on needs a
  stored key that isn't marked invalid: otherwise `InvalidRequestException` (`400 push_credentials_missing`). Turning
  it off keeps the keys; device tokens are deleted 30 days after both switches are off (`getTokensDeleteAt()`).
- `ApnsCredentialsParams`: `keyId` and `teamId` are Apple's 10-character IDs, `topic` is the app's bundle ID and
  `environment` is `production` or `sandbox` (`ApnsCredentialsParams.ENVIRONMENT_PRODUCTION`, `ENVIRONMENT_SANDBOX`;
  unset, the API picks `production` for live keys and `sandbox` for test keys). The API refuses a key it can't read
  (`422 invalid_apns_key`) and an iOS app's topic that isn't its bundle ID (`422 topic_mismatch`).
- `FcmCredentialsParams.serviceAccountJson(…)` takes the service account file's text (`String`) or the parsed file
  (`Map<String, Object>`), sent as given. The API refuses one it can't use (`422 invalid_service_account`).
- `testCredentials` sends one silent check push with the stored key to your own test device. `validateOnly(true)`
  (Firebase only; `400 validate_only_not_supported` for `apns`) checks the push without delivering it.
- Providers (`PushProvider.APNS`, `PushProvider.FCM`), key statuses (`untested`, `valid`, `invalid`) and test results
  are plain strings, so a value added later works too. Every model keeps fields this SDK release doesn't know
  (`toMap()`).
- An empty `appId`, `flowId`, `provider`, `token`, `keyId`, `teamId`, `topic`, `p8`, `projectId` or
  `serviceAccountJson`, and `updateSending` with no setting (`settings`), throw `InvalidRequestException`
  (`invalid_argument`, `getParam()` the wire name) before anything is sent. `updateSending` and `testCredentials`
  send a random idempotency key, reused across retries.
- The SDK never logs the `.p8` key, the service account or the device token, and never puts them in its own error
  messages; `toString()` of the params leaves them out.

## Cart events from your server

```java
CartEventsResult result = clikgate.carts().reportEvents(ReportCartEventsParams.builder()
    .customerId(user.getId())   // or clickId(...) when there is no customer ID (and in private mode)
    .event(CartEvent.builder().eventId("cart-7f3a9c21").type(CartEvent.ADD_TO_CART).productId("sku_123").quantity(2).unitAmountMinor(450000).currency("NGN").build())
    .build());
```

- They go where the website's cart events go: the Customer Trail, the customer's cart and the flows that start on cart
  events. Cart events are never goals, never charged and never on a meter.
- `type` is `add_to_cart`, `remove_from_cart`, `cart_viewed` or `checkout_started` (`CartEvent.ADD_TO_CART`, …);
  `productId` is needed for `add_to_cart` and `remove_from_cart`. At most 50 events; `eventId` (8 to 64 letters,
  digits, `-` or `_`) makes a resend safe. `occurredAt` defaults to now; events older than 7 days are dropped.
- `CartEventsResult` has `getAccepted()`, `getDuplicates()`, `getDropped()` and `getNotStored()` (why nothing was
  stored: `cart_signals_off`, `no_person`, `unknown_person`, `consent_denied`). Pass `consent(...)` as on goals. The
  API key needs `conversions:write`. In private mode the API refuses `customerId` (`PrivateModeFieldRejectedException`).
  No events throws `InvalidRequestException` (`invalid_argument`) before anything is sent. The SDK never logs the
  customer ID.

## Customers and segments

The Customer Trail, by your own customer ID (the one you identify users with): how each customer first arrived, what
they did since and what they have paid so far (confirmed payments only). Segments are groups of customers defined by
rules; membership updates by itself. Growth plan and above.

```java
Customer customer = clikgate.customers().get(user.getId());   // the ID is sent in the body, never in a URL
System.out.println(customer.getStatus().getName() + " " + customer.getPaidSoFar().getAmountMinor() + " " + customer.getFirstArrivedFrom().getChannel());

ListCustomersParams params = ListCustomersParams.builder()
    .filters(CustomerFilters.builder().status("repeat").firstSeenFrom(LocalDate.of(2026, 9, 1)).build())
    .sort("-paid_minor")
    .build();
for (Customer c : clikgate.customers().list(params)) {        // pages are fetched as you iterate
  System.out.println(c.getCustomerId() + " " + c.getConfirmedPayments());
}

CustomerTimeline timeline = clikgate.customers().timeline(user.getId());   // newest first
CustomerTimeline older = clikgate.customers().timeline(user.getId(), CustomerTimelineParams.builder().before(timeline.getNextCursor()).build());

Map<String, Object> attributes = new HashMap<>();
attributes.put("plan", "gold");
attributes.put("trial_source", null);                          // null removes an attribute
clikgate.customers().setAttributes(user.getId(), attributes);
CustomerDeletion deletion = clikgate.customers().delete(user.getId());   // trail, attributes and segment memberships
clikgate.customers().getDeletion(deletion.getId());

Segment segment = clikgate.segments().create(CreateSegmentParams.builder().name("Ready to buy again").rules(rules).build());
SegmentList segments = clikgate.segments().list();            // getData(), getLimit(), getUsed()
for (SegmentMember m : clikgate.segments().members(segment.getId())) System.out.println(m.getCustomerId());
SegmentSummary summary = clikgate.segments().summary(segment.getId());
clikgate.segments().update(segment.getId(), UpdateSegmentParams.builder().description(null).build());
clikgate.segments().delete(segment.getId());
```

- **Attributes:** up to 50 per customer; names like `plan` (`^[a-z][a-z0-9_]{0,39}$`), values text (up to 100
  characters), numbers or true/false. The API refuses (`InvalidRequestException`, code `attribute_not_allowed`) values
  that look like an email address, a phone number, a BVN or NIN, a card or bank account number, and names such as
  `name`, `first_name`, `email`, `phone`, `address`, `bvn` or `dob`. Never store names or contact details.
- `segment.getSize()` is always the exact number, 0 to 9 too (`getSizeText()` says it in words: "3 customers now");
  `membersPage(...).getTotal()` is exact as well.
- Webhooks: `event.asCustomerStatusChange()` (`customer.status_changed`) and `event.asSegmentMembership()`
  (`segment.entered`, `segment.left`). `getCustomerId()` is null once the customer was deleted.
- Errors: `PermissionException` with `customer_trail_unavailable` or `segments_unavailable` while the feature is off for
  your organisation, and `segment_limit_reached`; `NotFoundException` with `customer_not_found`; `ConflictException`
  with `segment_in_use`.

### Tags, manual groups and exports

```java
Customer tagged = clikgate.customers().setTags(user.getId(), Arrays.asList("vip"), Arrays.asList("trial"));   // tagged.getTags()
TagList tags = clikgate.customers().listTags();   // getData(): getTag(), getCustomers(), getCustomersText(), most used first
for (Customer c : clikgate.customers().list(ListCustomersParams.builder().filters(CustomerFilters.builder().tag("vip").build()).build())) {
  System.out.println(c.getCustomerId());
}

Segment group = clikgate.segments().create(CreateSegmentParams.builder().name("Beta testers").kind("manual").build());   // no rules
GroupMembersChange change = clikgate.segments().addMembers(group.getId(), Arrays.asList(user.getId(), other.getId()));   // up to 1000 IDs
System.out.println(change.getChanged() + " " + change.getUnchanged() + " " + change.getNotFound() + " " + change.getSizeText());
clikgate.segments().removeMembers(group.getId(), Arrays.asList(user.getId()));

String csv = clikgate.customers().export(ExportCustomersParams.builder()
    .viewId("ctv_01J…")
    .filters(CustomerFilters.builder().status("repeat").tag("vip").build())
    .columns(ExportColumn.CUSTOMER_ID, ExportColumn.STATUS, ExportColumn.PAID_SO_FAR_MINOR, ExportColumn.CURRENCY)
    .build());
Files.write(Paths.get("repeat-customers.csv"), csv.getBytes(StandardCharsets.UTF_8));
```

- **Tags:** up to 50 per customer, 40 characters each (letters, digits, spaces and `-_.:`); pass null for a list you
  don't change. The API refuses tags that look like an email address, a phone number or another contact detail
  (`InvalidRequestException`, `tag_not_allowed`).
- **Manual groups** (`kind("manual")`) have no rules; your server adds and removes people by customer ID. A rules
  segment answers `ConflictException` (`not_a_manual_group`). IDs not in the Customer Trail are counted in
  `getNotFound()`. `Segment.getKind()` is `rules` or `manual`.
- **Tag filter:** `CustomerFilters.builder().tag(…)` (up to 20 tags) finds the customers with any of them, compared
  without case, in `list`, `listPage` and `export`. `listTags()` gives up to 200 tags in use; `getCustomers()` is null
  under 10.
- **Exports** return the CSV text. `ExportColumn` lists every column (generated from the API's column list); the
  `columns(String...)` overloads take wire strings. An unknown or repeated column is `InvalidRequestException`
  (`invalid_columns`). Every export is recorded in your organisation's audit log.
- Errors: `InvalidRequestException` with `invalid_tag`, `tag_not_allowed`, `no_tags`, `too_many_tags`,
  `invalid_columns` or `manual_group_rules`; `ConflictException` with `not_a_manual_group`.
- `SegmentSummary.getLast7Days()` and `getLast30Days()`: `joined` and `left` are always the exact numbers.

## Question answers

What people answered in the question blocks of your in-app messages: choices, ratings 1 to 5, short text (masked) and
skips.

```java
for (QuestionAnswer a : clikgate.questionAnswers().list("iam_01J…", "q_size", null)) {   // newest first
  System.out.println(a.getOptionIds() + " " + a.getRating() + " " + a.getCustomerId());
}
QuestionAnswerPage page = clikgate.questionAnswers().listPage("iam_01J…", null, 200, null);
for (QuestionAnswer a : clikgate.questionAnswers().lookup(user.getId(), "iam_01J…", null)) {   // one customer's answers, every page
  System.out.println(a.getQuestionId());
}
QuestionAnswerPage first = clikgate.questionAnswers().lookupPage(user.getId(), null, 50, null);   // next: startingAfter = first.getNextCursor()

QuestionSummary summary = clikgate.questionAnswers().summary("iam_01J…");
for (QuestionResult q : summary.getQuestions()) {
  System.out.println(q.getQuestionId() + " " + q.getResponsesText() + " " + q.getAverageRating());
  for (OptionResult o : q.getOptions()) System.out.println(o.getOptionId() + ": " + o.getCountText());
}
String csv = clikgate.questionAnswers().export("iam_01J…");
```

- Groups of 1 to 9 people are null and shown as "Fewer than 10"; a number hidden only so that a small group can't
  be worked out by subtraction has `isWithheld()` true ("Hidden"). Answers from people Clikgate doesn't know are
  counted apart, as totals only (`getAnonymous()`).
- `getText()` is masked (`[phone]`, `[email]`, `[number]`) and null when your key may not see it. The CSV's `text`
  column is filled only for Owners and Admins.
- Errors: `PermissionException` with `question_blocks_unavailable` while question blocks are off for your
  organisation (`tap_to_reveal_unavailable` for the Reveal block, from `api()` in-app message calls);
  `InvalidRequestException` with `private_mode` for `lookup` in private mode, and `invalid_cursor` for a cursor the
  API can't read.

## Flows, website messages, discount code lists and customer imports

Flows are journeys people move through (waits, messages, splits, actions); website messages are the bars, pop-ups,
corners and inline messages the web script shows on your website. Both need the plan that includes them. Discount
code lists hold codes a flow step gives out, each once, and customer imports send your existing customers and their
past payments from your server.

```java
// People in a live flow that starts by hand: your own customer IDs, sent in the body, never logged
FlowPeopleResult added = clikgate.flows().addPeople(flowId, Arrays.asList(user.getId()));
System.out.println(added.getAccepted() + " asked for, " + added.getUnknown() + " unknown");
clikgate.flows().addSegment(flowId, "seg_01J…");
clikgate.flows().removePeople(flowId, Arrays.asList(user.getId()));

for (FlowListItem f : clikgate.flows().list(ListFlowsParams.builder().status("live").build())) {
  System.out.println(f.getName() + " " + f.getPeopleInFlowText());
}
Flow flow = clikgate.flows().create(FlowParams.builder().name("Welcome series").templateKey("welcome").build());
FlowCheck check = clikgate.flows().check(flow.getId());
if (check.isOk()) clikgate.flows().publish(flow.getId(), PublishFlowParams.builder().movePolicy("stay").build());

FlowResults results = clikgate.flows().results(flowId, FlowReportParams.builder().from(LocalDate.of(2026, 11, 1)).build());
Integer converted = results.getTotals().getConverted();             // null: 1 to 9, or hidden
String why = results.getTotals().getHidden().get("converted");      // "fewer_than_10" or "withheld"
FlowBreakdown byCountry = clikgate.flows().breakdown(flowId, "country");
String csv = clikgate.flows().export(flowId, FlowReportParams.builder().report("steps").build());

WebsiteMessageResults web = clikgate.websiteMessages().results("iam_01J…");
clikgate.websiteMessages().pickWinner("iam_01J…", "b");

DiscountCodeList codes = clikgate.discountCodeLists().create(DiscountCodeListParams.builder().name("December 10% off").lowCodesAlert(50).build());
DiscountCodeUpload upload = clikgate.discountCodeLists().addCodes(codes.getId(), Arrays.asList("XMAS-7Q2A", "XMAS-9KD3"));

CustomerImport job = clikgate.customerImports().importRows(Arrays.asList(
    ImportRow.builder()
        .customerId(user.getId())
        .customerSince(Instant.parse("2024-03-01T00:00:00Z"))
        .attribute("plan", "gold")
        .payment(ImportPayment.of(250000, "NGN", Instant.parse("2026-11-02T10:00:00Z")))
        .build()));
System.out.println(clikgate.customerImports().get(job.getId()).getStatus());   // queued, running, done, failed, refused
```

- **Flows:** `list` (every page) and `listPage` (with the period totals), `get`, `create`, `update`, `archive`,
  `check`, `publish`, `approve`, `reject`, `pause`, `resume`, `duplicate`, `versions`, `getVersion`,
  `restoreVersion`, `addPeople`, `addSegment`, `removePeople`, `removeEveryone`, `results`, `performance` (the flow
  map: steps and arrows), `abTests`, `abTestBreakdown`, `pickAbTestWinner`, `breakdown`, `export` (CSV text) and
  `pushResults` (see [Push sent by Clikgate](#push-sent-by-clikgate)).
  `definition` and `canvas` are maps, sent and returned as given; the steps are built in the dashboard's flow editor.
- **Website messages:** `list`, `listPage`, `get`, `create`, `update`, `archive`, `versions`, `checks`, `publish`,
  `approve`, `pause`, `end`, `duplicate`, `reject`, `pickWinner`, `results` and `abBreakdown`.
  `ListWebsiteMessagesParams.builder().q("delivery")` finds messages whose name contains the text, in any case.
  `versions` gives a `WebsiteMessageVersionList` of `WebsiteMessageVersion` (`getSnapshot()`: the message as it was
  published); `checks` gives `WebsiteMessageChecks` (`isReady()`, `isApprovalRequired()`, `getProblems()` of
  `WebsiteMessageProblem` with `getPath()`, `getCode()`, `getMessage()` and `getSeverity()`; errors block publishing).
  `WebsiteMessageParams` has a method per wire field; `content`, `trigger`, `audience`, `schedule`, `limits` and
  `experiment` are maps.
- **Discount code lists:** `list`, `get`, `create`, `update`, `delete` and `addCodes` (1 to 10,000 codes per call).
  Duplicates are skipped and counted; codes that look like an email address or a phone number are refused
  (`getRefusedByReason()` `looks_personal`). The answer gives row numbers, never codes, and the SDK never logs codes.
- **Customer imports:** `importRows` (1 to 10,000 rows per call), `list` (the 20 newest) and `get`. Attributes follow
  the Customer Trail rules. The import runs in the background.
- **Periods:** `from` and `to` take a `LocalDate` or `YYYY-MM-DD`, in your organisation's time zone; the default is
  the last 30 days. **Categories** for the breakdowns: `source`, `campaign`, `partner`, `agent`, `segment`,
  `platform`, `app_language`, `country`, `has_app`, `paid_before`, `customer_kind`.
- **One version of a flow:** `FlowReportParams.builder().versionId("flv_…")` in `results`, `performance`, `abTests`,
  `breakdown` and `export`, and `abTestBreakdown(flowId, stepId, "platform", versionId, RequestOptions.NONE)`. The default is every version.
- **Small numbers:** every count of people is an `Integer` that is null when 1 to 9 ("Fewer than 10") or hidden so a
  small group can't be worked out by subtraction ("Hidden"); rates made from a hidden count are null `Double`s.
  `getHidden()` maps each such field to `fewer_than_10` or `withheld`, and the `…Text` getters give the words to show.
- **Webhooks:** `event.asFlowEntry()` (`flow.entered`, `flow.exited`), `event.asFlowConversion()` (`flow.converted`),
  `event.asFlowStepFailure()` (`flow.step_failed`) and `event.asFlowAction()` (`flow.action`); `EventType.FLOW_ENTERED`,
  `FLOW_EXITED`, `FLOW_CONVERTED`, `FLOW_STEP_FAILED` and `FLOW_ACTION`. Each accessor matches only its own types.
  `getCustomerId()` is null for people Clikgate doesn't know by customer ID, and in private mode. Test runs of a flow
  send no events.
- **`flow.action`** is what a flow's "Tell your server" step sends, only to the webhook endpoint the step names and
  signed like every other event. `FlowAction` gives `getEventName()` (or null), the flow, step and entry IDs,
  `getDetails()` (the values the step sends, as given), `getInQuietHours()`, `getTest()` (sent from a test-mode flow)
  and `getCustomerId()`. Answer with a 2xx status; the flow retries other answers, then sends `flow.step_failed`. The
  SDK never logs `details` or the customer ID, and `toString()` leaves them out.
- Local checks throw `InvalidRequestException` (`invalid_argument`, nothing sent) for an empty ID, an empty
  `customerIds`, `codes` or `rows` list, and an empty `reason`, `pathKey`, `variant` or `category`; `getParam()`
  names the argument.
- Errors: `PermissionException` with `flows_unavailable`, `website_messages_unavailable`, `publish_not_allowed` or
  `plan_required`; `ConflictException` with `flow_not_live`, `flow_not_manual`, `flow_not_paused`, `live_flow_limit`
  or `not_waiting_for_approval`; `InvalidRequestException` with `people_missing`, `period_invalid`,
  `period_too_long`, `too_many_codes` or `attribute_not_allowed`.

## Links and the rest of the API

```java
Link link = clikgate.links().create(LinkCreateParams.builder().destinationUrl("https://example.com/spring").ogTitle("Spring sale").build());
LinkUpdateResult r = clikgate.links().update(link.getId(), LinkUpdateParams.builder().destinationUrl("https://example.com/summer").build());
if (!r.isApplied()) System.out.println("waiting for a second person: " + r.getChangeRequest().getId());
for (Link l : clikgate.links().list(Collections.singletonMap("limit", 100))) System.out.println(l.getShortUrl());
// Filter by your own link metadata (sent as metadata[seller_id]=sel_ada); analytics take it too.
Map<String, Object> bySeller = Collections.singletonMap("metadata", Collections.singletonMap("seller_id", "sel_ada"));
for (Link l : clikgate.links().list(bySeller)) System.out.println(l.getMetadata().get("seller_id"));
```

- `LinkCreateParams` and `LinkUpdateParams` have a method per API field (a field set to null in `LinkUpdateParams` is cleared). The `Map` overloads still work.
- `links().pause(id)`, `resume(id)`, `archive(id)` and `getByReference(externalReference)` return the `Link`, which has a getter for every field.
- `clicks().get(clickId)` returns one click: the click's time, link, campaign, country and device type, and whether it looks like a bot.
- A locked link throws `LinkLockedException`.
- `clikgate.api().<resource>().<operation>(…)` exposes every other API-key operation ("advanced"), generated from the OpenAPI document. It takes and returns Maps, and is sent through the same pipeline.

## Errors

Every exception is unchecked and extends `com.clikgate.exception.ClikgateException`, with `getCode()`, `getHttpStatus()`, `getRequestId()`, `getParam()`, `getType()` and `getRaw()`. The classes are:

- `ConfigurationException`, `AuthenticationException`, `PermissionException`;
- `InvalidRequestException` and `PrivateModeFieldRejectedException`;
- `NotFoundException`, `ConflictException`, `LinkLockedException`, `IdempotencyException`;
- `RateLimitException` (`getRetryAfter()`), `ServerException`;
- `ClikgateNetworkException`, `ClikgateTimeoutException`;
- `SignatureVerificationException`;
- `MissingVariablesException` (`getNames()`), only from `messages().fill(…)`.

Network errors, timeouts and HTTP 429, 500, 502, 503 and 504 are retried up to `maxRetries` (3) with full-jitter backoff, honouring `Retry-After`. Each call sends a random `Idempotency-Key`, reused across its retries; the API ignores a second goal event with the same goal and reference, so a retry never double counts. A key of your own must be 1 to 255 visible ASCII characters (no spaces or line breaks), and a path ID can't be `.` or `..`: anything else is refused with `invalid_argument` before a request is sent.

## Networking

The built-in transport is a small HTTP/1.1 client with keep-alive, one deadline per attempt, TLS hostname verification and the JVM trust store. It doesn't use `HttpURLConnection`, which can't send `PATCH` on Java 8.

- **Proxies:** `Clikgate.builder().proxy("http://user:pass@proxy.bank.local:3128")`, or the JVM's `https.proxyHost`/`https.proxyPort`/`http.nonProxyHosts`. HTTPS goes through a `CONNECT` tunnel with `Proxy-Authorization: Basic`.
- **mTLS or a corporate CA:** `SocketTransport.systemDefault().withSslSocketFactory(factory)`.
- **Any other HTTP client** (OkHttp, Apache): implement `com.clikgate.http.Transport`.

Logging goes to SLF4J when it's on the classpath (MDC key `clikgate_code`), else `java.util.logging`, both under the logger `com.clikgate`.

Licence: MIT. Security: report vulnerabilities to support@clikgate.com; see the [trust centre](https://clikgate.com/trust).
