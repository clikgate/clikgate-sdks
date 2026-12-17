package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The object of {@code flow.step_failed} ({@code object} {@code flow_step_result}). */
public final class FlowStepFailure extends WireObject {
  public FlowStepFailure(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getFlowId() {
    return string("flow_id");
  }

  public @Nullable String getVersionId() {
    return string("version_id");
  }

  public @Nullable String getEntryId() {
    return string("entry_id");
  }

  public @Nullable String getStepId() {
    return string("step_id");
  }

  public @Nullable String getStepType() {
    return string("step_type");
  }

  public @Nullable String getReason() {
    return string("reason");
  }

  public @Nullable Integer getAttempts() {
    return intNumber("attempts");
  }

  /** Null for people Clikgate doesn't know by customer ID, and in private mode. */
  public @Nullable String getCustomerId() {
    return string("customer_id");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
