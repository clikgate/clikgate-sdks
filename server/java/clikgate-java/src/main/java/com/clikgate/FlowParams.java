package com.clikgate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The fields of {@link Flows#create(FlowParams)} ({@code name} required) and {@link Flows#update(String, FlowParams)}.
 * {@code definition} and {@code canvas} are maps, sent as given: the steps are built in the dashboard's flow editor,
 * and a step sent without an ID gets a new one. Only the fields you set are sent.
 *
 * <pre>{@code
 * FlowParams.builder().name("Welcome series").templateKey("welcome").build();
 * FlowParams.builder().name("Welcome, shorter").build();   // an update
 * }</pre>
 */
public final class FlowParams {
  private final Map<String, Object> body;

  private FlowParams(Map<String, Object> body) {
    this.body = body;
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, Object> wire() {
    return new LinkedHashMap<>(body);
  }

  /** Builder for {@link FlowParams}. */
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

    public Builder name(@Nullable String name) {
      return value("name", name);
    }

    public Builder description(@Nullable String description) {
      return value("description", description);
    }

    /** The flow's trigger, entry rules and steps, as a map. */
    public Builder definition(@Nullable Map<String, ?> definition) {
      return value("definition", definition == null ? null : new LinkedHashMap<String, Object>(definition));
    }

    /** {@code update} only: step positions in the editor, as a map. */
    public Builder canvas(@Nullable Map<String, ?> canvas) {
      return value("canvas", canvas == null ? null : new LinkedHashMap<String, Object>(canvas));
    }

    /** {@code create} only: start from a ready-made flow (e.g. {@code welcome}). */
    public Builder templateKey(@Nullable String templateKey) {
      return value("template_key", templateKey);
    }

    public FlowParams build() {
      return new FlowParams(new LinkedHashMap<>(body));
    }
  }
}
