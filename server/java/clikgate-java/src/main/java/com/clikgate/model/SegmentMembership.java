package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The object of a {@code segment.entered} or {@code segment.left} webhook event. */
public final class SegmentMembership extends WireObject {
  public SegmentMembership(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** Your customer ID; null after the customer was deleted. */
  public @Nullable String getCustomerId() {
    return string("customer_id");
  }

  /** {@code seg_…} */
  public @Nullable String getSegmentId() {
    return string("segment_id");
  }

  public @Nullable Instant getOccurredAt() {
    return instant("occurred_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
