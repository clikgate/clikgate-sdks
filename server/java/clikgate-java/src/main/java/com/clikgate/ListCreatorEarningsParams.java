package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Filters for {@link CreatorProgramme#listEarnings} and {@link CreatorProgramme#listEarningsPage}. Only the fields you set are sent.
 *
 * <pre>{@code
 * ListCreatorEarningsParams.builder().status("awaiting_decision").rewardType("in_app").limit(50).build();
 * }</pre>
 */
public final class ListCreatorEarningsParams {
  /** No filters. */
  public static final ListCreatorEarningsParams NONE = builder().build();

  private final Map<String, Object> values;

  private ListCreatorEarningsParams(Map<String, Object> values) {
    this.values = values;
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, Object> query() {
    return new LinkedHashMap<>(values);
  }

  @Nullable Object value(String wireName) {
    return values.get(wireName);
  }

  /** Builder for {@link ListCreatorEarningsParams}. */
  public static final class Builder {
    private final Map<String, Object> v = new LinkedHashMap<>();

    Builder() {}

    private Builder put(String key, @Nullable Object value) {
      if (value == null) {
        v.remove(key);
      } else {
        v.put(key, value);
      }
      return this;
    }

    /** An earning status ({@code on_hold}, {@code earned}, {@code approved}, …) or a work list ({@code awaiting_decision}, {@code waiting_for_link}, {@code delivery_failed}, {@code delivery_overdue}). */
    public Builder status(@Nullable String status) {
      return put("status", status);
    }

    /** One creator ({@code prt_…}). */
    public Builder partnerId(@Nullable String partnerId) {
      return put("partner_id", partnerId);
    }

    /** {@code money}, {@code credit}, {@code gift} or {@code in_app}. */
    public Builder rewardType(@Nullable String rewardType) {
      return put("reward_type", rewardType);
    }

    /** Page size. */
    public Builder limit(@Nullable Integer limit) {
      return put("limit", limit);
    }

    /** {@link CreatorProgramme#listEarningsPage} only: the cursor of the page to fetch. */
    public Builder startingAfter(@Nullable String startingAfter) {
      return put("starting_after", startingAfter);
    }

    /** {@link CreatorProgramme#listEarningsPage} only: fetch the page before this cursor. */
    public Builder endingBefore(@Nullable String endingBefore) {
      return put("ending_before", endingBefore);
    }

    public ListCreatorEarningsParams build() {
      return new ListCreatorEarningsParams(new LinkedHashMap<>(v));
    }
  }
}
