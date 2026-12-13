import type { Core } from './core.js';
import { localError } from './errors.js';
import { encodePathSegment, formatDate, requireId, type RequestOptions } from './http.js';
import { defined, paginate, type PageIterator } from './pager.js';
import type {
  Customer,
  CustomerDeletion,
  CustomerPage,
  CustomerStatusKey,
  CustomerTimeline,
  Segment,
  SegmentList,
  SegmentMember,
  SegmentMemberPage,
  SegmentSummary,
} from './models.js';

/**
 * Filters of `customers.list`, with the API's wire names. Every field is optional; dates are `YYYY-MM-DD`.
 */
export interface CustomerFilters {
  status?: Array<CustomerStatusKey | (string & {})> | null;
  /** Channel words (`instagram`, `whatsapp`, `direct`, …). */
  first_channel?: string[] | null;
  campaign_id?: string[] | null;
  link_id?: string[] | null;
  partner_id?: string[] | null;
  referred?: boolean | null;
  referrer_id?: string[] | null;
  /** `null` filters nothing; `false`: customers without your app. */
  app_installed?: boolean | null;
  platform?: Array<'ios' | 'android' | 'web' | (string & {})> | null;
  /** ISO country codes. */
  country?: string[] | null;
  /** Customers in this segment now (`seg_…`). */
  segment_id?: string | null;
  first_seen_from?: string | null;
  first_seen_to?: string | null;
  last_activity_from?: string | null;
  last_activity_to?: string | null;
  payments_min?: number | null;
  payments_max?: number | null;
  paid_min_minor?: number | null;
  paid_max_minor?: number | null;
  [key: string]: unknown;
}

/** The order of `customers.list`. */
export type CustomerSort =
  | '-last_activity_at'
  | 'last_activity_at'
  | '-first_seen_at'
  | 'first_seen_at'
  | '-paid_minor'
  | 'paid_minor'
  | '-payments_count'
  | 'payments_count'
  | (string & {});

/** Fields of `customers.list` (and `listPage`, which adds `cursor`). */
export interface CustomerListParams {
  /** One customer by your customer ID (an exact match; the only search). Sent in the body. */
  customerId?: string;
  filters?: CustomerFilters;
  /** Start from a saved view (`ctv_…`). */
  viewId?: string;
  /** Default `-last_activity_at`. */
  sort?: CustomerSort;
  /** 1-100 per page (default 25). */
  limit?: number;
}

/** Fields of `customers.listPage`. */
export interface CustomerListPageParams extends CustomerListParams {
  /** The previous page's `next_cursor`. */
  cursor?: string;
}

/** Options of `customers.timeline`. */
export interface CustomerTimelineOptions {
  /** Entries before this time: the previous page's `next_cursor`. */
  before?: Date | string;
  /** 1-500 (default 100). */
  limit?: number;
}

/** An attribute value: text (up to 100 characters), a number or true/false; `null` removes the attribute. */
export type CustomerAttributeValue = string | number | boolean | null;

function customerBody(customerId: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { customer_id: requireId(customerId, 'customer_id'), ...extra };
}

function listBody(params: CustomerListPageParams): Record<string, unknown> {
  return defined({
    customer_id: params.customerId,
    filters: params.filters ?? undefined,
    view_id: params.viewId,
    sort: params.sort,
    limit: params.limit,
    cursor: params.cursor,
  });
}

/**
 * The Customer Trail: each customer's first arrival, everything they did since and what they have paid so far, by
 * your own customer ID. Customer IDs are always sent in the request body, never in a URL, and the SDK never logs
 * them. Growth plan and above.
 */
export class Customers {
  /** @internal */
  constructor(private readonly core: Core) {}

  /**
   * Look a customer up by your own customer ID (the one identify sent): their first arrival, status, payments so
   * far, segments and attributes. Throws `NotFoundError` (`customer_not_found`) for an ID nobody identified.
   *
   * @example
   * const customer = await clikgate.customers.get(user.id);
   * console.log(customer.status.name, customer.paid_so_far.amount_minor, customer.first_arrived_from.channel);
   */
  async get(customerId: string, requestOptions: RequestOptions = {}): Promise<Customer> {
    const { data } = await this.core.requester.request<Customer>({ method: 'POST', path: '/v1/customers/lookup', body: customerBody(customerId), ...requestOptions });
    return data;
  }

  /**
   * One page of customers, filtered and sorted. The next page: `listPage({ ...params, cursor: page.next_cursor })`.
   *
   * @example
   * const page = await clikgate.customers.listPage({ filters: { status: ['repeat'] }, sort: '-paid_minor', limit: 50 });
   */
  async listPage(params: CustomerListPageParams = {}, requestOptions: RequestOptions = {}): Promise<CustomerPage> {
    const { data } = await this.core.requester.request<CustomerPage>({ method: 'POST', path: '/v1/customers/search', body: listBody(params), ...requestOptions });
    return data;
  }

