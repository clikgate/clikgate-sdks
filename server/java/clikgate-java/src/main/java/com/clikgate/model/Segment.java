package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A segment: a named group of customers defined by rules, whose membership updates by itself, or a manual group. */
public final class Segment extends WireObject {
  public Segment(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code seg_…} */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getName() {
    return string("name");
  }

  public @Nullable String getDescription() {
    return string("description");
  }

  /** {@code rules} (members follow the rules) or {@code manual} (people are added and removed by you); {@code rules} when absent. */
  public String getKind() {
    String kind = string("kind");
    return kind == null ? "rules" : kind;
  }

  /** {@code {match, conditions}} as the API sent it; empty for a manual group. */
  public Map<String, @Nullable Object> getRules() {
    return mapOrEmpty("rules");
  }

  /** The ready-made segment this started as, or null. */
  public @Nullable String getReadyMade() {
    return string("ready_made");
  }

  /** Rules that change with time alone; rechecked every hour. */
  public boolean isTimeBased() {
    return Boolean.TRUE.equals(bool("time_based"));
  }

  /** Customers in it now: always the exact number. */
  public @Nullable Long getSize() {
    return longNumber("size");
  }

  /** {@code "1,204 customers now"} or {@code "3 customers now"}. */
  public @Nullable String getSizeText() {
    return string("size_text");
  }

  public @Nullable Instant getSizeUpdatedAt() {
    return instant("size_updated_at");
  }

  public @Nullable Instant getLastRecountAt() {
    return instant("last_recount_at");
  }

  public @Nullable Instant getCreatedAt() {
    return instant("created_at");
  }

  public @Nullable Instant getUpdatedAt() {
    return instant("updated_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
