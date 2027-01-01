package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The link between a creator and a user of your app ({@code object} {@code partner_user_link}). The {@code partner.user_linked} and {@code partner.user_unlinked} events carry {@code partner_id}, {@code program_id}, {@code external_user_id} (null on unlink), {@code linked_at} and {@code livemode}. Unknown fields are kept in {@link #toMap()}. */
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

  public @Nullable String getLinkedBy() {
    return string("linked_by");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
