package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The parameters of {@link CreatorProgramme#markDeliveryFailed}.
 *
 * <pre>{@code
 * MarkDeliveryFailedParams.builder().reason(DeliveryFailReason.USER_NOT_FOUND).build();
 * }</pre>
 */
public final class MarkDeliveryFailedParams {
  private final Map<String, Object> values;

  private MarkDeliveryFailedParams(Map<String, Object> values) {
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

  /** Builder for {@link MarkDeliveryFailedParams}. */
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

    /** Required: a {@link com.clikgate.model.DeliveryFailReason} value. */
    public Builder reason(@Nullable String reason) {
      return put("reason", reason);
    }

    /** Your own note (never logged). */
    public Builder note(@Nullable String note) {
      return put("note", note);
    }

    public MarkDeliveryFailedParams build() {
      return new MarkDeliveryFailedParams(new LinkedHashMap<>(v));
    }
  }
}
