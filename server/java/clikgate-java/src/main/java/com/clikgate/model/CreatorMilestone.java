package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The {@code data.object} of a {@code partner_milestone.*} event ({@code object} {@code partner_milestone_award}): a creator reached a milestone once. Unknown fields are kept in {@link #toMap()}. */
public final class CreatorMilestone extends WireObject {
  public CreatorMilestone(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code partner_milestone_award} */
  public @Nullable String getObject() {
    return string("object");
  }

  /** The award ({@code pma_…}). */
  public @Nullable String getId() {
    return string("id");
  }

  /** {@code pml_…} */
  public @Nullable String getMilestoneId() {
    return string("milestone_id");
  }

  public @Nullable String getProgramId() {
    return string("program_id");
  }

  public @Nullable String getPartnerId() {
    return string("partner_id");
  }

  public @Nullable String getTrigger() {
    return string("trigger");
  }

  /** Null means any goal. */
  public @Nullable String getGoalKey() {
    return string("goal_key");
  }

  public @Nullable Long getCount() {
    return longNumber("count");
  }

  /** The milestone reward's earning, or null. */
  public @Nullable String getEarningId() {
    return string("earning_id");
  }

  public @Nullable Instant getReachedAt() {
    return instant("reached_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
