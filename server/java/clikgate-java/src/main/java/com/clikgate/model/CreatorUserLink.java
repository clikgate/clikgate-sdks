package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The link between a creator and a user of your app ({@code object} {@code partner_user_link}). Unknown fields are kept in {@link #toMap()}. */
public final class CreatorUserLink extends WireObject {
  public CreatorUserLink(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code partner_user_link} */
  public @Nullable String getObject() {
    return string("object");
  }

  public @Nullable String getPartnerId() {
    return string("partner_id");
  }

  public @Nullable String getProgramId() {
    return string("program_id");
  }

  public @Nullable Boolean getLinked() {
    return bool("linked");
  }

  /** Your own user ID, or null when unlinked. */
  public @Nullable String getExternalUserId() {
    return string("external_user_id");
  }

  /** {@code per_…}, or null. */
  public @Nullable String getPersonId() {
    return string("person_id");
  }

  public @Nullable Instant getLinkedAt() {
    return instant("linked_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
