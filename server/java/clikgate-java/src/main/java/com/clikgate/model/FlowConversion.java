package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The object of {@code flow.converted} ({@code object} {@code flow_conversion}). */
public final class FlowConversion extends WireObject {
  public FlowConversion(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getFlowId() {
    return string("flow_id");
  }

  public @Nullable String getEntryId() {
    return string("entry_id");
  }

  public @Nullable String getConversionId() {
    return string("conversion_id");
  }

  public @Nullable String getMeasure() {
    return string("measure");
  }

  public @Nullable Long getAmountMinor() {
    return longNumber("amount_minor");
  }

  public @Nullable String getCurrency() {
    return string("currency");
  }

  public @Nullable Instant getConvertedAt() {
    return instant("converted_at");
  }

  /** Null for people Clikgate doesn't know by customer ID, and in private mode. */
  public @Nullable String getCustomerId() {
    return string("customer_id");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
