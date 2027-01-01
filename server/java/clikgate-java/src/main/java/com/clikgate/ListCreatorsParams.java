package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Filters for {@link CreatorProgramme#listCreators} and {@link CreatorProgramme#listCreatorsPage}. Only the fields you set are sent.
 *
 * <pre>{@code
 * ListCreatorsParams.builder().status("active").search("tola").build();
 * }</pre>
 */
public final class ListCreatorsParams {
  /** No filters. */
  public static final ListCreatorsParams NONE = builder().build();

  private final Map<String, Object> values;

  private ListCreatorsParams(Map<String, Object> values) {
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

  /** Builder for {@link ListCreatorsParams}. */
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

    /** {@code invited}, {@code applied}, {@code active}, {@code paused} or {@code removed}. */
    public Builder status(@Nullable String status) {
      return put("status", status);
    }

    /** Creators whose name, email, handle or code contains this text. */
    public Builder search(@Nullable String search) {
      return put("search", search);
    }

    /** One creator group. */
    public Builder groupId(@Nullable String groupId) {
      return put("group_id", groupId);
    }

    /** Page size. */
    public Builder limit(@Nullable Integer limit) {
      return put("limit", limit);
    }

    /** {@link CreatorProgramme#listCreatorsPage} only: the cursor of the page to fetch. */
    public Builder startingAfter(@Nullable String startingAfter) {
      return put("starting_after", startingAfter);
    }

    /** {@link CreatorProgramme#listCreatorsPage} only: fetch the page before this cursor. */
    public Builder endingBefore(@Nullable String endingBefore) {
      return put("ending_before", endingBefore);
    }

    public ListCreatorsParams build() {
      return new ListCreatorsParams(new LinkedHashMap<>(v));
    }
  }
}
