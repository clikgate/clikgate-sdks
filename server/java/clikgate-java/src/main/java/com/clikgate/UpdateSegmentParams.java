package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The changes of {@link Segments#update(String, UpdateSegmentParams)}. Only the fields you set are sent;
 * {@code description(null)} sends null and clears it.
 *
 * <pre>{@code
 * UpdateSegmentParams.builder().name("Buying again soon").description(null).build();
 * }</pre>
 */
public final class UpdateSegmentParams {
  private final Map<String, @Nullable Object> body;

  private UpdateSegmentParams(Map<String, @Nullable Object> body) {
    this.body = body;
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, @Nullable Object> wire() {
    return new LinkedHashMap<>(body);
  }

  /** Builder for {@link UpdateSegmentParams}. */
  public static final class Builder {
    private final Map<String, @Nullable Object> body = new LinkedHashMap<>();

    Builder() {}

    public Builder name(String name) {
      body.put("name", name);
      return this;
    }

    /** Null clears the description. */
    public Builder description(@Nullable String description) {
      body.put("description", description);
      return this;
    }

    public Builder rules(Map<String, ?> rules) {
      body.put("rules", new LinkedHashMap<String, Object>(rules));
      return this;
    }

    public UpdateSegmentParams build() {
      return new UpdateSegmentParams(new LinkedHashMap<>(body));
    }
  }
}