  /**
   * Iterate over every customer matching the filters, fetching pages lazily.
   *
   * @example
   * for await (const customer of clikgate.customers.list({ filters: { segment_id: 'seg_01J…' } })) {
   *   console.log(customer.customer_id, customer.status.key);
   * }
   */
  list(params: CustomerListParams = {}, requestOptions: RequestOptions = {}): PageIterator<Customer> {
    return paginate((cursor) => this.listPage({ ...params, cursor: cursor ?? undefined }, requestOptions));
  }

  /**
   * One page of a customer's timeline, newest first. The next page: `timeline(customerId, { before: page.next_cursor })`.
   *
   * @example
   * const timeline = await clikgate.customers.timeline(user.id, { limit: 50 });
   * for (const entry of timeline.data) console.log(entry.day, entry.type, entry.source);
   */
  async timeline(customerId: string, options: CustomerTimelineOptions = {}, requestOptions: RequestOptions = {}): Promise<CustomerTimeline> {
    const body = customerBody(
      customerId,
      defined({ before: options.before === undefined || options.before === null ? undefined : formatDate(options.before), limit: options.limit }),
    );
    const { data } = await this.core.requester.request<CustomerTimeline>({ method: 'POST', path: '/v1/customers/timeline', body, ...requestOptions });
    return data;
  }

  /**
   * Set up to 50 custom attributes on a customer; `null` removes one. Names are short code names
   * (`^[a-z][a-z0-9_]{0,39}$`); values are text up to 100 characters, numbers or true/false.
   *
   * The API refuses (`InvalidRequestError`, `attribute_not_allowed`) values that look like an email address, a phone
   * number, a BVN or NIN, a card or bank account number, and names that name a person or contact details (`name`,
   * `email`, `phone`, `address`, …). Never store names or contact details here.
   *
   * @example
   * await clikgate.customers.setAttributes(user.id, { plan: 'gold', orders_this_year: 3, trial_source: null });
   */
  async setAttributes(customerId: string, attributes: Record<string, CustomerAttributeValue>, requestOptions: RequestOptions = {}): Promise<Customer> {
    requireId(customerId, 'customer_id');
    if (attributes === null || typeof attributes !== 'object' || Array.isArray(attributes)) {
      throw localError('invalid_argument', 'attributes must be an object of attribute names to values.', 'attributes');
    }
    const { data } = await this.core.requester.request<Customer>({ method: 'POST', path: '/v1/customers/attributes', body: customerBody(customerId, { attributes }), ...requestOptions });
    return data;
  }

  /**
   * Delete a customer from the Customer Trail: their trail, attributes and segment memberships go at once, and a
   * confirmation record (without the ID) is kept. To erase their clicks, installs and goal events too, use
   * `clikgate.privacy.createRequest`.
   *
   * @example
   * const deletion = await clikgate.customers.delete(user.id);
   * console.log(deletion.id, deletion.status);
   */
  async delete(customerId: string, requestOptions: RequestOptions = {}): Promise<CustomerDeletion> {
    const { data } = await this.core.requester.request<CustomerDeletion>({ method: 'POST', path: '/v1/customer-deletions', body: customerBody(customerId), ...requestOptions });
    return data;
  }

  /**
   * Fetch a deletion's confirmation record.
   *
   * @example
   * const deletion = await clikgate.customers.getDeletion('ctd_01J…');
   */
  async getDeletion(deletionId: string, requestOptions: RequestOptions = {}): Promise<CustomerDeletion> {
    const path = `/v1/customer-deletions/${encodePathSegment(requireId(deletionId, 'deletion_id'))}`;
    const { data } = await this.core.requester.request<CustomerDeletion>({ method: 'GET', path, ...requestOptions });
    return data;
  }
}

/** Fields of `segments.create`. */
export interface SegmentCreateParams {
  /** Up to 80 characters. */
  name: string;
  /** `{match: 'all' | 'any', conditions: [...]}`, groups one level deep, up to 30 conditions. */
  rules: Record<string, unknown>;
  /** Up to 300 characters. */
  description?: string | null;
}

/** Fields of `segments.update`: only the fields given are changed; `description: null` clears it. */
export interface SegmentUpdateParams {
  name?: string;
  description?: string | null;
  rules?: Record<string, unknown>;
}

/** Options of `segments.membersPage`. */
export interface SegmentMembersOptions {
  /** 1-100 per page. */
  limit?: number;
  startingAfter?: string;
}

/** Segments: named groups of customers defined by rules, whose membership updates by itself. Growth plan and above. */
export class Segments {
  /** @internal */
  constructor(private readonly core: Core) {}

