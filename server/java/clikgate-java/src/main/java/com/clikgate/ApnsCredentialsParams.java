package com.clikgate;

import org.jspecify.annotations.Nullable;

/**
 * The app's Apple push key for {@link Push#setApnsCredentials}. {@code toString()} leaves the key out.
 *
 * <pre>{@code
 * clikgate.push().setApnsCredentials(appId, ApnsCredentialsParams.builder()
 *     .keyId("ABC123DEFG").teamId("DEF123GHIJ").topic("com.shop.app").p8(p8).build());
 * }</pre>
 */
public final class ApnsCredentialsParams {
  /** Apple's production push service. */
  public static final String ENVIRONMENT_PRODUCTION = "production";
  /** Apple's sandbox push service (development builds). */
  public static final String ENVIRONMENT_SANDBOX = "sandbox";

  final @Nullable String keyId;
  final @Nullable String teamId;
  final @Nullable String topic;
  final @Nullable String p8;
  final @Nullable String environment;

  private ApnsCredentialsParams(Builder b) {
    this.keyId = b.keyId;
    this.teamId = b.teamId;
    this.topic = b.topic;
    this.p8 = b.p8;
    this.environment = b.environment;
  }

  public static Builder builder() {
    return new Builder();
  }

  @Override
  public String toString() {
    return "ApnsCredentialsParams{keyId=" + keyId + ", teamId=" + teamId + ", topic=" + topic + ", environment=" + environment + "}";
  }

  /** Builder for {@link ApnsCredentialsParams}. */
  public static final class Builder {
    private @Nullable String keyId;
    private @Nullable String teamId;
    private @Nullable String topic;
    private @Nullable String p8;
    private @Nullable String environment;

    Builder() {}

    /** The key's 10-character ID from Apple. */
    public Builder keyId(@Nullable String keyId) {
      this.keyId = keyId;
      return this;
    }

    /** Your 10-character Apple team ID. */
    public Builder teamId(@Nullable String teamId) {
      this.teamId = teamId;
      return this;
    }

    /** The app's bundle ID. */
    public Builder topic(@Nullable String topic) {
      this.topic = topic;
      return this;
    }

    /** The private key text of the {@code .p8} file ({@code -----BEGIN PRIVATE KEY-----…}), sent as given. */
    public Builder p8(@Nullable String p8) {
      this.p8 = p8;
      return this;
    }

    /**
     * {@code production} or {@code sandbox} ({@link #ENVIRONMENT_PRODUCTION}, {@link #ENVIRONMENT_SANDBOX}). Unset, the
     * API picks {@code production} for live keys and {@code sandbox} for test keys.
     */
    public Builder environment(@Nullable String environment) {
      this.environment = environment;
      return this;
    }

    public ApnsCredentialsParams build() {
      return new ApnsCredentialsParams(this);
    }
  }
}
