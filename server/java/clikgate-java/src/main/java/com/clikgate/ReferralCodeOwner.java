package com.clikgate;

import com.clikgate.internal.Requester;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Who owns a custom referral code: a person by your customer ID, an existing referrer, a partner, a new campaign
 * owner or an existing campaign owner. A person is found by your customer ID only, never by email or phone. The
 * customer ID and the display name are never logged.
 *
 * <pre>{@code
 * ReferralCodeOwner.customer(user.getId());
 * ReferralCodeOwner.partner("prt_01J…");
 * ReferralCodeOwner.campaign("Radio Lagos");
 * }</pre>
 */
public final class ReferralCodeOwner {
  private final String type;
  private final @Nullable String customerId;
  private final @Nullable String displayName;
  private final @Nullable String referrerId;
  private final @Nullable String partnerId;
  private final @Nullable String name;

  private ReferralCodeOwner(
      String type, @Nullable String customerId, @Nullable String displayName, @Nullable String referrerId, @Nullable String partnerId, @Nullable String name) {
    this.type = type;
    this.customerId = customerId;
    this.displayName = displayName;
    this.referrerId = referrerId;
    this.partnerId = partnerId;
    this.name = name;
  }

  /** A person by your customer ID, found or made as a referrer of the programme. */
  public static ReferralCodeOwner customer(String customerId) {
    return new ReferralCodeOwner("person", customerId, null, null, null, null);
  }

  /** A person by your customer ID, with the name shown to the people they refer. */
  public static ReferralCodeOwner customer(String customerId, @Nullable String displayName) {
    return new ReferralCodeOwner("person", customerId, displayName, null, null, null);
  }

  /** An existing referrer of the programme ({@code rfr_…}). */
  public static ReferralCodeOwner referrer(String referrerId) {
    return new ReferralCodeOwner("person", null, null, referrerId, null, null);
  }

  /** A partner ({@code prt_…}), such as a creator or an agent. */
  public static ReferralCodeOwner partner(String partnerId) {
    return new ReferralCodeOwner("partner", null, null, null, partnerId, null);
  }

  /** A new campaign owner with no person (radio, events, posters). */
  public static ReferralCodeOwner campaign(String name) {
    return new ReferralCodeOwner("campaign", null, null, null, null, name);
  }

  /** An existing campaign owner, by its referrer ID ({@code rfr_…}). */
  public static ReferralCodeOwner campaignReferrer(String referrerId) {
    return new ReferralCodeOwner("campaign", null, null, referrerId, null, null);
  }

  /** {@code person}, {@code partner} or {@code campaign}. */
  public String getType() {
    return type;
  }

  Map<String, Object> wire() {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("type", type);
    if (referrerId == null && partnerId == null && name == null) {
      m.put("customer_user_id", Requester.requireId(customerId, "customer_id"));
      if (displayName != null) {
        m.put("display_name", displayName);
      }
    } else if (referrerId != null) {
      m.put("referrer_id", referrerId);
    } else if (partnerId != null) {
      m.put("partner_id", partnerId);
    } else {
      m.put("name", name);
    }
    return m;
  }

  @Override
  public String toString() {
    return "ReferralCodeOwner{type=" + type + "}";
  }
}
