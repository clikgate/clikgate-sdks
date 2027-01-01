package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** What the creator's customer did to earn the reward, or the milestone behind a milestone reward. Unknown fields are kept in {@link #toMap()}. */
public final class CreatorAction extends WireObject {
  public CreatorAction(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code order}, {@code goal}, {@code install} or {@code milestone}. */
  public @Nullable String getKind() {
    return string("kind");
  }

  public @Nullable String getOrderId() {
    return string("order_id");
  }

  public @Nullable Long getAmountMinor() {
    return longNumber("amount_minor");
  }

  public @Nullable String getGoalKey() {
    return string("goal_key");
  }

  public @Nullable String getGoalEventId() {
    return string("goal_event_id");
  }

  public @Nullable String getInstallId() {
    return string("install_id");
  }

  public @Nullable String getMilestoneId() {
    return string("milestone_id");
  }
}
