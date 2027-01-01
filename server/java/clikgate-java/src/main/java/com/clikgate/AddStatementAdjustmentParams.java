package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The parameters of {@link CreatorProgramme#addStatementAdjustment}.
 *
 * <pre>{@code
 * AddStatementAdjustmentParams.builder().month("2026-12").text("Bonus counted twice; corrected here.").amountMinor(-500000L).build();
 * }</pre>
 */
public final class AddStatementAdjustmentParams {
  private final Map<String, Object> values;

  private AddStatementAdjustmentParams(Map<String, Object> values) {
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

  /** Builder for {@link AddStatementAdjustmentParams}. */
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

    /** Required: the statement month, {@code YYYY-MM}. */
    public Builder month(@Nullable String month) {
      return put("month", month);
    }

    /** Required: the note, up to 300 characters (never logged). */
    public Builder text(@Nullable String text) {
      return put("text", text);
    }

    /** A signed amount in minor units of the programme currency, shown on the statement only. */
    public Builder amountMinor(@Nullable Long amountMinor) {
      return put("amount_minor", amountMinor);
    }

    public AddStatementAdjustmentParams build() {
      return new AddStatementAdjustmentParams(new LinkedHashMap<>(v));
    }
  }
}
