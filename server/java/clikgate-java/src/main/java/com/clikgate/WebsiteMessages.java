package com.clikgate;

import com.clikgate.http.RequestOptions;
import com.clikgate.internal.ApiRequest;
import com.clikgate.internal.Core;
import com.clikgate.model.Page;
import com.clikgate.model.WebsiteMessage;
import com.clikgate.model.WebsiteMessageAbBreakdown;
import com.clikgate.model.WebsiteMessageChecks;
import com.clikgate.model.WebsiteMessagePage;
import com.clikgate.model.WebsiteMessageResults;
import com.clikgate.model.WebsiteMessageVersionList;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Website messages: bars, pop-ups, corners and inline messages the web script shows on your website. Create, publish
 * and read their results. Needs the plan that includes them. Counts of people are null when 1 to 9.
 */
public final class WebsiteMessages {
  private final Core core;

  WebsiteMessages(Core core) {
    this.core = core;
  }

  private static String path(@Nullable String messageId) {
    return "/v1/website-messages/" + Flows.segment(messageId, "message_id");
  }

  private @Nullable Map<String, ?> call(ApiRequest request, RequestOptions options) {
    return Links.asMap(core.requester.request(request.options(options)).data);
  }

  private WebsiteMessage message(String method, String p, @Nullable Map<String, ?> body, RequestOptions options) {
    ApiRequest r = new ApiRequest(method, p);
    if (body != null) {
      r.body(body);
    }
    return new WebsiteMessage(call(r, options));
  }

  /**
   * Every website message matching the filters, fetching pages lazily as you iterate.
   *
   * <pre>{@code
   * for (WebsiteMessage m : clikgate.websiteMessages().list(ListWebsiteMessagesParams.builder().status("live").build())) System.out.println(m.getName());
   * }</pre>
   */
  public Iterable<WebsiteMessage> list(ListWebsiteMessagesParams params) {
    return list(params, RequestOptions.NONE);
  }

  /** {@link #list(ListWebsiteMessagesParams)} for every website message. */
  public Iterable<WebsiteMessage> list() {
    return list(ListWebsiteMessagesParams.none(), RequestOptions.NONE);
  }

  /** {@link #list(ListWebsiteMessagesParams)} with per-call options. */
  public Iterable<WebsiteMessage> list(ListWebsiteMessagesParams params, RequestOptions options) {
    return new Pager<>(cursor -> new Page<>(call(new ApiRequest("GET", "/v1/website-messages", params.query(cursor)), options), WebsiteMessage::new));
  }

  /** One page of website messages, with how many are live and the plan's limit. */
  public WebsiteMessagePage listPage(ListWebsiteMessagesParams params) {
    return listPage(params, RequestOptions.NONE);
  }

  /** {@link #listPage(ListWebsiteMessagesParams)} with per-call options. */
  public WebsiteMessagePage listPage(ListWebsiteMessagesParams params, RequestOptions options) {
    return new WebsiteMessagePage(call(new ApiRequest("GET", "/v1/website-messages", params.query(null)), options));
  }

  /**
   * A website message by ID ({@code iam_…}).
   *
   * <pre>{@code
   * WebsiteMessage message = clikgate.websiteMessages().get("iam_01J…");
   * }</pre>
   */
  public WebsiteMessage get(String messageId) {
    return get(messageId, RequestOptions.NONE);
  }

  /** {@link #get(String)} with per-call options. */
  public WebsiteMessage get(String messageId, RequestOptions options) {
    return message("GET", path(messageId), null, options);
  }

  /**
   * Create a website message (a draft).
   *
   * <pre>{@code
   * WebsiteMessage message = clikgate.websiteMessages().create(WebsiteMessageParams.builder().name("Free delivery bar").format("top_bar").content(content).build());
   * }</pre>
   */
  public WebsiteMessage create(WebsiteMessageParams params) {
    return create(params, RequestOptions.NONE);
  }

  /** {@link #create(WebsiteMessageParams)} with per-call options. */
  public WebsiteMessage create(WebsiteMessageParams params, RequestOptions options) {
    return message("POST", "/v1/website-messages", params.wire(), options);
  }

  /** Change a website message; only the fields you set are sent. */
  public WebsiteMessage update(String messageId, WebsiteMessageParams params) {
    return update(messageId, params, RequestOptions.NONE);
  }

  /** {@link #update(String, WebsiteMessageParams)} with per-call options. */
  public WebsiteMessage update(String messageId, WebsiteMessageParams params, RequestOptions options) {
    String p = path(messageId);
    return message("PATCH", p, params.wire(), options);
  }

  /** Archive a website message. */
  public WebsiteMessage archive(String messageId) {
    return archive(messageId, RequestOptions.NONE);
  }

  /** {@link #archive(String)} with per-call options. */
  public WebsiteMessage archive(String messageId, RequestOptions options) {
    return message("DELETE", path(messageId), null, options);
  }

  /** A website message's published versions (not paged), each with the message as it was published. */
  public WebsiteMessageVersionList versions(String messageId) {
    return versions(messageId, RequestOptions.NONE);
  }

  /** {@link #versions(String)} with per-call options. */
  public WebsiteMessageVersionList versions(String messageId, RequestOptions options) {
    return new WebsiteMessageVersionList(call(new ApiRequest("GET", path(messageId) + "/versions"), options));
  }

