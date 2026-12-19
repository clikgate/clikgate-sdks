# Server SDKs

Use a server SDK to send goals that happen on the backend (an account approved, a loan disbursed, an order paid), keep the click ID, verify Clikgate webhooks, manage links, and send a flow's emails, SMS and push from the user's own server.

| Language | Package | Install |
|---|---|---|
| Node.js / TypeScript (Node 18+) | `@clikgate/node` {{versions.node}} | `npm install @clikgate/node` |
| Go (1.22+; net/http, chi and any `http.Handler` router) | `github.com/clikgate/clikgate-go` | `go get github.com/clikgate/clikgate-go` |
| Python (3.9+; Django, Flask, FastAPI) | `clikgate` (PyPI) | `pip install clikgate` |
| PHP (8.1+) / Laravel (12 and 13) | `clikgate/clikgate-php`, `clikgate/clikgate-laravel` (Packagist) | `composer require clikgate/clikgate-php`, or `composer require clikgate/clikgate-laravel` |
| Java / Kotlin (Java 8+) / Spring Boot 4 | `com.clikgate:clikgate-java`, `com.clikgate:clikgate-spring-boot-starter` (Maven Central) | `implementation("com.clikgate:clikgate-java:2.5.0")` |
| C# / .NET (.NET Standard 2.0, .NET 8, .NET 10) | `Clikgate`, `Clikgate.AspNetCore` (NuGet) | `dotnet add package Clikgate` |

Every SDK in this table is published and available: install it with the line shown. Use the SDK for the project's language. Use the HTTP API (at the end of this page) only for a language that isn't in the table. Don't invent other package names or install lines.

## Procedure

1. Read the project: the framework, where visitors land, where the business record is created (sign-up, application, order), and where the goal happens (approval, payment).
2. **Show the plan before changing anything:** the package to install, each file you'll change, and the code you'll add. Then wait for a yes. If the user approved in advance, still show the plan first, then go on.
3. Install the package, then make the edits:
   - capture the click ID on landing;
   - save it with the business record;
   - send the goal where it happens.
4. Run the project's typecheck or tests. Then tell the user:
   - to define the goal in the dashboard (Grow › Goals) if it isn't there yet;
   - to set `CLIKGATE_API_KEY` (a `cg_test_` key while testing).

## Keys

- The server uses an **API key**: `cg_test_…` while testing, `cg_live_…` in production. Read it from the `CLIKGATE_API_KEY` environment variable. Never put it in source code, committed config, the app or the browser.
- Add `CLIKGATE_API_KEY=` to the project's `.env.example` (no value), and tell the user to set the real value themselves.
- Mobile SDK keys (`cg_sdk_…`) and publishable web keys (`cgw_…`) don't work on the server.

## Node.js (`@clikgate/node`)

```sh
npm install @clikgate/node
```

