package com.clikgate.model;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * A referral programme. Every organisation has a default one in Live and one in Test ({@link #isDefault()}), covering
 * the website and every app. Every field is in {@link #toMap()}.
 */
public final class ReferralProgram extends WireObject {
  public ReferralProgram(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** The programme ID ({@code rpg_...}). */
  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getName() {
    return string("name");
  }

  /** {@code active}, {@code paused} or {@code archived} (a plain string: new statuses can appear). */
  public @Nullable String getStatus() {
    return string("status");
  }

  public List<String> getAppIds() {
    return strings("app_ids");
  }

  public @Nullable String getLinkDomain() {
    return string("link_domain");
  }

  public @Nullable String getLinkDomainId() {
    return string("link_domain_id");
  }

  public Map<String, @Nullable Object> getLinkDefaults() {
    return mapOrEmpty("link_defaults");
  }

  public Map<String, @Nullable Object> getCodeFormat() {
    return mapOrEmpty("code_format");
  }

  public List<String> getCodeUrlPatterns() {
    return strings("code_url_patterns");
  }

  public boolean isAllowManualCodeEntry() {
    return Boolean.TRUE.equals(bool("allow_manual_code_entry"));
  }

  public @Nullable Integer getManualCodeEntryWindowDays() {
    return intNumber("manual_code_entry_window_days");
  }

  public boolean isClientLinkCreation() {
    return Boolean.TRUE.equals(bool("client_link_creation"));
  }

  public boolean isRequireIdentityToken() {
    return Boolean.TRUE.equals(bool("require_identity_token"));
  }

  public boolean isAllowProbabilistic() {
    return Boolean.TRUE.equals(bool("allow_probabilistic"));
  }

  public @Nullable Integer getAttributionWindowDays() {
    return intNumber("attribution_window_days");
  }

  /** The qualification rule; null while not set (referrals are recorded but never qualify). */
  public @Nullable Map<String, @Nullable Object> getQualification() {
    return map("qualification");
  }

  public Map<String, @Nullable Object> getFraud() {
    return mapOrEmpty("fraud");
  }

  /** True once the programme has a referrer ({@code app_ids} and {@code link_domain} can't change after that). */
  public boolean hasReferrers() {
    return Boolean.TRUE.equals(bool("has_referrers"));
  }

  /** Reward information for your records; null when there is none. */
  public @Nullable RewardInfo getReward() {
    return object("reward", RewardInfo::new);
  }

  /** The organisation's default programme for this mode. It can't be archived. */
  public boolean isDefault() {
    return Boolean.TRUE.equals(bool("is_default"));
  }

  /** The app this programme is the default for, if any. It can't be archived. */
  public @Nullable String getDefaultForAppId() {
    return string("default_for_app_id");
  }

  /** True while the organisation's plan doesn't include referrals. */
  public boolean isLocked() {
    return Boolean.TRUE.equals(bool("locked"));
  }

  /** False while its links have nowhere to send people (no app or website): creating one answers {@code no_destination}. */
  public boolean hasDestination() {
    return !Boolean.FALSE.equals(bool("has_destination"));
  }

  public @Nullable Instant getArchivedAt() {
    return instant("archived_at");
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
