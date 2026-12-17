import type { Core } from './core.js';
import { localError } from './errors.js';
import type { RequestOptions } from './http.js';
import { asObject, atIndex, timeWire } from './installations.js';
import type { CartEventsResult } from './models.js';
import { defined } from './pager.js';

/**
 * Cart events from your server (`clikgate.carts`): the same place as the website's cart events (the Customer Trail,
 * the customer's cart and the flows that start on cart events). Cart events are never goals, never charged and never
 * on a meter.
 *
 * @packageDocumentation
 */

/** A cart event type: `add_to_cart`, `remove_from_cart`, `cart_viewed` or `checkout_started`. */
export type CartEventType = 'add_to_cart' | 'remove_from_cart' | 'cart_viewed' | 'checkout_started' | (string & {});

/** One cart event of `carts.reportEvents`. */
export interface CartEvent {
  /** Your own ID for the event (8 to 64 letters, digits, `-` or `_`): an event sent again is applied once. */
  eventId: string;
  type: CartEventType;
  /** Your product ID. Needed for `add_to_cart` and `remove_from_cart`. */
  productId?: string | null;
  /** `add_to_cart`: 1 when not sent. `remove_from_cart`: all of the product when not sent. */
  quantity?: number | null;
  /** The price of one unit in minor units (kobo, cents), with `currency`. */
  unitAmountMinor?: number | bigint | null;
  /** ISO 4217, e.g. `NGN`. */
  currency?: string | null;
  /** When it happened: a `Date` or an RFC 3339 string. Default: now. Events older than 7 days are dropped. */
  occurredAt?: Date | string | null;
}

/** Fields of `carts.reportEvents`: `customerId` or `clickId`, and the events. */
export interface ReportCartEventsParams {
  /** Your customer ID for the signed-in customer (never read it from the request). Never logged, never returned. */
  customerId?: string | null;
  /** The Clikgate click ID (`clk_…`), when there is no customer ID. */
  clickId?: string | null;
  /** Consent signals (`analytics`, `attribution`, `ad_user_data`, `ad_personalization`), as on goals. */
  consent?: Record<string, unknown> | null;
  /** At most 50 events. */
  events: readonly CartEvent[];
}

/** `clikgate.carts`: cart events from your server (scope `conversions:write`). */
export class Carts {
  /** @internal */
  constructor(private readonly core: Core) {}

  /**
   * Send cart events (`POST /v1/carts/events`): they go to the customer's Customer Trail, their cart and the flows
   * that start on cart events. Send `customerId` (the signed-in customer) or `clickId`. In private mode the API
   * refuses `customerId`: send `clickId` there. `eventId` makes a resend safe.
   *
   * @example
   * await clikgate.carts.reportEvents({ customerId: user.id, events: [{ eventId, type: 'add_to_cart', productId: 'sku_123', quantity: 2, unitAmountMinor: 450000, currency: 'NGN' }] });
   */
  async reportEvents(params: ReportCartEventsParams, requestOptions: RequestOptions = {}): Promise<CartEventsResult> {
    const p = (params ?? {}) as Partial<ReportCartEventsParams>;
    if (!Array.isArray(p.events) || p.events.length === 0) throw localError('invalid_argument', 'Send at least one cart event.', 'events');
    const now = this.core.clock.now();
    const events = p.events.map((event, i) =>
      atIndex(i, () => {
        const e = asObject(event) as Partial<CartEvent> | null;
        if (!e) throw localError('invalid_argument', 'Each cart event must be an object.', 'events');
        return defined({
          event_id: e.eventId ?? undefined,
          type: e.type ?? undefined,
          product_id: e.productId ?? undefined,
          quantity: e.quantity ?? undefined,
          unit_amount_minor: e.unitAmountMinor ?? undefined,
          currency: e.currency ?? undefined,
          occurred_at: timeWire(e.occurredAt, now, 'occurred_at'),
        });
      }),
    );
    const body = defined({ customer_id: p.customerId ?? undefined, click_id: p.clickId ?? undefined, consent: p.consent ?? undefined, events });
    const { data } = await this.core.requester.request<CartEventsResult>({ method: 'POST', path: '/v1/carts/events', body, ...requestOptions });
    return data;
  }
}
