package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** What a {@link ReferralCode} brought in. Revenue counts confirmed payments only. */
public final class ReferralCodeStats extends WireObject {
  public ReferralCodeStats(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public long getUses() {
    return longOrZero("uses");
  }

  public long getSignUps() {
    return longOrZero("sign_ups");
  }

  public long getGoals() {
    return longOrZero("goals");
  }

  public long getNewPayingCustomers() {
    return longOrZero("new_paying_customers");
  }

  /** Confirmed revenue per currency, in minor units. */
  public List<ReferralCodeRevenue> getConfirmedRevenue() {
    return objects("confirmed_revenue", ReferralCodeRevenue::new);
  }
}
