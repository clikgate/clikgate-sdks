package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The routes that find uninstalls (results merge: one uninstall per installation, the earliest time wins). */
public final class UninstallRoutes extends WireObject {
  public UninstallRoutes(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** Your server reports what its own pushes tell it ({@code installations().reportUninstalled(…)}). */
  public @Nullable Boolean getServerReports() {
    return bool("server_reports");
  }

  /** Clikgate asks your server to check (the {@code installation.uninstall_check_requested} webhook). */
  public @Nullable Boolean getServerCheckRequests() {
    return bool("server_check_requests");
  }

  /**
   * Clikgate sends the silent pushes with your uploaded push keys. In settings: true, false, or null (never chosen: on
   * while the app has push keys). In the status: whether it is on now.
   */
  public @Nullable Boolean getClikgatePush() {
    return bool("clikgate_push");
  }

  /** Status only: the stored choice (null when never chosen). */
  public @Nullable Boolean getClikgatePushChoice() {
    return bool("clikgate_push_choice");
  }
}
