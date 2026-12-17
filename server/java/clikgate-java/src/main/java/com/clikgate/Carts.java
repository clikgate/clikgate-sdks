package com.clikgate;

import com.clikgate.http.RequestOptions;
import com.clikgate.internal.ApiRequest;
import com.clikgate.internal.Core;
import com.clikgate.internal.Dates;
import com.clikgate.internal.ErrorMapper;
import com.clikgate.model.CartEventsResult;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Cart events from your server: they go where the website's cart events go (the customer's Customer Trail, their cart
 * and the flows that start on cart events). Cart events are never goals, never charged and never on a meter. The API
 * key needs the {@code conversions:write} scope. The customer ID is never logged.
 */
public final class Carts {
  private final Core core;

  Carts(Core core) {
    this.core = core;
  }

  /**
   * Send cart events. Send {@code customerId} (the signed-in customer) or {@code clickId}. In private mode the API
   * refuses {@code customerId} ({@code PrivateModeFieldRejectedException}): send {@code clickId} there. The event ID
   * makes a resend safe.
   *
   * <pre>{@code
   * CartEventsResult result = clikgate.carts().reportEvents(ReportCartEventsParams.builder()
   *     .customerId(user.getId())
   *     .event(CartEvent.builder().eventId(eventId).type("add_to_cart").productId("sku_123").quantity(2).unitAmountMinor(450000).currency("NGN").build())
   *     .build());
   * }</pre>
   */
  public CartEventsResult reportEvents(@Nullable ReportCartEventsParams params) {
    return reportEvents(params, RequestOptions.NONE);
  }

  /** {@link #reportEvents(ReportCartEventsParams)} with per-call options. */
  public CartEventsResult reportEvents(@Nullable ReportCartEventsParams params, RequestOptions options) {
    if (params == null || params.events.isEmpty()) {
      throw ErrorMapper.local("invalid_argument", "Send at least one cart event.", "events");
    }
    String now = Dates.format(Instant.ofEpochMilli(core.requester.clock().nowMillis()));
    List<Object> events = new ArrayList<>();
    for (int i = 0; i < params.events.size(); i++) {
      CartEvent e = params.events.get(i);
      if (e == null) {
        throw ErrorMapper.local("invalid_argument", "Each cart event must be set.", "events").withIndex(i);
      }
      Map<String, Object> m = new LinkedHashMap<>();
      put(m, "event_id", e.eventId);
      put(m, "type", e.type);
      put(m, "product_id", e.productId);
      put(m, "quantity", e.quantity);
      put(m, "unit_amount_minor", e.unitAmountMinor);
      put(m, "currency", e.currency);
      m.put("occurred_at", e.occurredAt != null ? e.occurredAt : now);
      events.add(m);
    }
    Map<String, Object> body = new LinkedHashMap<>();
    put(body, "customer_id", params.customerId);
    put(body, "click_id", params.clickId);
    put(body, "consent", params.consent);
    body.put("events", events);
    return new CartEventsResult(Links.asMap(core.requester.request(new ApiRequest("POST", "/v1/carts/events").body(body).options(options)).data));
  }

  private static void put(Map<String, Object> m, String key, @Nullable Object value) {
    if (value != null) {
      m.put(key, value);
    }
  }
}
