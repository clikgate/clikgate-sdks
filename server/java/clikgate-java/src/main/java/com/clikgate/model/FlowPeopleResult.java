package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The answer to {@code addPeople}, {@code addSegment}, {@code removePeople} and {@code removeEveryone}. Unknown customer IDs are counted, never listed back. */
public final class FlowPeopleResult extends WireObject {
  public FlowPeopleResult(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** People asked for. */
  public @Nullable Integer getAccepted() {
    return intNumber("accepted");
  }

  /** Customer IDs Clikgate doesn't know. */
  public @Nullable Integer getUnknown() {
    return intNumber("unknown");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
