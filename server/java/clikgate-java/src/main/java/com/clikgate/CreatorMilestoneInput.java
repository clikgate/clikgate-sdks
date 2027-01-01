package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * One milestone for {@link CreatorProgramme#updateMilestones}: after {@code count} approved actions of {@code trigger}, give {@code amountMinor} (money) or a {@code reward} beyond cash, once per creator. {@code id} keeps an unchanged milestone.
 *
 * <pre>{@code
 * CreatorMilestoneInput.builder().trigger("paid_order").count(10L).amountMinor(1000000L).build();
 * }</pre>
 */
public final class CreatorMilestoneInput {
  private final Map<String, Object> values;

  private CreatorMilestoneInput(Map<String, Object> values) {
    this.values = values;
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, Object> wire() {
    return new LinkedHashMap<>(values);
  }

  @Nullable Object value(String wireName) {
    return values.get(wireName);
  }

  /** Builder for {@link CreatorMilestoneInput}. */
  public static final class Builder {
    private final Map<String, Object> v = new LinkedHashMap<>();

    Builder() {}

    private Builder put(String key, @Nullable Object value) {
      if (value == null) {
        v.remove(key);
      } else {
        v.put(key, value);
      }
      return this;
    }

    /** Keeps an unchanged milestone ({@code pml_…}). */
    public Builder id(@Nullable String id) {
      return put("id", id);
    }

    /** Required: {@code paid_order}, {@code new_paying_customer}, {@code goal} (with {@code goalKey}) or {@code install}. */
    public Builder trigger(@Nullable String trigger) {
      return put("trigger", trigger);
    }

    /** With {@code goal}: the goal's key. */
    public Builder goalKey(@Nullable String goalKey) {
      return put("goal_key", goalKey);
    }

    /** Required: the number of approved actions. */
    public Builder count(@Nullable Long count) {
      return put("count", count);
    }

    /** Money, in minor units. Give this or {@code reward}. */
    public Builder amountMinor(@Nullable Long amountMinor) {
      return put("amount_minor", amountMinor);
    }

    /** A reward beyond cash. Give this or {@code amountMinor}. */
    public Builder reward(@Nullable CreatorMilestoneRewardInput reward) {
      return put("reward", reward == null ? null : reward.wire());
    }

    public CreatorMilestoneInput build() {
      return new CreatorMilestoneInput(new LinkedHashMap<>(v));
    }
  }
}
