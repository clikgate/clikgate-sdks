package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** Whether a code can be used ({@code object} {@code referral_code_check}); nothing is made. */
public final class ReferralCodeCheck extends WireObject {
  public ReferralCodeCheck(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** The code as the API would keep it (upper case). */
  public @Nullable String getCode() {
    return string("code");
  }

  public boolean isAvailable() {
    return Boolean.TRUE.equals(bool("available"));
  }

  /** {@code taken}, {@code invalid}, or null when available. */
  public @Nullable String getReason() {
    return string("reason");
  }

  public @Nullable String getMessage() {
    return string("message");
  }

  /** Free codes to offer instead; empty when available. */
  public List<String> getSuggestions() {
    return strings("suggestions");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