  /**
   * Every segment, with the plan's limit and how many are used.
   *
   * @example
   * const { data, limit, used } = await clikgate.segments.list();
   */
  async list(requestOptions: RequestOptions = {}): Promise<SegmentList> {
    const { data } = await this.core.requester.request<SegmentList>({ method: 'GET', path: '/v1/segments', ...requestOptions });
    return data;
  }

  /**
   * Fetch a segment. `size` is `null` when fewer than 10 customers are in it (`size_text` says so).
   *
   * @example
   * const segment = await clikgate.segments.get('seg_01J…');
   */
  async get(segmentId: string, requestOptions: RequestOptions = {}): Promise<Segment> {
    const { data } = await this.core.requester.request<Segment>({ method: 'GET', path: segmentPath(segmentId), ...requestOptions });
    return data;
  }

  /**
   * Create a segment from rules. It is counted at once (or in the background for very large audiences).
   *
   * @example
   * const segment = await clikgate.segments.create({
   *   name: 'Ready to buy again',
   *   rules: { match: 'all', conditions: [{ type: 'status', values: ['first_time_buyer'] }, { type: 'goal', goal_key: 'added_to_cart', when: { type: 'last_days', days: 30 } }] },
   * });
   */
  async create(params: SegmentCreateParams, requestOptions: RequestOptions = {}): Promise<Segment> {
    if (!params || typeof params.name !== 'string' || params.name.length === 0) throw localError('invalid_argument', 'name must be a non-empty string.', 'name');
    if (!params.rules || typeof params.rules !== 'object' || Array.isArray(params.rules)) throw localError('invalid_argument', 'rules must be an object ({match, conditions}).', 'rules');
    const body = defined({ name: params.name, rules: params.rules, description: params.description });
    const { data } = await this.core.requester.request<Segment>({ method: 'POST', path: '/v1/segments', body, ...requestOptions });
    return data;
  }

  /**
   * Change a segment's name, description or rules. Only the fields given are sent; `description: null` clears it.
   *
   * @example
   * await clikgate.segments.update('seg_01J…', { name: 'Buying again soon' });
   */
  async update(segmentId: string, params: SegmentUpdateParams, requestOptions: RequestOptions = {}): Promise<Segment> {
    const path = segmentPath(segmentId);
    const body = defined({ name: params?.name, description: params?.description, rules: params?.rules });
    const { data } = await this.core.requester.request<Segment>({ method: 'PATCH', path, body, ...requestOptions });
    return data;
  }

  /**
   * Delete a segment. A segment another segment uses can't be deleted (`ConflictError`, `segment_in_use`).
   *
   * @example
   * await clikgate.segments.delete('seg_01J…');
   */
  async delete(segmentId: string, requestOptions: RequestOptions = {}): Promise<void> {
    await this.core.requester.request<null>({ method: 'DELETE', path: segmentPath(segmentId), ...requestOptions });
  }

  /**
   * One page of a segment's members, newest first, with the exact `total`.
   *
   * @example
   * const page = await clikgate.segments.membersPage('seg_01J…', { limit: 100 });
   */
  async membersPage(segmentId: string, options: SegmentMembersOptions = {}, requestOptions: RequestOptions = {}): Promise<SegmentMemberPage> {
    const path = `${segmentPath(segmentId)}/members`;
    const query = defined({ limit: options.limit, starting_after: options.startingAfter });
    const { data } = await this.core.requester.request<SegmentMemberPage>({ method: 'GET', path, query, ...requestOptions });
    return data;
  }

  /**
   * Iterate over every member of a segment, fetching pages lazily.
   *
   * @example
   * for await (const member of clikgate.segments.members('seg_01J…')) console.log(member.customer_id, member.joined_at);
   */
  members(segmentId: string, options: Omit<SegmentMembersOptions, 'startingAfter'> = {}, requestOptions: RequestOptions = {}): PageIterator<SegmentMember> {
    segmentPath(segmentId);
    return paginate((cursor) => this.membersPage(segmentId, { ...options, startingAfter: cursor ?? undefined }, requestOptions));
  }

  /**
   * A segment's page: size history, joined and left in the last 7 and 30 days, sample members and where it is used.
   *
   * @example
   * const summary = await clikgate.segments.summary('seg_01J…');
   * console.log(summary.last_7_days.joined, summary.where_used.inapp_messages.length);
   */
  async summary(segmentId: string, requestOptions: RequestOptions = {}): Promise<SegmentSummary> {
    const { data } = await this.core.requester.request<SegmentSummary>({ method: 'GET', path: `${segmentPath(segmentId)}/summary`, ...requestOptions });
    return data;
  }
}

function segmentPath(segmentId: string): string {
  return `/v1/segments/${encodePathSegment(requireId(segmentId, 'segment_id'))}`;
}
