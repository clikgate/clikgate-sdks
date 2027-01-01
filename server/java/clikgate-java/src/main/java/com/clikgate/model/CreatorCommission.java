package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The {@code data.object} of a {@code partner_earning.*} event ({@code object} {@code partner_commission}): an earning waiting for, or changed by, a decision. Unknown fields are kept in {@link #toMap()}. */
public final class CreatorCommission extends WireObject {
  public CreatorCommission(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code partner_commission} */
  public @Nullable String getObject() {
    return string("object");
  }

  /** The earning ID. */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getProgramId() {
    return string("program_id");
  }

  public @Nullable String getPartnerId() {
    return string("partner_id");
  }

  public @Nullable String getPartnerReference() {
    return string("partner_reference");
  }

  public @Nullable String getPartnerDisplayName() {
    return string("partner_display_name");
  }

  public @Nullable String getKind() {
    return string("kind");
  }

  public @Nullable Long getAmountMinor() {
    return longNumber("amount_minor");
  }

  public @Nullable String getCurrency() {
    return string("currency");
  }

  public @Nullable String getStatus() {
    return string("status");
  }

  public @Nullable String getReasonCode() {
    return string("reason_code");
  }

  /** Your own note; creators never see it. */
  public @Nullable String getDecisionNote() {
    return string("decision_note");
  }

  public @Nullable String getGoalKey() {
    return string("goal_key");
  }

  public @Nullable String getLinkId() {
    return string("link_id");
  }

  public @Nullable Instant getCountedAt() {
    return instant("counted_at");
  }

  public @Nullable Instant getHoldUntil() {
    return instant("hold_until");
  }

  public @Nullable Instant getDecisionDueAt() {
    return instant("decision_due_at");
  }

  public @Nullable Instant getApprovedAt() {
    return instant("approved_at");
  }

  public @Nullable Instant getPaidAt() {
    return instant("paid_at");
  }

  public @Nullable CreatorOrder getOrder() {
    return object("order", CreatorOrder::new);
  }

  public @Nullable String getRewardType() {
    return string("reward_type");
  }

  public @Nullable String getRewardLabel() {
    return string("reward_label");
  }

  public @Nullable String getRewardKey() {
    return string("reward_key");
  }

  public @Nullable Long getQuantity() {
    return longNumber("quantity");
  }

  public @Nullable Long getValueMinor() {
    return longNumber("value_minor");
  }

  public @Nullable String getExternalUserId() {
    return string("external_user_id");
  }

  /** Only when no user is linked, else null. */
  public @Nullable CreatorContact getPartner() {
    return object("partner", CreatorContact::new);
  }

  public @Nullable CreatorAction getAction() {
    return object("action", CreatorAction::new);
  }

  public @Nullable String getCustomerId() {
    return string("customer_id");
  }

  public @Nullable CreatorChecks getChecks() {
    return object("checks", CreatorChecks::new);
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
