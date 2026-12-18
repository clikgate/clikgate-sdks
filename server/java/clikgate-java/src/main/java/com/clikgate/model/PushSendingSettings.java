package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** An app's push sending settings, as stored ({@code push().updateSending(…)}). */
public final class PushSendingSettings extends WireObject {
  public PushSendingSettings(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** Clikgate sends the app's flow push messages. */
  public boolean isClikgateSends() {
    return Boolean.TRUE.equals(bool("clikgate_sends"));
  }
}
