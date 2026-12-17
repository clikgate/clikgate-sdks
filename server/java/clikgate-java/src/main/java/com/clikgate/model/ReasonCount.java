package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** How many people ended (or didn't enter) for one reason. {@code count} is null when 1 to 9 or hidden. */
public final class ReasonCount extends WireObject {
  public ReasonCount(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getReason() {
    return string("reason");
  }

  public @Nullable Integer getCount() {
    return intNumber("count");
  }

  public @Nullable String getText() {
    return string("text");
  }

  /** Each field that is null to protect small groups, with why: {@code fewer_than_10} or {@code withheld}; empty when nothing is hidden. */
  public Map<String, String> getHidden() {
    return hiddenFields("hidden");
  }
}
