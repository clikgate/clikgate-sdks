package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The parameters of {@link CreatorProgramme#hold}.
 *
 * <pre>{@code
 * HoldEarningParams.builder().days(30).reasonCode(RejectReason.OTHER).note("Waiting for the first repayment").build();
 * }</pre>
 */
public final class HoldEarningParams {
  private final Map<String, Object> values;

  private HoldEarningParams(Map<String, Object> values) {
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

  /** Builder for {@link HoldEarningParams}. */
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

    /** Required: the extra hold days, 1 to 90 (at most 90 extra days in all). */
    public Builder days(@Nullable Integer days) {
      return put("days", days);
    }

    /** Required: a {@link com.clikgate.model.RejectReason} value. */
    public Builder reasonCode(@Nullable String reasonCode) {
      return put("reason_code", reasonCode);
    }

    /** Your own note, up to 300 characters (creators never see it; never logged). */
    public Builder note(@Nullable String note) {
      return put("note", note);
    }

    public HoldEarningParams build() {
      return new HoldEarningParams(new LinkedHashMap<>(v));
    }
  }
}
