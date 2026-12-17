package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A website message's totals for the period. Counts of people are null when 1 to 9 or hidden. */
public final class WebsiteResultTotals extends WireObject {
  public WebsiteResultTotals(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable Integer getViews() {
    return intNumber("views");
  }

  public @Nullable Integer getPeople() {
    return intNumber("people");
  }

  public @Nullable Integer getCloses() {
    return intNumber("closes");
  }

  public @Nullable Integer getClicks() {
    return intNumber("clicks");
  }

  public @Nullable Double getClickRate() {
    return doubleNumber("click_rate");
  }

  public @Nullable Integer getAnswers() {
    return intNumber("answers");
  }

  public @Nullable Integer getAnonymousAnswers() {
    return intNumber("anonymous_answers");
  }

  public @Nullable Integer getReveals() {
    return intNumber("reveals");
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

  public @Nullable String getCurrency() {
    return string("currency");
  }

  public @Nullable Integer getNotTrackedVisits() {
    return intNumber("not_tracked_visits");
  }
}
