package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** Who made a {@link ReferralCode}: a dashboard member or an API key. */
public final class ReferralCodeCreator extends WireObject {
  public ReferralCodeCreator(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getType() {
    return string("type");
  }

  public @Nullable String getId() {
    return string("id");
  }
}
