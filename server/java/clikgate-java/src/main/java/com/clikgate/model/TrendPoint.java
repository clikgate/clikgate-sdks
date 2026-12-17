package com.clikgate.model;

import java.time.LocalDate;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One day of a flow's trend. */
public final class TrendPoint extends WireObject {
  public TrendPoint(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable LocalDate getDay() {
    return localDate("day");
  }

  public @Nullable Integer getEntered() {
    return intNumber("entered");
  }

  public @Nullable Integer getConverted() {
    return intNumber("converted");
  }

  public @Nullable Long getConfirmedRevenueMinor() {
    return longNumber("confirmed_revenue_minor");
  }

  /** Each field that is null to protect small groups, with why: {@code fewer_than_10} or {@code withheld}; empty when nothing is hidden. */
  public Map<String, String> getHidden() {
    return hiddenFields("hidden");
  }
}
