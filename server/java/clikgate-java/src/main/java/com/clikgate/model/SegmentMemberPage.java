package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One page of a segment's members, with the exact number of members. */
public final class SegmentMemberPage extends WireObject {
  private final List<SegmentMember> data;

  public SegmentMemberPage(@Nullable Map<String, ?> fields) {
    super(fields);
    this.data = objects("data", SegmentMember::new);
  }

  public List<SegmentMember> getData() {
    return data;
  }

  public boolean hasMore() {
    return Boolean.TRUE.equals(bool("has_more"));
  }

  public @Nullable String getNextCursor() {
    return string("next_cursor");
  }

  /** The exact number of members. */
  public long getTotal() {
    return longOrZero("total");
  }
}
