package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * A milestone's reward beyond cash, for {@link CreatorMilestoneInput}.
 *
 * <pre>{@code
 * CreatorMilestoneRewardInput.builder().type("in_app").label("1 month Premium").rewardKey("premium_1m").quantity(1L).delivery("server").build();
 * }</pre>
 */
public final class CreatorMilestoneRewardInput {
  private final Map<String, Object> values;

  private CreatorMilestoneRewardInput(Map<String, Object> values) {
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

  /** Builder for {@link CreatorMilestoneRewardInput}. */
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

    /** Required: {@code in_app} or {@code gift}. */
    public Builder type(@Nullable String type) {
      return put("type", type);
    }

    /** Required: the label creators see, up to 80 characters. */
    public Builder label(@Nullable String label) {
      return put("label", label);
    }

    /** In-app: your key for it. */
    public Builder rewardKey(@Nullable String rewardKey) {
      return put("reward_key", rewardKey);
    }

    /** How many. */
    public Builder quantity(@Nullable Long quantity) {
      return put("quantity", quantity);
    }

    /** For your cost reports only. */
    public Builder valueMinor(@Nullable Long valueMinor) {
      return put("value_minor", valueMinor);
    }

    /** {@code server} or {@code manual}. */
    public Builder delivery(@Nullable String delivery) {
      return put("delivery", delivery);
    }

    public CreatorMilestoneRewardInput build() {
      return new CreatorMilestoneRewardInput(new LinkedHashMap<>(v));
    }
  }
}
