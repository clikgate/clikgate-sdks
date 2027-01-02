# com.clikgate:clikgate-spring-boot-starter

Spring Boot 4 (Java 17+) auto-configuration for [`com.clikgate:clikgate-java`](https://github.com/clikgate/clikgate-sdks/blob/main/server/java/README.md):

- a `Clikgate` bean from `clikgate.*` properties (closed with the context, which flushes queued goals);
- the click-ID servlet filter;
- `@ClikgateClickId String clickId` handler parameters;
- `@ClikgateInstallation Installation installation` handler parameters (the app's `Clikgate-Installation` header, for `identifyUser`; null when missing or invalid, never an error);
- `ClikgateContext.currentClickId()`;
- the `/cg/keep` route, when `clikgate.keep-route.enabled=true`;
- message signing of in-app messages, on by itself when the signing keys are set, with the signing route at `clikgate.signing.path` for serverless backends;
- messages your server sends for a flow: your send functions are beans, or the emails go out with your `JavaMailSender`.

```xml
<dependency>
  <groupId>com.clikgate</groupId>
  <artifactId>clikgate-spring-boot-starter</artifactId>
  <version>2.9.0</version>
</dependency>
```

```properties
clikgate.api-key=${CLIKGATE_API_KEY}
```

The bean is the full client, so payment confirmations work as in the Java SDK. Call them right after your own
verification with the gateway:

```java
@PostMapping("/paystack/verified")
void verified(@RequestBody String paystackVerifyBody) {   // the body your server got from Paystack's verify call
  clikgate.payments().fromPaystack(paystackVerifyBody);
}
```

## Identify your users

Full guide: https://clikgate.com/docs/identify-users. **Path A (default):** the bean signs identity tokens with no network call; return one in your sign-in and "current user" responses, and the app passes it to the mobile SDK's `identifyUser()`. The secret stays on the server:

```properties
clikgate.identity-secret=${CLIKGATE_IDENTITY_SECRET}
# several apps, by app ID:
# clikgate.identity-secrets.app_shop=${SHOP_IDENTITY_SECRET}
```

```java
@GetMapping("/me")
Map<String, Object> me(@AuthenticationPrincipal AppUser user) {
  return Map.of("user", user, "clikgateIdentityToken", clikgate.createIdentityToken(user.getId()));
}
```

**Path B: the installation header, no secret or token.** The mobile SDK gives your app a `Clikgate-Installation` header (`<app_id>:<installation_id>`, not a secret), which the app sends to your server with its sign-in request and signed-in requests. After your own sign-in check succeeds, and at every signed-in app open, pass it to `clikgate.identifyUser(...)` as `installation` with your signed-in user's ID. Your server never needs to know which Clikgate app ID belongs to which platform. Clikgate accepts installations active in the last 7 days.

- **The customer ID always comes from your own authenticated user.** The header only names the app installation. Call `clikgate.identifyUser(...)` only after your sign-in check succeeds, and never read the customer ID from the request.
- **A missing or invalid header is ignored** (`null`, never an error or a log line): skip the call. Parsing is strict: `app_…`, one colon, a lowercase UUID, at most 128 characters, trimmed.
- **`appId` is optional.** With only an installation ID, Clikgate finds the app. If the same installation ID is active in several of your apps (iOS apps sharing a Keychain access group can share one), the API answers `409 installation_in_several_apps`, a `ConflictException` with param `app_id`: send `appId` too.

```java
@PostMapping("/login")
Session login(@RequestBody Credentials credentials, @ClikgateInstallation Installation installation) {
  User user = auth.signIn(credentials);   // your own sign-in check first
  if (installation != null) {
    clikgate.identifyUser(IdentifyUserParams.builder().installation(installation).customerId(user.getId()).build());
  }
  return Session.of(user);
}
```

See the [Java SDK](../java/README.md#identify-your-users).

## End to end: a typed backend

Every call below goes through the `Clikgate` bean and returns a typed model with getters: no `Map` results and no casts. `clikgate.referrals()`, `people()`, `installs()`, `codes()` and `privacy()` are on the bean too (see the [Java SDK](../java/README.md#referrals-people-installs-codes-and-privacy)).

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
- The `Clikgate` bean also has the Customer Trail and segments: `clikgate.customers().get(user.getId())`, `list`, `timeline`, `setAttributes`, `delete`, `setTags`, `listTags`, `export`, and `clikgate.segments().list()`, `get`, `create` (also manual groups), `update`, `delete`, `members`, `addMembers`, `removeMembers`, `summary`, `clikgate.questionAnswers()` (`list`, `listPage`, `lookup`, `lookupPage`, `summary`, `export`), and `clikgate.flows()`, `websiteMessages()`, `discountCodeLists()`, `customerImports()`, `installations()` (uninstalls reported by your server), `carts()` (cart events from your server), `push()` (push sent by Clikgate: the app's push keys and the sending switch), `referralCodes()` (custom referral codes) and `creatorProgramme()` (creator programme decisions, reward delivery, user links and statement adjustments) (see the `clikgate-java` README). Customer IDs are sent in request bodies only.
- `event.asReferral()`, `asReferrer()`, `asGoalEvent()`, `asInstall()`, `asPayment()`, `asConversion()`, `asDeviceChange()`, `asAlreadyReferred()` (`referral.already_referred`: the attempt's IDs and the referral and programme that got the credit), `asCustomerStatusChange()` (`customer.status_changed`), `asSegmentMembership()` (`segment.entered`, `segment.left`), `asFlowEntry()` (`flow.entered`, `flow.exited`), `asFlowConversion()` (`flow.converted`), `asFlowStepFailure()` (`flow.step_failed`), `asFlowAction()` (`flow.action`), `asUninstallCheckRequest()` (`installation.uninstall_check_requested`), `asPushCredential()` (`app.push_credentials_invalid`), `asSendRequestFailure()` (`send_request.failed`: a message for your own server that wasn't sent, and why), `asCreatorReward()` (`partner_reward.*`), `asCreatorCommission()` (`partner_earning.*`), `asCreator()` (`partner.*`), `asCreatorUserLink()` (`partner.user_linked`, `partner.user_unlinked`) and `asCreatorMilestone()` (`partner_milestone.*`) read `data.object` typed. An existing webhook endpoint receives `referral.already_referred` only once you add it to the endpoint's subscribed events (Developers › Webhooks in the dashboard); endpoints subscribed to every event get it automatically. Each returns `null` (`@Nullable`) when the event belongs to another family, never a wrong object. `EventType` constants are strings, so they also work with `equals` and in a `switch`.
- Money in responses: `amountMinor` stays the wire's minor units, and `getAmount()` is the same amount as an exact `BigDecimal` in normal units (`50000` NGN is `500.00`, `1500` JPY is `1500`).

## Customers from before Clikgate

Tell Clikgate who was already your customer before you added it, so they are never counted as a referral or a new customer. Send the account's creation date with the identity token (version 2) or from your server, and import the rest of your existing customers once. Use your own customer IDs, never emails or phone numbers: Clikgate stores a keyed fingerprint of each imported ID, not the ID itself. Not available in private mode. Guide: https://clikgate.com/docs/identify-users.

```java
String token = clikgate.createIdentityToken(user.getId(), null, user.getCreatedAt()); // version 2 (an Instant); null → version 1
clikgate.knownCustomers().importCustomers(Collections.singletonList(KnownCustomer.of("u_10482", LocalDate.of(2024, 3, 2))));
```

## Message signing (in-app messages)

Your own server signs every in-app message before it can be published, and your app shows only messages that carry a signature from your keys. Only messages your own server signed can appear in your app; turn on approval in the settings file so a person on your team sees every message before your server signs it. A signature is good for a limited time, and Clikgate asks for a new one before it runs out: a renewal of what your server already signed, with nothing changed but its end date, is signed without asking a person again. Set `approval.renew_unchanged: false` in the signing settings to be asked for every renewal. When a message is ended, your server signs a notice that takes it away from phones only for a version it signed itself: the request must carry that signed message, and without it the answer is `withdrawal_not_proven`. At most `limits.withdrawals_per_hour` such notices are signed in an hour (60 when left out), and `approval.withdrawals: true` has a person see each one in approval mode.

With the three keys from Settings › In-app messages › Signing in the environment, the `Clikgate` bean signs by itself over an outgoing connection with its API key: no controller, no open port. With several instances running, each request is signed once.

```bash
CLIKGATE_SIGNING_KEY=cgsk_live_…
CLIKGATE_SIGNING_BACKUP_KEY=cgsk_backup_…
CLIKGATE_SIGNING_TEST_KEY=cgsk_test_…
```

Or set them as properties (from your secrets manager; keys given here win over the environment), with key vault references in place of keys if you use one, and your own rules:

```properties
clikgate.signing.key=${LIVE_SIGNING_KEY}                    # or gcp-kms://… aws-kms://… azure-kv://…
clikgate.signing.backup-key=${BACKUP_SIGNING_KEY}
clikgate.signing.test-key=${TEST_SIGNING_KEY}
clikgate.signing.rules=./clikgate-signing.yaml               # default: CLIKGATE_SIGNING_RULES, else the built-in rules
```

- **Start-up:** one line at INFO on the `com.clikgate` logger says signing is on, with the key IDs (never a key), where they came from, the rules and the mode. A key in the wrong slot, a key that doesn't read or a settings file with a mistake stops the application at start-up with the reason, never later.
- **Actuator:** with Spring Boot Actuator, `/actuator/info` shows `clikgate.signing`: on or off, the key IDs with their role and source, where they came from, the rules and the mode.
- **Approval mode**: a bean of type `ApprovalCallback` answers from your own approval tool, with `request.approve(storedHash, approver)`, `request.refuse(storedHash, approver)` or `ApprovalAnswer.pending()`, where `storedHash` is the `getDocumentsSha256()` your tool kept when a person decided.
- **The signing route**, only for a backend without a long-lived process: `clikgate.signing.path=/clikgate/sign` registers the controller, which answers only requests signed with the request key (`clikgate.signing.request-key` or `CLIKGATE_SIGNING_REQUEST_KEY`; `clikgate.signing.allowed-ips` and `clikgate.signing.trusted-proxies` optionally limit the callers). With Spring Security, exclude that path from CSRF and permit it. Without signing keys the route is mounted all the same and answers `503 signing_off`.
- **Approval links:** `clikgate.signing.approvals-path` serves the review page at the address of `approval.links.base_url` in your settings file.
- **Revocation:** if the main key leaks, call `clikgate.signing().revoke(SigningKeyRole.LIVE)` on the bean where the backup key is loaded; the backup key takes over with no app release.
- `clikgate.signing.enabled=false` keeps signing off whatever keys are set.

See "Message signing" in [the Java SDK README](https://github.com/clikgate/clikgate-sdks/blob/main/server/java/README.md#message-signing-in-app-messages) for every option.

## Messages your server sends

A flow's email and SMS steps ask **your own server** to send. Clikgate says who (your customer ID), what and when; your variables are filled and your customer's address is found here, and neither goes to Clikgate. The API key needs the scope `messages:send`; a test key gets Test messages only.

**Push** can go two ways. Clikgate sends it, with the Apple and Firebase keys you upload (`clikgate.push()`); or your own server does, with a `SendFunction<PushMessage>` bean. Choose the second when you don't want Clikgate to hold your push keys.

Your functions are beans. With a send function the application connects to Clikgate when it starts, with no controller and no open port, and when it stops it sends and answers the messages in hand first.

```java
@Configuration
class FlowMessages {
  @Bean
  ValuesFunction values(UserRepository users) {                  // the values of your variables, at most 2 seconds
    return request -> Map.of("first_name", users.get(request.getCustomerId()).getFirstName(), "unsubscribe_url", stopLink(request.getCustomerId()));
  }

  @Bean
  ContactFunction contact(UserRepository users) {                // where the message goes; null or an empty Optional: it is skipped
    return request -> users.findById(request.getCustomerId()).map(User::getEmail);
  }
}
```

**Emails with your `JavaMailSender`** (`spring-boot-starter-mail`): set the address they are sent from, and nothing else is needed.

```properties
clikgate.messages.variables.first_name=The customer's first name
clikgate.messages.mail.from=hello@shop.example
# the sender's name, when the message has none of its own
clikgate.messages.mail.from-name=Shop
# neither the password nor an email goes to a server without TLS
spring.mail.properties.mail.smtp.starttls.enable=true
spring.mail.properties.mail.smtp.starttls.required=true
# JavaMail waits for ever unless you say so (milliseconds)
spring.mail.properties.mail.smtp.connectiontimeout=10000
spring.mail.properties.mail.smtp.timeout=20000
spring.mail.properties.mail.smtp.writetimeout=20000
```

An email is tried again only when it is certain that it wasn't taken: there was no connection to the SMTP server, or the server itself refused it for now. A connection lost on the way, and any other error, is `failed`. To send with another `JavaMailSender` than the application's own, declare a `ClikgateMailSender` bean yourself.

**SMS, and any other provider for email:** a bean of type `SendFunction<SmsMessage>` or `SendFunction<EmailMessage>`; for push from your own server, `SendFunction<PushMessage>` (`SendFunction<Message>` takes all three). An email function of yours comes before `clikgate.messages.mail.from`. There are no ready-made provider connectors: call your provider from a function like this one.

```java
@Bean
SendFunction<SmsMessage> sms(SmsGateway gateway) {
  return message -> gateway.send(message.getContactText(), message.getSms().getText(), message.getId())
      ? SendOutcome.accepted()
      : SendOutcome.failed(SendOutcome.PROVIDER_REJECTED);
}
```

- **Return `retry` only when it is certain that nothing was sent.** An exception, or taking longer than `clikgate.messages.send-timeout` (60 seconds), is `failed` and never sent again.
- Your functions run on threads of their own: there is no request, security context or transaction there. Call a `@Transactional` service from them if you need one.
- **The messages route**, only for a backend without a long-lived process: `clikgate.messages.path=/clikgate/messages` registers the controller, and the application doesn't connect. Add a webhook endpoint for `send_request.created` only, with its secret in `clikgate.messages.webhook-secret` or `CLIKGATE_WEBHOOK_SECRET`, and call `clikgate.messages().declare()` once per deployment. With Spring Security, exclude that path from CSRF and permit it; no filter in front of it may read the body.
- `clikgate.messages.connect=false` keeps the application from connecting, in your tests for example; `true` connects also with a route, or with functions you set in code.
- `clikgate.messages.variable-style`, `values-timeout`, `send-timeout` and `concurrency` are the client's options.
- Opt-outs and delivery news are on the bean: `clikgate.messages().optOut(customerId, MessageChannel.EMAIL)`, `getOptOuts`, `reportOptOuts` and `reportDelivery`.

See "Messages your server sends" in [the Java SDK README](https://github.com/clikgate/clikgate-sdks/blob/main/server/java/README.md#messages-your-server-sends) for the outcomes, the values and everything else.

## Consent before the cookie

A website visit without consent never gets credit for a sale, so the filter reads and writes the `_cg_<param>` cookie only when the visitor allowed attribution or doesn't need to. By default that is when the web script marked it (`_cg_ok=1`) or when the visitor's country (from your CDN's header) is unknown or outside the EEA, the UK and Switzerland. With your own consent banner, declare a bean (it wins over the property):

```java
@Bean
ClikgateConsent clikgateConsent() {
  return request -> myBanner.allowsMarketing(request);
}
```

```properties
# true or false: the same answer for every request
clikgate.cookie.consent=true
```

## Keep the click ID longer (Safari)

Safari, and every browser on iPhone, keeps a click ID saved by a script for up to 7 days (sometimes less). When your server saves it, it lasts as long as you choose, up to the browser's limit.

The filter already persists a `?cgid=…` on every page, with the `_cg_kept=s` marker. For pages Spring doesn't render (a static or cached landing page), turn on the `/cg/keep` route and add `data-server-endpoint="/cg/keep"` to the web script:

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

```html
<script src="https://sdk.clikgate.com/v1/static/clikgate.js" data-web-key="cgw_test_…" data-server-endpoint="/cg/keep" async></script>
```

- `clikgate.keep-route.enabled` is **false by default**, so no route appears unless you ask for it. `clikgate.keep-route.path` changes the path (default `/cg/keep`); `clikgate.keep-route.secure=false` drops `Secure` (only for plain `http://localhost` while developing). The lifetime is `clikgate.cookie.days` (1 to 400) and the domain `clikgate.cookie.domain`.
- **Same server only.** The route must be served by the same host as the website (same scheme, host and port), because the cookie is first-party. It accepts only a same-origin `POST` (`Sec-Fetch-Site: same-origin`, else an `Origin` equal to the host), a JSON body of at most 1 KB with the same valid click ID in `click_id` and `page_click_id`, and answers `204` with `Cache-Control: no-store, private` (`400`, `403` or `405` otherwise, always empty). It never redirects and never echoes or logs what it receives.
- **The cookie name comes from your configuration** (`clickIdParam`, else `cgid`), never from the request. `days` is 1 to 400 (default 30); `Secure` is on unless you turn it off.
- **The cookie is readable by the page on purpose** (not `HttpOnly`): the web script needs to read it. It only holds the click ID.
- **Visitor context for goals:** `Goal.builder().reference("APP-55231").context(ClikgateFilter.context(clikgate, request))` adds `kept_by`, `browser_engine` and `platform` (parsed from the `User-Agent` in the SDK; the User-Agent itself is never sent). Allowed in private mode.

See the "Spring Boot" section of [the Java SDK README](https://github.com/clikgate/clikgate-sdks/blob/main/server/java/README.md#spring-boot) and `../java/examples/spring-boot`. Licence: MIT.
