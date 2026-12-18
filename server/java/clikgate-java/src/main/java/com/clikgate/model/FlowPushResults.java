package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** Delivery counts per push step of a flow ({@code flows().pushResults(…)}). */
public final class FlowPushResults extends WireObject {
  public FlowPushResults(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code list} */
  public @Nullable String getObject() {
    return string("object");
  }

  public @Nullable String getFlowId() {
    return string("flow_id");
  }

  public List<FlowPushStepResult> getData() {
    return objects("data", FlowPushStepResult::new);
  }
}
