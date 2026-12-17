package com.clikgate.model;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A website message's results for a period ({@code object} {@code website_message_results}). */
public final class WebsiteMessageResults extends WireObject {
  public WebsiteMessageResults(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getMessageId() {
    return string("message_id");
  }

  public @Nullable LocalDate getDateFrom() {
    return localDate("date_from");
  }

  public @Nullable LocalDate getDateTo() {
    return localDate("date_to");
  }

  public @Nullable WebsiteResultTotals getTotals() {
    return object("totals", WebsiteResultTotals::new);
  }

  public List<WebsiteResultRow> getVariants() {
    return objects("variants", WebsiteResultRow::new);
  }

  public List<WebsiteResultRow> getPages() {
    return objects("pages", WebsiteResultRow::new);
  }

  /** Null when there is no A/B test. */
  public @Nullable String getVerdict() {
    return string("verdict");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
