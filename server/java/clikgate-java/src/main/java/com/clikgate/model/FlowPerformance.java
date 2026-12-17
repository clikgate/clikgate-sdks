package com.clikgate.model;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The flow map with numbers: steps and arrows ({@code object} {@code flow_performance}). */
public final class FlowPerformance extends WireObject {
  public FlowPerformance(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getFlowId() {
    return string("flow_id");
  }

  public @Nullable String getVersionId() {
    return string("version_id");
  }

  public @Nullable LocalDate getDateFrom() {
    return localDate("date_from");
  }

  public @Nullable LocalDate getDateTo() {
    return localDate("date_to");
  }

  public List<StepPerformance> getSteps() {
    return objects("steps", StepPerformance::new);
  }

  public List<ArrowPerformance> getArrows() {
    return objects("arrows", ArrowPerformance::new);
  }

  public @Nullable String getBiggestDropStepId() {
    return string("biggest_drop_step_id");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
