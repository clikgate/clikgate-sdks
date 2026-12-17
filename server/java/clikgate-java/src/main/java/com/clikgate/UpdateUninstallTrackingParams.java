package com.clikgate;

import org.jspecify.annotations.Nullable;

/**
 * Options of {@link Installations#updateUninstallTracking}: only the settings you set change; at least one is required.
 *
 * <pre>{@code
 * clikgate.installations().updateUninstallTracking(appId, UpdateUninstallTrackingParams.builder()
 *     .enabled(true).serverReports(true).clikgatePush(UpdateUninstallTrackingParams.CLIKGATE_PUSH_OFF).build());
 * }</pre>
 */
public final class UpdateUninstallTrackingParams {
  /** Clikgate sends the silent pushes with your uploaded push keys. */
  public static final String CLIKGATE_PUSH_ON = "on";
  /** Clikgate never sends silent pushes for this app. */
  public static final String CLIKGATE_PUSH_OFF = "off";
  /** On while the app has push keys (the default). */
  public static final String CLIKGATE_PUSH_FOLLOW_KEYS = "follow_keys";

  final @Nullable Boolean enabled;
  final @Nullable Boolean serverReports;
  final @Nullable Boolean serverCheckRequests;
  final @Nullable String clikgatePush;

  private UpdateUninstallTrackingParams(Builder b) {
    this.enabled = b.enabled;
    this.serverReports = b.serverReports;
    this.serverCheckRequests = b.serverCheckRequests;
    this.clikgatePush = b.clikgatePush;
  }

  public static Builder builder() {
    return new Builder();
  }

  @Override
  public String toString() {
    return "UpdateUninstallTrackingParams{enabled=" + enabled + ", serverReports=" + serverReports + ", serverCheckRequests="
        + serverCheckRequests + ", clikgatePush=" + clikgatePush + "}";
  }

  /** Builder for {@link UpdateUninstallTrackingParams}. */
  public static final class Builder {
    private @Nullable Boolean enabled;
    private @Nullable Boolean serverReports;
    private @Nullable Boolean serverCheckRequests;
    private @Nullable String clikgatePush;

    Builder() {}

    /** Uninstall tracking for the app, on or off. */
    public Builder enabled(@Nullable Boolean enabled) {
      this.enabled = enabled;
      return this;
    }

    /** Your server reports what its own pushes tell it. */
    public Builder serverReports(@Nullable Boolean serverReports) {
      this.serverReports = serverReports;
      return this;
    }

    /** Clikgate asks your server to check (the {@code installation.uninstall_check_requested} webhook). */
    public Builder serverCheckRequests(@Nullable Boolean serverCheckRequests) {
      this.serverCheckRequests = serverCheckRequests;
      return this;
    }

    /** {@code on}, {@code off} or {@code follow_keys} (the {@code CLIKGATE_PUSH_…} constants). */
    public Builder clikgatePush(@Nullable String clikgatePush) {
      this.clikgatePush = clikgatePush;
      return this;
    }

    public UpdateUninstallTrackingParams build() {
      return new UpdateUninstallTrackingParams(this);
    }
  }
}
