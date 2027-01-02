package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A creator programme's decision settings ({@code object} {@code partner_decision_settings}). Unknown fields are kept in {@link #toMap()}. */
public final class CreatorDecisionSettings extends WireObject {
  public CreatorDecisionSettings(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code partner_decision_settings} */
  public @Nullable String getObject() {
    return string("object");
  }

  public @Nullable String getProgramId() {
    return string("program_id");
  }

  /** {@code manual}, {@code automatic} or {@code business} (Business decides). */
  public @Nullable String getDecisionMode() {
    return string("decision_mode");
  }

  /** Business decides: days to decide (1 to 90). */
  public @Nullable Integer getDecisionTimeoutDays() {
    return intNumber("decision_timeout_days");
  }

  /** Without a decision in time: {@code keep_waiting}, {@code approve} or {@code reject}. */
  public @Nullable String getDecisionTimeoutAction() {
    return string("decision_timeout_action");
  }

  /** Hours before an unconfirmed in-app reward shows as overdue (1 to 720). */
  public @Nullable Integer getDeliveryOverdueHours() {
    return intNumber("delivery_overdue_hours");
  }

  /**
   * When the decision mode or timeout action last changed (null: never); a change applies only to earnings whose hold
   * ends after it.
   */
  public @Nullable Instant getDecisionModeChangedAt() {
    return instant("decision_mode_changed_at");
  }

  /** Live commissions and rewards awaiting a decision now; a change doesn't apply to them. */
  public @Nullable Integer getWaitingEarningsCount() {
    return intNumber("waiting_earnings_count");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
