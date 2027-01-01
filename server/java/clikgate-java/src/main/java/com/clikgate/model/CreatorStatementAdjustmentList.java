package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The result of {@code creatorProgramme().listStatementAdjustments(...)} ({@code object} {@code list}, not paged). */
public final class CreatorStatementAdjustmentList extends WireObject {
  public CreatorStatementAdjustmentList(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public List<CreatorStatementAdjustment> getData() {
    return objects("data", CreatorStatementAdjustment::new);
  }
}