  /** What stands between a website message and publishing: problems with {@code severity} {@code error} block it. */
  public WebsiteMessageChecks checks(String messageId) {
    return checks(messageId, RequestOptions.NONE);
  }

  /** {@link #checks(String)} with per-call options. */
  public WebsiteMessageChecks checks(String messageId, RequestOptions options) {
    return new WebsiteMessageChecks(call(new ApiRequest("GET", path(messageId) + "/checks"), options));
  }

  /** Publish a website message (or send it for approval when your organisation needs it). */
  public WebsiteMessage publish(String messageId) {
    return publish(messageId, RequestOptions.NONE);
  }

  /** {@link #publish(String)} with per-call options. */
  public WebsiteMessage publish(String messageId, RequestOptions options) {
    return message("POST", path(messageId) + "/publish", null, options);
  }

  /** Approve a website message waiting for approval. */
  public WebsiteMessage approve(String messageId) {
    return approve(messageId, RequestOptions.NONE);
  }

  /** {@link #approve(String)} with per-call options. */
  public WebsiteMessage approve(String messageId, RequestOptions options) {
    return message("POST", path(messageId) + "/approve", null, options);
  }

  /** Pause a live website message. */
  public WebsiteMessage pause(String messageId) {
    return pause(messageId, RequestOptions.NONE);
  }

  /** {@link #pause(String)} with per-call options. */
  public WebsiteMessage pause(String messageId, RequestOptions options) {
    return message("POST", path(messageId) + "/pause", null, options);
  }

  /** End a website message for good. */
  public WebsiteMessage end(String messageId) {
    return end(messageId, RequestOptions.NONE);
  }

  /** {@link #end(String)} with per-call options. */
  public WebsiteMessage end(String messageId, RequestOptions options) {
    return message("POST", path(messageId) + "/end", null, options);
  }

  /** Copy a website message as a new draft. Returns the copy. */
  public WebsiteMessage duplicate(String messageId) {
    return duplicate(messageId, RequestOptions.NONE);
  }

  /** {@link #duplicate(String)} with per-call options. */
  public WebsiteMessage duplicate(String messageId, RequestOptions options) {
    return message("POST", path(messageId) + "/duplicate", null, options);
  }

  /**
   * Send a website message waiting for approval back, with the reason.
   *
   * <pre>{@code
   * clikgate.websiteMessages().reject("iam_01J…", "Typo");
   * }</pre>
   */
  public WebsiteMessage reject(String messageId, String reason) {
    return reject(messageId, reason, RequestOptions.NONE);
  }

  /** {@link #reject(String, String)} with per-call options. */
  public WebsiteMessage reject(String messageId, String reason, RequestOptions options) {
    String p = path(messageId) + "/reject";
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("reason", Flows.required(reason, "reason"));
    return message("POST", p, body, options);
  }

  /**
   * End a website message's A/B test by picking the variant everyone sees from now on.
   *
   * <pre>{@code
   * clikgate.websiteMessages().pickWinner("iam_01J…", "b");
   * }</pre>
   */
  public WebsiteMessage pickWinner(String messageId, String variant) {
    return pickWinner(messageId, variant, RequestOptions.NONE);
  }

  /** {@link #pickWinner(String, String)} with per-call options. */
  public WebsiteMessage pickWinner(String messageId, String variant, RequestOptions options) {
    String p = path(messageId) + "/winner";
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("variant", Flows.required(variant, "variant"));
    return message("POST", p, body, options);
  }

  /**
   * A website message's results for a period: totals, each variant and each page.
   *
   * <pre>{@code
   * WebsiteMessageResults results = clikgate.websiteMessages().results("iam_01J…");
   * }</pre>
   */
  public WebsiteMessageResults results(String messageId) {
    return results(messageId, FlowReportParams.none(), RequestOptions.NONE);
  }

  /** {@link #results(String)} for a period ({@code from}, {@code to}). */
  public WebsiteMessageResults results(String messageId, FlowReportParams params) {
    return results(messageId, params, RequestOptions.NONE);
  }

  /** {@link #results(String, FlowReportParams)} with per-call options. */
  public WebsiteMessageResults results(String messageId, FlowReportParams params, RequestOptions options) {
    return new WebsiteMessageResults(call(new ApiRequest("GET", path(messageId) + "/results", params.query()), options));
  }

  /**
   * A website message's A/B test split by a category (the categories of {@link Flows#abTestBreakdown}). For looking,
   * not deciding.
   */
  public WebsiteMessageAbBreakdown abBreakdown(String messageId, String category) {
    return abBreakdown(messageId, category, FlowReportParams.none(), RequestOptions.NONE);
  }

  /** {@link #abBreakdown(String, String)} for a period. */
  public WebsiteMessageAbBreakdown abBreakdown(String messageId, String category, FlowReportParams params) {
    return abBreakdown(messageId, category, params, RequestOptions.NONE);
  }

  /** {@link #abBreakdown(String, String, FlowReportParams)} with per-call options. */
  public WebsiteMessageAbBreakdown abBreakdown(String messageId, String category, FlowReportParams params, RequestOptions options) {
    String p = path(messageId) + "/results/breakdown";
    Map<String, Object> query = new LinkedHashMap<>();
    query.put("category", Flows.required(category, "category"));
    query.putAll(params.query());
    return new WebsiteMessageAbBreakdown(call(new ApiRequest("GET", p, query), options));
  }
}
