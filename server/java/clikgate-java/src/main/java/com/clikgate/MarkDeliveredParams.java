package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The parameters of {@link CreatorProgramme#markDelivered} and {@link CreatorProgramme#markGiven}.
 *
 * <pre>{@code
 * MarkDeliveredParams.builder().reference(grant.getId()).build();
 * }</pre>
 */
public final class MarkDeliveredParams {
  private final Map<String, Object> values;

  private MarkDeliveredParams(Map<String, Object> values) {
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

  /** Builder for {@link MarkDeliveredParams}. */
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

    /** Your own voucher or grant ID, up to 100 characters. */
    public Builder reference(@Nullable String reference) {
      return put("reference", reference);
    }

    public MarkDeliveredParams build() {
      return new MarkDeliveredParams(new LinkedHashMap<>(v));
    }
  }
}
