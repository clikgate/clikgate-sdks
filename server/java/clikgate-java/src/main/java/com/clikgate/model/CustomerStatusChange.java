package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The object of a {@code customer.status_changed} webhook event. */
public final class CustomerStatusChange extends WireObject {
  public CustomerStatusChange(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** Your customer ID; null after the customer was deleted. */
  public @Nullable String getCustomerId() {
    return string("customer_id");
  }

  /** {@code new}, {@code first_time_buyer}, {@code repeat} or {@code inactive}. */
  public @Nullable String getStatus() {
    return string("status");
  }

  public @Nullable String getPreviousStatus() {
    return string("previous_status");
  }

  public @Nullable Instant getOccurredAt() {
    return instant("occurred_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