Create one client and reuse it. `goal()` is the one goal method, for Standard and Payment goals alike. It never throws: it queues the event and sends it in the background, in batches, with safe retries. `goals.send()` waits and returns the result. Its status is a `GoalStatus`: `GoalStatus.Counted`, `Waiting`, `Received` or `Refused`, with a `reason`, plus `goal_kind`: `GoalKind.Standard` or `GoalKind.Payment`. `waiting`, `received` (the name isn't ticked as a goal in the dashboard yet) and `refused` are results, not errors, and are never retried.

```ts clikgate-check
import { Clikgate } from '@clikgate/node';

const clikgate = new Clikgate(); // reads CLIKGATE_API_KEY

export function onAccountApproved(application: { id: string; clickId: string | null }): void {
  clikgate.goal('account_opened', {
    clickId: application.clickId,
    reference: application.id, // your own reference, never customer data
    value: '2000000',          // normal units, as a string
    currency: 'NGN',
  });
}
```

### Keep the click ID (capture → save → send later)

The pattern: capture the click ID when the visitor lands, save it with the business's own record, and send the goal later from any job.

- **Express:**

  ```ts
  import { clikgateMiddleware } from '@clikgate/node/express';
  app.use(clikgateMiddleware(clikgate));      // keeps ?cgid=… in the _cg_cgid cookie
  // in a handler: req.clikgate.clickId
  ```

- **Fastify:** `await app.register(clikgatePlugin, { client: clikgate })` from `@clikgate/node/fastify`, then `request.clikgate.clickId`.
- **Next.js 16+:** in `proxy.ts`, `export { clikgateProxy as proxy } from '@clikgate/node/next'`. Then read it in a route or server component with `getClickId(await cookies())`. On Next.js 15 and older, the file is `middleware.ts`, with `export { clikgateMiddleware as middleware } from '@clikgate/node/next'`.
- **Without a framework:** `clikgate.clickIds.fromRequest(req)` and `clikgate.clickIds.persist(res, clickId)`.
- **From payment webhooks** (Paystack, Flutterwave, Shopify, WooCommerce): `clikgate.clickIds.fromPaymentMetadata(payload)`.

### Payment goals confirmed by the server

Right after the server's own verification with the gateway, either send the Payment goal with the confirmed value, `await clikgate.goals.send('order_paid', { reference, provider: Provider.Paystack, value: '7500', currency: 'NGN', clickId })` (from the server it is a trusted confirmation; `Provider` lists every gateway, and a provider key string works for a newer one), or call `await clikgate.payments.fromPaystack(verified)`, or `fromFlutterwave`, `fromMonnify` or `fromStripe`. For other gateways, use `payments.confirm({...})`. The helpers send only the reference, status, exact amount, currency and time, never the whole response. Never call them with browser or app data. See [payments.md](payments.md).

### Identify users: identity tokens (path A)

When the app calls `identifyUser()` with a customer ID, return an identity token from the server in the responses the app already calls (sign-in, and "current user" / "me" at app open). One extra field, no new endpoint, no network call. The secret is `CLIKGATE_IDENTITY_SECRET` in the server's environment only (add `CLIKGATE_IDENTITY_SECRET=` with no value to `.env.example`); for several apps, `CLIKGATE_IDENTITY_SECRETS` is a JSON object of app IDs to secrets and you pass `{ appId }`.

```ts clikgate-check
import { createIdentityToken } from '@clikgate/node';

export function signInResponse(user: { id: string; name: string }): { user: { id: string; name: string }; clikgateIdentityToken: string } {
  return { user, clikgateIdentityToken: createIdentityToken(user.id) }; // reads CLIKGATE_IDENTITY_SECRET
}
```

- `user.id` is the business's own user ID, never an email or phone number. It throws `ClikgateServerOnlyError` in a browser or React Native: never import it into app or website code.
- **Path B** (no secret or token): the app sends `getInstallationId()` with its sign-in request (skip when it is `null`), and the server calls `await clikgate.identifyUser({ appId: 'app_…', installationId, customerId: user.id })` after sign-in and at every signed-in app open.
- **Existing customers** (an app that already has users): pass the account's creation date so Clikgate never counts them as a referral or a new customer: `createIdentityToken(user.id, { customerSince: user.createdAt })` (a version 2 token), or `customerSince` on `identifyUser` from the server. Import the rest once with `await clikgate.knownCustomers.import([{ customerId, customerSince? }])` (batches of 10,000). Not in private mode.
- Guide: https://clikgate.com/docs/identify-users.

### Webhooks

```ts
import express from 'express';
import { webhooks } from '@clikgate/node';

app.post('/webhooks/clikgate', express.raw({ type: 'application/json' }), (req, res) => {
  const event = webhooks.verify(req.body, req.get('Clikgate-Signature'), process.env.CLIKGATE_WEBHOOK_SECRET!);
  res.sendStatus(200); // deliveries are at-least-once: dedupe on event.id
});
```

- Mount `express.raw` before any global `express.json()`: verification needs the exact bytes.
- In Next.js route handlers, pass `await request.text()` as the body.
- Keep the secret in `CLIKGATE_WEBHOOK_SECRET`.
- `event.type` is a plain string such as `goal.completed`, `link.destination_changed` or `subscription.updated` (a Growth add-on was activated or set to end at renewal: `data.change`, `data.add_on_key`). Ignore types you don't handle.

### Customer Trail and segments (2.2.0+)

Only when the user asks for it (Growth and up). By your own internal customer ID, never an email or phone number:

```ts
const customer = await clikgate.customers.get(user.id);                    // status, paid_so_far (confirmed payments only)
const timeline = await clikgate.customers.timeline(user.id);               // newest first; next page: { before: timeline.next_cursor }
await clikgate.customers.setAttributes(user.id, { plan: 'gold', kyc_level: 2, old_flag: null }); // up to 50; null removes one
const deletion = await clikgate.customers.delete(user.id);                 // trail, attributes and segment memberships
for await (const member of clikgate.segments.members(segmentId)) console.log(member.customer_id);
const membership = event.asSegmentMembership();       // segment.entered, segment.left (null for other types)
const change = event.asCustomerStatusChange();        // customer.status_changed
```

- Also `customers.list` / `listPage` (filters, auto-paging), `customers.getDeletion(id)`, and `segments.list`, `get`, `create({ name, rules })`, `update`, `delete`, `membersPage`, `summary`.
- Never send names, emails, phone numbers, BVN, NIN, card or account numbers as attributes: the API refuses them (`422 attribute_not_allowed`).
- Tags: `customers.setTags(user.id, { add: ['vip'], remove: ['trial'] })` (up to 50 per customer; contact details are refused with `422 tag_not_allowed`). `customers.listTags()` gives the tags in use; `filters: { tag: ['vip'] }` finds tagged customers in `customers.list` and `customers.export`.
- Manual groups: `segments.create({ name, kind: 'manual' })` (no rules), then `segments.addMembers(groupId, [user.id])` / `removeMembers(groupId, [...])` (up to 1000 customer IDs per call; returns `changed`, `unchanged`, `not_found`).
- CSV exports return the file's text: `customers.export({ filters, viewId, columns: [ExportColumn.CustomerId, ExportColumn.Status] })` (`ExportColumn` is generated from the API's column list), `questionAnswers.export(messageId)`.
- Answers to in-app question blocks: `questionAnswers.list(messageId)` and `questionAnswers.lookup(user.id)` (both auto-paging; `listPage` / `lookupPage` for one page), `summary(messageId)` (groups of 1 to 9 are `null`, "Fewer than 10"). Python `clikgate.question_answers.summary(message_id)`, PHP `$clikgate->questionAnswers->summary($messageId)`, Laravel `Clikgate::questionAnswers()->summary($messageId)`, Java `clikgate.questionAnswers().summary(messageId)`, .NET `await clikgate.QuestionAnswers.SummaryAsync(messageId)`, Go `client.QuestionAnswers.Summary(ctx, messageID)`.
- The other server SDKs have the same methods in their own naming: Go `client.Customers.SetAttributes(ctx, …)`, `event.AsSegmentMembership()`; Python `clikgate.customers.set_attributes(...)`, `event.as_segment_membership()`; PHP `$clikgate->customers->setAttributes(...)`; Laravel `Clikgate::customers()`; Java `clikgate.customers().setAttributes(...)`; .NET `await clikgate.Customers.SetAttributesAsync(...)`, `event.AsSegmentMembership()`.

### Flows, website messages, discount codes and customer imports (2.2.0+)

Only when the user asks for it (flows and website messages need the plan that includes them). Flows and website messages are built in the dashboard; the server usually only adds people, reads results and handles the webhooks:

