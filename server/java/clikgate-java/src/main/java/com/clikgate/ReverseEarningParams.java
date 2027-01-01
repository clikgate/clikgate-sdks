package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The parameters of {@link CreatorProgramme#reverse}.
 *
 * <pre>{@code
 * ReverseEarningParams.builder().reasonCode(RejectReason.REFUNDED).build();
 * }</pre>
 */
public final class ReverseEarningParams {
  private final Map<String, Object> values;

  private ReverseEarningParams(Map<String, Object> values) {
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

  /** Builder for {@link ReverseEarningParams}. */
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

    /** Required: a {@link com.clikgate.model.RejectReason} value. */
    public Builder reasonCode(@Nullable String reasonCode) {
      return put("reason_code", reasonCode);
    }

    /** Your own note, up to 300 characters (creators never see it; never logged). */
    public Builder note(@Nullable String note) {
      return put("note", note);
    }

    public ReverseEarningParams build() {
      return new ReverseEarningParams(new LinkedHashMap<>(v));
    }
  }
}
