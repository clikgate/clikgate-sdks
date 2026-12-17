package com.clikgate.model;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The answer of {@code installations().reportPushResults(…)} ({@code object} {@code push_results}): one outcome per
 * item, in order. {@code toString()} leaves the installation IDs out.
 */
public final class PushResults extends WireObject {
  public PushResults(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public List<PushResultOutcome> getResults() {
    return objects("results", PushResultOutcome::new);
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }

  @Override
  public String toString() {
    Map<String, @Nullable Object> shown = new LinkedHashMap<>(toMap());
    List<Object> results = new ArrayList<>();
    for (PushResultOutcome o : getResults()) {
      results.add(PushResultOutcome.redacted(o.toMap()));
    }
    if (shown.containsKey("results")) {
      shown.put("results", results);
    }
    return "PushResults" + shown;
  }
}
