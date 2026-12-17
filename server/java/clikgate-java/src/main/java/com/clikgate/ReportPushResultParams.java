package com.clikgate;

import com.clikgate.internal.Dates;
import java.time.Instant;
import java.time.OffsetDateTime;
import org.jspecify.annotations.Nullable;

/**
 * Options of {@link Installations#reportUninstalled}, {@link Installations#reportStillInstalled} and
 * {@link Installations#reportNoPushToken}: the app, when the provider answered, which provider, and the check request
 * this answers.
 *
 * <pre>{@code
 * clikgate.installations().reportUninstalled(installationId, ReportPushResultParams.builder().appId(appId).provider("apns").build());
 * }</pre>
 */
public final class ReportPushResultParams {
  final @Nullable String appId;
  final @Nullable String observedAt;
  final @Nullable String provider;
  final @Nullable String checkRequestId;

  private ReportPushResultParams(Builder b) {
    this.appId = b.appId;
    this.observedAt = b.observedAt;
    this.provider = b.provider;
    this.checkRequestId = b.checkRequestId;
  }

  public static Builder builder() {
    return new Builder();
  }

  /** Options with only the app ID. */
  public static ReportPushResultParams of(String appId) {
    return builder().appId(appId).build();
  }

  @Override
  public String toString() {
    return "ReportPushResultParams{appId=" + appId + ", provider=" + provider + ", checkRequestId=" + checkRequestId + "}";
  }

  /** Builder for {@link ReportPushResultParams}. */
  public static final class Builder {
    private @Nullable String appId;
    private @Nullable String observedAt;
    private @Nullable String provider;
    private @Nullable String checkRequestId;

    Builder() {}

    /** The Clikgate app the installation belongs to ({@code app_…}). Required. */
    public Builder appId(@Nullable String appId) {
      this.appId = appId;
      return this;
    }

    /** When the provider answered (sent in UTC). Default: now. */
    public Builder observedAt(@Nullable Instant observedAt) {
      this.observedAt = observedAt == null ? null : Dates.format(observedAt);
      return this;
    }

    /** {@link #observedAt(Instant)} with an offset. */
    public Builder observedAt(@Nullable OffsetDateTime observedAt) {
      this.observedAt = observedAt == null ? null : Dates.format(observedAt);
      return this;
    }

    /** {@link #observedAt(Instant)} as an RFC 3339 string, sent as given. */
    public Builder observedAt(@Nullable String observedAt) {
      this.observedAt = observedAt;
      return this;
    }

    /** {@code apns} or {@code fcm}. Not sent by {@link Installations#reportNoPushToken}. */
    public Builder provider(@Nullable String provider) {
      this.provider = provider;
      return this;
    }

    /** The {@code id} of the {@code installation.uninstall_check_requested} request this answers ({@code ucr_…}). */
    public Builder checkRequestId(@Nullable String checkRequestId) {
      this.checkRequestId = checkRequestId;
      return this;
    }

    public ReportPushResultParams build() {
      return new ReportPushResultParams(this);
    }
  }
}
