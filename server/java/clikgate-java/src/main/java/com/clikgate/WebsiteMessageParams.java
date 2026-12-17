package com.clikgate;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The fields of {@link WebsiteMessages#create(WebsiteMessageParams)} ({@code name} and {@code format} required) and
 * {@link WebsiteMessages#update(String, WebsiteMessageParams)}. {@code content}, {@code trigger}, {@code audience},
 * {@code schedule}, {@code limits} and {@code experiment} are maps sent as given (the layout description is the one
 * in-app messages use). Only the fields you set are sent.
 *
 * <pre>{@code
 * Map<String, Object> trigger = new HashMap<>();
 * trigger.put("type", "page_load");
 * WebsiteMessageParams.builder().name("Free delivery bar").format("top_bar").content(content).trigger(trigger).domains("shop.example.ng").build();
 * }</pre>
 */
public final class WebsiteMessageParams {
  private final Map<String, Object> body;

  private WebsiteMessageParams(Map<String, Object> body) {
    this.body = body;
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, Object> wire() {
    return new LinkedHashMap<>(body);
  }

  /** Builder for {@link WebsiteMessageParams}. */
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

    private Builder mapValue(String key, @Nullable Map<String, ?> value) {
      return value(key, value == null ? null : new LinkedHashMap<String, Object>(value));
    }

    public Builder name(@Nullable String name) {
      return value("name", name);
    }

    /** {@code top_bar}, {@code bottom_bar}, {@code popup}, {@code corner}, {@code inline} or {@code inline_carousel}. */
    public Builder format(@Nullable String format) {
      return value("format", format);
    }

    /** Where an inline message goes on the page. */
    public Builder placeKey(@Nullable String placeKey) {
      return value("place_key", placeKey);
    }

    /** The layout, as a map. */
    public Builder content(@Nullable Map<String, ?> content) {
      return mapValue("content", content);
    }

    public Builder translations(@Nullable Map<String, ?> translations) {
      return mapValue("translations", translations);
    }

    public Builder defaultLanguage(@Nullable String defaultLanguage) {
      return value("default_language", defaultLanguage);
    }

    public Builder placeholderFallbacks(@Nullable Map<String, ?> placeholderFallbacks) {
      return mapValue("placeholder_fallbacks", placeholderFallbacks);
    }

    public Builder trigger(@Nullable Map<String, ?> trigger) {
      return mapValue("trigger", trigger);
    }

    public Builder audience(@Nullable Map<String, ?> audience) {
      return mapValue("audience", audience);
    }

    public Builder schedule(@Nullable Map<String, ?> schedule) {
      return mapValue("schedule", schedule);
    }

    public Builder limits(@Nullable Map<String, ?> limits) {
      return mapValue("limits", limits);
    }

    public Builder experiment(@Nullable Map<String, ?> experiment) {
      return mapValue("experiment", experiment);
    }

    public Builder showOnCheckout(@Nullable Boolean showOnCheckout) {
      return value("show_on_checkout", showOnCheckout);
    }

    /** The websites it shows on. */
    public Builder domains(@Nullable List<String> domains) {
      return value("domains", domains == null ? null : new ArrayList<>(domains));
    }

    /** {@link #domains(List)} as arguments. */
    public Builder domains(String... domains) {
      return domains(Arrays.asList(domains));
    }

    /** {@code create} only: start from a template. */
    public Builder templateId(@Nullable String templateId) {
      return value("template_id", templateId);
    }

    /** {@code create} only: {@code match_site}, {@code custom} or {@code image_banner}. */
    public Builder designMode(@Nullable String designMode) {
      return value("design_mode", designMode);
    }

    /** Any other wire field, sent as given (a null value removes it). */
    public Builder set(String key, @Nullable Object value) {
      return value(key, value);
    }

    public WebsiteMessageParams build() {
      return new WebsiteMessageParams(new LinkedHashMap<>(body));
    }
  }
}
