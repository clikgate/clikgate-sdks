package com.clikgate;

import com.clikgate.internal.Dates;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * One past payment of an {@link ImportRow}: the amount in minor units (kobo, cents), the currency and when it was
 * paid. Never logged.
 *
 * <pre>{@code
 * ImportPayment.of(250000, "NGN", Instant.parse("2026-11-02T10:00:00Z"));
 * }</pre>
 */
public final class ImportPayment {
  private final long amountMinor;
  private final String currency;
  private final String paidAt;

  private ImportPayment(long amountMinor, String currency, String paidAt) {
    this.amountMinor = amountMinor;
    this.currency = currency;
    this.paidAt = paidAt;
  }

  /** A payment paid at an instant. */
  public static ImportPayment of(long amountMinor, String currency, Instant paidAt) {
    return new ImportPayment(amountMinor, currency, Dates.format(paidAt));
  }

  /** A payment paid at a date and time with an offset. */
  public static ImportPayment of(long amountMinor, String currency, OffsetDateTime paidAt) {
    return new ImportPayment(amountMinor, currency, Dates.format(paidAt));
  }

  /** A payment paid at an RFC 3339 time, sent as given. */
  public static ImportPayment of(long amountMinor, String currency, String paidAt) {
    return new ImportPayment(amountMinor, currency, paidAt);
  }

  public long getAmountMinor() {
    return amountMinor;
  }

  public String getCurrency() {
    return currency;
  }

  /** RFC 3339, as sent. */
  public String getPaidAt() {
    return paidAt;
  }

  Map<String, Object> wire() {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("amount_minor", amountMinor);
    m.put("currency", currency);
    m.put("paid_at", paidAt);
    return m;
  }

  @Override
  public String toString() {
    return "ImportPayment{…}";
  }
}
