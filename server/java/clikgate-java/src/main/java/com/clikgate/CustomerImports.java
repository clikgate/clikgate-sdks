package com.clikgate;

import com.clikgate.http.RequestOptions;
import com.clikgate.internal.ApiRequest;
import com.clikgate.internal.Core;
import com.clikgate.internal.ErrorMapper;
import com.clikgate.model.CustomerImport;
import com.clikgate.model.CustomerImportList;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Customer imports: your existing customers and their past payments, sent from your server. The import runs in the
 * background; {@link #get(String)} gives its progress. Customer IDs, attributes and payments are sent in the request
 * body only and never logged.
 */
public final class CustomerImports {
  private final Core core;

  CustomerImports(Core core) {
    this.core = core;
  }

  private @Nullable Map<String, ?> call(ApiRequest request, RequestOptions options) {
    return Links.asMap(core.requester.request(request.options(options)).data);
  }

  /**
   * Import 1 to 10,000 rows. Attributes follow the Customer Trail rules (no names or contact details:
   * {@code InvalidRequestException} {@code attribute_not_allowed}).
   *
   * <pre>{@code
   * CustomerImport job = clikgate.customerImports().importRows(Arrays.asList(
   *     ImportRow.builder().customerId(user.getId()).customerSince(user.getCreatedAt())
   *         .payment(ImportPayment.of(250000, "NGN", Instant.parse("2026-11-02T10:00:00Z"))).build()));
   * }</pre>
   */
  public CustomerImport importRows(@Nullable List<ImportRow> rows) {
    return importRows(rows, RequestOptions.NONE);
  }

  /** {@link #importRows(List)} with per-call options. */
  public CustomerImport importRows(@Nullable List<ImportRow> rows, RequestOptions options) {
    if (rows == null || rows.isEmpty()) {
      throw ErrorMapper.local("invalid_argument", "rows must be a non-empty list of rows.", "rows");
    }
    List<Object> wire = new ArrayList<>();
    for (ImportRow row : rows) {
      if (row == null) {
        throw ErrorMapper.local("invalid_argument", "rows must not contain null.", "rows");
      }
      wire.add(row.wire());
    }
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("rows", wire);
    return new CustomerImport(call(new ApiRequest("POST", "/v1/customer-imports/rows").body(body), options));
  }

  /** The 20 newest imports (not paged). */
  public CustomerImportList list() {
    return list(RequestOptions.NONE);
  }

  /** {@link #list()} with per-call options. */
  public CustomerImportList list(RequestOptions options) {
    return new CustomerImportList(call(new ApiRequest("GET", "/v1/customer-imports"), options));
  }

  /** An import by ID ({@code cim_…}), with its progress. */
  public CustomerImport get(String importId) {
    return get(importId, RequestOptions.NONE);
  }

  /** {@link #get(String)} with per-call options. */
  public CustomerImport get(String importId, RequestOptions options) {
    String p = "/v1/customer-imports/" + Flows.segment(importId, "import_id");
    return new CustomerImport(call(new ApiRequest("GET", p), options));
  }
}
