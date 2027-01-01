package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The parameters of {@link CreatorProgramme#linkUser}.
 *
 * <pre>{@code
 * LinkCreatorUserParams.builder().externalUserId(user.getId()).build();
 * }</pre>
 */
public final class LinkCreatorUserParams {
  private final Map<String, Object> values;

  private LinkCreatorUserParams(Map<String, Object> values) {
    this.values = values;
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, Object> wire() {
    return new LinkedHashMap<>(values);
  }

  @Nullable Object value(String wireName) {
    return values.get(wireName);
  }

  /** Builder for {@link LinkCreatorUserParams}. */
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

    /** Required: your own user ID, 1 to 128 characters (never an email or phone number; never logged). */
    public Builder externalUserId(@Nullable String externalUserId) {
      return put("external_user_id", externalUserId);
    }

    /** A person Clikgate knows ({@code per_…}). */
    public Builder personId(@Nullable String personId) {
      return put("person_id", personId);
    }

    public LinkCreatorUserParams build() {
      return new LinkCreatorUserParams(new LinkedHashMap<>(v));
    }
  }
}
