package com.clikgate;

import com.clikgate.internal.ErrorMapper;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The fields of {@link Segments#create(CreateSegmentParams)}.
 *
 * <pre>{@code
 * CreateSegmentParams.builder().name("Ready to buy again").rules(rules).description("First-time buyers").build();
 * CreateSegmentParams.builder().name("Beta testers").kind("manual").build();   // a manual group: no rules
 * }</pre>
 */
public final class CreateSegmentParams {
  private final Map<String, @Nullable Object> body;

  private CreateSegmentParams(Map<String, @Nullable Object> body) {
    this.body = body;
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, @Nullable Object> wire() {
    if (!(body.get("name") instanceof String) || ((String) body.get("name")).isEmpty()) {
      throw ErrorMapper.local("invalid_argument", "name must be a non-empty string.", "name");
    }
    boolean manual = "manual".equals(body.get("kind"));
    if (!(manual && !body.containsKey("rules")) && !(body.get("rules") instanceof Map)) {
      throw ErrorMapper.local("invalid_argument", "rules must be a map ({match, conditions}).", "rules");
    }
    return new LinkedHashMap<>(body);
  }

  /** Builder for {@link CreateSegmentParams}. */
  public static final class Builder {
    private final Map<String, @Nullable Object> body = new LinkedHashMap<>();

    Builder() {}

    /** Up to 80 characters. */
    public Builder name(String name) {
      body.put("name", name);
      return this;
    }

    /**
     * {@code {"match": "all" | "any", "conditions": [...]}}, groups one level deep, up to 30 conditions. Required for a
     * rules segment; leave it out for a manual group.
     */
    public Builder rules(@Nullable Map<String, ?> rules) {
      body.put("rules", rules == null ? null : new LinkedHashMap<String, Object>(rules));
      return this;
    }

    /** Up to 300 characters. */
    public Builder description(@Nullable String description) {
      body.put("description", description);
      return this;
    }

    /**
     * {@code rules} (the default: members follow the rules) or {@code manual} (a group you add people to with
     * {@link Segments#addMembers(String, java.util.List)}).
     */
    public Builder kind(@Nullable String kind) {
      body.put("kind", kind);
      return this;
    }

    public CreateSegmentParams build() {
      Map<String, @Nullable Object> out = new LinkedHashMap<>(body);
      if (out.get("description") == null) {
        out.remove("description");
      }
      if (out.get("rules") == null) {
        out.remove("rules");
      }
      if (out.get("kind") == null) {
        out.remove("kind");
      }
      return new CreateSegmentParams(out);
    }
  }
}
