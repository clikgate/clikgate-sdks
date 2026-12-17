package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** An app's uninstall tracking status ({@code installations().getUninstallTracking(…)}). */
public final class UninstallTrackingStatus extends WireObject {
  public UninstallTrackingStatus(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code uninstall_tracking_status} */
  public @Nullable String getObject() {
    return string("object");
  }

  public @Nullable String getAppId() {
    return string("app_id");
  }

  public boolean isEnabled() {
    return Boolean.TRUE.equals(bool("enabled"));
  }

  public UninstallRoutes getRoutes() {
    return new UninstallRoutes(map("routes"));
  }

  public boolean hasPushCredentials() {
    return Boolean.TRUE.equals(bool("has_push_credentials"));
  }

  /** A webhook endpoint names {@code installation.uninstall_check_requested}. */
  public boolean isWebhookSubscribed() {
    return Boolean.TRUE.equals(bool("webhook_subscribed"));
  }

  public @Nullable String getLastReportAt() {
    return string("last_report_at");
  }

  public @Nullable String getLastRequestAt() {
    return string("last_request_at");
  }

  public boolean isRequestsPaused() {
    return Boolean.TRUE.equals(bool("requests_paused"));
  }

  public long getOpenRequests() {
    return longOrZero("open_requests");
  }

  /** The share of asked installations answered in the last 7 days, or null when none were asked. */
  public @Nullable Double getAnswerRate7d() {
    Object v = get("answer_rate_7d");
    return v instanceof Number ? Double.valueOf(((Number) v).doubleValue()) : null;
  }

  /** Uninstalls of the last 30 days by the route that found them ({@code clikgate_push}, {@code server_report}, …). */
  public @Nullable Map<String, @Nullable Object> getUninstallsBySource30d() {
    return map("uninstalls_by_source_30d");
  }

  public boolean isLivemode() {
    return Boolean.TRUE.equals(bool("livemode"));
  }
}
