package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One page of {@code referralCodes().listPage} ({@code object} {@code list}). */
public final class ReferralCodePage extends WireObject {
  private final List<ReferralCode> data;

  public ReferralCodePage(@Nullable Map<String, ?> fields) {
    super(fields);
    this.data = objects("data", ReferralCode::new);
  }

  public List<ReferralCode> getData() {
    return data;
  }

  /** True when another page follows. */
  public boolean hasMore() {
    return Boolean.TRUE.equals(bool("has_more"));
  }

  /** Pass it as {@code startingAfter} for the next page; null on the last page. */
  public @Nullable String getNextCursor() {
    return string("next_cursor");
  }
}
