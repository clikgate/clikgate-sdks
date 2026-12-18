package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The delivery counts of one push step of a flow. */
public final class FlowPushStepResult extends WireObject {
  public FlowPushStepResult(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getStepId() {
    return string("step_id");
  }

  public long getDelivered() {
    return longOrZero("delivered");
  }

  public long getFailed() {
    return longOrZero("failed");
  }

  public long getPending() {
    return longOrZero("pending");
  }

  public long getOpened() {
    return longOrZero("opened");
  }

  /**
   * Failed pushes by reason ({@code unregistered}, {@code bad_token}, {@code credentials_rejected},
   * {@code provider_error}, {@code no_credentials}, …); empty when none.
   */
  public Map<String, Long> getFailedByReason() {
    return counts("failed_by_reason");
  }
}
