package com.clikgate;

import com.clikgate.http.RequestOptions;
import com.clikgate.internal.ApiRequest;
import com.clikgate.internal.Core;
import com.clikgate.internal.ErrorMapper;
import com.clikgate.model.DiscountCodeList;
import com.clikgate.model.DiscountCodeListList;
import com.clikgate.model.DiscountCodeUpload;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Discount code lists: codes a flow step gives out, each once. The SDK never logs codes, and the API answers with
 * counts and row numbers, never codes.
 */
public final class DiscountCodeLists {
  private final Core core;

  DiscountCodeLists(Core core) {
    this.core = core;
  }

  private static String path(@Nullable String listId) {
    return "/v1/discount-code-lists/" + Flows.segment(listId, "list_id");
  }

  private @Nullable Map<String, ?> call(ApiRequest request, RequestOptions options) {
    return Links.asMap(core.requester.request(request.options(options)).data);
  }

  /** Every discount code list (not paged). */
  public DiscountCodeListList list() {
    return list(RequestOptions.NONE);
  }

  /** {@link #list()} with per-call options. */
  public DiscountCodeListList list(RequestOptions options) {
    return new DiscountCodeListList(call(new ApiRequest("GET", "/v1/discount-code-lists"), options));
  }

  /** A discount code list by ID ({@code dcl_…}), with how many codes are left. */
  public DiscountCodeList get(String listId) {
    return get(listId, RequestOptions.NONE);
  }

  /** {@link #get(String)} with per-call options. */
  public DiscountCodeList get(String listId, RequestOptions options) {
    return new DiscountCodeList(call(new ApiRequest("GET", path(listId)), options));
  }

  /**
   * Create a discount code list.
   *
   * <pre>{@code
   * DiscountCodeList list = clikgate.discountCodeLists().create(DiscountCodeListParams.builder().name("December 10% off").lowCodesAlert(50).build());
   * }</pre>
   */
  public DiscountCodeList create(DiscountCodeListParams params) {
    return create(params, RequestOptions.NONE);
  }

  /** {@link #create(DiscountCodeListParams)} with per-call options. */
  public DiscountCodeList create(DiscountCodeListParams params, RequestOptions options) {
    return new DiscountCodeList(call(new ApiRequest("POST", "/v1/discount-code-lists").body(params.wire()), options));
  }

  /** Change a list's name or low-codes alert; only the fields you set are sent. */
  public DiscountCodeList update(String listId, DiscountCodeListParams params) {
    return update(listId, params, RequestOptions.NONE);
  }

  /** {@link #update(String, DiscountCodeListParams)} with per-call options. */
  public DiscountCodeList update(String listId, DiscountCodeListParams params, RequestOptions options) {
    String p = path(listId);
    return new DiscountCodeList(call(new ApiRequest("PATCH", p).body(params.wire()), options));
  }

  /** Delete a discount code list. */
  public void delete(String listId) {
    delete(listId, RequestOptions.NONE);
  }

  /** {@link #delete(String)} with per-call options. */
  public void delete(String listId, RequestOptions options) {
    core.requester.request(new ApiRequest("DELETE", path(listId)).options(options));
  }

  /**
   * Add codes to a list: 1 to 10,000 per call, 1 to 64 characters each (letters, digits, {@code -}, {@code _},
   * {@code .}). Duplicates are skipped and counted; codes that look like an email address or a phone number are
   * refused ({@code getRefusedByReason()} {@code looks_personal}).
   *
   * <pre>{@code
   * DiscountCodeUpload upload = clikgate.discountCodeLists().addCodes("dcl_01J…", Arrays.asList("XMAS-7Q2A", "XMAS-9KD3"));
   * }</pre>
   */
  public DiscountCodeUpload addCodes(String listId, @Nullable List<String> codes) {
    return addCodes(listId, codes, RequestOptions.NONE);
  }

  /** {@link #addCodes(String, List)} with per-call options. */
  public DiscountCodeUpload addCodes(String listId, @Nullable List<String> codes, RequestOptions options) {
    String p = path(listId) + "/codes";
    if (codes == null || codes.isEmpty()) {
      throw ErrorMapper.local("invalid_argument", "codes must be a non-empty list of codes.", "codes");
    }
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("codes", new ArrayList<>(codes));
    return new DiscountCodeUpload(call(new ApiRequest("POST", p).body(body), options));
  }
}
