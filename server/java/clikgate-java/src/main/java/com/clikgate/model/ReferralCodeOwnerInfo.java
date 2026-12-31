package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The owner of a {@link ReferralCode}. */
public final class ReferralCodeOwnerInfo extends WireObject {
  public ReferralCodeOwnerInfo(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code person}, {@code partner} or {@code campaign}. */
  public @Nullable String getType() {
    return string("type");
  }

  /** The owner's referrer in the programme ({@code rfr_…}). */
  public @Nullable String getReferrerId() {
    return string("referrer_id");
  }

  /** For a partner: {@code prt_…}. */
  public @Nullable String getPartnerId() {
    return string("partner_id");
  }

  public @Nullable String getDisplayName() {
    return string("display_name");
  }
}
