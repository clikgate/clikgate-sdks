package com.clikgate;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Fields of {@link Carts#reportEvents(ReportCartEventsParams)}: {@code customerId} (the signed-in customer) or
 * {@code clickId}, the consent signals, and at most 50 events. {@code toString()} leaves the customer ID out.
 *
 * <pre>{@code
 * ReportCartEventsParams params = ReportCartEventsParams.builder()
 *     .customerId(user.getId())
 *     .event(CartEvent.builder().eventId(eventId).type("add_to_cart").productId("sku_123").build())
 *     .build();
 * }</pre>
 */
public final class ReportCartEventsParams {
  final @Nullable String customerId;
  final @Nullable String clickId;
  final @Nullable Map<String, Object> consent;
  final List<CartEvent> events;

  private ReportCartEventsParams(Builder b) {
    this.customerId = b.customerId;
    this.clickId = b.clickId;
    this.consent = b.consent == null ? null : Collections.unmodifiableMap(new LinkedHashMap<>(b.consent));
    this.events = Collections.unmodifiableList(new ArrayList<>(b.events));
  }

  public static Builder builder() {
    return new Builder();
  }

  @Override
  public String toString() {
    return "ReportCartEventsParams{customerId=" + (customerId == null ? null : "[redacted]") + ", clickId=" + clickId + ", events=" + events.size() + "}";
  }

  /** Builder for {@link ReportCartEventsParams}. */
  public static final class Builder {
    private @Nullable String customerId;
    private @Nullable String clickId;
    private @Nullable Map<String, Object> consent;
    private final List<CartEvent> events = new ArrayList<>();

    Builder() {}

    /**
     * Your customer ID for the signed-in customer (the one you identify users with; never read it from the request).
     * Never logged, never returned. Refused by the API in private mode: send {@link #clickId(String)} there.
     */
    public Builder customerId(@Nullable String customerId) {
      this.customerId = customerId;
      return this;
    }

    /** The Clikgate click ID ({@code clk_…}), when there is no customer ID. */
    public Builder clickId(@Nullable String clickId) {
      this.clickId = clickId;
      return this;
    }

    /** Consent signals ({@code analytics}, {@code attribution}, {@code ad_user_data}, {@code ad_personalization}), as on goals. */
    public Builder consent(@Nullable Map<String, ?> consent) {
      this.consent = consent == null ? null : new LinkedHashMap<String, Object>(consent);
      return this;
    }

    /** The events (at most 50). Replaces any added before. */
    public Builder events(@Nullable List<CartEvent> events) {
      this.events.clear();
      if (events != null) {
        this.events.addAll(events);
      }
      return this;
    }

    /** {@link #events(List)} as arguments. */
    public Builder events(CartEvent... events) {
      return events(Arrays.asList(events));
    }

    /** Add one event. */
    public Builder event(CartEvent event) {
      this.events.add(event);
      return this;
    }

    public ReportCartEventsParams build() {
      return new ReportCartEventsParams(this);
    }
  }
}
