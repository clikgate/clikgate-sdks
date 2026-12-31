package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A free 8-character code ({@code object} {@code referral_code_suggestion}). */
public final class ReferralCodeSuggestion extends WireObject {
  public ReferralCodeSuggestion(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getCode() {
    return string("code");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
