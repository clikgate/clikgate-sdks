import type { Core } from './core.js';
import { localError } from './errors.js';
import { encodePathSegment, formatDate, requireId, type RequestOptions } from './http.js';
import { csvText } from './customers.js';
import { defined, paginate, type PageIterator } from './pager.js';
import type {
  AbTestBreakdown,
  CustomerImport,
  CustomerImportList,
  DiscountCodeList,
  DiscountCodeListList,
  DiscountCodeUpload,
  Flow,
  FlowAbTests,
  FlowBreakdown,
  FlowCheck,
  FlowListItem,
  FlowPage,
  FlowPeopleResult,
  FlowPerformance,
  FlowPushResults,
  FlowResults,
  FlowStatus,
  FlowVersion,
  FlowVersionList,
  WebsiteMessage,
  WebsiteMessageAbBreakdown,
  WebsiteMessageChecks,
  WebsiteMessageFormat,
  WebsiteMessagePage,
  WebsiteMessageResults,
  WebsiteMessageStatus,
  WebsiteMessageVersionList,
} from './models.js';

/** A day: `'YYYY-MM-DD'` (in your organisation's time zone), or a `Date` (its UTC day is sent). */
export type DayInput = string | Date;

/**
 * What a breakdown splits by. The SDK sends the string as given, so a category added later works too.
 */
export type BreakdownCategory =
  | 'source'
  | 'campaign'
  | 'partner'
  | 'agent'
  | 'segment'
  | 'platform'
  | 'app_language'
  | 'country'
  | 'has_app'
  | 'paid_before'
  | 'customer_kind'
  | (string & {});

/** A period. Both ends are days; the default is the last 30 days. */
export interface PeriodParams {
  from?: DayInput;
  to?: DayInput;
}

/** Fields of `flows.list`. */
export interface FlowListParams extends PeriodParams {
  status?: FlowStatus;
  /** Flows whose name contains the text, in any case (1 to 100 characters). */
  q?: string;
  /** 1-100 per page (default 25). */
  limit?: number;
}

/** Fields of `flows.listPage`. */
export interface FlowListPageParams extends FlowListParams {
  /** The previous page's `next_cursor`. */
  startingAfter?: string;
  endingBefore?: string;
}

/** Fields of `flows.create`. */
export interface FlowCreateParams {
  name: string;
  description?: string | null;
  /** The steps, as a map (built in the dashboard's flow editor; a step sent without an ID gets a new one). */
  definition?: Record<string, unknown>;
  /** Start from a template. */
  templateKey?: string;
}

/** Fields of `flows.update`: only the fields given are sent. */
export interface FlowUpdateParams {
  name?: string;
  description?: string | null;
  definition?: Record<string, unknown>;
  canvas?: Record<string, unknown>;
}

/** What happens to people already in a flow when a new version goes live. */
export type MovePolicy = 'stay' | 'move_at_next_step' | (string & {});

/** Fields of `flows.check` and `flows.publish`. */
export interface FlowPublishParams {
  movePolicy?: MovePolicy;
  /** A note kept with the version. */
  note?: string;
}

/** Fields of `flows.results`, `performance`, `abTests` and `breakdown`. */
export interface FlowReportParams extends PeriodParams {
  /** One version (`flv_…`); default every version. */
  versionId?: string;
}

/** Fields of `flows.abTestBreakdown`. */
export interface AbTestBreakdownParams {
  /** One version (`flv_…`); default every version. */
  versionId?: string;
}

/** Options of `flows.pushResults`. */
export interface FlowPushResultsParams {
  /** Only this push step. */
  stepId?: string | null;
}

/** A report of `flows.export`. */
export type FlowExportReport = 'results' | 'steps' | 'ab_tests' | (string & {});

/** Fields of `flows.export`. */
export interface FlowExportParams extends PeriodParams {
  /** `results` (the default), `steps` or `ab_tests`. */
  report?: FlowExportReport;
  /** One version (`flv_…`); default every version. */
  versionId?: string;
}

function dayOf(value: DayInput | undefined, param: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0, 10);
  throw localError('invalid_argument', `${param} must be 'YYYY-MM-DD' or a Date.`, param);
}

function periodQuery(p: PeriodParams | undefined): Record<string, unknown> {
  return defined({ from: dayOf(p?.from, 'from'), to: dayOf(p?.to, 'to') });
}

function requireText(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0) throw localError('invalid_argument', `${name} must be a non-empty string.`, name);
  return value;
}

function requireList(value: unknown, name: string, what: string): unknown[] {
  if (!Array.isArray(value) || value.length === 0) throw localError('invalid_argument', `${name} must be a non-empty array of ${what}.`, name);
  return value;
}

function customerIdsBody(customerIds: string[]): Record<string, unknown> {
  if (!Array.isArray(customerIds) || customerIds.length === 0 || customerIds.some((id) => typeof id !== 'string')) {
    throw localError('invalid_argument', 'customer_ids must be a non-empty array of customer IDs.', 'customer_ids');
  }
  return { customer_ids: customerIds };
}

