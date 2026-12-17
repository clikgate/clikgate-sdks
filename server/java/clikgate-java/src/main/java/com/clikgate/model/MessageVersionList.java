package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A website message's versions ({@code object} {@code list}; not paged), as in-app messages show them. */
public final class MessageVersionList extends WireObject {
  public MessageVersionList(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public List<Map<String, @Nullable Object>> getData() {
    return maps("data");
  }
}
