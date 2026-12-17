package com.clikgate.model;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** One published version of a website message ({@code object} {@code website_message_version}). */
public final class WebsiteMessageVersion extends WireObject {
  public WebsiteMessageVersion(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code iav_…} */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getMessageId() {
    return string("message_id");
  }

  public @Nullable Integer getVersion() {
    return intNumber("version");
  }

  /** The message as it was published. */
  public Map<String, @Nullable Object> getSnapshot() {
    return mapOrEmpty("snapshot");
  }

  public @Nullable String getPublishedBy() {
    return string("published_by");
  }

  public @Nullable String getApprovedBy() {
    return string("approved_by");
  }

  public @Nullable Instant getCreatedAt() {
    return instant("created_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