function flowPath(flowId: string, rest = ''): string {
  return `/v1/flows/${encodePathSegment(requireId(flowId, 'flow_id'))}${rest}`;
}

/**
 * Flows: journeys people move through (waits, messages, splits, actions). Build them in the dashboard; from your
 * server, add and remove people by your own customer ID, publish, pause and read the results. Customer IDs are sent
 * in the request body only and the SDK never logs them. Needs the plan that includes flows.
 */
export class Flows {
  /** @internal */
  constructor(private readonly core: Core) {}

  /**
   * One page of flows, with the period totals (live flows, the limit, conversions, revenue).
   *
   * @example
   * const page = await clikgate.flows.listPage({ status: 'live', limit: 50 });
   * console.log(page.live_flows, page.live_flow_limit, page.conversions_text);
   */
  async listPage(params: FlowListPageParams = {}, requestOptions: RequestOptions = {}): Promise<FlowPage> {
    const query = defined({
      status: params.status,
      q: params.q,
      ...periodQuery(params),
      limit: params.limit,
      starting_after: params.startingAfter,
      ending_before: params.endingBefore,
    });
    const { data } = await this.core.requester.request<FlowPage>({ method: 'GET', path: '/v1/flows', query, ...requestOptions });
    return data;
  }

  /**
   * Iterate over every flow, fetching pages lazily.
   *
   * @example
   * for await (const flow of clikgate.flows.list({ status: 'live' })) console.log(flow.name, flow.people_in_flow_text);
   */
  list(params: FlowListParams = {}, requestOptions: RequestOptions = {}): PageIterator<FlowListItem> {
    periodQuery(params);
    return paginate((cursor) => this.listPage({ ...params, startingAfter: cursor ?? undefined }, requestOptions));
  }

  /**
   * Fetch a flow, with its definition and approval state.
   *
   * @example
   * const flow = await clikgate.flows.get('flw_01J…');
   */
  async get(flowId: string, requestOptions: RequestOptions = {}): Promise<Flow> {
    const { data } = await this.core.requester.request<Flow>({ method: 'GET', path: flowPath(flowId), ...requestOptions });
    return data;
  }

  /**
   * Create a draft flow, from a definition or a template.
   *
   * @example
   * const flow = await clikgate.flows.create({ name: 'Welcome series', templateKey: 'welcome' });
   */
  async create(params: FlowCreateParams, requestOptions: RequestOptions = {}): Promise<Flow> {
    requireText(params?.name, 'name');
    const body = defined({ name: params.name, description: params.description, definition: params.definition, template_key: params.templateKey });
    const { data } = await this.core.requester.request<Flow>({ method: 'POST', path: '/v1/flows', body, ...requestOptions });
    return data;
  }

  /**
   * Change a flow's draft. Only the fields given are sent.
   *
   * @example
   * await clikgate.flows.update('flw_01J…', { name: 'Welcome, shorter' });
   */
  async update(flowId: string, params: FlowUpdateParams, requestOptions: RequestOptions = {}): Promise<Flow> {
    const path = flowPath(flowId);
    const body = defined({ name: params?.name, description: params?.description, definition: params?.definition, canvas: params?.canvas });
    const { data } = await this.core.requester.request<Flow>({ method: 'PATCH', path, body, ...requestOptions });
    return data;
  }

  /**
   * Archive a flow: everyone in it leaves. Returns the flow (`status: 'archived'`).
   *
   * @example
   * await clikgate.flows.archive('flw_01J…');
   */
  async archive(flowId: string, requestOptions: RequestOptions = {}): Promise<Flow> {
    const { data } = await this.core.requester.request<Flow>({ method: 'DELETE', path: flowPath(flowId), ...requestOptions });
    return data;
  }

  /**
   * Check a flow's draft before publishing: the problems that block it and whether it needs approval.
   *
   * @example
   * const check = await clikgate.flows.check('flw_01J…');
   * if (!check.ok) for (const p of check.problems) console.log(p.severity, p.step_id, p.message);
   */
  async check(flowId: string, params: FlowPublishParams = {}, requestOptions: RequestOptions = {}): Promise<FlowCheck> {
    const path = flowPath(flowId, '/check');
    const { data } = await this.core.requester.request<FlowCheck>({ method: 'POST', path, body: publishBody(params), ...requestOptions });
    return data;
  }

  /**
   * Publish a flow's draft (or send it for approval when your organisation needs one).
   *
   * @example
   * await clikgate.flows.publish('flw_01J…', { movePolicy: 'stay', note: 'Shorter wait' });
   */
  async publish(flowId: string, params: FlowPublishParams = {}, requestOptions: RequestOptions = {}): Promise<Flow> {
    const path = flowPath(flowId, '/publish');
    const { data } = await this.core.requester.request<Flow>({ method: 'POST', path, body: publishBody(params), ...requestOptions });
    return data;
  }

