package com.clikgate.model;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * One page of a customer's timeline, newest first. The next page: {@code timeline(customerId,
 * CustomerTimelineParams.builder().before(page.getNextCursor()).build())}.
 */
public final class CustomerTimeline extends WireObject {
  public CustomerTimeline(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** The Customer Trail id ({@code ctm_…}). */
  public @Nullable String getCustomer() {
    return string("customer");
  }

  public @Nullable Instant getIdentifiedAt() {
    return instant("identified_at");
  }

  /** Where the "first payment" divider goes. */
  public @Nullable Instant getFirstPaymentAt() {
    return instant("first_payment_at");
  }

  public List<TimelineEntry> getData() {
    return objects("data", TimelineEntry::new);
  }

  public boolean hasMore() {
    return Boolean.TRUE.equals(bool("has_more"));
  }

  public @Nullable String getNextCursor() {
    return string("next_cursor");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
