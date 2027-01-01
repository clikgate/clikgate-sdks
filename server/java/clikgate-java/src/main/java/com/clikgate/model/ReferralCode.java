package com.clikgate.model;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * A referral code of a programme ({@code object} {@code referral_code}): a custom code made by hand
 * ({@code origin} {@code custom}) or one of the programme's own codes for its referrers ({@code program}, read-only
 * here). Unknown fields are kept in {@link #toMap()}.
 */
public final class ReferralCode extends WireObject {
  public ReferralCode(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code cod_…} */
  public @Nullable String getId() {
    return string("id");
  }

  /** The code, in upper case. */
  public @Nullable String getCode() {
    return string("code");
  }

  /** {@code custom} or {@code program}. */
  public @Nullable String getOrigin() {
    return string("origin");
  }

  /** {@code active} or {@code disabled}. */
  public @Nullable String getStatus() {
    return string("status");
  }

  public @Nullable String getProgramId() {
    return string("program_id");
  }

  public @Nullable ReferralCodeOwnerInfo getOwner() {
    return object("owner", ReferralCodeOwnerInfo::new);
  }

  public @Nullable String getLabel() {
    return string("label");
  }

  public @Nullable Instant getValidFrom() {
    return instant("valid_from");
  }

  public @Nullable Instant getValidUntil() {
    return instant("valid_until");
  }

  /** Null when there is no limit. */
  public @Nullable Integer getMaxUses() {
    return intNumber("max_uses");
  }

  /** {@code ios}, {@code android}, {@code web}; empty for every platform. */
  public List<String> getPlatforms() {
    return strings("platforms");
  }

  /** ISO 3166-1 alpha-2 codes; empty for every country. */
  public List<String> getCountries() {
    return strings("countries");
  }

  public long getUses() {
    return longOrZero("uses");
  }

  public @Nullable Instant getFirstUsedAt() {
    return instant("first_used_at");
  }

  /** True after the first use: the code and programme can't change any more. */
  public boolean isLocked() {
    return Boolean.TRUE.equals(bool("locked"));
  }

  public @Nullable String getLinkId() {
    return string("link_id");
  }

  /** The code's short link. */
  public @Nullable String getUrl() {
    return string("url");
  }

  /** The programme's code URL for this code, or null. */
  public @Nullable String getCodeUrl() {
    return string("code_url");
  }

  /** The API path of the short link's QR code. */
  public @Nullable String getQrPath() {
    return string("qr_path");
  }

  /** Who made the code; null for programme codes. */
  public @Nullable ReferralCodeCreator getCreatedBy() {
    return object("created_by", ReferralCodeCreator::new);
  }

  public @Nullable Instant getCreatedAt() {
    return instant("created_at");
  }

  public @Nullable Instant getUpdatedAt() {
    return instant("updated_at");
  }

  /** Null when not sent. */
  public @Nullable ReferralCodeStats getStats() {
    return object("stats", ReferralCodeStats::new);
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
