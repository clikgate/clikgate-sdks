package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One path within a category row of an A/B test breakdown. */
public final class AbCategoryPath extends WireObject {
  public AbCategoryPath(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getKey() {
    return string("key");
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

  /** Each field that is null to protect small groups, with why: {@code fewer_than_10} or {@code withheld}; empty when nothing is hidden. */
  public Map<String, String> getHidden() {
    return hiddenFields("hidden");
  }
}