  /**
   * Approve a flow waiting for approval.
   *
   * @example
   * await clikgate.flows.approve('flw_01J…');
   */
  async approve(flowId: string, requestOptions: RequestOptions = {}): Promise<Flow> {
    return this.post(flowPath(flowId, '/approve'), requestOptions);
  }

  /**
   * Send a flow waiting for approval back, with the reason.
   *
   * @example
   * await clikgate.flows.reject('flw_01J…', 'Wrong discount');
   */
  async reject(flowId: string, reason: string, requestOptions: RequestOptions = {}): Promise<Flow> {
    const path = flowPath(flowId, '/reject');
    const { data } = await this.core.requester.request<Flow>({ method: 'POST', path, body: { reason: requireText(reason, 'reason') }, ...requestOptions });
    return data;
  }

  /**
   * Pause a live flow: people stay where they are until you resume it.
   *
   * @example
   * await clikgate.flows.pause('flw_01J…');
   */
  async pause(flowId: string, requestOptions: RequestOptions = {}): Promise<Flow> {
    return this.post(flowPath(flowId, '/pause'), requestOptions);
  }

  /**
   * Resume a paused flow.
   *
   * @example
   * await clikgate.flows.resume('flw_01J…');
   */
  async resume(flowId: string, requestOptions: RequestOptions = {}): Promise<Flow> {
    return this.post(flowPath(flowId, '/resume'), requestOptions);
  }

  /**
   * Copy a flow as a new draft. Returns the copy.
   *
   * @example
   * const copy = await clikgate.flows.duplicate('flw_01J…');
   */
  async duplicate(flowId: string, requestOptions: RequestOptions = {}): Promise<Flow> {
    return this.post(flowPath(flowId, '/duplicate'), requestOptions);
  }

  /**
   * Every version of a flow (not paged).
   *
   * @example
   * const { data } = await clikgate.flows.versions('flw_01J…');
   */
  async versions(flowId: string, requestOptions: RequestOptions = {}): Promise<FlowVersionList> {
    const { data } = await this.core.requester.request<FlowVersionList>({ method: 'GET', path: flowPath(flowId, '/versions'), ...requestOptions });
    return data;
  }

  /**
   * Fetch one version of a flow.
   *
   * @example
   * const version = await clikgate.flows.getVersion('flw_01J…', 'flv_01J…');
   */
  async getVersion(flowId: string, versionId: string, requestOptions: RequestOptions = {}): Promise<FlowVersion> {
    const path = versionPath(flowId, versionId);
    const { data } = await this.core.requester.request<FlowVersion>({ method: 'GET', path, ...requestOptions });
    return data;
  }

  /**
   * Make an older version the flow's draft again.
   *
   * @example
   * await clikgate.flows.restoreVersion('flw_01J…', 'flv_01J…');
   */
  async restoreVersion(flowId: string, versionId: string, requestOptions: RequestOptions = {}): Promise<Flow> {
    return this.post(`${versionPath(flowId, versionId)}/restore`, requestOptions);
  }

  /**
   * Add people to a live flow that starts by hand, by your own customer IDs (1 to 10,000 per call). The flow's entry
   * checks still apply. `unknown` counts the IDs Clikgate doesn't know; they are never listed back.
   *
   * @example
   * const result = await clikgate.flows.addPeople('flw_01J…', [user.id]);
   * console.log(result.accepted, result.unknown);
   */
  async addPeople(flowId: string, customerIds: string[], requestOptions: RequestOptions = {}): Promise<FlowPeopleResult> {
    return this.people(flowPath(flowId, '/people'), customerIdsBody(customerIds), requestOptions);
  }

  /**
   * Add the members of a segment (`seg_…`) to a live flow that starts by hand.
   *
   * @example
   * await clikgate.flows.addSegment('flw_01J…', 'seg_01J…');
   */
  async addSegment(flowId: string, segmentId: string, requestOptions: RequestOptions = {}): Promise<FlowPeopleResult> {
    const path = flowPath(flowId, '/people');
    return this.people(path, { segment_id: requireId(segmentId, 'segment_id') }, requestOptions);
  }

  /**
   * Take people out of a flow by your own customer IDs (1 to 10,000 per call).
   *
   * @example
   * await clikgate.flows.removePeople('flw_01J…', [user.id]);
   */
  async removePeople(flowId: string, customerIds: string[], requestOptions: RequestOptions = {}): Promise<FlowPeopleResult> {
    return this.people(flowPath(flowId, '/people/remove'), customerIdsBody(customerIds), requestOptions);
  }

  /**
   * Take everyone out of a flow.
   *
   * @example
   * await clikgate.flows.removeEveryone('flw_01J…');
   */
  async removeEveryone(flowId: string, requestOptions: RequestOptions = {}): Promise<FlowPeopleResult> {
    return this.people(flowPath(flowId, '/people/remove'), { everyone: true }, requestOptions);
  }

