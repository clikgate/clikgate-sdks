package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** Push messages Clikgate sent for an app, by delivery state. */
public final class PushDeliveryCounts extends WireObject {
  public PushDeliveryCounts(@Nullable Map<String, ?> fields) {
    super(fields);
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
}
