package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One path of a flow's A/B test. */
public final class AbPathResult extends WireObject {
  public AbPathResult(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getKey() {
    return string("key");
  }

  public @Nullable String getName() {
    return string("name");
  }

  public boolean isControl() {
    return Boolean.TRUE.equals(bool("control"));
  }

  public @Nullable Integer getPercent() {
    return intNumber("percent");
  }

  public @Nullable Integer getPeople() {
    return intNumber("people");
  }

  public @Nullable String getPeopleText() {
    return string("people_text");
  }

  public @Nullable Integer getConversions() {
    return intNumber("conversions");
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

  public @Nullable Double getDifferenceVsControl() {
    return doubleNumber("difference_vs_control");
  }

  public @Nullable Double getPValue() {
    return doubleNumber("p_value");
  }

  /** Other counts by name (e.g. {@code taps}). */
  public Map<String, Long> getSecondary() {
    return counts("secondary");
  }

  /** Each field that is null to protect small groups, with why: {@code fewer_than_10} or {@code withheld}; empty when nothing is hidden. */
  public Map<String, String> getHidden() {
    return hiddenFields("hidden");
  }
}