  /**
   * A flow's results over a period: totals, why people left or did not enter, the daily trend and the lift over the
   * control group. Counts of 1 to 9 people are `null`; `hidden` says why.
   *
   * @example
   * const results = await clikgate.flows.results('flw_01J…', { from: '2026-11-01', to: '2026-11-30' });
   * console.log(results.totals.converted, results.lift?.verdict);
   */
  async results(flowId: string, params: FlowReportParams = {}, requestOptions: RequestOptions = {}): Promise<FlowResults> {
    const path = flowPath(flowId, '/results');
    const { data } = await this.core.requester.request<FlowResults>({ method: 'GET', path, query: reportQuery(params), ...requestOptions });
    return data;
  }

  /**
   * The flow map: every step and arrow with how many people reached, moved on, left and converted.
   *
   * @example
   * const map = await clikgate.flows.performance('flw_01J…');
   * console.log(map.biggest_drop_step_id);
   */
  async performance(flowId: string, params: FlowReportParams = {}, requestOptions: RequestOptions = {}): Promise<FlowPerformance> {
    const path = flowPath(flowId, '/performance');
    const { data } = await this.core.requester.request<FlowPerformance>({ method: 'GET', path, query: reportQuery(params), ...requestOptions });
    return data;
  }

  /**
   * Every split and variants step of a flow and how each path did.
   *
   * @example
   * const { tests } = await clikgate.flows.abTests('flw_01J…');
   * for (const t of tests) console.log(t.step_id, t.verdict, t.leader_key);
   */
  async abTests(flowId: string, params: FlowReportParams = {}, requestOptions: RequestOptions = {}): Promise<FlowAbTests> {
    const path = flowPath(flowId, '/ab-tests');
    const { data } = await this.core.requester.request<FlowAbTests>({ method: 'GET', path, query: reportQuery(params), ...requestOptions });
    return data;
  }

  /**
   * A split step's paths broken down by one category (country, platform, …). For one version of the flow, give
   * `{ versionId }` last, after the request options.
   *
   * @example
   * const breakdown = await clikgate.flows.abTestBreakdown('flw_01J…', 'stp_split_1', 'platform');
   */
  async abTestBreakdown(flowId: string, stepId: string, category: BreakdownCategory, requestOptions: RequestOptions = {}, params: AbTestBreakdownParams = {}): Promise<AbTestBreakdown> {
    const path = `${stepPath(flowId, stepId)}/breakdown`;
    const query = defined({ category: requireText(category, 'category'), version_id: params.versionId });
    const { data } = await this.core.requester.request<AbTestBreakdown>({ method: 'GET', path, query, ...requestOptions });
    return data;
  }

  /**
   * Pick the winning path of a split step: from now on everyone takes it.
   *
   * @example
   * await clikgate.flows.pickAbTestWinner('flw_01J…', 'stp_split_1', 'b');
   */
  async pickAbTestWinner(flowId: string, stepId: string, pathKey: string, requestOptions: RequestOptions = {}): Promise<Flow> {
    const path = `${stepPath(flowId, stepId)}/winner`;
    const body = { path_key: requireText(pathKey, 'path_key') };
    const { data } = await this.core.requester.request<Flow>({ method: 'POST', path, body, ...requestOptions });
    return data;
  }

  /**
   * A flow's results broken down by one category.
   *
   * @example
   * const breakdown = await clikgate.flows.breakdown('flw_01J…', 'country', { from: '2026-11-01' });
   */
  async breakdown(flowId: string, category: BreakdownCategory, params: FlowReportParams = {}, requestOptions: RequestOptions = {}): Promise<FlowBreakdown> {
    const path = flowPath(flowId, '/breakdown');
    const query = { category: requireText(category, 'category'), ...reportQuery(params) };
    const { data } = await this.core.requester.request<FlowBreakdown>({ method: 'GET', path, query, ...requestOptions });
    return data;
  }

  /**
   * A flow's report as a CSV file (`results`, `steps` or `ab_tests`); returns the file's text. The SDK never logs it.
   *
   * @example
   * await fs.promises.writeFile('flow-steps.csv', await clikgate.flows.export('flw_01J…', { report: 'steps' }));
   */
  async export(flowId: string, params: FlowExportParams = {}, requestOptions: RequestOptions = {}): Promise<string> {
    const path = flowPath(flowId, '/export');
    const query = defined({ report: params.report, ...reportQuery(params) });
    const res = await this.core.requester.send({ method: 'GET', path, query, raw: true, ...requestOptions });
    return csvText(res.body);
  }

  /**
   * Delivery counts per push step of a flow (push sent by Clikgate), with the failure reasons. `stepId` narrows it
   * to one step.
   *
   * @example
   * const { data } = await clikgate.flows.pushResults('flw_01J…');
   * for (const step of data) console.log(step.step_id, step.delivered, step.failed_by_reason);
   */
  async pushResults(flowId: string, params: FlowPushResultsParams = {}, requestOptions: RequestOptions = {}): Promise<FlowPushResults> {
    const path = flowPath(flowId, '/push-results');
    const query = defined({ step_id: params?.stepId ?? undefined });
    const { data } = await this.core.requester.request<FlowPushResults>({ method: 'GET', path, query, ...requestOptions });
    return data;
  }

