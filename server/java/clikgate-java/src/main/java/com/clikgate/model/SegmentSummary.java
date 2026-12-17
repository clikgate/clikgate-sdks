package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A segment's page: size history, joined and left, sample members and where it is used. */
public final class SegmentSummary extends WireObject {
  public SegmentSummary(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable Segment getSegment() {
    return object("segment", Segment::new);
  }

  /** One point per day ({@code day}, {@code size}; size null under 10), oldest first. */
  public List<@Nullable Object> getSizeHistory() {
    return list("size_history");
  }

  /** {@code joined} and {@code left} in the last 7 days; each null when 1 to 9 ("Fewer than 10"). */
  public Map<String, @Nullable Object> getLast7Days() {
    return mapOrEmpty("last_7_days");
  }

  /** {@code joined} and {@code left} in the last 30 days; each null when 1 to 9. */
  public Map<String, @Nullable Object> getLast30Days() {
    return mapOrEmpty("last_30_days");
  }

  /** Up to 10 members ({@code customer}, {@code customer_id}), newest first; empty when fewer than 10. */
  public List<@Nullable Object> getSample() {
    return list("sample");
  }

  /** {@code inapp_messages}, {@code segments}, {@code export_schedules} and {@code webhook_endpoints}. */
  public Map<String, @Nullable Object> getWhereUsed() {
    return mapOrEmpty("where_used");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
