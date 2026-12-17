package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One category value of a flow breakdown. */
public final class BreakdownRow extends WireObject {
  public BreakdownRow(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getValue() {
    return string("value");
  }

  public @Nullable String getLabel() {
    return string("label");
  }

  public @Nullable Integer getEntered() {
    return intNumber("entered");
  }

  public @Nullable Integer getConverted() {
    return intNumber("converted");
  }

  public @Nullable Double getRate() {
    return doubleNumber("rate");
  }

  public @Nullable Long getConfirmedRevenueMinor() {
    return longNumber("confirmed_revenue_minor");
  }

  public @Nullable String getCurrency() {
    return string("currency");
  }

  /** Each field that is null to protect small groups, with why: {@code fewer_than_10} or {@code withheld}; empty when nothing is hidden. */
  public Map<String, String> getHidden() {
    return hiddenFields("hidden");
  }
}
