package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A customer in a segment. */
public final class SegmentMember extends WireObject {
  public SegmentMember(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** The Customer Trail id ({@code ctm_…}). */
  public @Nullable String getCustomer() {
    return string("customer");
  }

  /** Your customer ID; null in private mode. */
  public @Nullable String getCustomerId() {
    return string("customer_id");
  }

  public @Nullable Instant getJoinedAt() {
    return instant("joined_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
