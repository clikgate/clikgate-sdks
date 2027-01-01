package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** An earning of a creator ({@code object} {@code partner_earning}): money, credit, a gift or an in-app reward, with its decision and delivery state. Amounts are in minor units; unknown fields are kept. Unknown fields are kept in {@link #toMap()}. */
public final class CreatorEarning extends WireObject {
  public CreatorEarning(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code partner_earning} */
  public @Nullable String getObject() {
    return string("object");
  }

  /** {@code pen_…} */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getProgramId() {
    return string("program_id");
  }

  /** The creator ({@code prt_…}). */
  public @Nullable String getPartnerId() {
    return string("partner_id");
  }

  /** {@code rule}, {@code bonus}, {@code deduction}, {@code clawback}, {@code milestone}, … */
  public @Nullable String getKind() {
    return string("kind");
  }

  /** {@code on_hold}, {@code earned}, {@code needs_decision}, {@code approved}, {@code paid}, {@code applied}, {@code removed}, {@code reversed}, … */
  public @Nullable String getStatus() {
    return string("status");
  }

  /** {@code money}, {@code credit}, {@code gift} or {@code in_app}. */
  public @Nullable String getRewardType() {
    return string("reward_type");
  }

  public @Nullable Long getAmountMinor() {
    return longNumber("amount_minor");
  }

  public @Nullable String getCurrency() {
    return string("currency");
  }

  /** The in-app reward's label, e.g. "1 month Premium". */
  public @Nullable String getRewardLabel() {
    return string("reward_label");
  }

  /** The in-app reward's key in your app. */
  public @Nullable String getRewardKey() {
    return string("reward_key");
  }

  public @Nullable Long getQuantity() {
    return longNumber("quantity");
  }

  /** The value you entered, for reports only. */
  public @Nullable Long getValueMinor() {
    return longNumber("value_minor");
  }

  public @Nullable String getGiftName() {
    return string("gift_name");
  }

  public @Nullable String getGoalKey() {
    return string("goal_key");
  }

  public @Nullable String getGoalEventId() {
    return string("goal_event_id");
  }

  public @Nullable String getLinkId() {
    return string("link_id");
  }

  public @Nullable String getReasonCode() {
    return string("reason_code");
  }

  /** Your own note; creators never see it. */
  public @Nullable String getDecisionNote() {
    return string("decision_note");
  }

  public @Nullable Instant getHoldUntil() {
    return instant("hold_until");
  }

  /** Extra hold days so far (at most 90 in all). */
  public @Nullable Integer getHoldExtendedDays() {
    return intNumber("hold_extended_days");
  }

  public @Nullable Instant getDecisionDueAt() {
    return instant("decision_due_at");
  }

  /** {@code server} or {@code manual}. */
  public @Nullable String getDelivery() {
    return string("delivery");
  }

  /** {@code requested}, {@code delivered}, {@code failed} or {@code overdue}; null for money and gifts. */
  public @Nullable String getDeliveryStatus() {
    return string("delivery_status");
  }

  public @Nullable Instant getDeliveryRequestedAt() {
    return instant("delivery_requested_at");
  }

  /** Your own voucher or grant ID. */
  public @Nullable String getDeliveryReference() {
    return string("delivery_reference");
  }

  public @Nullable String getDeliveryFailReason() {
    return string("delivery_fail_reason");
  }

  public @Nullable Instant getDeliveryOverdueAt() {
    return instant("delivery_overdue_at");
  }

  public @Nullable String getMilestoneId() {
    return string("milestone_id");
  }

  public @Nullable Instant getCountedAt() {
    return instant("counted_at");
  }

  public @Nullable Instant getApprovedAt() {
    return instant("approved_at");
  }

  public @Nullable Instant getPaidAt() {
    return instant("paid_at");
  }

  public @Nullable Instant getAppliedAt() {
    return instant("applied_at");
  }

  public @Nullable Instant getCreatedAt() {
    return instant("created_at");
  }

  /** The creator's name. */
  public @Nullable String getPartnerDisplayName() {
    return string("partner_display_name");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