```ts
await clikgate.flows.addPeople(flowId, [user.id]);           // only live flows that start by hand; your own customer IDs, up to 10,000
await clikgate.flows.addSegment(flowId, segmentId);           // or everyone in a segment
await clikgate.flows.removePeople(flowId, [user.id]);         // removeEveryone(flowId) empties the flow
for await (const flow of clikgate.flows.list({ q: 'welcome', status: 'live' })) console.log(flow.name, flow.people_in_flow_text);
const results = await clikgate.flows.results(flowId, { from: '2026-12-01', to: '2026-12-16' }); // totals, reasons, trend, lift
const map = await clikgate.flows.performance(flowId);         // the flow map: people per step and per arrow
const one = await clikgate.flows.abTests(flowId, { versionId: 'flv_…' }); // every report also takes one version of the flow
const csv = await clikgate.flows.export(flowId, { report: 'steps' });
const site = await clikgate.websiteMessages.results(messageId);
await clikgate.discountCodeLists.addCodes(listId, ['XMAS-7Q2A', 'XMAS-9KD3']);
const job = await clikgate.customerImports.importRows([{ customer_id: user.id, customer_since: '2024-03-01T00:00:00Z', payments: [{ amount_minor: 250000, currency: 'NGN', paid_at: '2026-11-02T10:00:00Z' }] }]);
const entry = event.asFlowEntry();          // flow.entered, flow.exited (null for other types)
const credit = event.asFlowConversion();    // flow.converted; asFlowStepFailure() for flow.step_failed
const action = event.asFlowAction();        // flow.action: a "Tell your server" step (event_name, details, in_quiet_hours, test)
for await (const m of clikgate.websiteMessages.list({ q: 'spring', status: 'live' })) console.log(m.name);
```

- Counts of 1 to 9 people are `null` ("Fewer than 10"), and a number hidden so a small group can't be worked out is `null` too ("Hidden"); `hidden` says which (`fewer_than_10` or `withheld`). Show the `*_text` fields; never treat `null` as 0.
- Also `flows.get`, `create`, `update`, `archive`, `check`, `publish`, `approve`, `reject`, `pause`, `resume`, `duplicate`, `versions`, `getVersion`, `restoreVersion`, `abTests`, `abTestBreakdown`, `pickAbTestWinner`, `breakdown`; `websiteMessages.list`, `get`, `create`, `update`, `checks`, `publish`, `pause`, `end`, `pickWinner`, `abBreakdown`; `discountCodeLists.list`, `create`, `update`, `delete`; `customerImports.list`, `get` (an import runs in the background).
- `flow.action` goes only to the webhook endpoint a flow's "Tell your server" step names, signed like every event: verify it, act on `details`, answer 2xx (the flow retries, then sends `flow.step_failed`). Never log `details` or `customer_id`.
- `websiteMessages.versions(id)` gives typed `WebsiteMessageVersion`s and `checks(id)` a `WebsiteMessageChecks` (`ready`, `problems` with `path`, `code`, `severity`).
- Never put names, emails or phone numbers in import attributes or discount codes: the API refuses them (`422 attribute_not_allowed`, `looks_personal`).
- Website messages show through the web script: the script line needs `data-messages="on"` (see the web guide). The WordPress plugin, the Tag Manager template and the Shopify app embed add it themselves.
- The other server SDKs: Python `clikgate.flows.add_people(flow_id, [user.id])`, `event.as_flow_entry()`, `event.as_flow_action()`; PHP `$clikgate->flows->addPeople($flowId, [$user->id])`; Laravel `Clikgate::flows()->addPeople(...)`; Java `clikgate.flows().addPeople(flowId, List.of(user.getId()))`; .NET `await clikgate.Flows.AddPeopleAsync(flowId, new[] { user.Id })`, `event.AsFlowEntry()`, `event.AsFlowAction()`, Go `client.Flows.AddPeople(ctx, flowID, []string{user.ID})`, `event.AsFlowEntry()`, `event.AsFlowAction()`.

### Uninstalls reported by your server and cart events from your server (2.5.0+)

Only when the user asks for it. If the app's server already sends pushes with its own Apple push key and Firebase service account, it can report uninstalls itself, so Clikgate never needs the push keys or device tokens (the recommended route for uninstall tracking). Switch the route on in the dashboard (Connect › Apps › the app › Uninstall tracking and push) or from the server with the client's `installations.updateUninstallTracking`.

```ts
// Uninstall tracking on, reported by this server; Clikgate's own silent pushes off ('follow_keys': on while the app has push keys)
await clikgate.installations.updateUninstallTracking(appId, { enabled: true, serverReports: true, serverCheckRequests: true, clikgatePush: 'off' });
// Store the installation ID with each push token: req.clikgate.installation (or installationFromRequest(req))
// on the call where the app registers its token. No report method takes a device token.
if (clikgate.installations.pushResultFromApns(res.status, body) === 'unregistered') {
  await clikgate.installations.reportUninstalled(installationId, { appId, provider: 'apns' });
}
if (clikgate.installations.pushResultFromFcm(error?.code) === 'unregistered') {
  await clikgate.installations.reportUninstalled(installationId, { appId, provider: 'fcm' });
}
const check = event.asUninstallCheckRequest(); // installation.uninstall_check_requested (null for other types)
if (check) {
  // send each of check.installations your own silent push, then report every answer before check.respond_by
  const { results } = await clikgate.installations.reportPushResults(answers.map((a) => ({
    appId: check.app_id, installationId: a.installationId, result: a.result, provider: 'fcm', checkRequestId: check.id,
  })));
}
await clikgate.carts.reportEvents({
  customerId: user.id, // or clickId (always clickId in private mode)
  events: [{ eventId: 'add-7f3a9c21', type: 'add_to_cart', productId: 'sku_123', quantity: 2, unitAmountMinor: 450000, currency: 'NGN' }],
});
```

