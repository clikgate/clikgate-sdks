// The Node conformance runner (server/conformance/README.md, "Runner protocol").
// Starts the shared mock server, runs every case for language "node", and lets the mock judge each one.
//
//   node .test-dist/test/conformance/runner.js [--filter <substring>] [--verbose]

import { spawn, type ChildProcess } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { Clikgate, ClikgateError, EventType, RejectReason, DeliveryFailReason, formatValue, type DeliveryReport, type FillFormat, type FillVariable, type Message, type MessageChannel, type RichPush, type MessageValues, type MessageVariable, type MessagesOptions, type SendOutcome, type VariableStyle, type ReferrerLookup, type ReferralListParams, type ReferralCodeOwner, type ReferralCodeListParams, type ReferralCodeCreateParams, type ReferralCodeUpdateParams, type CustomerListParams, type CustomerFilters, type SegmentKind, type ImportRow, type FlowListParams, type PeriodParams, type FlowReportParams, type WebsiteMessageCreateParams, type WebsiteMessageUpdateParams, hashForAds, installationFromRequest, installations, type ReportPushResultParams, type ClikgatePushChoice, parseInstallationHeader, type Installation, type ClikgateOptions, type ErrorContext, type GoalOptions, type PaymentConfirmParams, type PaymentHelperOptions } from '../../src/index.js';

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
interface RunnerCase {
  id: string;
  description: string;
  client: Record<string, Json>;
  random: number[];
  now_ms: number;
  steps: Array<{ call: string; args: Record<string, Json> }>;
}

const here = dirname(fileURLToPath(import.meta.url));
// .test-dist/test/conformance → server/node → server/conformance
const mockPath = resolve(here, '..', '..', '..', '..', 'conformance', 'mock-server', 'server.mjs');
const argv = process.argv.slice(2);
const filter = argv.includes('--filter') ? argv[argv.indexOf('--filter') + 1] : undefined;
const verbose = argv.includes('--verbose');

