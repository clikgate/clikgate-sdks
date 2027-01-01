package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The {@code data.object} of a {@code partner_earning.*} event: {@code partner_commission} on the decision events, {@code partner_earning} (with {@code id}, {@code kind} and {@code approved_at}) on {@code partner_earning.approved}. Every field is optional. Unknown fields are kept in {@link #toMap()}. */
public final class CreatorCommission extends WireObject {
  public CreatorCommission(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code partner_commission} or {@code partner_earning} */
  public @Nullable String getObject() {
    return string("object");
  }

  public @Nullable String getEarningId() {
    return string("earning_id");
  }

  /** Give an in-app reward once per key: the same on every retry of one delivery request. */
  public @Nullable String getIdempotencyKey() {
    return string("idempotency_key");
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

  /** {@code money}, {@code in_app}, {@code gift} or {@code credit}. */
  public @Nullable String getRewardType() {
    return string("reward_type");
  }

  /** Money only, else null. */
  public @Nullable Long getAmountMinor() {
    return longNumber("amount_minor");
  }

  public @Nullable String getRewardLabel() {
    return string("reward_label");
  }

  public @Nullable String getRewardKey() {
    return string("reward_key");
  }

  /** Null for money. */
  public @Nullable Long getQuantity() {
    return longNumber("quantity");
  }

  /** The value you entered, for your cost reports only. */
  public @Nullable Long getValueMinor() {
    return longNumber("value_minor");
  }

  public @Nullable String getCurrency() {
    return string("currency");
  }

  public @Nullable String getStatus() {
    return string("status");
  }

  public @Nullable String getTrigger() {
    return string("trigger");
  }

  /** The linked user of your app, or null. */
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

  /** Your customer ID when you sent one, else null. */
  public @Nullable String getCustomerId() {
    return string("customer_id");
  }

  public @Nullable CreatorChecks getChecks() {
    return object("checks", CreatorChecks::new);
  }

  public @Nullable String getReasonCode() {
    return string("reason_code");
  }

  /** Your own note; creators never see it. */
  public @Nullable String getDecisionNote() {
    return string("decision_note");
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

  public @Nullable String getDeliveryStatus() {
    return string("delivery_status");
  }

  public @Nullable String getDeliveryFailReason() {
    return string("delivery_fail_reason");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }

  /** The earning ID ({@code partner_earning.approved}). */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getPartnerDisplayName() {
    return string("partner_display_name");
  }

  public @Nullable String getKind() {
    return string("kind");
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

  public @Nullable String getPostTagId() {
    return string("post_tag_id");
  }

  public @Nullable Instant getApprovedAt() {
    return instant("approved_at");
  }
}
