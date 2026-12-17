package com.clikgate.model;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * One customer of the Customer Trail, by your own customer ID: how they first arrived, what they did since and what
 * they have paid so far (confirmed payments only, never a forecast). {@link #getSegments()} and
 * {@link #getAttributes()} are filled by {@code customers().get} and {@code customers().setAttributes}.
 */
public final class Customer extends WireObject {
  public Customer(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** The Customer Trail id ({@code ctm_…}). */
  public @Nullable String getId() {
    return string("id");
  }

  /** Your customer ID (the one identify sent); null in private mode. */
  public @Nullable String getCustomerId() {
    return string("customer_id");
  }

  /** False when the ID came without an identity token. */
  public boolean isCustomerIdVerified() {
    return Boolean.TRUE.equals(bool("customer_id_verified"));
  }

  public @Nullable FirstArrival getFirstArrivedFrom() {
    return object("first_arrived_from", FirstArrival::new);
  }

  public boolean isReferred() {
    return Boolean.TRUE.equals(bool("referred"));
  }

  /** {@code referrer_id} and the referrer's own {@code customer_id} (never a name); null when not referred. */
  public @Nullable Map<String, @Nullable Object> getReferredBy() {
    return map("referred_by");
  }

  public @Nullable Instant getFirstSeenAt() {
    return instant("first_seen_at");
  }

  public @Nullable Instant getIdentifiedAt() {
    return instant("identified_at");
  }

  /** Null for organisations without an app. */
  public @Nullable Boolean getAppInstalled() {
    return bool("app_installed");
  }

  public @Nullable String getAppPlatform() {
    return string("app_platform");
  }

  public @Nullable String getAppLanguage() {
    return string("app_language");
  }

  public @Nullable String getCountry() {
    return string("country");
  }

  public long getConfirmedPayments() {
    return longOrZero("confirmed_payments");
  }

  /** Confirmed payments so far in the reporting currency. */
  public @Nullable PaidSoFar getPaidSoFar() {
    return object("paid_so_far", PaidSoFar::new);
  }

  /** Confirmed payments so far per currency, in minor units. */
  public Map<String, @Nullable Object> getPaidByCurrency() {
    return mapOrEmpty("paid_by_currency");
  }

  public @Nullable Instant getFirstPaymentAt() {
    return instant("first_payment_at");
  }

  public @Nullable Instant getLastPaymentAt() {
    return instant("last_payment_at");
  }

  public @Nullable Long getAveragePaymentMinor() {
    return longNumber("average_payment_minor");
  }

  public long getGoalsReached() {
    return longOrZero("goals_reached");
  }

  public long getFriendsReferred() {
    return longOrZero("friends_referred");
  }

  public long getFriendsReferredPaid() {
    return longOrZero("friends_referred_paid");
  }

  public @Nullable Long getInappSeen() {
    return longNumber("inapp_seen");
  }

  public @Nullable Long getInappTapped() {
    return longNumber("inapp_tapped");
  }

  /** {@code type}, {@code at} and the IDs of the latest activity; null when none. */
  public @Nullable Map<String, @Nullable Object> getLastActivity() {
    return map("last_activity");
  }

  public @Nullable Status getStatus() {
    return object("status", Status::new);
  }

  /** The segments the customer is in now ({@code id}, {@code name}); empty when not included. */
  public List<SegmentRef> getSegments() {
    return objects("segments", SegmentRef::new);
  }

  /** Your custom attributes; empty when not included. */
  public Map<String, @Nullable Object> getAttributes() {
    return mapOrEmpty("attributes");
  }

  /** The customer's tags ({@code customers().setTags}); empty when none or not included. */
  public List<String> getTags() {
    return strings("tags");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }

  /** How a customer first arrived. */
  public static final class FirstArrival extends WireObject {
    public FirstArrival(@Nullable Map<String, ?> fields) {
      super(fields);
    }

    /** A channel word ({@code instagram}, {@code whatsapp}, …) or {@code direct}. */
    public @Nullable String getChannel() {
      return string("channel");
    }

    public @Nullable String getCampaignId() {
      return string("campaign_id");
    }

    public @Nullable String getLinkId() {
      return string("link_id");
    }

    /** The partner or agent whose link it was. */
    public @Nullable String getPartnerId() {
      return string("partner_id");
    }
  }

  /** An amount in minor units and its currency. */
  public static final class PaidSoFar extends WireObject {
    public PaidSoFar(@Nullable Map<String, ?> fields) {
      super(fields);
    }

    public long getAmountMinor() {
      return longOrZero("amount_minor");
    }

    public @Nullable String getCurrency() {
      return string("currency");
    }
  }

  /** A customer's status: {@code key} ({@code new}, {@code first_time_buyer}, {@code repeat}, {@code inactive}) and your name for it. */
  public static final class Status extends WireObject {
    public Status(@Nullable Map<String, ?> fields) {
      super(fields);
    }

    public @Nullable String getKey() {
      return string("key");
    }

    /** Your organisation's name for the status. */
    public @Nullable String getName() {
      return string("name");
    }

    public @Nullable Instant getChangedAt() {
      return instant("changed_at");
    }
  }

  /** A segment the customer is in now. */
  public static final class SegmentRef extends WireObject {
    public SegmentRef(@Nullable Map<String, ?> fields) {
      super(fields);
    }

    public @Nullable String getId() {
      return string("id");
    }

    public @Nullable String getName() {
      return string("name");
    }
  }
}
