package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One arrow on the flow map: how many people went from one step to the next. */
public final class ArrowPerformance extends WireObject {
  public ArrowPerformance(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getFromStepId() {
    return string("from_step_id");
  }

  public @Nullable String getPath() {
    return string("path");
  }

  public @Nullable String getToStepId() {
    return string("to_step_id");
  }

  /** Null when 1 to 9 or hidden. */
  public @Nullable Integer getPeople() {
    return intNumber("people");
  }

  public @Nullable String getText() {
    return string("text");
  }

  /** Each field that is null to protect small groups, with why: {@code fewer_than_10} or {@code withheld}; empty when nothing is hidden. */
  public Map<String, String> getHidden() {
    return hiddenFields("hidden");
  }
}
