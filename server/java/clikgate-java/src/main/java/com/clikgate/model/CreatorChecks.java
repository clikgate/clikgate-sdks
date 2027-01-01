package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The result of Clikgate's own checks, which always run first. Unknown fields are kept in {@link #toMap()}. */
public final class CreatorChecks extends WireObject {
  public CreatorChecks(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code passed} or {@code flagged}. */
  public @Nullable String getResult() {
    return string("result");
  }

  public @Nullable String getCategory() {
    return string("category");
  }
}
