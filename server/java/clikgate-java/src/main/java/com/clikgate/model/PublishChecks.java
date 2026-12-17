package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** What stands between a website message and publishing ({@code object} {@code inapp_publish_checks}). */
public final class PublishChecks extends WireObject {
  public PublishChecks(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public boolean isReady() {
    return Boolean.TRUE.equals(bool("ready"));
  }

  public boolean isApprovalRequired() {
    return Boolean.TRUE.equals(bool("approval_required"));
  }

  /** Each with {@code code}, {@code severity}, {@code message}, … */
  public List<Map<String, @Nullable Object>> getProblems() {
    return maps("problems");
  }

  public @Nullable String getLanguageSummary() {
    return string("language_summary");
  }

  public List<String> getAdminCanOverride() {
    return strings("admin_can_override");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
