package com.clikgate.model;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** Every A/B test of a flow ({@code object} {@code flow_ab_results}). */
public final class FlowAbTests extends WireObject {
  public FlowAbTests(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getFlowId() {
    return string("flow_id");
  }

  public @Nullable LocalDate getDateFrom() {
    return localDate("date_from");
  }

  public @Nullable LocalDate getDateTo() {
    return localDate("date_to");
  }

  public List<AbTestResult> getTests() {
    return objects("tests", AbTestResult::new);
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
