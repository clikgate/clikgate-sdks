package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A milestone of a creator programme's settings ({@code object} {@code partner_milestone}): after {@code count} approved actions of {@code trigger}, money or a reward beyond cash, once per creator. Unknown fields are kept in {@link #toMap()}. */
public final class CreatorMilestoneSetting extends WireObject {
  public CreatorMilestoneSetting(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code partner_milestone} */
  public @Nullable String getObject() {
    return string("object");
  }

  /** {@code pml_…} */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getProgramId() {
    return string("program_id");
  }

  /** {@code paid_order}, {@code new_paying_customer}, {@code goal} or {@code install}. */
  public @Nullable String getTrigger() {
    return string("trigger");
  }

  public @Nullable String getGoalKey() {
    return string("goal_key");
  }

  public @Nullable Long getCount() {
    return longNumber("count");
  }

  /** Money, else null. */
  public @Nullable Long getAmountMinor() {
    return longNumber("amount_minor");
  }

  /** A reward beyond cash, else null. */
  public @Nullable CreatorMilestoneReward getReward() {
    return object("reward", CreatorMilestoneReward::new);
  }

  public @Nullable Instant getCreatedAt() {
    return instant("created_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
