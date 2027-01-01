package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A milestone's reward beyond cash. Unknown fields are kept in {@link #toMap()}. */
public final class CreatorMilestoneReward extends WireObject {
  public CreatorMilestoneReward(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code in_app} or {@code gift}. */
  public @Nullable String getType() {
    return string("type");
  }

  public @Nullable String getLabel() {
    return string("label");
  }

  /** In-app: your key for it. */
  public @Nullable String getRewardKey() {
    return string("reward_key");
  }

  public @Nullable Long getQuantity() {
    return longNumber("quantity");
  }

  /** For your cost reports only. */
  public @Nullable Long getValueMinor() {
    return longNumber("value_minor");
  }

  /** {@code server} or {@code manual}. */
  public @Nullable String getDelivery() {
    return string("delivery");
  }
}
