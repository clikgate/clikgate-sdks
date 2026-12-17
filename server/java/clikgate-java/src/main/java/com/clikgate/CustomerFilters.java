package com.clikgate;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Filters of {@link Customers#list(ListCustomersParams)}, sent with the API's wire names. Only the filters you set are
 * sent. Dates are {@code YYYY-MM-DD}.
 *
 * <pre>{@code
 * CustomerFilters.builder().status("repeat", "first_time_buyer").firstSeenFrom(LocalDate.of(2026, 9, 1)).appInstalled(true).build();
 * }</pre>
 */
public final class CustomerFilters {
  private final Map<String, Object> body;

  private CustomerFilters(Map<String, Object> body) {
    this.body = body;
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, Object> wire() {
    return new LinkedHashMap<>(body);
  }

  /** Builder for {@link CustomerFilters}. */
  public static final class Builder {
    private final Map<String, Object> body = new LinkedHashMap<>();

    Builder() {}

    private Builder strings(String key, @Nullable Collection<String> values) {
      if (values == null) {
        body.remove(key);
      } else {
        body.put(key, new ArrayList<String>(values));
      }
      return this;
    }

    private Builder value(String key, @Nullable Object value) {
      if (value == null) {
        body.remove(key);
      } else {
        body.put(key, value);
      }
      return this;
    }

    private static List<String> of(String... values) {
      return Arrays.asList(values);
    }

    /** {@code new}, {@code first_time_buyer}, {@code repeat}, {@code inactive}. */
    public Builder status(String... statuses) {
      return strings("status", of(statuses));
    }

    public Builder status(@Nullable Collection<String> statuses) {
      return strings("status", statuses);
    }

    /** Channel words ({@code instagram}, {@code whatsapp}, {@code direct}, …). */
    public Builder firstChannel(String... channels) {
      return strings("first_channel", of(channels));
    }

    public Builder campaignId(String... ids) {
      return strings("campaign_id", of(ids));
    }

    public Builder linkId(String... ids) {
      return strings("link_id", of(ids));
    }

    public Builder partnerId(String... ids) {
      return strings("partner_id", of(ids));
    }

    public Builder referred(@Nullable Boolean referred) {
      return value("referred", referred);
    }

    public Builder referrerId(String... ids) {
      return strings("referrer_id", of(ids));
    }

    /** False: customers without your app. */
    public Builder appInstalled(@Nullable Boolean appInstalled) {
      return value("app_installed", appInstalled);
    }

    /** {@code ios}, {@code android}, {@code web}. */
    public Builder platform(String... platforms) {
      return strings("platform", of(platforms));
    }

    /** ISO country codes. */
    public Builder country(String... countries) {
      return strings("country", of(countries));
    }

    /** Customers with any of these tags (up to 20; compared without case). */
    public Builder tag(String... tags) {
      return strings("tag", of(tags));
    }

    /** {@link #tag(String...)} from a collection; null removes the filter. */
    public Builder tag(@Nullable Collection<String> tags) {
      return strings("tag", tags);
    }

    /** Customers in this segment now ({@code seg_…}). */
    public Builder segmentId(@Nullable String segmentId) {
      return value("segment_id", segmentId);
    }

    public Builder firstSeenFrom(@Nullable LocalDate date) {
      return value("first_seen_from", date == null ? null : date.toString());
    }

    /** {@code YYYY-MM-DD}, sent as given. */
    public Builder firstSeenFrom(@Nullable String date) {
      return value("first_seen_from", date);
    }

    public Builder firstSeenTo(@Nullable LocalDate date) {
      return value("first_seen_to", date == null ? null : date.toString());
    }

    public Builder firstSeenTo(@Nullable String date) {
      return value("first_seen_to", date);
    }

    public Builder lastActivityFrom(@Nullable LocalDate date) {
      return value("last_activity_from", date == null ? null : date.toString());
    }

    public Builder lastActivityFrom(@Nullable String date) {
      return value("last_activity_from", date);
    }

    public Builder lastActivityTo(@Nullable LocalDate date) {
      return value("last_activity_to", date == null ? null : date.toString());
    }

    public Builder lastActivityTo(@Nullable String date) {
      return value("last_activity_to", date);
    }

    public Builder paymentsMin(@Nullable Long n) {
      return value("payments_min", n);
    }

    public Builder paymentsMax(@Nullable Long n) {
      return value("payments_max", n);
    }

    /** Paid so far, at least, in minor units. */
    public Builder paidMinMinor(@Nullable Long minor) {
      return value("paid_min_minor", minor);
    }

    public Builder paidMaxMinor(@Nullable Long minor) {
      return value("paid_max_minor", minor);
    }

    public CustomerFilters build() {
      return new CustomerFilters(new LinkedHashMap<>(body));
    }
  }
}
