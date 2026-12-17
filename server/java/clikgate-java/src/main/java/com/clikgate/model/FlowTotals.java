package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A flow's totals for the period. Counts are null when 1 to 9 or hidden. */
public final class FlowTotals extends WireObject {
  public FlowTotals(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable Integer getEntered() {
    return intNumber("entered");
  }

  public @Nullable Integer getActiveNow() {
    return intNumber("active_now");
  }

  public @Nullable Integer getCompleted() {
    return intNumber("completed");
  }

  public @Nullable Integer getReachedGoal() {
    return intNumber("reached_goal");
  }

  public @Nullable Integer getLeftEarly() {
    return intNumber("left_early");
  }

  /** People held back in the control group. */
  public @Nullable Integer getControl() {
    return intNumber("control");
  }

  public @Nullable Integer getConverted() {
    return intNumber("converted");
  }

  public @Nullable Integer getNewPayingCustomers() {
    return intNumber("new_paying_customers");
  }

  public @Nullable Long getConfirmedRevenueMinor() {
    return longNumber("confirmed_revenue_minor");
  }

  public @Nullable String getCurrency() {
    return string("currency");
  }

  /** Null when made from a hidden count. */
  public @Nullable Double getConversionRate() {
    return doubleNumber("conversion_rate");
  }

  public @Nullable Integer getSkippedByLimit() {
    return intNumber("skipped_by_limit");
  }

  /** Each field that is null to protect small groups, with why: {@code fewer_than_10} or {@code withheld}; empty when nothing is hidden. */
  public Map<String, String> getHidden() {
    return hiddenFields("hidden");
  }
}
