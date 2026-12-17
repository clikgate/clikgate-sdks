package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A discount code list ({@code object} {@code discount_code_list}): codes a flow step gives out, each once. */
public final class DiscountCodeList extends WireObject {
  public DiscountCodeList(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code dcl_…} */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getName() {
    return string("name");
  }

  public @Nullable Integer getTotal() {
    return intNumber("total");
  }

  public @Nullable Integer getAvailable() {
    return intNumber("available");
  }

  public @Nullable Integer getAssigned() {
    return intNumber("assigned");
  }

  public @Nullable Integer getLowCodesAlert() {
    return intNumber("low_codes_alert");
  }

  /** {@code active}, {@code low} or {@code empty}. */
  public @Nullable String getStatus() {
    return string("status");
  }

  public @Nullable Instant getCreatedAt() {
    return instant("created_at");
  }

  public @Nullable Instant getUpdatedAt() {
    return instant("updated_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
