package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** An app's uninstall tracking settings, as stored ({@code installations().updateUninstallTracking(…)}). */
public final class UninstallTrackingSettings extends WireObject {
  public UninstallTrackingSettings(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public boolean isEnabled() {
    return Boolean.TRUE.equals(bool("enabled"));
  }

  public UninstallRoutes getRoutes() {
    return new UninstallRoutes(map("routes"));
  }
}
