package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One page of {@code creatorProgramme().listEarningsPage(...)} ({@code object} {@code list}). */
public final class CreatorEarningPage extends WireObject {
  public CreatorEarningPage(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public List<CreatorEarning> getData() {
    return objects("data", CreatorEarning::new);
  }

  public boolean hasMore() {
    return Boolean.TRUE.equals(bool("has_more"));
  }

  public @Nullable String getNextCursor() {
    return string("next_cursor");
  }
}
