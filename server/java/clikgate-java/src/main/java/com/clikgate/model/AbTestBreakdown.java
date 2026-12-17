package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A flow A/B test split by a category ({@code object} {@code ab_breakdown}). For looking, not deciding. */
public final class AbTestBreakdown extends WireObject {
  public AbTestBreakdown(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getFlowId() {
    return string("flow_id");
  }

  public @Nullable String getStepId() {
    return string("step_id");
  }

  public @Nullable String getCategory() {
    return string("category");
  }

  public List<AbCategoryRow> getRows() {
    return objects("rows", AbCategoryRow::new);
  }

  public @Nullable String getNote() {
    return string("note");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
