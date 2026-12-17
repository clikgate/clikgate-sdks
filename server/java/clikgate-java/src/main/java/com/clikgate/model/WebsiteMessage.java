package com.clikgate.model;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A website message ({@code object} {@code website_message}): a bar, pop-up, corner or inline message the web script shows on your website. {@code id} is {@code iam_…}, the same ID family as in-app messages. */
public final class WebsiteMessage extends WireObject {
  public WebsiteMessage(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code iam_…} */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getName() {
    return string("name");
  }

  public @Nullable String getChannel() {
    return string("channel");
  }

  /** {@code draft}, {@code waiting_for_approval}, {@code scheduled}, {@code live}, {@code paused}, {@code ended} or {@code archived}. */
  public @Nullable String getStatus() {
    return string("status");
  }

  /** {@code top_bar}, {@code bottom_bar}, {@code popup}, {@code corner}, {@code inline} or {@code inline_carousel}. */
  public @Nullable String getFormat() {
    return string("format");
  }

  public @Nullable String getPlaceKey() {
    return string("place_key");
  }

  /** The layout, as in-app messages describe it. */
  public Map<String, @Nullable Object> getContent() {
    return mapOrEmpty("content");
  }

  public Map<String, @Nullable Object> getTranslations() {
    return mapOrEmpty("translations");
  }

  public @Nullable String getDefaultLanguage() {
    return string("default_language");
  }

  public Map<String, @Nullable Object> getPlaceholderFallbacks() {
    return mapOrEmpty("placeholder_fallbacks");
  }

  public @Nullable Map<String, @Nullable Object> getTrigger() {
    return mapOrNull("trigger");
  }

  public Map<String, @Nullable Object> getAudience() {
    return mapOrEmpty("audience");
  }

  public Map<String, @Nullable Object> getSchedule() {
    return mapOrEmpty("schedule");
  }

  public Map<String, @Nullable Object> getLimits() {
    return mapOrEmpty("limits");
  }

  public @Nullable Map<String, @Nullable Object> getExperiment() {
    return mapOrNull("experiment");
  }

  public boolean isShowOnCheckout() {
    return Boolean.TRUE.equals(bool("show_on_checkout"));
  }

  public List<String> getDomains() {
    return strings("domains");
  }

  public boolean isPersonAimed() {
    return Boolean.TRUE.equals(bool("person_aimed"));
  }

  /** The flows that show it ({@code id}, {@code name}). */
  public List<Map<String, @Nullable Object>> getUsedInFlows() {
    return maps("used_in_flows");
  }

  public boolean isPoweredByMark() {
    return Boolean.TRUE.equals(bool("powered_by_mark"));
  }

  public List<String> getNeedsBlocks() {
    return strings("needs_blocks");
  }

  public @Nullable Map<String, @Nullable Object> getSigning() {
    return mapOrNull("signing");
  }

  public @Nullable String getTemplateId() {
    return string("template_id");
  }

  public @Nullable Integer getVersion() {
    return intNumber("version");
  }

  public boolean hasUnpublishedChanges() {
    return Boolean.TRUE.equals(bool("has_unpublished_changes"));
  }

  public @Nullable String getSubmittedBy() {
    return string("submitted_by");
  }

  public @Nullable Instant getSubmittedAt() {
    return instant("submitted_at");
  }

  public @Nullable String getApprovedBy() {
    return string("approved_by");
  }

  public @Nullable Instant getApprovedAt() {
    return instant("approved_at");
  }

  public @Nullable String getRejectionReason() {
    return string("rejection_reason");
  }

  public @Nullable Instant getPublishedAt() {
    return instant("published_at");
  }

  public @Nullable Instant getPausedAt() {
    return instant("paused_at");
  }

  public @Nullable Instant getEndedAt() {
    return instant("ended_at");
  }

  public @Nullable Instant getArchivedAt() {
    return instant("archived_at");
  }

  public @Nullable String getCreatedBy() {
    return string("created_by");
  }

  public @Nullable Instant getCreatedAt() {
    return instant("created_at");
  }

  public @Nullable Instant getUpdatedAt() {
    return instant("updated_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
