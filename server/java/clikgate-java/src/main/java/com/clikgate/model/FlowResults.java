package com.clikgate.model;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A flow's results for a period ({@code object} {@code flow_results}). */
public final class FlowResults extends WireObject {
  public FlowResults(@Nullable Map<String, ?> fields) {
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

  public @Nullable String getTimezone() {
    return string("timezone");
  }

  public @Nullable FlowTotals getTotals() {
    return object("totals", FlowTotals::new);
  }

  public List<ReasonCount> getEndedByReason() {
    return objects("ended_by_reason", ReasonCount::new);
  }

  public List<ReasonCount> getNotEnteredByReason() {
    return objects("not_entered_by_reason", ReasonCount::new);
  }

  public List<TrendPoint> getTrend() {
    return objects("trend", TrendPoint::new);
  }

  public @Nullable FlowLift getLift() {
    return object("lift", FlowLift::new);
  }

  public @Nullable String getCreditNote() {
    return string("credit_note");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
