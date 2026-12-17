package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One variant within a category row of a website message A/B breakdown. */
public final class WebsiteBreakdownPath extends WireObject {
  public WebsiteBreakdownPath(@Nullable Map<String, ?> fields) {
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
}
