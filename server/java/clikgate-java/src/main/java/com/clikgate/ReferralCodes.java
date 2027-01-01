package com.clikgate;

import com.clikgate.http.RequestOptions;
import com.clikgate.internal.ApiRequest;
import com.clikgate.internal.Core;
import com.clikgate.internal.Requester;
import com.clikgate.model.Page;
import com.clikgate.model.ReferralCode;
import com.clikgate.model.ReferralCodeCheck;
import com.clikgate.model.ReferralCodePage;
import com.clikgate.model.ReferralCodeSuggestion;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Custom referral codes: codes you make by hand inside a referral programme, for a person (by your customer ID), a
 * partner or a campaign, each with its own short link, dates, use limit, platforms and countries. The programme's own
 * codes are listed too but are read-only here. Needs custom referral codes turned on for your organisation. Customer
 * IDs and owner display names are never logged.
 */
public final class ReferralCodes {
  private static final String BASE = "/v1/referral-codes";

  private final Core core;

  ReferralCodes(Core core) {
    this.core = core;
  }

  private static String path(@Nullable String codeId) {
    return BASE + "/" + Requester.encodePathSegment(Requester.requireId(codeId, "code_id"));
  }

  private @Nullable Map<String, ?> call(ApiRequest request, RequestOptions options) {
    return Links.asMap(core.requester.request(request.options(options)).data);
  }

  private ReferralCode code(ApiRequest request, RequestOptions options) {
    return new ReferralCode(call(request, options));
  }

  /**
   * Make a custom referral code. A code in use throws a {@code ConflictException} ({@code code_taken}, with
   * {@code suggestions} in {@code getRaw()}).
   *
   * <pre>{@code
   * ReferralCode code = clikgate.referralCodes().create(CreateReferralCodeParams.builder()
   *     .programId("rpg_01J…").owner(ReferralCodeOwner.customer(user.getId())).code("LAGOSFAIR").maxUses(500).build());
   * String share = code.getUrl();
   * }</pre>
   */
  public ReferralCode create(CreateReferralCodeParams params) {
    return create(params, RequestOptions.NONE);
  }

  /** {@link #create(CreateReferralCodeParams)} with per-call options. */
  public ReferralCode create(CreateReferralCodeParams params, RequestOptions options) {
    return code(new ApiRequest("POST", BASE).body(params.wire()), options);
  }

  /**
   * Every referral code matching the filters, fetching pages lazily as you iterate.
   *
   * <pre>{@code
   * for (ReferralCode c : clikgate.referralCodes().list(ListReferralCodesParams.builder().programId("rpg_01J…").origin("custom").build())) { ... }
   * }</pre>
   */
  public Iterable<ReferralCode> list(ListReferralCodesParams params) {
    return list(params, RequestOptions.NONE);
  }

  /** Every referral code. */
  public Iterable<ReferralCode> list() {
    return list(ListReferralCodesParams.NONE, RequestOptions.NONE);
  }

  /** {@link #list(ListReferralCodesParams)} with per-call options. */
  public Iterable<ReferralCode> list(ListReferralCodesParams params, RequestOptions options) {
    Map<String, Object> base = params.query();
    return new Pager<>(
        cursor -> {
          Map<String, Object> q = new LinkedHashMap<>(base);
          if (cursor != null) {
            q.put("starting_after", cursor);
          }
          return new Page<>(call(new ApiRequest("GET", BASE, q), options), ReferralCode::new);
        });
  }

  /**
   * One page of referral codes.
   *
   * <pre>{@code
   * ReferralCodePage page = clikgate.referralCodes().listPage(ListReferralCodesParams.builder().status("disabled").limit(50).build());
   * }</pre>
   */
  public ReferralCodePage listPage(ListReferralCodesParams params) {
    return listPage(params, RequestOptions.NONE);
  }

  /** {@link #listPage(ListReferralCodesParams)} with per-call options. */
  public ReferralCodePage listPage(ListReferralCodesParams params, RequestOptions options) {
    return new ReferralCodePage(call(new ApiRequest("GET", BASE, params.query()), options));
  }

  /**
   * A referral code by ID ({@code cod_…}), with its stats.
   *
   * <pre>{@code
   * ReferralCode code = clikgate.referralCodes().get("cod_01J…");
   * }</pre>
   */
  public ReferralCode get(String codeId) {
    return get(codeId, RequestOptions.NONE);
  }

  /** {@link #get(String)} with per-call options. */
  public ReferralCode get(String codeId, RequestOptions options) {
    return code(new ApiRequest("GET", path(codeId)), options);
  }

  /**
   * Change a custom code; only the fields you set are sent, and a null date, use limit or label clears it. The code
   * and its programme change only before its first use ({@code ConflictException} {@code code_locked}).
   *
   * <pre>{@code
   * clikgate.referralCodes().update("cod_01J…", UpdateReferralCodeParams.builder().maxUses(1000).validUntil(null).build());
   * }</pre>
   */
  public ReferralCode update(String codeId, UpdateReferralCodeParams params) {
    return update(codeId, params, RequestOptions.NONE);
  }

  /** {@link #update(String, UpdateReferralCodeParams)} with per-call options. */
  public ReferralCode update(String codeId, UpdateReferralCodeParams params, RequestOptions options) {
    String p = path(codeId);
    return code(new ApiRequest("PATCH", p).body(params.wire()), options);
  }

  /**
   * Disable a code (idempotent): it then answers like an unknown code everywhere. It is never deleted or given to
   * anyone else.
   *
   * <pre>{@code
   * clikgate.referralCodes().disable("cod_01J…");
   * }</pre>
   */
  public ReferralCode disable(String codeId) {
    return disable(codeId, RequestOptions.NONE);
  }

  /** {@link #disable(String)} with per-call options. */
  public ReferralCode disable(String codeId, RequestOptions options) {
    return code(new ApiRequest("POST", path(codeId) + "/disable"), options);
  }

  /**
   * Enable a disabled code again (idempotent).
   *
   * <pre>{@code
   * clikgate.referralCodes().enable("cod_01J…");
   * }</pre>
   */
  public ReferralCode enable(String codeId) {
    return enable(codeId, RequestOptions.NONE);
  }

  /** {@link #enable(String)} with per-call options. */
  public ReferralCode enable(String codeId, RequestOptions options) {
    return code(new ApiRequest("POST", path(codeId) + "/enable"), options);
  }

  /**
   * Whether a code can be used, without making anything: 3 free suggestions when it can't.
   *
   * <pre>{@code
   * ReferralCodeCheck check = clikgate.referralCodes().check("LAGOSFAIR");
   * if (!check.isAvailable()) { List<String> instead = check.getSuggestions(); }
   * }</pre>
   */
  public ReferralCodeCheck check(String code) {
    return check(code, RequestOptions.NONE);
  }

  /** {@link #check(String)} with per-call options. */
  public ReferralCodeCheck check(String code, RequestOptions options) {
    Map<String, Object> body = Collections.<String, Object>singletonMap("code", Requester.requireId(code, "code"));
    return new ReferralCodeCheck(call(new ApiRequest("POST", BASE + "/check").body(body), options));
  }

  /**
   * One free 8-character code.
   *
   * <pre>{@code
   * String code = clikgate.referralCodes().suggest().getCode();
   * }</pre>
   */
  public ReferralCodeSuggestion suggest() {
    return suggest(RequestOptions.NONE);
  }

  /** {@link #suggest()} with per-call options. */
  public ReferralCodeSuggestion suggest(RequestOptions options) {
    return new ReferralCodeSuggestion(call(new ApiRequest("POST", BASE + "/generate"), options));
  }
}