  private async post(path: string, requestOptions: RequestOptions): Promise<Flow> {
    const { data } = await this.core.requester.request<Flow>({ method: 'POST', path, ...requestOptions });
    return data;
  }

  private async people(path: string, body: Record<string, unknown>, requestOptions: RequestOptions): Promise<FlowPeopleResult> {
    const { data } = await this.core.requester.request<FlowPeopleResult>({ method: 'POST', path, body, ...requestOptions });
    return data;
  }
}

function publishBody(params: FlowPublishParams | undefined): Record<string, unknown> {
  return defined({ move_policy: params?.movePolicy, note: params?.note });
}

function reportQuery(params: FlowReportParams | undefined): Record<string, unknown> {
  return defined({ version_id: params?.versionId, ...periodQuery(params) });
}

function versionPath(flowId: string, versionId: string): string {
  const flow = flowPath(flowId);
  return `${flow}/versions/${encodePathSegment(requireId(versionId, 'version_id'))}`;
}

function stepPath(flowId: string, stepId: string): string {
  const flow = flowPath(flowId);
  return `${flow}/ab-tests/${encodePathSegment(requireId(stepId, 'step_id'))}`;
}

/** Fields of `websiteMessages.list`. */
export interface WebsiteMessageListParams {
  status?: WebsiteMessageStatus;
  /** Messages whose name contains this text, in any case (1-100 characters). */
  q?: string;
  /** 1-100 per page (default 25). */
  limit?: number;
}

/** Fields of `websiteMessages.listPage`. */
export interface WebsiteMessageListPageParams extends WebsiteMessageListParams {
  /** The previous page's `next_cursor`. */
  startingAfter?: string;
  endingBefore?: string;
}

/**
 * Fields of `websiteMessages.update`. Only the fields given are sent. `content`, `trigger`, `audience`, `schedule`,
 * `limits` and `experiment` are maps sent as given (the layout description is the one in-app messages use).
 */
export interface WebsiteMessageUpdateParams {
  name?: string;
  format?: WebsiteMessageFormat;
  placeKey?: string | null;
  content?: Record<string, unknown>;
  translations?: Record<string, unknown>;
  defaultLanguage?: string;
  placeholderFallbacks?: Record<string, unknown>;
  trigger?: Record<string, unknown> | null;
  audience?: Record<string, unknown>;
  schedule?: Record<string, unknown>;
  limits?: Record<string, unknown>;
  experiment?: Record<string, unknown> | null;
  showOnCheckout?: boolean;
  /** The domains it shows on (your website's domains). */
  domains?: string[];
}

/** Fields of `websiteMessages.create`. */
export interface WebsiteMessageCreateParams extends WebsiteMessageUpdateParams {
  name: string;
  format: WebsiteMessageFormat;
  /** Start from a template. */
  templateId?: string;
  designMode?: 'match_site' | 'custom' | 'image_banner' | (string & {});
}

function websiteMessageBody(p: WebsiteMessageCreateParams | WebsiteMessageUpdateParams | undefined): Record<string, unknown> {
  const c = (p ?? {}) as Partial<WebsiteMessageCreateParams>;
  return defined({
    name: c.name,
    format: c.format,
    place_key: c.placeKey,
    content: c.content,
    translations: c.translations,
    default_language: c.defaultLanguage,
    placeholder_fallbacks: c.placeholderFallbacks,
    trigger: c.trigger,
    audience: c.audience,
    schedule: c.schedule,
    limits: c.limits,
    experiment: c.experiment,
    show_on_checkout: c.showOnCheckout,
    domains: c.domains,
    template_id: c.templateId,
    design_mode: c.designMode,
  });
}

function messagePath(messageId: string, rest = ''): string {
  return `/v1/website-messages/${encodePathSegment(requireId(messageId, 'message_id'))}${rest}`;
}

/**
 * Website messages: bars, pop-ups, corners and inline messages the web script shows on your website. Needs the plan
 * that includes them.
 */
export class WebsiteMessages {
  /** @internal */
  constructor(private readonly core: Core) {}

  /**
   * One page of website messages, with the number live and the limit.
   *
   * @example
   * const page = await clikgate.websiteMessages.listPage({ status: 'live' });
   */
  async listPage(params: WebsiteMessageListPageParams = {}, requestOptions: RequestOptions = {}): Promise<WebsiteMessagePage> {
    const query = defined({ status: params.status, q: params.q, limit: params.limit, starting_after: params.startingAfter, ending_before: params.endingBefore });
    const { data } = await this.core.requester.request<WebsiteMessagePage>({ method: 'GET', path: '/v1/website-messages', query, ...requestOptions });
    return data;
  }

