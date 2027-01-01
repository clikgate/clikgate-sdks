package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** Confirmed revenue in one currency, in minor units (as on the wire). */
public final class ReferralCodeRevenue extends WireObject {
  public ReferralCodeRevenue(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** ISO 4217, e.g. {@code NGN}. */
  public @Nullable String getCurrency() {
    return string("currency");
  }

  /** The amount in minor units, e.g. kobo. */
  public long getAmountMinor() {
    return longOrZero("amount_minor");
  }
}
