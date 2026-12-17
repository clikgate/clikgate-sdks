package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The flow against its control group: the extra conversions and revenue the flow made. */
public final class FlowLift extends WireObject {
  public FlowLift(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public boolean isAvailable() {
    return Boolean.TRUE.equals(bool("available"));
  }

  public @Nullable Integer getFlowPeople() {
    return intNumber("flow_people");
  }

  public @Nullable Integer getControlPeople() {
    return intNumber("control_people");
  }

  public @Nullable Double getFlowRate() {
    return doubleNumber("flow_rate");
  }

  public @Nullable Double getControlRate() {
    return doubleNumber("control_rate");
  }

  public @Nullable Double getExtraConversions() {
    return doubleNumber("extra_conversions");
  }

  public @Nullable Long getExtraRevenueMinor() {
    return longNumber("extra_revenue_minor");
  }

  /** {@code clear_difference}, {@code not_clear_yet}, {@code not_enough_people} or {@code fewer_than_10}. */
  public @Nullable String getVerdict() {
    return string("verdict");
  }

  /** Each field that is null to protect small groups, with why: {@code fewer_than_10} or {@code withheld}; empty when nothing is hidden. */
  public Map<String, String> getHidden() {
    return hiddenFields("hidden");
  }
}
