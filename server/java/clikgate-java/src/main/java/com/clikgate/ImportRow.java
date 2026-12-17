package com.clikgate;

import com.clikgate.internal.Dates;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * One existing customer for {@link CustomerImports#importRows(List)}: your customer ID, when they became a customer,
 * attributes (Customer Trail rules: no names or contact details) and past payments. Sent in the request body; never
 * logged.
 *
 * <pre>{@code
 * ImportRow row = ImportRow.builder()
 *     .customerId(user.getId())
 *     .customerSince(Instant.parse("2024-03-01T00:00:00Z"))
 *     .attribute("plan", "gold")
 *     .payment(ImportPayment.of(250000, "NGN", Instant.parse("2026-11-02T10:00:00Z")))
 *     .build();
 * }</pre>
 */
public final class ImportRow {
  private final Map<String, Object> wire;

  private ImportRow(Map<String, Object> wire) {
    this.wire = wire;
  }

  public static Builder builder() {
    return new Builder();
  }

  /** A row with only a customer ID. */
  public static ImportRow of(String customerId) {
    return builder().customerId(customerId).build();
  }

  Map<String, Object> wire() {
    return new LinkedHashMap<>(wire);
  }

  @Override
  public String toString() {
    return "ImportRow{…}";
  }

  /** Builder for {@link ImportRow}. */
  public static final class Builder {
    private @Nullable String customerId;
    private @Nullable String customerSince;
    private @Nullable Map<String, Object> attributes;
    private @Nullable List<ImportPayment> payments;

    Builder() {}

    /** Your own customer ID (required). */
    public Builder customerId(@Nullable String customerId) {
      this.customerId = customerId;
      return this;
    }

    /** When they became a customer. */
    public Builder customerSince(@Nullable Instant customerSince) {
      this.customerSince = customerSince == null ? null : Dates.format(customerSince);
      return this;
    }

    /** {@link #customerSince(Instant)} with an offset. */
    public Builder customerSince(@Nullable OffsetDateTime customerSince) {
      this.customerSince = customerSince == null ? null : Dates.format(customerSince);
      return this;
    }

    /** {@link #customerSince(Instant)} as an RFC 3339 string, sent as given. */
    public Builder customerSince(@Nullable String customerSince) {
      this.customerSince = customerSince;
      return this;
    }

    /** Custom attributes (text, numbers or true/false). Replaces any set before. */
    public Builder attributes(@Nullable Map<String, ?> attributes) {
      this.attributes = attributes == null ? null : new LinkedHashMap<String, Object>(attributes);
      return this;
    }

    /** One custom attribute. */
    public Builder attribute(String name, Object value) {
      Map<String, Object> a = attributes;
      if (a == null) {
        a = new LinkedHashMap<>();
        attributes = a;
      }
      a.put(name, value);
      return this;
    }

    /** Past payments. Replaces any set before. */
    public Builder payments(@Nullable List<ImportPayment> payments) {
      this.payments = payments == null ? null : new ArrayList<>(payments);
      return this;
    }

    /** {@link #payments(List)} as arguments. */
    public Builder payments(ImportPayment... payments) {
      return payments(Arrays.asList(payments));
    }

    /** Add one past payment. */
    public Builder payment(ImportPayment payment) {
      List<ImportPayment> p = payments;
      if (p == null) {
        p = new ArrayList<>();
        payments = p;
      }
      p.add(payment);
      return this;
    }

    public ImportRow build() {
      Map<String, Object> m = new LinkedHashMap<>();
      if (customerId != null) {
        m.put("customer_id", customerId);
      }
      if (customerSince != null) {
        m.put("customer_since", customerSince);
      }
      if (attributes != null) {
        m.put("attributes", new LinkedHashMap<>(attributes));
      }
      if (payments != null) {
        List<Object> list = new ArrayList<>();
        for (ImportPayment p : payments) {
          list.add(p.wire());
        }
        m.put("payments", list);
      }
      return new ImportRow(m);
    }
  }
}
