package com.clikgate;

import com.clikgate.internal.Dates;
import java.time.Instant;
import java.time.OffsetDateTime;
import org.jspecify.annotations.Nullable;

/**
 * One item of {@link Installations#reportPushResults(java.util.List)}, and the values the provider helpers
 * {@link Installations#pushResultFromApns} and {@link Installations#pushResultFromFcm} return ({@link #UNREGISTERED},
 * {@link #DELIVERED}, {@link #OTHER}).
 *
 * <pre>{@code
 * PushResult item = PushResult.builder().appId(appId).installationId(installationId).result("unregistered").provider("apns").build();
 * }</pre>
 *
 * <p>{@code toString()} leaves the installation ID out.
 */
public final class PushResult {
  /** The app was uninstalled: report it with {@link Installations#reportUninstalled}. */
  public static final String UNREGISTERED = "unregistered";

  /** The push was delivered: report it with {@link Installations#reportStillInstalled}. */
  public static final String DELIVERED = "delivered";

  /** Says nothing about the app (a bad token, a quota, a network problem): never report it. */
  public static final String OTHER = "other";

  final @Nullable String appId;
  final @Nullable String installationId;
  final @Nullable String result;
  final @Nullable String observedAt;
  final @Nullable String provider;
  final @Nullable String checkRequestId;

  private PushResult(Builder b) {
    this.appId = b.appId;
    this.installationId = b.installationId;
    this.result = b.result;
    this.observedAt = b.observedAt;
    this.provider = b.provider;
    this.checkRequestId = b.checkRequestId;
  }

  public static Builder builder() {
    return new Builder();
  }

  @Override
  public String toString() {
    return "PushResult{appId=" + appId + ", installationId=[redacted], result=" + result + ", provider=" + provider + ", checkRequestId=" + checkRequestId + "}";
  }

  /** Builder for {@link PushResult}. */
  public static final class Builder {
    private @Nullable String appId;
    private @Nullable String installationId;
    private @Nullable String result;
    private @Nullable String observedAt;
    private @Nullable String provider;
    private @Nullable String checkRequestId;

    Builder() {}

    /** The Clikgate app the installation belongs to ({@code app_…}). Required. */
    public Builder appId(@Nullable String appId) {
      this.appId = appId;
      return this;
    }

    /** The installation ID (from the {@code Clikgate-Installation} header). Required. Never logged. */
    public Builder installationId(@Nullable String installationId) {
      this.installationId = installationId;
      return this;
    }

    /** {@code unregistered}, {@code still_installed} or {@code no_push_token}, sent as given. Required. */
    public Builder result(@Nullable String result) {
      this.result = result;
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

    /** {@code apns} or {@code fcm}. */
    public Builder provider(@Nullable String provider) {
      this.provider = provider;
      return this;
    }

    /** The {@code id} of the {@code installation.uninstall_check_requested} request this answers ({@code ucr_…}). */
    public Builder checkRequestId(@Nullable String checkRequestId) {
      this.checkRequestId = checkRequestId;
      return this;
    }

    public PushResult build() {
      return new PushResult(this);
    }
  }
}
