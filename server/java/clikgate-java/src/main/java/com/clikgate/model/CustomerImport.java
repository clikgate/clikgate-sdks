package com.clikgate.model;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A customer import ({@code object} {@code customer_import}). It runs in the background; {@code customerImports().get} gives its progress. */
public final class CustomerImport extends WireObject {
  public CustomerImport(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code cim_…} */
  public @Nullable String getId() {
    return string("id");
  }

  /** {@code csv}, {@code api} or {@code wordpress}. */
  public @Nullable String getSource() {
    return string("source");
  }

  /** {@code queued}, {@code running}, {@code done}, {@code failed} or {@code refused}. */
  public @Nullable String getStatus() {
    return string("status");
  }

  public @Nullable Integer getTotalRows() {
    return intNumber("total_rows");
  }

  public @Nullable Integer getProcessedRows() {
    return intNumber("processed_rows");
  }

  public @Nullable Integer getCustomersAdded() {
    return intNumber("customers_added");
  }

  public @Nullable Integer getCustomersUpdated() {
    return intNumber("customers_updated");
  }

  public @Nullable Integer getPaymentsAdded() {
    return intNumber("payments_added");
  }

  public @Nullable Integer getRefused() {
    return intNumber("refused");
  }

  public Map<String, Long> getRefusedByReason() {
    return counts("refused_by_reason");
  }

  /** The row numbers (from 1) refused, by reason. */
  public Map<String, List<Long>> getRefusedRows() {
    return rowNumbers("refused_rows");
  }

  public @Nullable String getRefusal() {
    return string("refusal");
  }

  public @Nullable String getRefusalCode() {
    return string("refusal_code");
  }

  public @Nullable Instant getCreatedAt() {
    return instant("created_at");
  }

  public @Nullable Instant getFinishedAt() {
    return instant("finished_at");
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
