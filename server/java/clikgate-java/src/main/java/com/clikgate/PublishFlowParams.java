package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The options of {@link Flows#check} and {@link Flows#publish}: what happens to people already in the flow, and a note
 * for the version. Only the fields you set are sent ({@code {}} when none).
 *
 * <pre>{@code
 * PublishFlowParams.builder().movePolicy("move_at_next_step").note("Shorter wait").build();
 * }</pre>
 */
public final class PublishFlowParams {
  private final Map<String, Object> body;

  private PublishFlowParams(Map<String, Object> body) {
    this.body = body;
  }

  public static Builder builder() {
    return new Builder();
  }

  /** No options: {@code {}}. */
  public static PublishFlowParams none() {
    return builder().build();
  }

  Map<String, Object> wire() {
    return new LinkedHashMap<>(body);
  }

  /** Builder for {@link PublishFlowParams}. */
  public static final class Builder {
    private final Map<String, Object> body = new LinkedHashMap<>();

    Builder() {}

    private Builder value(String key, @Nullable Object value) {
      if (value == null) {
        body.remove(key);
      } else {
        body.put(key, value);
      }
      return this;
    }

    /** {@code stay} (people already in the flow finish on their version) or {@code move_at_next_step}. */
    public Builder movePolicy(@Nullable String movePolicy) {
      return value("move_policy", movePolicy);
    }

    /** A note for the new version. */
    public Builder note(@Nullable String note) {
      return value("note", note);
    }

    public PublishFlowParams build() {
      return new PublishFlowParams(new LinkedHashMap<>(body));
    }
  }
}
