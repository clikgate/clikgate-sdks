package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The answer to {@code discountCodeLists().addCodes}: counts and row numbers, never the codes. */
public final class DiscountCodeUpload extends WireObject {
  public DiscountCodeUpload(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable Integer getAdded() {
    return intNumber("added");
  }

  public @Nullable Integer getDuplicates() {
    return intNumber("duplicates");
  }

  public @Nullable Integer getRefused() {
    return intNumber("refused");
  }

  /** Refused codes by reason (e.g. {@code looks_personal}). */
  public Map<String, Long> getRefusedByReason() {
    return counts("refused_by_reason");
  }

  /** The row numbers (from 1) refused, by reason. */
  public Map<String, List<Long>> getRefusedRows() {
    return rowNumbers("refused_rows");
  }

  /** The list after the upload. */
  public @Nullable DiscountCodeList getList() {
    return object("list", DiscountCodeList::new);
  }

  public @Nullable Boolean getLivemode() {
    return bool("livemode");
  }
}
