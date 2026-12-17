package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One problem {@code flows().check} found: {@code severity} {@code error} blocks publishing, {@code warning} doesn't. */
public final class FlowProblem extends WireObject {
  public FlowProblem(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getCode() {
    return string("code");
  }

  /** {@code error} or {@code warning}. */
  public @Nullable String getSeverity() {
    return string("severity");
  }

  public @Nullable String getStepId() {
    return string("step_id");
  }

  public @Nullable String getField() {
    return string("field");
  }

  public @Nullable String getMessage() {
    return string("message");
  }
}