- Also `reportStillInstalled` and `reportNoPushToken` (one installation each), `getCheckRequest(id)` and `getUninstallTracking(appId)` (the routes, the last report and request, the 7-day answer rate). `updateUninstallTracking` changes only the settings given and returns the stored settings. `reportPushResults` takes up to 500 items; each answer's `outcome` is `applied`, `duplicate`, `stale`, `unknown_installation` or `route_off`.
- `pushResultFromApns` / `pushResultFromFcm` return `unregistered`, `delivered` or `other`. Report `unregistered` with `reportUninstalled` and `delivered` with `reportStillInstalled`; never report `other`.
- The key needs `installs:write` (`apps:read` for `getCheckRequest` and `getUninstallTracking`, `apps:manage` for `updateUninstallTracking`); `carts.reportEvents` needs `conversions:write`.
- `installation.uninstall_check_requested` goes only to an endpoint that names it in its event list, never through `*`. Answer within 24 hours (`respond_by`). Three unanswered requests in a row stop the requests until the next report.
- Cart events: up to 50 per call, `add_to_cart`, `remove_from_cart`, `cart_viewed` or `checkout_started`; `eventId` (8 to 64 characters) makes a resend safe; events older than 7 days are dropped. They feed the Customer Trail and the flows' cart triggers, never goals, never charged. `not_stored` (`cart_signals_off`, `no_person`, `unknown_person`, `consent_denied`) says why nothing was kept.
- Never log installation IDs or device tokens, and never put names, emails or phone numbers in cart events.
- The other server SDKs: Python `clikgate.installations.report_uninstalled(installation_id, app_id=app_id, provider="apns")`, `update_uninstall_tracking(app_id, enabled=True, server_reports=True, clikgate_push="off")`, `report_push_results(...)`, `installations.push_result_from_apns(...)`, `event.as_uninstall_check_request()`, `clikgate.carts.report_events(...)`; PHP `$clikgate->installations->reportUninstalled(...)`, `updateUninstallTracking($appId, ['enabled' => true, 'serverReports' => true])`, `Installations::pushResultFromApns($status, $body)` (static), `$event->asUninstallCheckRequest()`, `$clikgate->carts->reportEvents(...)`; Laravel `Clikgate::installations()`, `Clikgate::carts()`; Java `clikgate.installations().reportUninstalled(...)`, `updateUninstallTracking(appId, UpdateUninstallTrackingParams.builder()…)`, `Installations.pushResultFromApns(...)`, `event.asUninstallCheckRequest()`, `clikgate.carts().reportEvents(ReportCartEventsParams.builder()…)`; .NET `await clikgate.Installations.ReportUninstalledAsync(...)`, `UpdateUninstallTrackingAsync(appId, new UpdateUninstallTrackingParams { … })`, `Installations.PushResultFromApns(...)`, `ev.AsUninstallCheckRequest()`, `await clikgate.Carts.ReportEventsAsync(...)`; Go `client.Installations.ReportUninstalled(ctx, …)`, `client.Installations.UpdateUninstallTracking(ctx, appID, clikgate.UpdateUninstallTrackingParams{…})`, `clikgate.PushResultFromAPNs(…)`, `event.AsUninstallCheckRequest()`, `client.Carts.ReportEvents(ctx, …)`.

### Messages your server sends: email, SMS, then push (2.6.0+)

Only when the user asks for it. A flow's email and SMS steps ask the user's **own server** to send, through the user's own provider account. The SDK gets each message from Clikgate, fills the variables and finds the address **on the server**, calls a send function and reports the result. Names, addresses, phone numbers and filled values never go to Clikgate. Every step is an SDK method: never write the HTTP calls yourself.

**Before you start**, ask which email and SMS providers the business uses and where its customers' contacts are stored. The API key needs the scope `messages:send`. Test first: a `cg_test_` key gets Test messages only.

**1. Variables and contacts**, once for every channel:

- `messages.setVariables` names the variables the team can use in the dashboard: names and descriptions, never a value.
- `messages.onValues` returns their values for one customer ID: texts and whole numbers. Add `unsubscribe_url` (an `https` page of the business) for marketing emails.
- `messages.onContact` returns where to send: the email address, the phone number **with its country code**, or the device token(s). Nothing: the message is skipped.

**2. Email**, **3. SMS:** give each channel a send function with `messages.onSend`. Use a ready-made connector when the provider has one: `sendgrid`, `brevo`, `ses` or `smtp` for email; `termii`, `infobip`, `africasTalking` or `twilio` for SMS.

**4. Push**, when the app gets push messages from flows. There are two ways; ask the user which one they want:

- **Clikgate sends it** with the app's push keys: see [Push sent by Clikgate](#push-sent-by-clikgate-250). No send function for `push`.
- **The user's own server sends it**, for an organisation that doesn't want Clikgate to hold its push keys: `messages.onSend('push', …)` with the connector `fcm` or `apns`, or their own function. Don't upload the keys to Clikgate then.

**5. Connect** with `messages.connect()` when the server starts. It asks Clikgate for messages over an outgoing connection: no route and no open port.

```ts clikgate-check
import { Clikgate } from '@clikgate/node';
import { fcm, sendgrid, termii } from '@clikgate/node/connectors';

interface Customer { firstName: string; email?: string; phone?: string; deviceTokens?: string[] }

// The provider keys come from the server's environment. Clikgate never gets them.
export function startMessages(clikgate: Clikgate, find: (id: string) => Promise<Customer | null>, stopLink: (id: string) => string, forgetDevice: (token: string) => void): void {
  clikgate.messages.setVariables([{ name: 'first_name', description: "The customer's first name" }]);
  clikgate.messages.onValues(async ({ customerId }) => ({
    first_name: (await find(customerId))?.firstName,
    unsubscribe_url: stopLink(customerId),
  }));
  clikgate.messages.onContact(async ({ customerId, channel }) => {
    const customer = await find(customerId);
    return { email: customer?.email, sms: customer?.phone, push: customer?.deviceTokens }[channel];
  });

  clikgate.messages.onSend('email', sendgrid({ apiKey: process.env.SENDGRID_API_KEY!, fromEmail: 'hello@shop.example', fromName: 'Shop' }));
  clikgate.messages.onSend('sms', termii({ apiKey: process.env.TERMII_API_KEY!, sender: 'Shop', baseUrl: process.env.TERMII_BASE_URL! }));
  // Only when the user chose to send push from their own server:
  clikgate.messages.onSend('push', fcm({ serviceAccount: process.env.FIREBASE_SERVICE_ACCOUNT!, onInvalidToken: ({ token }) => forgetDevice(token) }));

  clikgate.messages.connect(); // on shutdown: await clikgate.close() sends and answers the messages in hand
}
```

**Another provider:** write the send function, with the provider's own client:

