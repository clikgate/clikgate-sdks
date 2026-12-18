package com.clikgate;

import org.jspecify.annotations.Nullable;

/**
 * A test send for {@link Push#testCredentials}: the provider whose stored key is used and a device push token of your
 * own test device. {@code toString()} leaves the token out.
 *
 * <pre>{@code
 * PushTestResult result = clikgate.push().testCredentials(appId, TestPushCredentialsParams.builder()
 *     .provider(PushProvider.FCM).token(testDeviceToken).validateOnly(true).build());
 * }</pre>
 */
public final class TestPushCredentialsParams {
  final @Nullable String provider;
  final @Nullable String token;
  final @Nullable Boolean validateOnly;

  private TestPushCredentialsParams(Builder b) {
    this.provider = b.provider;
    this.token = b.token;
    this.validateOnly = b.validateOnly;
  }

  public static Builder builder() {
    return new Builder();
  }

  @Override
  public String toString() {
    return "TestPushCredentialsParams{provider=" + provider + ", validateOnly=" + validateOnly + "}";
  }

  /** Builder for {@link TestPushCredentialsParams}. */
  public static final class Builder {
    private @Nullable String provider;
    private @Nullable String token;
    private @Nullable Boolean validateOnly;

    Builder() {}

    /** {@code apns} or {@code fcm} ({@link com.clikgate.model.PushProvider}). */
    public Builder provider(@Nullable String provider) {
      this.provider = provider;
      return this;
    }

    /** A device push token of your own test device. Never logged. */
    public Builder token(@Nullable String token) {
      this.token = token;
      return this;
    }

    /** Firebase only: check the push without delivering it (the API refuses it for {@code apns}). */
    public Builder validateOnly(@Nullable Boolean validateOnly) {
      this.validateOnly = validateOnly;
      return this;
    }

    public TestPushCredentialsParams build() {
      return new TestPushCredentialsParams(this);
    }
  }
}
