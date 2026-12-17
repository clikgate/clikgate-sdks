package com.clikgate.model;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A flow's results split by a category ({@code object} {@code flow_breakdown}). */
public final class FlowBreakdown extends WireObject {
  public FlowBreakdown(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getFlowId() {
    return string("flow_id");
  }

  public @Nullable String getCategory() {
    return string("category");
  }

  public @Nullable LocalDate getDateFrom() {
    return localDate("date_from");
  }

  public @Nullable LocalDate getDateTo() {
    return localDate("date_to");
  }

  public List<BreakdownRow> getRows() {
    return objects("rows", BreakdownRow::new);
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
