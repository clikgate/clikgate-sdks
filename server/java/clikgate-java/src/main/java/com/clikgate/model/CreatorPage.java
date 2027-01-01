package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One page of {@code creatorProgramme().listCreatorsPage(...)} ({@code object} {@code list}). */
public final class CreatorPage extends WireObject {
  public CreatorPage(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public List<Creator> getData() {
    return objects("data", Creator::new);
  }

  public boolean hasMore() {
    return Boolean.TRUE.equals(bool("has_more"));
  }

  public @Nullable String getNextCursor() {
    return string("next_cursor");
  }
}
