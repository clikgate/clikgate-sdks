package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A website message A/B test split by a category ({@code object} {@code website_message_ab_breakdown}). For looking, not deciding. */
public final class WebsiteMessageAbBreakdown extends WireObject {
  public WebsiteMessageAbBreakdown(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getMessageId() {
    return string("message_id");
  }

  public @Nullable String getCategory() {
    return string("category");
  }

  public @Nullable String getCurrency() {
    return string("currency");
  }

  public List<WebsiteBreakdownRow> getRows() {
    return objects("rows", WebsiteBreakdownRow::new);
  }

  public @Nullable String getNote() {
    return string("note");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
