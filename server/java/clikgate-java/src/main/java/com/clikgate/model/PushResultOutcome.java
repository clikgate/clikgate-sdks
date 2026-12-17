package com.clikgate.model;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * What happened to one reported push result. Never log the installation ID: {@code toString()} leaves it out.
 */
public final class PushResultOutcome extends WireObject {
  /** {@code applied}: the result was taken. */
  public static final String APPLIED = "applied";

  /** {@code duplicate}: already reported (the same uninstall is never applied twice). */
  public static final String DUPLICATE = "duplicate";

  /** {@code stale}: {@code observed_at} is in the future or before the app was last seen. */
  public static final String STALE = "stale";

  /** {@code unknown_installation}: no installation with this ID in this app. */
  public static final String UNKNOWN_INSTALLATION = "unknown_installation";

  /** {@code route_off}: uninstall reports from your server are off for this app. */
  public static final String ROUTE_OFF = "route_off";

  public PushResultOutcome(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** The item's position in the batch. */
  public @Nullable Integer getIndex() {
    return intNumber("index");
  }

  public @Nullable String getInstallationId() {
    return string("installation_id");
  }

  /**
   * {@code applied}, {@code duplicate}, {@code stale}, {@code unknown_installation} or {@code route_off}. A string: new
   * values may be added.
   */
  public @Nullable String getOutcome() {
    return string("outcome");
  }

  @Override
  public String toString() {
    return "PushResultOutcome" + redacted(toMap());
  }

  static Map<String, @Nullable Object> redacted(Map<String, @Nullable Object> fields) {
    Map<String, @Nullable Object> shown = new LinkedHashMap<>(fields);
    if (shown.containsKey("installation_id")) {
      shown.put("installation_id", "[redacted]");
    }
    return shown;
  }
}
