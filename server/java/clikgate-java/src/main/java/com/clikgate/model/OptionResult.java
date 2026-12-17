package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The count and share of one option (or one rating, {@code option_id} {@code "1"} to {@code "5"}). */
public final class OptionResult extends WireObject {
  public OptionResult(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getOptionId() {
    return string("option_id");
  }

  /** Null when fewer than 10 (or withheld). */
  public @Nullable Long getCount() {
    return longNumber("count");
  }

  /** {@code "1,204"}, {@code "Fewer than 10"} or {@code "Hidden"}. */
  public @Nullable String getCountText() {
    return string("count_text");
  }

  /** Share of the question's responses, 0 to 1; null with the count. */
  public @Nullable Double getShare() {
    return doubleNumber("share");
  }

  /** Hidden only so that a small group can't be worked out by subtraction (it may be 10 or more). */
  public boolean isWithheld() {
    return Boolean.TRUE.equals(bool("withheld"));
  }
}