```ts clikgate-check
import { type Clikgate, outcome } from '@clikgate/node';

export function sendSmsWith(clikgate: Clikgate, gateway: { send(to: string, text: string, idempotencyKey: string): Promise<{ status: number }> }): void {
  clikgate.messages.onSend('sms', async (message) => {
    const answer = await gateway.send(String(message.contact), message.sms.text, message.id); // message.id: the same for every try
    if (answer.status === 429) return outcome.retry('rate_limited', 120); // only when it is certain that nothing was sent
    if (answer.status >= 400) return outcome.failed('provider_rejected');
    return outcome.accepted();
  });
}
```

- Outcomes: `accepted`, `skipped` (`customer_not_found`, `no_contact`, `opted_out`), `failed` (`provider_rejected`, `not_configured`) and `retry` (`rate_limited`, `provider_unavailable`). Return `retry` **only when it is certain that nothing was sent**. An error, or no answer within 60 seconds, is `failed` and never sent again.
- **Unsubscribe page and "STOP" texts:** `await clikgate.messages.optOut(user.id, 'email')` (`optIn` undoes it; `getOptOuts(user.id)` reads them; `reportOptOuts([...])` brings in up to 500 the business already had). Opening the link must not opt out by itself, because mail scanners open links: use a button.
- **Delivery news:** from the provider's webhook to the user's own server, `await clikgate.messages.reportDelivery([{ id: message.id, status: 'delivered' }])` (`sent`, `delivered`, `opened`, `clicked`, `bounced`, `failed`, `unsubscribed`).
- **Serverless:** use the webhook route instead of `connect()`: `clikgate.messages.handler()` (Express: `.express`, before `express.json()`), a webhook endpoint for `send_request.created` only, its secret in `CLIKGATE_WEBHOOK_SECRET`, and `await clikgate.messages.declare()` once per deployment.
- **Failures:** `event.asSendRequestFailure()` (`send_request.failed`) gives the message's ID, channel and `code`.
- A value that is missing or holds a link takes the team's fallback; without one the message is skipped. In HTML, values are escaped, and count only in text or in a quoted `alt` or `title`.
- Add the provider's variables to `.env.example` with no value. Never log `message.contact`, its content, the values or customer IDs.

| Language | The same steps | Connectors |
|---|---|---|
| Go (1.4.0+) | `client.Messages.SetVariables`, `OnValues`, `OnContact`, `OnSend(clikgate.ChannelEmail, send)`, `Connect()`; `OptOut(ctx, …)`, `ReportDelivery(ctx, …)` | package `github.com/clikgate/clikgate-go/connectors`: `connectors.SendGrid(connectors.SendGridOptions{…})`, `Termii`, `FCM`, … |
| Python | `Clikgate().messages`: `set_variables`, `on_values`, `on_contact`, `on_send("email", send)`, `connect()`; `opt_out(…)`, `report_delivery(…)` | `from clikgate import connectors`: `connectors.sendgrid(api_key=…, from_email=…)`, `termii`, `fcm`, … (push: `pip install "clikgate[push]"`) |
| PHP | `$clikgate->messages->setVariables`, `onValues`, `onContact`, `onSend('email', $send)`; the worker `vendor/bin/clikgate-messages FILE` instead of `connect()`; `optOut(…)`, `reportDelivery(…)` | `Clikgate\Connectors::sendgrid(['apiKey' => …, 'fromEmail' => …])`, `termii`, `fcm`, … |
| Laravel | `messages` in `config/clikgate.php` (`variables`, `values`, `contact`, `send`), then `php artisan clikgate:messages`; `Clikgate::messages()->optOut(…)` | in the config: `'sms' => ['connector' => 'termii', 'api_key' => env('TERMII_API_KEY'), …]`; or `MailSender`, Laravel's own Mail |
| Java | `clikgate.messages().setVariables`, `onValues`, `onContact`, `onSend(MessageChannel.EMAIL, send)`, `connect()`; Spring Boot: `ValuesFunction`, `ContactFunction` and `SendFunction<…>` beans; `optOut(…)`, `reportDelivery(…)` | none: write your own send function (Spring Boot can send emails with its `JavaMailSender`) |
| .NET | `clikgate.Messages.SetVariables`, `OnValues`, `OnContact`, `OnSend(MessageChannel.Email, send)`, `Connect()`; ASP.NET Core: `AddClikgateMessages()`; `OptOutAsync(…)`, `ReportDeliveryAsync(…)` | none: write your own send function |

Options, frameworks and examples are in each SDK's README, "Messages your server sends".

### Push sent by Clikgate (2.5.0+)

