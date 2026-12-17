package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** How many people left a step with one outcome. */
public final class StepOutcomeCount extends WireObject {
  public StepOutcomeCount(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getOutcome() {
    return string("outcome");
  }

  public @Nullable String getReason() {
    return string("reason");
  }

  public @Nullable Integer getCount() {
    return intNumber("count");
  }

  public @Nullable String getText() {
    return string("text");
  }

  /** Each field that is null to protect small groups, with why: {@code fewer_than_10} or {@code withheld}; empty when nothing is hidden. */
  public Map<String, String> getHidden() {
    return hiddenFields("hidden");
  }
}
