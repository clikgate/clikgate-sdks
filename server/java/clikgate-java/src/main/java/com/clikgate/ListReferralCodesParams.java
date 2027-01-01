package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Filters for {@link ReferralCodes#list(ListReferralCodesParams)} and
 * {@link ReferralCodes#listPage(ListReferralCodesParams)}. Only the fields you set are sent.
 *
 * <pre>{@code
 * ListReferralCodesParams.builder().programId(programId).origin("custom").status("active").limit(100).build();
 * }</pre>
 */
public final class ListReferralCodesParams {
  /** No filters. */
  public static final ListReferralCodesParams NONE = builder().build();

  private final Map<String, Object> query;

  private ListReferralCodesParams(Map<String, Object> query) {
    this.query = query;
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, Object> query() {
    return new LinkedHashMap<>(query);
  }

  /** Builder for {@link ListReferralCodesParams}. */
  public static final class Builder {
    private final Map<String, Object> q = new LinkedHashMap<>();

    Builder() {}

    private Builder put(String key, @Nullable Object value) {
      if (value == null) {
        q.remove(key);
      } else {
        q.put(key, value);
      }
      return this;
    }

    public Builder programId(@Nullable String programId) {
      return put("program_id", programId);
    }

    /** {@code custom} (made by hand) or {@code program} (the programme's own codes for its referrers). */
    public Builder origin(@Nullable String origin) {
      return put("origin", origin);
    }

    /** {@code active} or {@code disabled}. */
    public Builder status(@Nullable String status) {
      return put("status", status);
    }

    /** {@code person}, {@code partner} or {@code campaign}. */
    public Builder ownerType(@Nullable String ownerType) {
      return put("owner_type", ownerType);
    }

    public Builder referrerId(@Nullable String referrerId) {
      return put("referrer_id", referrerId);
    }

    public Builder partnerId(@Nullable String partnerId) {
      return put("partner_id", partnerId);
    }

    /** Search text, up to 80 characters. */
    public Builder q(@Nullable String q) {
      return put("q", q);
    }

    /** Page size, 1-100 (default 25). */
    public Builder limit(@Nullable Integer limit) {
      return put("limit", limit);
    }

    /** {@link ReferralCodes#listPage} only: the cursor of the page to fetch (a page's {@code getNextCursor()}). */
    public Builder startingAfter(@Nullable String cursor) {
      return put("starting_after", cursor);
    }

    /** {@link ReferralCodes#listPage} only: fetch the page before this cursor. */
    public Builder endingBefore(@Nullable String cursor) {
      return put("ending_before", cursor);
    }

    public ListReferralCodesParams build() {
      return new ListReferralCodesParams(new LinkedHashMap<>(q));
    }
  }
}