Only when the user asks for it. When they don't want Clikgate to hold their push keys, their own server sends push instead: see [Messages your server sends](#messages-your-server-sends-email-sms-then-push-260). An app can let Clikgate send its flow push messages with the app's own Apple push key or Firebase service account. Upload the key once (the same upload serves Clikgate's uninstall checks), then turn sending on. This is usually done in the dashboard (Connect › Apps › the app › Uninstall tracking and push); from the server:

```ts
await clikgate.push.setApnsCredentials(appId, { keyId, teamId, topic: 'com.shop.app', p8 }); // or setFcmCredentials(appId, { projectId, serviceAccountJson })
const test = await clikgate.push.testCredentials(appId, { provider: 'apns', token: myTestDeviceToken }); // test.result: 'accepted', 'bad_token', 'auth_error', ...
await clikgate.push.updateSending(appId, { clikgateSends: true }); // 400 push_credentials_missing without a usable key
const status = await clikgate.push.getSendingStatus(appId); // both switches, keys, devices with a token, last 7 days
const results = await clikgate.flows.pushResults(flowId); // delivered, failed (by reason), pending, opened per push step
const key = event.asPushCredential(); // app.push_credentials_invalid: upload a new key (null for other types)
```

- Also `listCredentials(appId)` (status only, never the key) and `deleteCredentials(appId, 'apns' | 'fcm')`.
- The key needs `apps:manage` (`apps:read` for `getSendingStatus`, `flows:read` for `flows.pushResults`).
- Push only: Clikgate never sends email or SMS itself (the user's own server does), and never stores names, emails or phone numbers. Keys are encrypted and never returned; never log the p8 key, the service account or device tokens.
- With sending off (the default) a flow's push step can't be published. Device tokens are deleted 30 days after both sending and Clikgate's uninstall checks are off.
- The other server SDKs: Python `clikgate.push.set_apns_credentials(app_id, key_id=..., team_id=..., topic=..., p8=...)`, `update_sending(app_id, clikgate_sends=True)`, `get_sending_status(app_id)`, `clikgate.flows.push_results(flow_id)`, `event.as_push_credential()`; PHP `$clikgate->push->setApnsCredentials($appId, ['keyId' => ..., 'teamId' => ..., 'topic' => ..., 'p8' => ...])`, `updateSending($appId, ['clikgateSends' => true])`, `$clikgate->flows->pushResults($flowId)`, `$event->asPushCredential()`; Laravel `Clikgate::push()`; Java `clikgate.push().setApnsCredentials(appId, ApnsCredentialsParams.builder()…)`, `updateSending(appId, UpdatePushSendingParams.builder().clikgateSends(true).build())`, `clikgate.flows().pushResults(flowId)`, `event.asPushCredential()`; .NET `await clikgate.Push.SetApnsCredentialsAsync(appId, new ApnsCredentialsParams { … })`, `UpdateSendingAsync(appId, new UpdatePushSendingParams { ClikgateSends = true })`, `clikgate.Flows.PushResultsAsync(flowId)`, `ev.AsPushCredential()`; Go `client.Push.SetAPNsCredentials(ctx, appID, clikgate.APNsCredentialsParams{…})`, `client.Push.UpdateSending(ctx, appID, clikgate.UpdatePushSendingParams{ClikgateSends: clikgate.Bool(true)})`, `client.Flows.PushResults(ctx, flowID, clikgate.FlowPushResultsParams{})`, `event.AsPushCredential()`.

### Serverless and shutdown

In a serverless function, call `await clikgate.flush()` before returning, or use `new Clikgate({ sendMode: 'sync' })` with `await clikgate.goals.send(…)`.

### Private mode

The SDK reads the organisation's private-mode setting itself (`privateMode: 'auto'`, the default). When it is on, only `goal`, `clickId`, `code`, `reference`, `value`, `currency`, `provider`, `isFirst`, `occurredAt` and `consent` are sent. Anything else (`metadata`, emails, customer IDs) throws `PrivateModeFieldRejectedError` before sending. See [goals.md](goals.md).

### Links

`clikgate.links.create({ destination_url, og_title, og_image_url })`, `clikgate.links.update(id, …)` (check `result.applied`: a change can wait for a second approver), and `clikgate.links.list(…)` (async iterable; `{ metadata: { seller_id: 'sel_ada' } }` filters by the link's own metadata, sent as `metadata[seller_id]=sel_ada`, and the `api.analytics` methods take the same `metadata` filter). With a `cg_test_` key, links use `dev.ciz.to` and may only point to the destinations in [test-links.md](test-links.md).

## Go (`github.com/clikgate/clikgate-go`)

```sh
go get github.com/clikgate/clikgate-go
```

The project is a Go server when it has a `go.mod`. The module uses the standard library only and needs Go 1.22 or later. Import it as `"github.com/clikgate/clikgate-go"` (package `clikgate`).

Create one client when the program starts (`clikgate.New()` reads `CLIKGATE_API_KEY`) and share it: it is safe from many goroutines. `client.Goal` is the one goal method, for Standard and Payment goals alike. It queues the event and sends it in the background, in batches, with safe retries, and never waits for the network. Unlike the other SDKs it **returns an error**: a goal that fails a local check, a full queue (`ErrQueueFull`: don't retry `Goal` on it; the goal passed in is already queued and an older one was dropped) or a closed client (`ErrClientClosed`). Log it and go on: the same failure also goes to `WithOnError` and the log. `client.Goals.Send` waits and returns the result: `Status` is a `GoalStatus` (`clikgate.GoalStatusCounted`, `GoalStatusWaiting`, `GoalStatusReceived` or `GoalStatusRefused`) with `Reason` and `GoalKind`. Every status is a result, not an error, and none is retried. Call `client.Close(ctx)` when the server stops: it sends what is still queued.

```go clikgate-check
package accounts

import (
	"context"
	"log"

	"github.com/clikgate/clikgate-go"
)

type Application struct {
	ID      string
	ClickID string
}

// client is made once, at start-up: client, err := clikgate.New() (reads CLIKGATE_API_KEY),
// and closed when the server stops: defer client.Close(ctx).
func OnAccountApproved(ctx context.Context, client *clikgate.Client, app Application) {
	err := client.Goal(ctx, "account_opened", clikgate.GoalOptions{
		ClickID:   app.ClickID,
		Reference: app.ID,     // your own reference, never customer data
		Value:     "2000000",  // normal units, as a string
		Currency:  "NGN",
	})
	if err != nil {
		log.Print(err) // the goal was queued anyway, or the queue was full; OnError was told too
	}
}
```

### Keep the click ID (Go)

- **`net/http`, chi, gorilla/mux, any `http.Handler` router:** wrap the handler once with `clikgate.Middleware(client)(mux)` (chi: `r.Use(clikgate.Middleware(client))`). It keeps `?cgid=…` in the `_cg_cgid` cookie. In a handler: `clikgate.ClickIDFromContext(r.Context())`, saved with your own record.
- **Without the middleware:** `client.ClickIDs.FromRequest(r)` and `client.ClickIDs.Persist(w, r, clickID, clikgate.CookieOptions{})`.
- **From payment webhooks:** `client.ClickIDs.FromPaymentMetadata(payload)`.
- There are no Gin or Echo add-ons: in Gin, wrap the engine (`clikgate.Middleware(client)(engine)`) and read `clikgate.ClickIDFromContext(c.Request.Context())`.

### Payment goals, identity tokens and webhooks (Go)

- **Payment goal confirmed by the server**, right after the server's own verification with the gateway: `client.Goals.Send(ctx, "order_paid", clikgate.GoalOptions{Reference: ref, Provider: clikgate.Ptr(clikgate.ProviderPaystack), Value: "7500", Currency: "NGN", ClickID: clickID})`, or `client.Payments.FromPaystack(ctx, verifiedBody, clikgate.PaymentHelperOptions{Goal: "order_paid"})` (also `FromFlutterwave`, `FromMonnify`, `FromStripe`; `Payments.Confirm` for other gateways and refunds). Never pass browser or app data. See [payments.md](payments.md).
- **Identity token (path A):** `token, err := client.CreateIdentityToken(user.ID, clikgate.IdentityTokenOptions{})` (reads `CLIKGATE_IDENTITY_SECRET`; `IdentityTokenOptions{AppID: "app_…"}` with `CLIKGATE_IDENTITY_SECRETS`; `CustomerSince: &user.CreatedAt` for existing customers), returned as one extra field in the sign-in and "current user" responses. **Path B:** behind `clikgate.Middleware`, `inst := clikgate.InstallationFromContext(r.Context())`, then after your own sign-in check `client.IdentifyUser(ctx, clikgate.IdentifyOptions{Installation: inst, CustomerID: user.ID})` (skip it when `inst` is `nil`). Existing customers: `client.KnownCustomers.Import(ctx, customers)`, with a `[]clikgate.KnownCustomer` of `CustomerID` and optional `CustomerSince` (`"2024-03-02"`), in batches of 10,000.
- **Webhooks:** read the raw body (`io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))`), then `event, err := clikgate.VerifyWebhook(body, r.Header.Get(clikgate.SignatureHeader), os.Getenv("CLIKGATE_WEBHOOK_SECRET"))`. Answer `400` on an error and `200` otherwise; dedupe on `event.ID`. `event.Type` is a plain string (the `clikgate.EventType…` constants), and `event.AsGoalEvent()`, `event.AsReferral()` and the other `As…` accessors return `nil` for other families.
- **Uninstalls reported by your server and cart events:** `client.Installations.ReportUninstalled(ctx, installationID, clikgate.ReportPushResultParams{AppID: appID, Provider: clikgate.PushProviderAPNs})` when `clikgate.PushResultFromAPNs(status, body)` or `clikgate.PushResultFromFCM(code)` is `clikgate.PushResultUnregistered`; `client.Installations.ReportPushResults(ctx, items)` for the answers to `event.AsUninstallCheckRequest()`; `client.Carts.ReportEvents(ctx, …)`. The same rules as in Node apply.
- **Messages your server sends** (a flow's email and SMS, and push when Clikgate doesn't hold the push keys): `client.Messages`, with ready-made send functions in the package `connectors`; see [the steps](#messages-your-server-sends-email-sms-then-push-260) and the checked example below.
- **Serverless:** Go has no exit hooks. Use `clikgate.WithSendMode(clikgate.Sync)`, or call `client.Flush(ctx)` before the handler returns.
- **Private mode** works as in Node: fields that aren't allowed are refused before sending with a `PrivateModeFieldRejectedError`.
- **Links, Customer Trail, segments, referrals:** `client.Links.Create(ctx, clikgate.Params{"destination_url": …})`, `client.Customers.SetAttributes(ctx, user.ID, map[string]any{"plan": "gold"})`, `client.Segments.Members(segmentID, …)` and the rest in [api-surface.md](api-surface.md). Every method that calls the API takes a `context.Context` first and returns `(result, error)`.

### Messages your server sends (Go)

```go clikgate-check
package messages

import (
	"context"
	"os"

	"github.com/clikgate/clikgate-go"
	"github.com/clikgate/clikgate-go/connectors"
)

type Customer struct{ FirstName, Email, Phone, StopLink string }

// Start gives the client its functions and connects. client.Close(ctx) sends and answers the messages in hand.
func Start(client *clikgate.Client, find func(ctx context.Context, id string) (Customer, error)) error {
	m := client.Messages
	firstName := clikgate.MessageVariable{Name: "first_name", Description: "The customer's first name"}
	if err := m.SetVariables([]clikgate.MessageVariable{firstName}); err != nil {
		return err
	}
	m.OnValues(func(ctx context.Context, r clikgate.ValuesRequest) (map[string]any, error) {
		customer, err := find(ctx, r.CustomerID)
		return map[string]any{"first_name": customer.FirstName, "unsubscribe_url": customer.StopLink}, err
	})
	m.OnContact(func(ctx context.Context, r clikgate.ContactRequest) (any, error) {
		customer, err := find(ctx, r.CustomerID)
		if r.Channel == clikgate.ChannelSMS {
			return customer.Phone, err // with its country code
		}
		return customer.Email, err
	})

	email, err := connectors.SendGrid(connectors.SendGridOptions{
		APIKey: clikgate.SecretText(os.Getenv("SENDGRID_API_KEY")), FromEmail: "hello@shop.example", FromName: "Shop",
	})
	if err != nil {
		return err
	}
	if err := m.OnSend(clikgate.ChannelEmail, email); err != nil {
		return err
	}
	sms, err := connectors.Termii(connectors.TermiiOptions{
		APIKey: clikgate.SecretText(os.Getenv("TERMII_API_KEY")), Sender: "Shop", BaseURL: os.Getenv("TERMII_BASE_URL"),
	})
	if err != nil {
		return err
	}
	if err := m.OnSend(clikgate.ChannelSMS, sms); err != nil {
		return err
	}
	return m.Connect()
}
```

## Python, PHP, Java and .NET

These SDKs work like the Node SDK, in each language's own naming: one client, `goal()` that never throws, `goals.send()` that waits for the result, the click-ID middleware, payment helpers, identity tokens and webhook verification. Each SDK's README lists its methods and framework setup; follow it, and don't guess a method that isn't there.

### Python (`clikgate`)

```sh
pip install clikgate                # extras: "clikgate[django]", "clikgate[flask]", "clikgate[fastapi]"
```

```python
from decimal import Decimal
from clikgate import Clikgate

clikgate = Clikgate()  # reads CLIKGATE_API_KEY
clikgate.goal("account_opened", click_id=click_id, reference="APP-55231", value=Decimal("2000000"))
```

README: https://github.com/clikgate/clikgate-sdks/blob/main/server/python/README.md

### PHP (`clikgate/clikgate-php`) and Laravel (`clikgate/clikgate-laravel`)

```sh
composer require clikgate/clikgate-php
composer require clikgate/clikgate-laravel   # Laravel: provider, facade, `clikgate` middleware, queued sending
```

```php
$clikgate = new \Clikgate\Clikgate(); // reads CLIKGATE_API_KEY
$clikgate->goal('account_opened', ['clickId' => $clickId, 'reference' => 'APP-55231', 'value' => '2000000']);
```

In Laravel, use the facade: `Clikgate::goal(...)` from `Clikgate\Laravel\Facades\Clikgate`. READMEs: https://github.com/clikgate/clikgate-php and https://github.com/clikgate/clikgate-laravel

### Java and Kotlin (`com.clikgate:clikgate-java`)

```kotlin
implementation("com.clikgate:clikgate-java:2.5.0")
// Spring Boot 4 (Java 17+): implementation("com.clikgate:clikgate-spring-boot-starter:2.5.0")
// Servlet filter: implementation("com.clikgate:clikgate-servlet-jakarta:2.5.0") (or clikgate-servlet-javax)
```

Maven: `<groupId>com.clikgate</groupId>`, `<artifactId>clikgate-java</artifactId>` (or `clikgate-spring-boot-starter`), `<version>2.5.0</version>`.

```java
Clikgate clikgate = Clikgate.fromEnv(); // reads CLIKGATE_API_KEY
clikgate.goal("account_opened", Goal.builder().clickId(clickId).reference("APP-55231").value(new BigDecimal("2000000")).build());
```

With the Spring Boot starter, set `clikgate.api-key=${CLIKGATE_API_KEY}` and inject the `Clikgate` bean. READMEs: https://github.com/clikgate/clikgate-sdks/blob/main/server/java/README.md and https://github.com/clikgate/clikgate-sdks/blob/main/server/java-spring-boot-starter/README.md

### C# / .NET (`Clikgate`)

```sh
dotnet add package Clikgate
dotnet add package Clikgate.AspNetCore     # ASP.NET Core: AddClikgate(), UseClikgateClickId()
```

```csharp
using Clikgate;

var clikgate = new ClikgateClient(); // reads CLIKGATE_API_KEY
clikgate.Goal("account_opened", new GoalOptions { ClickId = clickId, Reference = "APP-55231", Value = 2_000_000m });
```

README: https://github.com/clikgate/clikgate-sdks/blob/main/server/dotnet/README.md

## Other languages: the HTTP API

```sh
curl https://api.clikgate.com/v1/goals/events \
  -H "Authorization: Bearer $CLIKGATE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"goal": "account_opened", "click_id": "clk_…", "reference": "APP-55231", "value": "2000000", "currency": "NGN"}'
```

- `goal` and `reference` are required. Clikgate dedupes `(goal, reference)`: resending returns `200` with the stored event, so retries never count twice. Correct a goal with a reversal, not by resending it with a different body.
- Optionally send an `Idempotency-Key` header: a random UUID per call, reused on that call's retries. Never derive it from the reference (Clikgate already dedupes the reference).
- Responses give the goal status, `counted`, `waiting`, `received` or `refused` (field `status`), `reason`, `goal_kind`, which is `standard` or `payment`, and `event_status`, the attribution state,, `value` as a decimal string (normal units) and `value_minor` as an integer (minor units, e.g. kobo). Read `value` for exact amounts; never parse it as a float. Ignore fields you don't know: new ones can appear.
- A Payment goal from the server: add `"provider"` (a key from `GET /v1/payment-gateways`, e.g. `"paystack"`) and the payment reference, with the confirmed `value` (required, above 0) and `click_id` (not `code`).
- Send `value` as a decimal **string** built from the language's exact type: Python `Decimal` (`format(d, "f")`), Java `BigDecimal.toPlainString()`, .NET `decimal.ToString(CultureInfo.InvariantCulture)`, PHP strings. Never use floats.
- Retry only network errors, `429` (honour `Retry-After`), `500`, `502`, `503` and `504`. Never retry other statuses.
- `422 unknown_goal` (the organisation turned off "Allow unknown goal names" and no goal or alias has this name; live keys only) and `422 goal_archived` in that mode are final: the error envelope also carries `status: "refused"`, `reason`, `counted: false` and `goal_kind: null`. The SDKs raise their invalid-request error with that code; for `unknown_goal` they log ``Goal `{name}` isn't set up in Clikgate`` only when debug logging is on. Never check names locally or cache the setting; the fix is setting the goal up in the dashboard.
- Batches: `POST /v1/goals/events/batch` with `{"events": [...]}` (at most 500).
- Reversals (refunds, cancellations): `POST /v1/goals/events/reverse` with `{"goal", "reference", "value"?}`.
- Identity tokens (path A, no network call): `base64url_nopad(HMAC_SHA256(CLIKGATE_IDENTITY_SECRET, customerId + "." + issuedAt)) + "." + issuedAt`, with UTF-8 bytes and `issuedAt` in whole Unix seconds. Python: `base64.urlsafe_b64encode(hmac.new(secret.encode(), f"{customer_id}.{issued}".encode(), hashlib.sha256).digest()).rstrip(b"=").decode() + f".{issued}"`. Run it on the server only. With the account date (version 2): `base64url_nopad(HMAC_SHA256(secret, "v2\n" + utf8_len(cid) + ":" + cid + "\n" + issuedAt + "\n" + customerSince)) + "." + issuedAt + "." + customerSince`, with `cid` in Unicode NFC and trimmed. Path B instead: `POST /v1/people/identify` with `{"app_id", "installation_id", "customer_id", "label"?, "customer_since"?}`. Existing customers: `POST /v1/known-customers/import` with `{"customers": [{"customer_id", "customer_since"?: "YYYY-MM-DD"}]}` (at most 10,000).
- Webhook signatures: header `Clikgate-Signature: t=<unix seconds>,v1=<hex>`. The hex is HMAC-SHA256 with the whole secret (including `whsec_`) as the key, over `"<t>." + raw body`. Compare in constant time, and reject timestamps more than 300 s away.
