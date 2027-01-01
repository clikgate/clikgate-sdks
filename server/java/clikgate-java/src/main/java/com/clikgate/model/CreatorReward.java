package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The {@code data.object} of a {@code partner_reward.*} event ({@code object} {@code partner_reward}): a reward to give or that changed. Store {@code idempotency_key} and give the reward once. Unknown fields are kept in {@link #toMap()}. */
public final class CreatorReward extends WireObject {
  public CreatorReward(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code partner_reward} */
  public @Nullable String getObject() {
    return string("object");
  }

  public @Nullable String getEarningId() {
    return string("earning_id");
  }

  /** The same on every retry of one delivery request. */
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

  public @Nullable Long getAmountMinor() {
    return longNumber("amount_minor");
  }

  public @Nullable String getCurrency() {
    return string("currency");
  }

  public @Nullable String getGiftName() {
    return string("gift_name");
  }

  public @Nullable String getStatus() {
    return string("status");
  }

  public @Nullable String getReasonCode() {
    return string("reason_code");
  }

  public @Nullable String getTrigger() {
    return string("trigger");
  }

  public @Nullable String getGoalKey() {
    return string("goal_key");
  }

  public @Nullable String getGoalEventId() {
    return string("goal_event_id");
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

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
