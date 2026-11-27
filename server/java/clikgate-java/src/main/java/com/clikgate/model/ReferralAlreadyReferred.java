package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * A new user's later referral attempt in another programme, as {@code referral.already_referred} webhooks show it:
 * the IDs only. A new user is credited in one programme only, the first whose link or code they used.
 */
public final class ReferralAlreadyReferred extends WireObject {
  public ReferralAlreadyReferred(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** This attempt ({@code ref_...}; final, it earns nothing). */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getProgramId() {
    return string("program_id");
  }

  public @Nullable String getReferrerId() {
    return string("referrer_id");
  }

  /** {@code already_referred}. */
  public @Nullable String getStatus() {
    return string("status");
  }

  /** {@code already_referred}. */
  public @Nullable String getReason() {
    return string("reason");
  }

  /** The referral that got the credit. */
  public @Nullable String getWinningReferralId() {
    return string("winning_referral_id");
  }

  /** The programme that got the credit. */
  public @Nullable String getWinningProgramId() {
    return string("winning_program_id");
  }

  public @Nullable Instant getCreatedAt() {
    return instant("created_at");
  }
}