  /**
   * Iterate over every website message, fetching pages lazily.
   *
   * @example
   * for await (const message of clikgate.websiteMessages.list({ status: 'live' })) console.log(message.name, message.format);
   */
  list(params: WebsiteMessageListParams = {}, requestOptions: RequestOptions = {}): PageIterator<WebsiteMessage> {
    return paginate((cursor) => this.listPage({ ...params, startingAfter: cursor ?? undefined }, requestOptions));
  }

  /**
   * Fetch a website message.
   *
   * @example
   * const message = await clikgate.websiteMessages.get('iam_01J…');
   */
  async get(messageId: string, requestOptions: RequestOptions = {}): Promise<WebsiteMessage> {
    const { data } = await this.core.requester.request<WebsiteMessage>({ method: 'GET', path: messagePath(messageId), ...requestOptions });
    return data;
  }

  /**
   * Create a draft website message.
   *
   * @example
   * const message = await clikgate.websiteMessages.create({
   *   name: 'Free delivery bar',
   *   format: 'top_bar',
   *   content: { blocks: [{ type: 'text', text: 'Free delivery over {{amount}}' }] },
   *   domains: ['shop.example.com'],
   * });
   */
  async create(params: WebsiteMessageCreateParams, requestOptions: RequestOptions = {}): Promise<WebsiteMessage> {
    requireText(params?.name, 'name');
    requireText(params?.format, 'format');
    const { data } = await this.core.requester.request<WebsiteMessage>({ method: 'POST', path: '/v1/website-messages', body: websiteMessageBody(params), ...requestOptions });
    return data;
  }

  /**
   * Change a website message's draft. Only the fields given are sent.
   *
   * @example
   * await clikgate.websiteMessages.update('iam_01J…', { showOnCheckout: true });
   */
  async update(messageId: string, params: WebsiteMessageUpdateParams, requestOptions: RequestOptions = {}): Promise<WebsiteMessage> {
    const path = messagePath(messageId);
    const { data } = await this.core.requester.request<WebsiteMessage>({ method: 'PATCH', path, body: websiteMessageBody(params), ...requestOptions });
    return data;
  }

  /**
   * Archive a website message.
   *
   * @example
   * await clikgate.websiteMessages.archive('iam_01J…');
   */
  async archive(messageId: string, requestOptions: RequestOptions = {}): Promise<WebsiteMessage> {
    const { data } = await this.core.requester.request<WebsiteMessage>({ method: 'DELETE', path: messagePath(messageId), ...requestOptions });
    return data;
  }

  /**
   * A website message's versions (not paged).
   *
   * @example
   * const { data } = await clikgate.websiteMessages.versions('iam_01J…');
   */
  async versions(messageId: string, requestOptions: RequestOptions = {}): Promise<WebsiteMessageVersionList> {
    const { data } = await this.core.requester.request<WebsiteMessageVersionList>({ method: 'GET', path: messagePath(messageId, '/versions'), ...requestOptions });
    return data;
  }

  /**
   * What publishing a website message needs: problems, approval, languages.
   *
   * @example
   * const checks = await clikgate.websiteMessages.checks('iam_01J…');
   * if (!checks.ready) console.log(checks.problems);
   */
  async checks(messageId: string, requestOptions: RequestOptions = {}): Promise<WebsiteMessageChecks> {
    const { data } = await this.core.requester.request<WebsiteMessageChecks>({ method: 'GET', path: messagePath(messageId, '/checks'), ...requestOptions });
    return data;
  }

  /**
   * Publish a website message (or send it for approval when your organisation needs one).
   *
   * @example
   * await clikgate.websiteMessages.publish('iam_01J…');
   */
  async publish(messageId: string, requestOptions: RequestOptions = {}): Promise<WebsiteMessage> {
    return this.post(messagePath(messageId, '/publish'), undefined, requestOptions);
  }

  /**
   * Approve a website message waiting for approval.
   *
   * @example
   * await clikgate.websiteMessages.approve('iam_01J…');
   */
  async approve(messageId: string, requestOptions: RequestOptions = {}): Promise<WebsiteMessage> {
    return this.post(messagePath(messageId, '/approve'), undefined, requestOptions);
  }

  /**
   * Send a website message waiting for approval back, with the reason.
   *
   * @example
   * await clikgate.websiteMessages.reject('iam_01J…', 'Typo in the headline');
   */
  async reject(messageId: string, reason: string, requestOptions: RequestOptions = {}): Promise<WebsiteMessage> {
    const path = messagePath(messageId, '/reject');
    return this.post(path, { reason: requireText(reason, 'reason') }, requestOptions);
  }

  /**
   * Pause a live website message.
   *
   * @example
   * await clikgate.websiteMessages.pause('iam_01J…');
   */
  async pause(messageId: string, requestOptions: RequestOptions = {}): Promise<WebsiteMessage> {
    return this.post(messagePath(messageId, '/pause'), undefined, requestOptions);
  }

  /**
   * End a website message: it stops showing for good.
   *
   * @example
   * await clikgate.websiteMessages.end('iam_01J…');
   */
  async end(messageId: string, requestOptions: RequestOptions = {}): Promise<WebsiteMessage> {
    return this.post(messagePath(messageId, '/end'), undefined, requestOptions);
  }

