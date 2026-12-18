package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** Apple's or Firebase's answer to one test push ({@code push().testCredentials(…)}). */
public final class PushTestResult extends WireObject {
  public PushTestResult(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code push_test_result} */
  public @Nullable String getObject() {
    return string("object");
  }

  /** {@code apns} or {@code fcm} ({@link PushProvider}). */
  public @Nullable String getProvider() {
    return string("provider");
  }

  /**
   * {@code accepted}, {@code unregistered}, {@code bad_token}, {@code auth_error}, {@code rate_limited} or
   * {@code error}; a plain string, so a result added later works too.
   */
  public @Nullable String getResult() {
    return string("result");
  }

  /** The provider's HTTP status, or null. */
  public @Nullable Integer getHttpStatus() {
    return intNumber("http_status");
  }

  /** The provider's reason, or null. */
  public @Nullable String getProviderReason() {
    return string("provider_reason");
  }

  public @Nullable Long getLatencyMs() {
    return longNumber("latency_ms");
  }

  public boolean isLivemode() {
    return Boolean.TRUE.equals(bool("livemode"));
  }
}
