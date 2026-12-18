package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One stored push key in a {@link PushSendingStatus}: its provider and whether it works. */
public final class PushCredentialState extends WireObject {
  public PushCredentialState(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code apns} or {@code fcm} ({@link PushProvider}). */
  public @Nullable String getProvider() {
    return string("provider");
  }

  /** {@code untested}, {@code valid} or {@code invalid}. */
  public @Nullable String getStatus() {
    return string("status");
  }
}