for (const k of ['CLIKGATE_API_KEY', 'CLIKGATE_BASE_URL', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) delete process.env[k];

function startMock(): Promise<{ child: ChildProcess; base: string }> {
  return new Promise((ok, fail) => {
    const child = spawn(process.execPath, [mockPath, '--port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
    const rl = createInterface({ input: child.stdout! });
    rl.on('line', (line) => {
      const m = /^CLIKGATE_MOCK_READY (.*)$/.exec(line);
      if (m) ok({ child, base: `http://127.0.0.1:${(JSON.parse(m[1]!) as { port: number }).port}` });
    });
    child.once('exit', (code) => fail(new Error(`mock server exited with ${code}`)));
  });
}

async function control<T>(base: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${base}/__control${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`control ${path}: HTTP ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/** Decode the typed argument encodings of the case format. */
function decode(v: Json): unknown {
  if (Array.isArray(v)) return v.map(decode);
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    if (keys.length === 1) {
      const [k] = keys as [string];
      const x = v[k];
      if (k === '$decimal') return String(x); // Node has no decimal type: decimal strings
      if (k === '$float') return Number(x);
      if (k === '$bigint') return BigInt(String(x));
      if (k === '$datetime') return new Date(String(x));
      if (k === '$bytes_base64') return Buffer.from(String(x), 'base64');
    }
    return Object.fromEntries(Object.entries(v).map(([kk, vv]) => [kk, decode(vv)]));
  }
  return v;
}

/** `installation` is the raw header (a string) or a parsed installation (`{app_id, installation_id}`). */
function installationArg(v: unknown): string | Installation | undefined {
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return { appId: o.app_id as string, installationId: o.installation_id as string };
  }
  return v as string | undefined;
}

function referralParams(p: unknown): ReferralListParams {
  const q = (p ?? {}) as Record<string, unknown>;
  return {
    programId: q.program_id as string | undefined,
    referrerId: q.referrer_id as string | undefined,
    refereeCustomerId: q.referee_customer_id as string | undefined,
    status: q.status as string | undefined,
    from: q.from as Date | string | undefined,
    to: q.to as Date | string | undefined,
    limit: q.limit as number | undefined,
  };
}

const REFERRAL_CODE_KEYS: Record<string, string> = {
  program_id: 'programId',
  owner: 'owner',
  code: 'code',
  generate: 'generate',
  valid_from: 'validFrom',
  valid_until: 'validUntil',
  max_uses: 'maxUses',
  platforms: 'platforms',
  countries: 'countries',
  label: 'label',
  origin: 'origin',
  status: 'status',
  owner_type: 'ownerType',
  referrer_id: 'referrerId',
  partner_id: 'partnerId',
  q: 'q',
  limit: 'limit',
  starting_after: 'startingAfter',
  ending_before: 'endingBefore',
};
const REFERRAL_CODE_OWNER_KEYS: Record<string, string> = { type: 'type', customer_id: 'customerId', display_name: 'displayName', referrer_id: 'referrerId', partner_id: 'partnerId', name: 'name' };

/** Case params (canonical keys) → the camelCase option object; only the keys present, `null` kept. */
function referralCodeParams(p: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries((p ?? {}) as Record<string, unknown>)) {
    const key = REFERRAL_CODE_KEYS[k] ?? k;
    out[key] = k === 'owner' && v && typeof v === 'object' ? referralCodeOwner(v as Record<string, unknown>) : v;
  }
  return out;
}

function referralCodeOwner(o: Record<string, unknown>): ReferralCodeOwner {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [REFERRAL_CODE_OWNER_KEYS[k] ?? k, v])) as ReferralCodeOwner;
}

const CREATOR_KEYS: Record<string, string> = {
  status: 'status', partner_id: 'partnerId', reward_type: 'rewardType', limit: 'limit', starting_after: 'startingAfter', ending_before: 'endingBefore',
  search: 'search', group_id: 'groupId', display_name: 'displayName', email: 'email', handles: 'handles', code: 'code', send_invitation: 'sendInvitation',
  external_user_id: 'externalUserId', person_id: 'personId', reason_code: 'reasonCode', note: 'note', days: 'days', reference: 'reference', reason: 'reason',
  decision_mode: 'decisionMode', decision_timeout_days: 'decisionTimeoutDays', decision_timeout_action: 'decisionTimeoutAction', delivery_overdue_hours: 'deliveryOverdueHours',
  month: 'month', text: 'text', amount_minor: 'amountMinor',
};
/** Case params (canonical keys) → the camelCase option object; only the keys present. */
function creatorParams<T>(p: unknown): T {
  if (p === undefined) return undefined as T;
  return Object.fromEntries(Object.entries((p ?? {}) as Record<string, unknown>).map(([k, v]) => [CREATOR_KEYS[k] ?? k, v])) as T;
}

const CAMEL: Record<string, string> = { click_id: 'clickId', is_first: 'isFirst', occurred_at: 'occurredAt', kept_by: 'keptBy', browser_engine: 'browserEngine', hashed_email: 'hashedEmail', hashed_phone_e164: 'hashedPhoneE164', hashed_phone_digits: 'hashedPhoneDigits' };
function installationWire(i: Installation | null): Record<string, string> | null {
  return i ? { app_id: i.appId, installation_id: i.installationId } : null;
}

function goalOptions(args: Record<string, unknown>): GoalOptions {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === 'key' || k === 'goal') continue;
    out[CAMEL[k] ?? k] = v;
  }
  return out as unknown as GoalOptions;
}

const PAY_CAMEL: Record<string, string> = { amount_minor: 'amountMinor', occurred_at: 'occurredAt', click_id: 'clickId', customer_id: 'customerId' };
function confirmParams(args: Record<string, unknown>): PaymentConfirmParams {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) if (k !== 'idempotency_key') out[PAY_CAMEL[k] ?? k] = v;
  return out as unknown as PaymentConfirmParams;
}
function helperCall(client: Clikgate, a: Record<string, unknown>, send: boolean): unknown {
  const opts: PaymentHelperOptions = { goal: a.goal as string | undefined, clickId: a.click_id as string | undefined, customerId: a.customer_id as string | undefined };
  const p = client.payments;
  const g = a.gateway as string;
  const name = `${g[0]!.toUpperCase()}${g.slice(1)}` as 'Paystack' | 'Flutterwave' | 'Monnify' | 'Stripe';
  return send ? p[`from${name}`](a.response, opts) : { value: p[`buildFrom${name}`](a.response, opts) };
}

function serialiseError(err: unknown): Record<string, unknown> {
  if (err instanceof ClikgateError) {
    const e = err as ClikgateError & { retryAfter?: number | null; field?: string; index?: number | null };
    return {
      class: e.constructor.name,
      code: e.code,
      http_status: e.httpStatus,
      param: e.param,
      request_id: e.requestId,
      type: e.type,
      retry_after: e.retryAfter ?? null,
      field: e.field ?? null,
      index: e.index ?? null,
      allowed: (e as { allowed?: string[] | null }).allowed ?? null,
      doc_url: (e as { docUrl?: string | null }).docUrl ?? null,
      required_plan: (e as { requiredPlan?: string | null }).requiredPlan ?? null,
      limit: (e as { limit?: number | null }).limit ?? null,
      names: (e as { names?: string[] }).names ?? null,
      message: e.message,
    };
  }
  const e = err as Error;
  return { class: e?.constructor?.name ?? 'Error', code: null, message: String(e?.message ?? e) };
}

function fakeResponse(existing: string[]) {
  const headers = new Map<string, string[]>([['set-cookie', [...existing]]]);
  return {
    headers,
    getHeader: (n: string) => headers.get(n.toLowerCase()),
    setHeader: (n: string, v: string | string[]) => headers.set(n.toLowerCase(), Array.isArray(v) ? v : [v]),
  };
}

function messagesOptions(value: Json | undefined): MessagesOptions | undefined {
  if (!value) return undefined;
  const given = value as Record<string, Json>;
  return { ...(given.variable_style === undefined ? {} : { variableStyle: given.variable_style as VariableStyle }), ...(given.values_timeout_ms === undefined ? {} : { valuesTimeout: given.values_timeout_ms as number }) };
}

/** Registers the application a `messages.poll` or `messages.webhook` step describes, and notes what it gets. */
function messagesApp(client: Clikgate, a: Record<string, unknown>): { sent: unknown[]; values_calls: unknown[] } {
  const sent: unknown[] = [];
  const calls: unknown[] = [];
  type Behaviour = { return?: unknown; throw?: string; outcome?: { status: string; code?: string; retry_after_seconds?: number }; delay_ms?: number } | undefined;
  const act = async (b: Behaviour): Promise<unknown> => {
    if (b?.delay_ms) await new Promise((r) => setTimeout(r, b.delay_ms));
    if (b?.throw !== undefined) throw new Error(b.throw);
    return b?.outcome ? { status: b.outcome.status, code: b.outcome.code, retryAfterSeconds: b.outcome.retry_after_seconds } : b?.return;
  };
  if (a.values !== undefined) {
    client.messages.onValues(async (r) => {
      calls.push({ customer_id: r.customerId, needed: r.needed, channel: r.channel });
      return (await act(a.values as Behaviour)) as MessageValues;
    });
  }
  if (a.contact !== undefined) client.messages.onContact(() => act(a.contact as Behaviour));
  for (const channel of (a.channels as MessageChannel[] | undefined) ?? []) {
    client.messages.onSend(channel, (message) => {
      sent.push(messageWire(message as Message));
      return act(a.send as Behaviour);
    });
  }
  return { sent, values_calls: calls };
}

/** message.push.rich as wire JSON (SPEC 42.1): null for a plain push. */
function richWire(r: RichPush | null): Record<string, unknown> | null {
  if (r === null) return null;
  return { design_id: r.designId, version: r.version, variant: r.variant, group: r.group, template: r.template, android_data: r.androidData, values: r.values, expires_at: r.expiresAt };
}

function messageWire(m: Message): Record<string, unknown> {
  const content =
    m.channel === 'email'
      ? { subject: m.email.subject, from_name: m.email.fromName, html: m.email.html, text: m.email.text, provider_template_id: m.email.providerTemplateId, template_data: m.email.templateData, headers: m.email.headers }
      : m.channel === 'sms'
        ? m.sms
        : { app_id: m.push.appId, title: m.push.title, body: m.push.body, image_url: m.push.imageUrl, deep_link: m.push.deepLink, rich: richWire(m.push.rich) };
  return { id: m.id, channel: m.channel, customer_id: m.customerId, livemode: m.livemode, flow_id: m.flowId, step_id: m.stepId, purpose: m.purpose, expires_at: m.expiresAt, contact: m.contact, [m.channel]: content };
}

async function runCase(c: RunnerCase): Promise<Record<string, unknown>> {
  let now = c.now_ms;
  let draw = 0;
  const sleeps: number[] = [];
  const warnings: string[] = [];
  const logs: string[] = [];
  const onError: Array<Record<string, unknown>> = [];
  const cl = c.client;
  const log = (message: string, context?: Record<string, unknown>) => {
    logs.push(`${message} ${context ? JSON.stringify(context) : ''}`);
  };
  const options: ClikgateOptions = {
    apiKey: (cl.api_key as string | null) ?? undefined,
    baseUrl: cl.base_url as string,
    timeout: cl.timeout_ms as number,
    maxRetries: cl.max_retries as number,
    sendMode: cl.send_mode as 'background' | 'sync',
    privateMode: cl.private_mode as 'auto' | boolean,
    clickIdParam: (cl.click_id_param as string | null) ?? undefined,
    batchSize: cl.batch_size as number,
    flushInterval: cl.flush_interval_ms as number,
    maxQueueSize: cl.max_queue_size as number,
    shutdownHooks: false,
    messages: messagesOptions(cl.messages),
    logger: {
      warn: (m, ctx) => {
        if (ctx && typeof ctx.code === 'string') warnings.push(ctx.code);
        log(m, ctx);
      },
      error: log,
    },
    onError: (error: ClikgateError, ctx: ErrorContext) => {
      onError.push({ ...serialiseError(error), events: ctx.events, dropped: ctx.dropped, operation: ctx.operation });
    },
    clock: {
      now: () => now,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    },
    random: () => {
      const r = c.random[draw % c.random.length] ?? 0.5;
      draw += 1;
      return r;
    },
  };

  let client: Clikgate;
  try {
    client = new Clikgate(options);
  } catch (err) {
    return { language: 'node', construct_error: serialiseError(err), steps: [], sleeps_ms: sleeps, warnings, logs, on_error: onError };
  }

  const closing: Clikgate[] = [];
  const steps: Array<Record<string, unknown>> = [];
  for (const step of c.steps) {
    const a = decode(step.args) as Record<string, unknown>;
    const reqOpts = a.idempotency_key ? { idempotencyKey: a.idempotency_key as string } : {};
    try {
      let result: unknown = null;
      switch (step.call) {
        case 'client.mode':
          result = { value: client.mode };
          break;
        case 'goal':
          client.goal(a.key as string, goalOptions(a));
          break;
        case 'goals.send':
          result = await client.goals.send(a.key as string, goalOptions(a), reqOpts);
          break;
        case 'goals.send_batch':
          result = await client.goals.sendBatch((a.events as Array<Record<string, unknown>>).map((e) => ({ goal: e.goal as string, ...goalOptions(e) })));
          break;
        case 'goals.reverse':
          result = await client.goals.reverse(a.key as string, a.reference as string, { value: a.value as string | undefined, reason: a.reason as string | undefined });
          break;
        case 'flush':
          result = { value: await client.flush((a.timeout_ms as number | undefined) ?? 10_000) };
          break;
        case 'close':
          result = { value: await client.close((a.timeout_ms as number | undefined) ?? 10_000) };
          break;
        case 'new_process':
          closing.push(client);
          client = new Clikgate(options);
          break;
        case 'advance_clock':
          now += a.ms as number;
          break;
        case 'config.get':
          result = await client.config();
          break;
        case 'conversions.create':
          result = await client.conversions.create(a.params as Record<string, unknown>, reqOpts);
          break;
        case 'conversions.reverse':
          result = await client.conversions.reverse(a.id as string, (a.params as Record<string, unknown> | undefined) ?? {});
          break;
        case 'links.create':
          result = await client.links.create(a.params as Record<string, unknown>, reqOpts);
          break;
        case 'links.get':
          result = await client.links.get(a.id as string);
          break;
        case 'links.update':
          result = await client.links.update(a.id as string, a.params as Record<string, unknown>, reqOpts);
          break;
        case 'links.list':
          result = { items: await client.links.list((a.params as Record<string, unknown> | undefined) ?? {}).toArray((a.max_items as number | undefined) ?? undefined) };
          break;
        case 'links.list_page':
          result = await client.links.listPage((a.params as Record<string, unknown> | undefined) ?? {});
          break;
        case 'links.qr': {
          const { id, ...q } = a;
          const qr = await client.links.qr(id as string, q as Record<string, never>);
          result = { content_type: qr.contentType, bytes_length: qr.data.byteLength };
          break;
        }
        case 'clicks.get':
          result = await client.clicks.get(a.id as string);
          break;
        case 'webhooks.verify':
          result = client.webhooks.verify(a.raw_body as string, a.header as string, a.secret as string, { tolerance: a.tolerance as number, now: a.now as number });
          break;
        case 'webhooks.verify_any':
          result = client.webhooks.verifyAny(a.raw_body as string, a.header as string, a.secrets as string[], { tolerance: a.tolerance as number, now: a.now as number });
          break;
        case 'referrals.get_or_create_referrer':
          result = await client.referrals.getOrCreateReferrer(a.program_id as string, { customerId: a.customer_id as string, appId: a.app_id as string | undefined, displayName: a.display_name as string | undefined, code: a.code as string | undefined, externalCode: a.external_code as string | undefined }, reqOpts);
          break;
        case 'referrals.get_or_create_default_referrer':
          result = await client.referrals.getOrCreateDefaultReferrer({ customerId: a.customer_id as string, appId: a.app_id as string | undefined, displayName: a.display_name as string | undefined, code: a.code as string | undefined, externalCode: a.external_code as string | undefined }, reqOpts);
          break;
        case 'referrals.pause_program':
          result = await client.referrals.pauseProgram(a.id as string, reqOpts);
          break;
        case 'referrals.resume_program':
          result = await client.referrals.resumeProgram(a.id as string, reqOpts);
          break;
        case 'referrals.archive_program':
          result = await client.referrals.archiveProgram(a.id as string, reqOpts);
          break;
        case 'referrals.restore_program':
          result = await client.referrals.restoreProgram(a.id as string, reqOpts);
          break;
        case 'referrals.make_default_program':
          result = await client.referrals.makeDefaultProgram(a.id as string, { appId: a.app_id as string | undefined }, reqOpts);
          break;
        case 'referrals.get_referrer':
          result = await client.referrals.getReferrer(a.id as string);
          break;
        case 'referrals.find_referrer':
          result = await client.referrals.findReferrer(a.program_id as string, { customerId: a.customer_id, code: a.code } as ReferrerLookup);
          break;
        case 'referrals.get':
          result = await client.referrals.get(a.id as string);
          break;
        case 'referrals.list':
          result = { items: await client.referrals.list(referralParams(a.params)).toArray((a.max_items as number | undefined) ?? undefined) };
          break;
        case 'referrals.list_page':
          result = await client.referrals.listPage(referralParams(a.params));
          break;
        case 'referrals.qualify':
          result = await client.referrals.qualify(a.id as string, { reason: a.reason as string }, reqOpts);
          break;
        case 'referrals.disqualify':
          result = await client.referrals.disqualify(a.id as string, { reason: a.reason as string }, reqOpts);
          break;
        case 'referrals.complete_step':
          result = await client.referrals.completeStep(a.id as string, { goal: a.goal as string, occurredAt: a.occurred_at as Date | string, value: a.value as string | undefined, currency: a.currency as string | undefined }, reqOpts);
          break;
        case 'referrals.import_referrers':
          result = await client.referrals.importReferrers(
            a.program_id as string,
            (a.rows as Array<Record<string, string | undefined>>).map((r) => ({ customerId: r.customer_id as string, externalCode: r.external_code, displayName: r.display_name })),
            reqOpts,
          );
          break;
        case 'referrals.block_referrer':
          result = await client.referrals.blockReferrer(a.id as string, { reason: a.reason as string | undefined }, reqOpts);
          break;
        case 'referrals.unblock_referrer':
          result = await client.referrals.unblockReferrer(a.id as string, reqOpts);
          break;
        case 'referrals.update_referrer':
          result = await client.referrals.updateReferrer(a.id as string, { displayName: a.display_name as string | undefined, externalCode: a.external_code as string | null | undefined, attributes: a.attributes as Record<string, unknown> | undefined }, reqOpts);
          break;
        case 'privacy.create_request':
          result = await client.privacy.createRequest({ type: a.type as string, subjectType: a.subject_type as string, subjectId: a.subject_id as string, appId: a.app_id as string | undefined }, reqOpts);
          break;
        case 'privacy.get_request':
          result = await client.privacy.getRequest(a.id as string);
          break;
        case 'links.archive':
          result = await client.links.archive(a.id as string);
          break;
        case 'links.get_by_reference':
          result = await client.links.getByReference(a.reference as string);
          break;
        case 'links.pause':
          result = await client.links.pause(a.id as string, reqOpts);
          break;
        case 'links.resume':
          result = await client.links.resume(a.id as string, reqOpts);
          break;
        case 'people.get':
          result = await client.people.get(a.id as string);
          break;
        case 'people.set_label':
          result = await client.people.setLabel(a.id as string, a.label as string | null, reqOpts);
          break;
        case 'people.search':
          result = { items: await client.people.search(a.q as string).toArray((a.max_items as number | undefined) ?? undefined) };
          break;
        case 'people.search_page':
          result = await client.people.searchPage(a.q as string, { cursor: a.cursor as string | undefined, limit: a.limit as number | undefined });
          break;
        case 'installs.get_by_customer':
          result = await client.installs.getByCustomer(a.customer_id as string, { appId: a.app_id as string | undefined });
          break;
        case 'installs.get_by_installation':
          result = await client.installs.getByInstallation(a.installation_id as string, { appId: a.app_id as string | undefined });
          break;
        case 'codes.redeem':
          result = await client.codes.redeem(
            { externalId: a.external_id as string, code: a.code as string, channel: a.channel as string, appId: a.app_id as string | undefined, occurredAt: a.occurred_at as Date | undefined, metadata: a.metadata as Record<string, unknown> | undefined, subject: a.subject as { type: string } | undefined, agentId: a.agent_id as string | undefined, location: a.location as Record<string, string> | undefined },
            reqOpts,
          );
          break;
        case 'customers.get':
          result = await client.customers.get(a.customer_id as string, reqOpts);
          break;
        case 'customers.list': {
          const p = (a.params ?? {}) as Record<string, unknown>;
          result = { items: await client.customers.list(customerListParams(p)).toArray((a.max_items as number | undefined) ?? undefined) };
          break;
        }
        case 'customers.list_page': {
          const p = (a.params ?? {}) as Record<string, unknown>;
          result = await client.customers.listPage({ ...customerListParams(p), cursor: p.cursor as string | undefined }, reqOpts);
          break;
        }
        case 'customers.timeline':
          result = await client.customers.timeline(a.customer_id as string, { before: a.before as Date | string | undefined, limit: a.limit as number | undefined }, reqOpts);
          break;
        case 'customers.set_attributes':
          result = await client.customers.setAttributes(a.customer_id as string, a.attributes as Record<string, string | number | boolean | null>, reqOpts);
          break;
        case 'customers.delete':
          result = await client.customers.delete(a.customer_id as string, reqOpts);
          break;
        case 'customers.get_deletion':
          result = await client.customers.getDeletion(a.id as string);
          break;
        case 'segments.list':
          result = await client.segments.list();
          break;
        case 'segments.get':
          result = await client.segments.get(a.id as string);
          break;
        case 'segments.create':
          result = await client.segments.create({ name: a.name as string, rules: a.rules as Record<string, unknown> | undefined, description: a.description as string | undefined, kind: a.kind as SegmentKind | undefined }, reqOpts);
          break;
        case 'segments.update': {
          const params: Record<string, unknown> = {};
          for (const k of ['name', 'description', 'rules']) if (k in a) params[k] = a[k];
          result = await client.segments.update(a.id as string, params, reqOpts);
          break;
        }
        case 'segments.delete':
          await client.segments.delete(a.id as string);
          result = null;
          break;
        case 'segments.members':
          result = { items: await client.segments.members(a.id as string, { limit: a.limit as number | undefined }).toArray((a.max_items as number | undefined) ?? undefined) };
          break;
        case 'segments.members_page':
          result = await client.segments.membersPage(a.id as string, { limit: a.limit as number | undefined, startingAfter: a.starting_after as string | undefined });
          break;
        case 'segments.summary':
          result = await client.segments.summary(a.id as string);
          break;
        case 'segments.add_members':
          result = await client.segments.addMembers(a.id as string, a.customer_ids as string[], reqOpts);
          break;
        case 'segments.remove_members':
          result = await client.segments.removeMembers(a.id as string, a.customer_ids as string[], reqOpts);
          break;
        case 'customers.set_tags':
          result = await client.customers.setTags(a.customer_id as string, { add: a.add as string[] | undefined, remove: a.remove as string[] | undefined }, reqOpts);
          break;
        case 'customers.export': {
          const p = (a.params ?? {}) as Record<string, unknown>;
          result = { value: await client.customers.export({ customerId: p.customer_id as string | undefined, filters: p.filters as CustomerFilters | undefined, viewId: p.view_id as string | undefined, columns: p.columns as string[] | undefined }, reqOpts) };
          break;
        }
        case 'question_answers.list':
          result = { items: await client.questionAnswers.list(a.message_id as string, { questionId: a.question_id as string | undefined, limit: a.limit as number | undefined }).toArray((a.max_items as number | undefined) ?? undefined) };
          break;
        case 'question_answers.list_page':
          result = await client.questionAnswers.listPage(a.message_id as string, { questionId: a.question_id as string | undefined, limit: a.limit as number | undefined, startingAfter: a.starting_after as string | undefined });
          break;
        case 'question_answers.lookup':
          result = { items: await client.questionAnswers.lookup(a.customer_id as string, { messageId: a.message_id as string | undefined, limit: a.limit as number | undefined }).toArray((a.max_items as number | undefined) ?? undefined) };
          break;
        case 'question_answers.lookup_page':
          result = await client.questionAnswers.lookupPage(a.customer_id as string, { messageId: a.message_id as string | undefined, limit: a.limit as number | undefined, startingAfter: a.starting_after as string | undefined }, reqOpts);
          break;
        case 'customers.list_tags':
          result = await client.customers.listTags();
          break;
        case 'question_answers.summary':
          result = await client.questionAnswers.summary(a.message_id as string);
          break;
        case 'question_answers.export':
          result = { value: await client.questionAnswers.export(a.message_id as string) };
          break;
        case 'webhooks.typed': {
          const event = client.webhooks.verify(a.raw_body as string, a.header as string, a.secret as string, { tolerance: a.tolerance as number, now: a.now as number });
          const as: Record<string, () => unknown> = {
            referral: () => event.asReferral(),
            referrer: () => event.asReferrer(),
            goal_event: () => event.asGoalEvent(),
            install: () => event.asInstall(),
            payment: () => event.asPayment(),
            conversion: () => event.asConversion(),
            device_change: () => event.asDeviceChange(),
            already_referred: () => event.asAlreadyReferred(),
            customer_status_change: () => event.asCustomerStatusChange(),
            segment_membership: () => event.asSegmentMembership(),
            flow_entry: () => event.asFlowEntry(),
            flow_conversion: () => event.asFlowConversion(),
            flow_step_failure: () => event.asFlowStepFailure(),
            flow_action: () => event.asFlowAction(),
            uninstall_check_request: () => event.asUninstallCheckRequest(),
            push_credential: () => event.asPushCredential(),
            send_request_failure: () => event.asSendRequestFailure(),
            creator_reward: () => event.asCreatorReward(),
            creator_commission: () => event.asCreatorCommission(),
            creator: () => event.asCreator(),
            creator_user_link: () => event.asCreatorUserLink(),
            creator_milestone: () => event.asCreatorMilestone(),
          };
          result = (as[a.as as string] ?? (() => { throw new Error(`unknown accessor ${String(a.as)}`); }))();
          break;
        }
        case 'flows.list': {
          const p = (a.params ?? {}) as Record<string, unknown>;
          result = { items: await client.flows.list(flowListParams(p)).toArray((a.max_items as number | undefined) ?? undefined) };
          break;
        }
        case 'flows.list_page': {
          const p = (a.params ?? {}) as Record<string, unknown>;
          result = await client.flows.listPage({ ...flowListParams(p), startingAfter: p.starting_after as string | undefined, endingBefore: p.ending_before as string | undefined }, reqOpts);
          break;
        }
        case 'flows.get':
          result = await client.flows.get(a.flow_id as string, reqOpts);
          break;
        case 'flows.archive':
          result = await client.flows.archive(a.flow_id as string, reqOpts);
          break;
        case 'flows.approve':
          result = await client.flows.approve(a.flow_id as string, reqOpts);
          break;
        case 'flows.pause':
          result = await client.flows.pause(a.flow_id as string, reqOpts);
          break;
        case 'flows.resume':
          result = await client.flows.resume(a.flow_id as string, reqOpts);
          break;
        case 'flows.duplicate':
          result = await client.flows.duplicate(a.flow_id as string, reqOpts);
          break;
        case 'flows.versions':
          result = await client.flows.versions(a.flow_id as string, reqOpts);
          break;
        case 'flows.create': {
          const p = (a.params ?? {}) as Record<string, unknown>;
          result = await client.flows.create({ name: p.name as string, description: p.description as string | null | undefined, definition: p.definition as Record<string, unknown> | undefined, templateKey: p.template_key as string | undefined }, reqOpts);
          break;
        }
        case 'flows.update': {
          const p = (a.params ?? {}) as Record<string, unknown>;
          result = await client.flows.update(a.flow_id as string, { name: p.name as string | undefined, description: p.description as string | null | undefined, definition: p.definition as Record<string, unknown> | undefined, canvas: p.canvas as Record<string, unknown> | undefined }, reqOpts);
          break;
        }
        case 'flows.check':
        case 'flows.publish': {
          const p = (a.params ?? {}) as Record<string, unknown>;
          const params = { movePolicy: p.move_policy as string | undefined, note: p.note as string | undefined };
          result = step.call === 'flows.check' ? await client.flows.check(a.flow_id as string, params, reqOpts) : await client.flows.publish(a.flow_id as string, params, reqOpts);
          break;
        }
        case 'flows.reject':
          result = await client.flows.reject(a.flow_id as string, a.reason as string, reqOpts);
          break;
        case 'flows.get_version':
          result = await client.flows.getVersion(a.flow_id as string, a.version_id as string, reqOpts);
          break;
        case 'flows.restore_version':
          result = await client.flows.restoreVersion(a.flow_id as string, a.version_id as string, reqOpts);
          break;
        case 'flows.add_people':
          result = await client.flows.addPeople(a.flow_id as string, a.customer_ids as string[], reqOpts);
          break;
        case 'flows.remove_people':
          result = await client.flows.removePeople(a.flow_id as string, a.customer_ids as string[], reqOpts);
          break;
        case 'flows.add_segment':
          result = await client.flows.addSegment(a.flow_id as string, a.segment_id as string, reqOpts);
          break;
        case 'flows.remove_everyone':
          result = await client.flows.removeEveryone(a.flow_id as string, reqOpts);
          break;
        case 'flows.results':
        case 'flows.performance': {
          const p = (a.params ?? {}) as Record<string, unknown>;
          const params = { versionId: p.version_id as string | undefined, from: p.from as string | undefined, to: p.to as string | undefined };
          result = step.call === 'flows.results' ? await client.flows.results(a.flow_id as string, params, reqOpts) : await client.flows.performance(a.flow_id as string, params, reqOpts);
          break;
        }
        case 'flows.ab_tests':
          result = await client.flows.abTests(a.flow_id as string, flowReportParams(a.params), reqOpts);
          break;
        case 'flows.ab_test_breakdown':
          result = await client.flows.abTestBreakdown(a.flow_id as string, a.step_id as string, a.category as string, reqOpts, { versionId: ((a.params ?? {}) as Record<string, unknown>).version_id as string | undefined });
          break;
        case 'flows.pick_ab_test_winner':
          result = await client.flows.pickAbTestWinner(a.flow_id as string, a.step_id as string, a.path_key as string, reqOpts);
          break;
        case 'flows.breakdown':
          result = await client.flows.breakdown(a.flow_id as string, a.category as string, flowReportParams(a.params), reqOpts);
          break;
        case 'flows.export': {
          const p = (a.params ?? {}) as Record<string, unknown>;
          result = { value: await client.flows.export(a.flow_id as string, { report: p.report as string | undefined, versionId: p.version_id as string | undefined, from: p.from as string | undefined, to: p.to as string | undefined }, reqOpts) };
          break;
        }
        case 'website_messages.list': {
          const p = (a.params ?? {}) as Record<string, unknown>;
          result = { items: await client.websiteMessages.list({ status: p.status as string | undefined, q: p.q as string | undefined, limit: p.limit as number | undefined }).toArray((a.max_items as number | undefined) ?? undefined) };
          break;
        }
        case 'website_messages.list_page': {
          const p = (a.params ?? {}) as Record<string, unknown>;
          result = await client.websiteMessages.listPage({ status: p.status as string | undefined, q: p.q as string | undefined, limit: p.limit as number | undefined, startingAfter: p.starting_after as string | undefined, endingBefore: p.ending_before as string | undefined }, reqOpts);
          break;
        }
        case 'website_messages.get':
        case 'website_messages.archive':
        case 'website_messages.versions':
        case 'website_messages.checks':
        case 'website_messages.publish':
        case 'website_messages.approve':
        case 'website_messages.pause':
        case 'website_messages.end':
        case 'website_messages.duplicate': {
          const wm = client.websiteMessages;
          const id = a.message_id as string;
          const calls: Record<string, () => Promise<unknown>> = {
            get: () => wm.get(id, reqOpts),
            archive: () => wm.archive(id, reqOpts),
            versions: () => wm.versions(id, reqOpts),
            checks: () => wm.checks(id, reqOpts),
            publish: () => wm.publish(id, reqOpts),
            approve: () => wm.approve(id, reqOpts),
            pause: () => wm.pause(id, reqOpts),
            end: () => wm.end(id, reqOpts),
            duplicate: () => wm.duplicate(id, reqOpts),
          };
          result = await calls[step.call.slice('website_messages.'.length)]!();
          break;
        }
        case 'website_messages.create':
          result = await client.websiteMessages.create(websiteMessageParams(a.params) as WebsiteMessageCreateParams, reqOpts);
          break;
        case 'website_messages.update':
          result = await client.websiteMessages.update(a.message_id as string, websiteMessageParams(a.params), reqOpts);
          break;
        case 'website_messages.reject':
          result = await client.websiteMessages.reject(a.message_id as string, a.reason as string, reqOpts);
          break;
        case 'website_messages.pick_winner':
          result = await client.websiteMessages.pickWinner(a.message_id as string, a.variant as string, reqOpts);
          break;
        case 'website_messages.results':
          result = await client.websiteMessages.results(a.message_id as string, periodParams(a.params), reqOpts);
          break;
        case 'website_messages.ab_breakdown':
          result = await client.websiteMessages.abBreakdown(a.message_id as string, a.category as string, periodParams(a.params), reqOpts);
          break;
        case 'creator_programme.list_earnings':
          result = { items: await client.creatorProgramme.listEarnings(a.program_id as string, creatorParams(a.params), reqOpts).toArray((a.max_items as number | undefined) ?? undefined) };
          break;
        case 'creator_programme.list_earnings_page':
          result = await client.creatorProgramme.listEarningsPage(a.program_id as string, creatorParams(a.params), reqOpts);
          break;
        case 'creator_programme.list_creators':
          result = { items: await client.creatorProgramme.listCreators(a.program_id as string, creatorParams(a.params), reqOpts).toArray((a.max_items as number | undefined) ?? undefined) };
          break;
        case 'creator_programme.list_creators_page':
          result = await client.creatorProgramme.listCreatorsPage(a.program_id as string, creatorParams(a.params), reqOpts);
          break;
        case 'creator_programme.get_creator':
          result = await client.creatorProgramme.getCreator(a.program_id as string, a.partner_id as string, reqOpts);
          break;
        case 'creator_programme.add_creator':
          result = await client.creatorProgramme.addCreator(a.program_id as string, creatorParams(a.params), reqOpts);
          break;
        case 'creator_programme.approve':
          result = await client.creatorProgramme.approve(a.program_id as string, a.earning_id as string, reqOpts);
          break;
        case 'creator_programme.reject':
          result = await client.creatorProgramme.reject(a.program_id as string, a.earning_id as string, creatorParams(a.params), reqOpts);
          break;
        case 'creator_programme.hold':
          result = await client.creatorProgramme.hold(a.program_id as string, a.earning_id as string, creatorParams(a.params), reqOpts);
          break;
        case 'creator_programme.reverse':
          result = await client.creatorProgramme.reverse(a.program_id as string, a.earning_id as string, creatorParams(a.params), reqOpts);
          break;
        case 'creator_programme.mark_delivered':
          result = await client.creatorProgramme.markDelivered(a.program_id as string, a.earning_id as string, creatorParams(a.params), reqOpts);
          break;
        case 'creator_programme.mark_delivery_failed':
          result = await client.creatorProgramme.markDeliveryFailed(a.program_id as string, a.earning_id as string, creatorParams(a.params), reqOpts);
          break;
        case 'creator_programme.retry_delivery':
          result = await client.creatorProgramme.retryDelivery(a.program_id as string, a.earning_id as string, reqOpts);
          break;
        case 'creator_programme.mark_given':
          result = await client.creatorProgramme.markGiven(a.program_id as string, a.earning_id as string, creatorParams(a.params), reqOpts);
          break;
        case 'creator_programme.link_user':
          result = await client.creatorProgramme.linkUser(a.program_id as string, a.partner_id as string, creatorParams(a.params), reqOpts);
          break;
        case 'creator_programme.unlink_user':
          result = await client.creatorProgramme.unlinkUser(a.program_id as string, a.partner_id as string, reqOpts);
          break;
        case 'creator_programme.add_statement_adjustment':
          result = await client.creatorProgramme.addStatementAdjustment(a.program_id as string, a.partner_id as string, creatorParams(a.params), reqOpts);
          break;
        case 'creator_programme.get_linked_user':
          result = await client.creatorProgramme.getLinkedUser(a.program_id as string, a.partner_id as string, reqOpts);
          break;
        case 'creator_programme.list_statement_adjustments':
          result = await client.creatorProgramme.listStatementAdjustments(a.program_id as string, a.partner_id as string, a.month as string, reqOpts);
          break;
        case 'creator_programme.get_decision_settings':
          result = await client.creatorProgramme.getDecisionSettings(a.program_id as string, reqOpts);
          break;
        case 'creator_programme.update_decision_settings':
          result = await client.creatorProgramme.updateDecisionSettings(a.program_id as string, creatorParams(a.params), reqOpts);
          break;
        case 'creator_programme.get_milestones':
          result = await client.creatorProgramme.getMilestones(a.program_id as string, reqOpts);
          break;
        case 'creator_programme.update_milestones':
          result = await client.creatorProgramme.updateMilestones(a.program_id as string, (a.milestones ?? undefined) as never, reqOpts);
          break;
        case 'creator_programme.create_test_reward':
          result = await client.creatorProgramme.createTestReward(a.program_id as string, reqOpts);
          break;
        case 'creator_programme.reason_codes':
          result = { reject: Object.values(RejectReason), delivery_failed: Object.values(DeliveryFailReason) };
          break;
        case 'referral_codes.create':
          result = await client.referralCodes.create(referralCodeParams(a.params) as unknown as ReferralCodeCreateParams, reqOpts);
          break;
        case 'referral_codes.list':
          result = { items: await client.referralCodes.list(referralCodeParams(a.params) as ReferralCodeListParams, reqOpts).toArray((a.max_items as number | undefined) ?? undefined) };
          break;
        case 'referral_codes.list_page':
          result = await client.referralCodes.listPage(referralCodeParams(a.params) as ReferralCodeListParams, reqOpts);
          break;
        case 'referral_codes.get':
          result = await client.referralCodes.get(a.code_id as string, reqOpts);
          break;
        case 'referral_codes.update':
          result = await client.referralCodes.update(a.code_id as string, referralCodeParams(a.params) as ReferralCodeUpdateParams, reqOpts);
          break;
        case 'referral_codes.disable':
          result = await client.referralCodes.disable(a.code_id as string, reqOpts);
          break;
        case 'referral_codes.enable':
          result = await client.referralCodes.enable(a.code_id as string, reqOpts);
          break;
        case 'referral_codes.check':
          result = await client.referralCodes.check(a.code as string, reqOpts);
          break;
        case 'referral_codes.suggest':
          result = await client.referralCodes.suggest(reqOpts);
          break;
        case 'discount_code_lists.list':
          result = await client.discountCodeLists.list(reqOpts);
          break;
        case 'discount_code_lists.get':
          result = await client.discountCodeLists.get(a.list_id as string, reqOpts);
          break;
        case 'discount_code_lists.delete':
          await client.discountCodeLists.delete(a.list_id as string, reqOpts);
          result = null;
          break;
        case 'discount_code_lists.create': {
          const p = (a.params ?? {}) as Record<string, unknown>;
          result = await client.discountCodeLists.create({ name: p.name as string, lowCodesAlert: p.low_codes_alert as number | undefined }, reqOpts);
          break;
        }
        case 'discount_code_lists.update': {
          const p = (a.params ?? {}) as Record<string, unknown>;
          result = await client.discountCodeLists.update(a.list_id as string, { name: p.name as string | undefined, lowCodesAlert: p.low_codes_alert as number | undefined }, reqOpts);
          break;
        }
        case 'discount_code_lists.add_codes':
          result = await client.discountCodeLists.addCodes(a.list_id as string, a.codes as string[], reqOpts);
          break;
        case 'customer_imports.import_rows':
          result = await client.customerImports.importRows(a.rows as ImportRow[], reqOpts);
          break;
        case 'customer_imports.list':
          result = await client.customerImports.list(reqOpts);
          break;
        case 'customer_imports.get':
          result = await client.customerImports.get(a.import_id as string, reqOpts);
          break;
        case 'webhooks.event_types':
          result = { value: Object.values(EventType).sort() };
          break;
        case 'click_ids.is_valid':
          result = { value: client.clickIds.isValid(a.id) };
          break;
        case 'click_ids.from_request': {
          const r = a.request as { url: string; headers: Record<string, string> };
          result = { value: client.clickIds.fromRequest({ url: r.url, headers: r.headers }, { consent: a.consent as boolean | undefined }) };
          break;
        }
        case 'click_ids.cookie_header':
          result = { value: client.clickIds.cookieHeader(a.id as string, { days: a.days as number | undefined, secure: a.secure as boolean | undefined, domain: a.domain as string | undefined }) };
          break;
        case 'click_ids.persist': {
          const res = fakeResponse((a.existing_set_cookie as string[] | undefined) ?? []);
          client.clickIds.persist(res, a.id as string, { days: a.days as number | undefined, secure: a.secure as boolean | undefined, domain: a.domain as string | undefined, consent: a.consent as boolean | undefined });
          result = { set_cookie: res.headers.get('set-cookie') };
          break;
        }
        case 'click_ids.context': {
          const r = a.request as { url: string; headers: Record<string, string> };
          const ctx = client.clickIds.context({ url: r.url, headers: r.headers }, { consent: a.consent as boolean | undefined });
          result = { click_id: ctx.clickId, kept_by: ctx.keptBy, browser_engine: ctx.browserEngine, platform: ctx.platform };
          break;
        }
        case 'click_ids.keep': {
          const r = a.request as { method: string; url: string; headers: Record<string, string>; body?: string };
          const route = client.clickIds.keepRoute({ days: a.days as number | undefined, secure: a.secure as boolean | undefined, domain: a.domain as string | undefined });
          const hasBody = r.body !== undefined && r.body !== '' && r.method !== 'GET' && r.method !== 'HEAD';
          const res = await route(new Request(r.url, { method: r.method, headers: r.headers, body: hasBody ? r.body : undefined }));
          const out: Record<string, unknown> = {
            status: res.status,
            cache_control: res.headers.get('cache-control'),
            set_cookie: res.headers.getSetCookie(),
            body: await res.text(),
            location: res.headers.get('location'),
          };
          if (res.headers.has('allow')) out.allow = res.headers.get('allow');
          result = out;
          break;
        }
        case 'installations.report_uninstalled':
          result = await client.installations.reportUninstalled(a.installation_id as string, pushParams(a), reqOpts);
          break;
        case 'installations.report_still_installed':
          result = await client.installations.reportStillInstalled(a.installation_id as string, pushParams(a), reqOpts);
          break;
        case 'installations.report_no_push_token':
          result = await client.installations.reportNoPushToken(a.installation_id as string, { appId: a.app_id as string, observedAt: a.observed_at as Date | string | undefined, checkRequestId: a.check_request_id as string | undefined }, reqOpts);
          break;
        case 'installations.report_push_results':
          result = await client.installations.reportPushResults((a.items as Array<Record<string, unknown>>).map((i) => ({ ...pushParams(i), installationId: i.installation_id as string, result: i.result as string })), reqOpts);
          break;
        case 'installations.get_check_request':
          result = await client.installations.getCheckRequest(a.request_id as string, reqOpts);
          break;
        case 'installations.get_uninstall_tracking':
          result = await client.installations.getUninstallTracking(a.app_id as string, reqOpts);
          break;
        case 'installations.update_uninstall_tracking':
          result = await client.installations.updateUninstallTracking(a.app_id as string, { enabled: a.enabled as boolean | undefined, serverReports: a.server_reports as boolean | undefined, serverCheckRequests: a.server_check_requests as boolean | undefined, clikgatePush: a.clikgate_push as ClikgatePushChoice | undefined }, reqOpts);
          break;
        case 'push.get_sending_status':
          result = await client.push.getSendingStatus(a.app_id as string, reqOpts);
          break;
        case 'push.update_sending':
          result = await client.push.updateSending(a.app_id as string, { clikgateSends: a.clikgate_sends as boolean | undefined }, reqOpts);
          break;
        case 'push.set_apns_credentials':
          result = await client.push.setApnsCredentials(a.app_id as string, { keyId: a.key_id as string, teamId: a.team_id as string, topic: a.topic as string, p8: a.p8 as string, environment: a.environment as string | undefined }, reqOpts);
          break;
        case 'push.set_fcm_credentials':
          result = await client.push.setFcmCredentials(a.app_id as string, { projectId: a.project_id as string, serviceAccountJson: a.service_account_json as string | Record<string, unknown> }, reqOpts);
          break;
        case 'push.list_credentials':
          result = await client.push.listCredentials(a.app_id as string, reqOpts);
          break;
        case 'push.delete_credentials':
          await client.push.deleteCredentials(a.app_id as string, a.provider as string, reqOpts);
          result = null;
          break;
        case 'push.test_credentials':
          result = await client.push.testCredentials(a.app_id as string, { provider: a.provider as string, token: a.token as string, validateOnly: a.validate_only as boolean | undefined }, reqOpts);
          break;
        case 'flows.push_results':
          result = await client.flows.pushResults(a.flow_id as string, { stepId: a.step_id as string | undefined }, reqOpts);
          break;
        case 'installations.push_result_from_apns':
          result = { value: installations.pushResultFromApns(a.status as number, a.body as string | Record<string, unknown> | null | undefined) };
          break;
        case 'installations.push_result_from_fcm':
          result = { value: client.installations.pushResultFromFcm(a.error as string | Record<string, unknown> | null | undefined) };
          break;
        case 'carts.report_events':
          result = await client.carts.reportEvents(
            {
              customerId: a.customer_id as string | undefined,
              clickId: a.click_id as string | undefined,
              consent: a.consent as Record<string, unknown> | undefined,
              events: (a.events as Array<Record<string, unknown>>).map((e) => ({
                eventId: e.event_id as string,
                type: e.type as string,
                productId: e.product_id as string | null | undefined,
                quantity: e.quantity as number | null | undefined,
                unitAmountMinor: e.unit_amount_minor as number | null | undefined,
                currency: e.currency as string | null | undefined,
                occurredAt: e.occurred_at as Date | string | null | undefined,
              })),
            },
            reqOpts,
          );
          break;
        case 'installations.parse_header':
          result = { value: installationWire(parseInstallationHeader(a.value)) };
          break;
        case 'installations.from_request': {
          const r = a.request as { url: string; headers: Record<string, string> };
          result = { value: installationWire(installationFromRequest({ headers: r.headers })) };
          break;
        }
        case 'click_ids.from_payment_metadata':
          result = { value: client.clickIds.fromPaymentMetadata(a.payload) };
          break;
        case 'hash_for_ads': {
          const h = hashForAds({ email: a.email as string | undefined, phone: a.phone as string | undefined });
          result = Object.fromEntries(
            ([['hashed_email', h.hashedEmail], ['hashed_phone_e164', h.hashedPhoneE164], ['hashed_phone_digits', h.hashedPhoneDigits]] as const).filter(([, v]) => v !== undefined),
          );
          break;
        }
        case 'identify_user':
          result = await client.identifyUser(
            {
              clickId: a.click_id as string | undefined,
              installation: installationArg(a.installation),
              appId: a.app_id as string | undefined,
              installationId: a.installation_id as string | undefined,
              customerId: a.customer_id as string | undefined,
              label: a.label as string | undefined,
            },
            reqOpts,
          );
          break;
        case 'payments.confirm':
          result = await client.payments.confirm(confirmParams(a), reqOpts);
          break;
        case 'payments.from':
          result = await helperCall(client, a, true);
          break;
        case 'payments.build':
          result = helperCall(client, a, false);
          break;
        case 'money.format':
          result = {
            value: formatValue(a.value as string, () => {
              warnings.push('inexact_number');
            }),
          };
          break;
        case 'messages.fill':
          result = { value: client.messages.fill(a.content as string, a.values as MessageValues, { format: a.format as FillFormat, variables: a.variables as FillVariable[] | undefined, style: a.style as VariableStyle | undefined }) };
          break;
        case 'messages.set_variables':
          client.messages.setVariables(a.variables as MessageVariable[]);
          break;
        case 'messages.declare':
          result = await client.messages.declare();
          break;
        case 'messages.opt_out':
        case 'messages.opt_in':
          result = await client.messages[step.call === 'messages.opt_in' ? 'optIn' : 'optOut'](a.customer_id as string, a.channel as MessageChannel, { at: a.at as Date | string | undefined });
          break;
        case 'messages.report_opt_outs':
          result = await client.messages.reportOptOuts((a.opt_outs as Array<Record<string, unknown>>).map((o) => ({ customerId: o.customer_id as string, channel: o.channel as MessageChannel, optedOut: o.opted_out as boolean | undefined, at: o.at as string | undefined })));
          break;
        case 'messages.get_opt_outs':
          result = await client.messages.getOptOuts(a.customer_id as string);
          break;
        case 'messages.report_delivery':
          result = await client.messages.reportDelivery(a.reports as DeliveryReport[]);
          break;
        case 'messages.start':
          result = await client.messages.start(a.id as string, a.lease_id as string, a.attempt_id as string | undefined);
          break;
        case 'messages.result':
          result = await client.messages.result(a.id as string, a.lease_id as string, { status: a.status, code: a.code, retryAfterSeconds: a.retry_after_seconds } as SendOutcome, a.attempt_id as string | undefined);
          break;
        case 'messages.poll': {
          const app = messagesApp(client, a);
          await client.messages.pollOnce();
          result = app;
          break;
        }
        case 'messages.webhook': {
          const app = messagesApp(client, a);
          const method = (a.method as string | undefined) ?? 'POST';
          const request = new Request('http://localhost/clikgate/messages', { method, headers: a.headers as Record<string, string>, ...(method === 'GET' ? {} : { body: a.raw_body as string }) });
          const response = await client.messages.handler({ secret: (a.secret ?? '') as string | string[] })(request);
          const text = await response.text();
          result = { status: response.status, body: text === '' ? null : (JSON.parse(text) as unknown), ...app };
          break;
        }
        default:
          throw new Error(`runner: unknown call ${step.call}`);
      }
      steps.push({ result: result === undefined ? null : JSON.parse(JSON.stringify(result, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))) });
    } catch (err) {
      steps.push({ error: serialiseError(err) });
    }
  }
  const outcome = { language: 'node', steps, sleeps_ms: sleeps, warnings, logs, on_error: onError };
  (outcome as Record<string, unknown>).close = () => Promise.all([...closing, client].map((one) => one.close(1000)));
  return outcome;
}

async function main(): Promise<void> {
  const { child, base } = await startMock();
  let failed = 0;
  let passed = 0;
  try {
    const { cases } = await control<{ cases: RunnerCase[] }>(base, '/cases?language=node');
    for (const c of cases) {
      if (filter && !c.id.includes(filter)) continue;
      const started = await control<RunnerCase>(base, '/start', { case_id: c.id });
      const outcome = await runCase(started);
      const close = outcome.close as (() => Promise<unknown>) | undefined;
      delete outcome.close;
      const verdict = await control<{ ok: boolean; failures: string[] }>(base, '/finish', { case_id: c.id, ...outcome });
      if (close) await close();
      if (verdict.ok) {
        passed += 1;
        if (verbose) console.log(`ok   ${c.id}`);
      } else {
        failed += 1;
        console.log(`FAIL ${c.id}: ${c.description}\n  - ${verdict.failures.join('\n  - ')}`);
      }
    }
  } finally {
    child.kill();
  }
  console.log(`\nconformance (node): ${passed} passed, ${failed} failed, ${passed + failed} total`);
  if (failed > 0 || passed === 0) process.exitCode = 1;
}

void main();

function pushParams(a: Record<string, unknown>): ReportPushResultParams {
  return { appId: a.app_id as string, observedAt: a.observed_at as Date | string | undefined, provider: a.provider as string | undefined, checkRequestId: a.check_request_id as string | undefined };
}

function customerListParams(p: Record<string, unknown>): CustomerListParams {
  return { customerId: p.customer_id as string | undefined, filters: p.filters as CustomerFilters | undefined, viewId: p.view_id as string | undefined, sort: p.sort as string | undefined, limit: p.limit as number | undefined };
}

function flowListParams(p: Record<string, unknown>): FlowListParams {
  return { status: p.status as string | undefined, q: p.q as string | undefined, from: p.from as string | undefined, to: p.to as string | undefined, limit: p.limit as number | undefined };
}

function periodParams(params: unknown): PeriodParams {
  const p = (params ?? {}) as Record<string, unknown>;
  return { from: p.from as string | undefined, to: p.to as string | undefined };
}

function flowReportParams(params: unknown): FlowReportParams {
  return { versionId: ((params ?? {}) as Record<string, unknown>).version_id as string | undefined, ...periodParams(params) };
}

const WEBSITE_MESSAGE_KEYS: Record<string, string> = {
  name: 'name',
  format: 'format',
  place_key: 'placeKey',
  content: 'content',
  translations: 'translations',
  default_language: 'defaultLanguage',
  placeholder_fallbacks: 'placeholderFallbacks',
  trigger: 'trigger',
  audience: 'audience',
  schedule: 'schedule',
  limits: 'limits',
  experiment: 'experiment',
  show_on_checkout: 'showOnCheckout',
  domains: 'domains',
  template_id: 'templateId',
  design_mode: 'designMode',
};

function websiteMessageParams(params: unknown): WebsiteMessageUpdateParams {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries((params ?? {}) as Record<string, unknown>)) {
    const name = WEBSITE_MESSAGE_KEYS[k];
    if (!name) throw new Error(`runner: unknown website message field ${k}`);
    out[name] = v;
  }
  return out as WebsiteMessageUpdateParams;
}
