package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The result of {@code segments().addMembers} and {@code segments().removeMembers}. */
public final class GroupMembersChange extends WireObject {
  public GroupMembersChange(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** Added (or removed) now. */
  public long getChanged() {
    return longOrZero("changed");
  }

  /** Already in the group (or not in it). */
  public long getUnchanged() {
    return longOrZero("unchanged");
  }

  /** No customer with that ID in the Customer Trail. */
  public long getNotFound() {
    return longOrZero("not_found");
  }

  /** Members now; null when fewer than 10. */
  public @Nullable Long getSize() {
    return longNumber("size");
  }

  /** {@code "14 customers now"} or {@code "Fewer than 10"}. */
  public @Nullable String getSizeText() {
    return string("size_text");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
