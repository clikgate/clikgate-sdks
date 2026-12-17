package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** Every version of a flow ({@code object} {@code list}; not paged). */
public final class FlowVersionList extends WireObject {
  private final List<FlowVersion> data;

  public FlowVersionList(@Nullable Map<String, ?> fields) {
    super(fields);
    this.data = objects("data", FlowVersion::new);
  }

  public List<FlowVersion> getData() {
    return data;
  }
}