  /**
   * Copy a website message as a new draft. Returns the copy.
   *
   * @example
   * const copy = await clikgate.websiteMessages.duplicate('iam_01J…');
   */
  async duplicate(messageId: string, requestOptions: RequestOptions = {}): Promise<WebsiteMessage> {
    return this.post(messagePath(messageId, '/duplicate'), undefined, requestOptions);
  }

  /**
   * Pick the winning variant of a website message's A/B test.
   *
   * @example
   * await clikgate.websiteMessages.pickWinner('iam_01J…', 'b');
   */
  async pickWinner(messageId: string, variant: string, requestOptions: RequestOptions = {}): Promise<WebsiteMessage> {
    const path = messagePath(messageId, '/winner');
    return this.post(path, { variant: requireText(variant, 'variant') }, requestOptions);
  }

  /**
   * A website message's results over a period: totals, and each variant and page. Counts of people under 10 are `null`.
   *
   * @example
   * const results = await clikgate.websiteMessages.results('iam_01J…');
   * console.log(results.totals.views, results.totals.click_rate, results.verdict);
   */
  async results(messageId: string, params: PeriodParams = {}, requestOptions: RequestOptions = {}): Promise<WebsiteMessageResults> {
    const path = messagePath(messageId, '/results');
    const { data } = await this.core.requester.request<WebsiteMessageResults>({ method: 'GET', path, query: periodQuery(params), ...requestOptions });
    return data;
  }

  /**
   * A website message's variants broken down by one category.
   *
   * @example
   * const breakdown = await clikgate.websiteMessages.abBreakdown('iam_01J…', 'source');
   */
  async abBreakdown(messageId: string, category: BreakdownCategory, params: PeriodParams = {}, requestOptions: RequestOptions = {}): Promise<WebsiteMessageAbBreakdown> {
    const path = messagePath(messageId, '/results/breakdown');
    const query = { category: requireText(category, 'category'), ...periodQuery(params) };
    const { data } = await this.core.requester.request<WebsiteMessageAbBreakdown>({ method: 'GET', path, query, ...requestOptions });
    return data;
  }

  private async post(path: string, body: Record<string, unknown> | undefined, requestOptions: RequestOptions): Promise<WebsiteMessage> {
    const { data } = await this.core.requester.request<WebsiteMessage>({ method: 'POST', path, body, ...requestOptions });
    return data;
  }
}

/** Fields of `discountCodeLists.create`. */
export interface DiscountCodeListCreateParams {
  name: string;
  /** Alert when this few codes are left. */
  lowCodesAlert?: number | null;
}

/** Fields of `discountCodeLists.update`: only the fields given are sent. */
export interface DiscountCodeListUpdateParams {
  name?: string;
  lowCodesAlert?: number | null;
}

function listPath(listId: string): string {
  return `/v1/discount-code-lists/${encodePathSegment(requireId(listId, 'list_id'))}`;
}

/**
 * Discount code lists: codes a flow step gives out, each once. The SDK never logs codes, and the API's answers give
 * counts and row numbers, never codes.
 */
export class DiscountCodeLists {
  /** @internal */
  constructor(private readonly core: Core) {}

  /**
   * Every discount code list (not paged).
   *
   * @example
   * const { data } = await clikgate.discountCodeLists.list();
   */
  async list(requestOptions: RequestOptions = {}): Promise<DiscountCodeListList> {
    const { data } = await this.core.requester.request<DiscountCodeListList>({ method: 'GET', path: '/v1/discount-code-lists', ...requestOptions });
    return data;
  }

  /**
   * Fetch a discount code list: how many codes are left and given out.
   *
   * @example
   * const list = await clikgate.discountCodeLists.get('dcl_01J…');
   * console.log(list.available, list.status);
   */
  async get(listId: string, requestOptions: RequestOptions = {}): Promise<DiscountCodeList> {
    const { data } = await this.core.requester.request<DiscountCodeList>({ method: 'GET', path: listPath(listId), ...requestOptions });
    return data;
  }

  /**
   * Create an empty discount code list.
   *
   * @example
   * const list = await clikgate.discountCodeLists.create({ name: 'December 10% off', lowCodesAlert: 50 });
   */
  async create(params: DiscountCodeListCreateParams, requestOptions: RequestOptions = {}): Promise<DiscountCodeList> {
    requireText(params?.name, 'name');
    const body = defined({ name: params.name, low_codes_alert: params.lowCodesAlert });
    const { data } = await this.core.requester.request<DiscountCodeList>({ method: 'POST', path: '/v1/discount-code-lists', body, ...requestOptions });
    return data;
  }

  /**
   * Rename a list or change its alert level.
   *
   * @example
   * await clikgate.discountCodeLists.update('dcl_01J…', { lowCodesAlert: 20 });
   */
  async update(listId: string, params: DiscountCodeListUpdateParams, requestOptions: RequestOptions = {}): Promise<DiscountCodeList> {
    const path = listPath(listId);
    const body = defined({ name: params?.name, low_codes_alert: params?.lowCodesAlert });
    const { data } = await this.core.requester.request<DiscountCodeList>({ method: 'PATCH', path, body, ...requestOptions });
    return data;
  }

