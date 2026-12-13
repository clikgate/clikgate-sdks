package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** Every segment, with the plan's limit and how many are used. */
public final class SegmentList extends WireObject {
  public SegmentList(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public List<Segment> getData() {
    return objects("data", Segment::new);
  }

  /** Segments the plan allows (ready-made ones don't count), or null. */
  public @Nullable Long getLimit() {
    return longNumber("limit");
  }

  public long getUsed() {
    return longOrZero("used");
  }
}
