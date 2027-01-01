package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A creator of a creator programme ({@code object} {@code partner}). Unknown fields are kept. Unknown fields are kept in {@link #toMap()}. */
public final class Creator extends WireObject {
  public Creator(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code partner} */
  public @Nullable String getObject() {
    return string("object");
  }

  /** {@code prt_…} */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getProgramId() {
    return string("program_id");
  }

  public @Nullable String getGroupId() {
    return string("group_id");
  }

  /** {@code invited}, {@code applied}, {@code active}, {@code paused} or {@code removed}. */
  public @Nullable String getStatus() {
    return string("status");
  }

  public @Nullable String getDisplayName() {
    return string("display_name");
  }

  public @Nullable String getEmail() {
    return string("email");
  }

  public @Nullable String getHandle() {
    return string("handle");
  }

  /** Your accounting reference, not the linked user. */
  public @Nullable String getExternalRef() {
    return string("external_ref");
  }

  public @Nullable String getCode() {
    return string("code");
  }

  public @Nullable String getLinkUrl() {
    return string("link_url");
  }

  /** The linked user of your app (your own user ID), or null. */
  public @Nullable String getExternalUserId() {
    return string("external_user_id");
  }

  public @Nullable Instant getJoinedAt() {
    return instant("joined_at");
  }

  public @Nullable Instant getCreatedAt() {
    return instant("created_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
