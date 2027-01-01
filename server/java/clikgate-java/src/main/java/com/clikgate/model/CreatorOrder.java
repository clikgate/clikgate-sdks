package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The order behind a commission event. Unknown fields are kept in {@link #toMap()}. */
public final class CreatorOrder extends WireObject {
  public CreatorOrder(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getPlatformOrderId() {
    return string("platform_order_id");
  }

  public @Nullable Long getAmountMinor() {
    return longNumber("amount_minor");
  }

  public @Nullable String getCurrency() {
    return string("currency");
  }
}
