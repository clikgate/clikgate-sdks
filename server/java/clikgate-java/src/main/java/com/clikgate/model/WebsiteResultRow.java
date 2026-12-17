package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One variant or page of a website message's results. */
public final class WebsiteResultRow extends WireObject {
  public WebsiteResultRow(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getKey() {
    return string("key");
  }

  public @Nullable Integer getViews() {
    return intNumber("views");
  }

  public @Nullable Integer getPeople() {
    return intNumber("people");
  }

  public @Nullable Integer getClicks() {
    return intNumber("clicks");
  }

  public @Nullable Double getClickRate() {
    return doubleNumber("click_rate");
  }

  public @Nullable Integer getGoals() {
    return intNumber("goals");
  }

  public @Nullable Integer getNewPayingCustomers() {
    return intNumber("new_paying_customers");
  }

  public @Nullable Long getConfirmedRevenueMinor() {
    return longNumber("confirmed_revenue_minor");
  }
}
