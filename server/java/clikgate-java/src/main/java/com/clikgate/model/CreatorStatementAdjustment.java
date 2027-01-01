package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** An adjustment note on a creator's statement ({@code object} {@code partner_statement_adjustment}). The amount is shown only: nothing is collected or paid. Unknown fields are kept in {@link #toMap()}. */
public final class CreatorStatementAdjustment extends WireObject {
  public CreatorStatementAdjustment(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code partner_statement_adjustment} */
  public @Nullable String getObject() {
    return string("object");
  }

  /** {@code psa_…} */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getProgramId() {
    return string("program_id");
  }

  public @Nullable String getPartnerId() {
    return string("partner_id");
  }

  /** {@code YYYY-MM} */
  public @Nullable String getMonth() {
    return string("month");
  }

  public @Nullable String getText() {
    return string("text");
  }

  /** Signed, minor units; null when not given. */
  public @Nullable Long getAmountMinor() {
    return longNumber("amount_minor");
  }

  public @Nullable String getCurrency() {
    return string("currency");
  }

  public @Nullable Instant getCreatedAt() {
    return instant("created_at");
  }

  /** Who added the note (in a list). */
  public @Nullable String getCreatedBy() {
    return string("created_by");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
