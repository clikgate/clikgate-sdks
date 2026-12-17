# Server SDKs

Use a server SDK to send goals that happen on the backend (an account approved, a loan disbursed, an order paid), keep the click ID, verify Clikgate webhooks and manage links.

| Language | Package | Status |
|---|---|---|
| Node.js / TypeScript (Node 18+) | `@clikgate/node` {{versions.node}} | **available**: `npm install @clikgate/node` |
| Python | `clikgate` | **not available yet**: use the HTTP API below |
| PHP / Laravel | `clikgate/clikgate-php`, `clikgate/clikgate-laravel` | **not available yet**: use the HTTP API below |
| Java / Kotlin / Spring Boot | `com.clikgate:clikgate-java` | **not available yet**: use the HTTP API below |
| C# / .NET | `Clikgate` | **not available yet**: use the HTTP API below |

Don't add a dependency on a package marked "not available yet": it isn't published. Tell the user it is coming, and use the HTTP API.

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
- Answers to in-app question blocks: `questionAnswers.list(messageId)` and `questionAnswers.lookup(user.id)` (both auto-paging; `listPage` / `lookupPage` for one page), `summary(messageId)` (groups of 1 to 9 are `null`, "Fewer than 10"). Python `clikgate.question_answers.summary(message_id)`, PHP `$clikgate->questionAnswers->summary($messageId)`, Laravel `Clikgate::questionAnswers()->summary($messageId)`, Java `clikgate.questionAnswers().summary(messageId)`, .NET `await clikgate.QuestionAnswers.SummaryAsync(messageId)`.
- The other server SDKs have the same methods in their own naming: Python `clikgate.customers.set_attributes(...)`, `event.as_segment_membership()`; PHP `$clikgate->customers->setAttributes(...)`; Laravel `Clikgate::customers()`; Java `clikgate.customers().setAttributes(...)`; .NET `await clikgate.Customers.SetAttributesAsync(...)`, `event.AsSegmentMembership()`.

### Flows, website messages, discount codes and customer imports (2.2.0+)

Only when the user asks for it (flows and website messages need the plan that includes them). Flows and website messages are built in the dashboard; the server usually only adds people, reads results and handles the webhooks:

```ts
await clikgate.flows.addPeople(flowId, [user.id]);           // only live flows that start by hand; your own customer IDs, up to 10,000
await clikgate.flows.addSegment(flowId, segmentId);           // or everyone in a segment
await clikgate.flows.removePeople(flowId, [user.id]);         // removeEveryone(flowId) empties the flow
for await (const flow of clikgate.flows.list({ q: 'welcome', status: 'live' })) console.log(flow.name, flow.people_in_flow_text);
const results = await clikgate.flows.results(flowId, { from: '2026-12-01', to: '2026-12-16' }); // totals, reasons, trend, lift
const map = await clikgate.flows.performance(flowId);         // the flow map: people per step and per arrow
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
- The other server SDKs: Python `clikgate.flows.add_people(flow_id, [user.id])`, `event.as_flow_entry()`, `event.as_flow_action()`; PHP `$clikgate->flows->addPeople($flowId, [$user->id])`; Laravel `Clikgate::flows()->addPeople(...)`; Java `clikgate.flows().addPeople(flowId, List.of(user.getId()))`; .NET `await clikgate.Flows.AddPeopleAsync(flowId, new[] { user.Id })`, `event.AsFlowEntry()`, `event.AsFlowAction()`.

### Uninstalls reported by your server and cart events from your server (2.2.0+)

Only when the user asks for it. If the app's server already sends pushes with its own Apple push key and Firebase service account, it can report uninstalls itself, so Clikgate never needs the push keys or device tokens (the recommended route for uninstall tracking). Switch the route on in the dashboard (Connect › Apps › the app › Uninstall tracking and push) or from the server with the client's `installations.updateUninstallTracking`.

```ts
// Uninstall tracking on, reported by this server; Clikgate's own silent pushes off ('follow_keys': on while the app has push keys)
await clikgate.installations.updateUninstallTracking(appId, { enabled: true, serverReports: true, serverCheckRequests: true, clikgatePush: 'off' });
// Store the installation ID with each push token: req.clikgate.installation (or installationFromRequest(req))
// on the call where the app registers its token. No SDK method takes a device token.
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
- The other server SDKs: Python `clikgate.installations.report_uninstalled(installation_id, app_id=app_id, provider="apns")`, `update_uninstall_tracking(app_id, enabled=True, server_reports=True, clikgate_push="off")`, `report_push_results(...)`, `installations.push_result_from_apns(...)`, `event.as_uninstall_check_request()`, `clikgate.carts.report_events(...)`; PHP `$clikgate->installations->reportUninstalled(...)`, `updateUninstallTracking($appId, ['enabled' => true, 'serverReports' => true])`, `Installations::pushResultFromApns($status, $body)` (static), `$event->asUninstallCheckRequest()`, `$clikgate->carts->reportEvents(...)`; Laravel `Clikgate::installations()`, `Clikgate::carts()`; Java `clikgate.installations().reportUninstalled(...)`, `updateUninstallTracking(appId, UpdateUninstallTrackingParams.builder()…)`, `Installations.pushResultFromApns(...)`, `event.asUninstallCheckRequest()`, `clikgate.carts().reportEvents(ReportCartEventsParams.builder()…)`; .NET `await clikgate.Installations.ReportUninstalledAsync(...)`, `UpdateUninstallTrackingAsync(appId, new UpdateUninstallTrackingParams { … })`, `Installations.PushResultFromApns(...)`, `ev.AsUninstallCheckRequest()`, `await clikgate.Carts.ReportEventsAsync(...)`.

### Serverless and shutdown

In a serverless function, call `await clikgate.flush()` before returning, or use `new Clikgate({ sendMode: 'sync' })` with `await clikgate.goals.send(…)`.

### Private mode

The SDK reads the organisation's private-mode setting itself (`privateMode: 'auto'`, the default). When it is on, only `goal`, `clickId`, `code`, `reference`, `value`, `currency`, `provider`, `isFirst`, `occurredAt` and `consent` are sent. Anything else (`metadata`, emails, customer IDs) throws `PrivateModeFieldRejectedError` before sending. See [goals.md](goals.md).

### Links

`clikgate.links.create({ destination_url, og_title, og_image_url })`, `clikgate.links.update(id, …)` (check `result.applied`: a change can wait for a second approver), and `clikgate.links.list(…)` (async iterable; `{ metadata: { seller_id: 'sel_ada' } }` filters by the link's own metadata, sent as `metadata[seller_id]=sel_ada`, and the `api.analytics` methods take the same `metadata` filter). With a `cg_test_` key, links use `dev.ciz.to` and may only point to the destinations in [test-links.md](test-links.md).

## Other languages: the HTTP API (until their SDKs ship)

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
