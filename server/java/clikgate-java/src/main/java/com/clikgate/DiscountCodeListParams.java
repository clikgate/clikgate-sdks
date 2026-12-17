package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The fields of {@link DiscountCodeLists#create(DiscountCodeListParams)} ({@code name} required) and
 * {@link DiscountCodeLists#update(String, DiscountCodeListParams)}. Only the fields you set are sent.
 *
 * <pre>{@code
 * DiscountCodeListParams.builder().name("December 10% off").lowCodesAlert(50).build();
 * }</pre>
 */
public final class DiscountCodeListParams {
  private final Map<String, Object> body;

  private DiscountCodeListParams(Map<String, Object> body) {
    this.body = body;
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, Object> wire() {
    return new LinkedHashMap<>(body);
  }

  /** Builder for {@link DiscountCodeListParams}. */
  public static final class Builder {
    private final Map<String, Object> body = new LinkedHashMap<>();

    Builder() {}

    public Builder name(@Nullable String name) {
      if (name == null) {
        body.remove("name");
      } else {
        body.put("name", name);
      }
      return this;
    }

    /** Warn when fewer than this many codes are left. */
    public Builder lowCodesAlert(@Nullable Integer lowCodesAlert) {
      if (lowCodesAlert == null) {
        body.remove("low_codes_alert");
      } else {
        body.put("low_codes_alert", lowCodesAlert);
      }
      return this;
    }

    public DiscountCodeListParams build() {
      return new DiscountCodeListParams(new LinkedHashMap<>(body));
    }
  }
}