  /**
   * Delete a discount code list.
   *
   * @example
   * await clikgate.discountCodeLists.delete('dcl_01J…');
   */
  async delete(listId: string, requestOptions: RequestOptions = {}): Promise<void> {
    await this.core.requester.request<null>({ method: 'DELETE', path: listPath(listId), ...requestOptions });
  }

  /**
   * Add codes to a list: 1 to 10,000 per call, 1 to 64 characters each (letters, digits, `-`, `_`, `.`). Duplicates
   * are skipped and counted; codes that look like an email address or a phone number are refused
   * (`refused_by_reason.looks_personal`). The answer gives row numbers, never codes.
   *
   * @example
   * const upload = await clikgate.discountCodeLists.addCodes('dcl_01J…', ['XMAS-7Q2A', 'XMAS-9KD3']);
   * console.log(upload.added, upload.duplicates, upload.refused_rows);
   */
  async addCodes(listId: string, codes: string[], requestOptions: RequestOptions = {}): Promise<DiscountCodeUpload> {
    const path = `${listPath(listId)}/codes`;
    if (requireList(codes, 'codes', 'codes').some((c) => typeof c !== 'string')) {
      throw localError('invalid_argument', 'codes must be a non-empty array of codes.', 'codes');
    }
    const { data } = await this.core.requester.request<DiscountCodeUpload>({ method: 'POST', path, body: { codes }, ...requestOptions });
    return data;
  }
}

/** A past payment of an imported customer. */
export interface ImportPayment {
  amount_minor: number;
  currency: string;
  /** A `Date` or an RFC 3339 string. */
  paid_at: Date | string;
  [key: string]: unknown;
}

/** One row of `customerImports.importRows`, with the wire keys. */
export interface ImportRow {
  /** Your own customer ID (as identify sent it). */
  customer_id: string;
  /** When they became your customer: a `Date` or an RFC 3339 string. */
  customer_since?: Date | string | null;
  /** Customer Trail attributes (no names or contact details). */
  attributes?: Record<string, string | number | boolean | null>;
  payments?: ImportPayment[];
  [key: string]: unknown;
}

function rowWire(row: ImportRow): Record<string, unknown> {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw localError('invalid_argument', 'rows must be a non-empty array of row objects.', 'rows');
  const out: Record<string, unknown> = { ...row };
  if (row.customer_since instanceof Date) out.customer_since = formatDate(row.customer_since);
  if (Array.isArray(row.payments)) {
    out.payments = row.payments.map((p) => (p && p.paid_at instanceof Date ? { ...p, paid_at: formatDate(p.paid_at) } : p));
  }
  return out;
}

/**
 * Customer imports: your existing customers and their past payments, sent from your server. Customer IDs,
 * attributes and payment amounts go in the request body only and the SDK never logs them.
 */
export class CustomerImports {
  /** @internal */
  constructor(private readonly core: Core) {}

  /**
   * Import 1 to 10,000 rows. The import runs in the background; `get` gives its progress. Attributes follow the
   * Customer Trail rules: no names or contact details (`attribute_not_allowed`).
   *
   * @example
   * const imp = await clikgate.customerImports.importRows([
   *   { customer_id: user.id, customer_since: user.createdAt, payments: [{ amount_minor: 250000, currency: 'NGN', paid_at: order.paidAt }] },
   * ]);
   * console.log(imp.id, imp.status);
   */
  async importRows(rows: ImportRow[], requestOptions: RequestOptions = {}): Promise<CustomerImport> {
    const body = { rows: requireList(rows, 'rows', 'row objects').map((r) => rowWire(r as ImportRow)) };
    const { data } = await this.core.requester.request<CustomerImport>({ method: 'POST', path: '/v1/customer-imports/rows', body, ...requestOptions });
    return data;
  }

  /**
   * The 20 newest imports (not paged).
   *
   * @example
   * const { data } = await clikgate.customerImports.list();
   */
  async list(requestOptions: RequestOptions = {}): Promise<CustomerImportList> {
    const { data } = await this.core.requester.request<CustomerImportList>({ method: 'GET', path: '/v1/customer-imports', ...requestOptions });
    return data;
  }

  /**
   * Fetch an import and its progress.
   *
   * @example
   * const imp = await clikgate.customerImports.get('cim_01J…');
   * console.log(imp.processed_rows, imp.total_rows, imp.refused_by_reason);
   */
  async get(importId: string, requestOptions: RequestOptions = {}): Promise<CustomerImport> {
    const path = `/v1/customer-imports/${encodePathSegment(requireId(importId, 'import_id'))}`;
    const { data } = await this.core.requester.request<CustomerImport>({ method: 'GET', path, ...requestOptions });
    return data;
  }
}
