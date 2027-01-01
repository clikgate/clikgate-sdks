package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The parameters of {@link CreatorProgramme#updateDecisionSettings}. Only the fields you set are sent.
 *
 * <pre>{@code
 * UpdateDecisionSettingsParams.builder().decisionMode("business").decisionTimeoutDays(14).build();
 * }</pre>
 */
public final class UpdateDecisionSettingsParams {
  private final Map<String, Object> values;

  private UpdateDecisionSettingsParams(Map<String, Object> values) {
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

  /** Builder for {@link UpdateDecisionSettingsParams}. */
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

    /** {@code manual}, {@code automatic} or {@code business} (Business decides). */
    public Builder decisionMode(@Nullable String decisionMode) {
      return put("decision_mode", decisionMode);
    }

    /** Business decides: days to decide, 1 to 90. */
    public Builder decisionTimeoutDays(@Nullable Integer decisionTimeoutDays) {
      return put("decision_timeout_days", decisionTimeoutDays);
    }

    /** Without a decision in time: {@code keep_waiting}, {@code approve} or {@code reject}. */
    public Builder decisionTimeoutAction(@Nullable String decisionTimeoutAction) {
      return put("decision_timeout_action", decisionTimeoutAction);
    }

    /** 1 to 720: an in-app reward your server hasn't confirmed by then shows as overdue. */
    public Builder deliveryOverdueHours(@Nullable Integer deliveryOverdueHours) {
      return put("delivery_overdue_hours", deliveryOverdueHours);
    }

    public UpdateDecisionSettingsParams build() {
      return new UpdateDecisionSettingsParams(new LinkedHashMap<>(v));
    }
  }
}
