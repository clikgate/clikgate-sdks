package com.clikgate;

import com.clikgate.http.RequestOptions;
import com.clikgate.http.TransportResponse;
import com.clikgate.internal.ApiRequest;
import com.clikgate.internal.Core;
import com.clikgate.internal.ErrorMapper;
import com.clikgate.internal.Requester;
import com.clikgate.model.AbTestBreakdown;
import com.clikgate.model.Flow;
import com.clikgate.model.FlowAbTests;
import com.clikgate.model.FlowBreakdown;
import com.clikgate.model.FlowCheck;
import com.clikgate.model.FlowListItem;
import com.clikgate.model.FlowPage;
import com.clikgate.model.FlowPeopleResult;
import com.clikgate.model.FlowPerformance;
import com.clikgate.model.FlowPushResults;
import com.clikgate.model.FlowResults;
import com.clikgate.model.FlowVersion;
import com.clikgate.model.FlowVersionList;
import com.clikgate.model.Page;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Flows: journeys people move through (waits, messages, splits, actions). Create and publish them, add people by your
 * own customer IDs or a segment, and read their results. Needs the plan that includes flows. Customer IDs are sent in
 * the request body only and never logged. Counts of people are null when 1 to 9 ({@code getHidden()} says why).
 */
public final class Flows {
  private final Core core;

  Flows(Core core) {
    this.core = core;
  }

  static String segment(@Nullable String value, String name) {
    return Requester.encodePathSegment(Requester.requireId(value, name));
  }

  static String required(@Nullable String value, String name) {
    if (value == null || value.isEmpty()) {
      throw ErrorMapper.local("invalid_argument", name + " must be a non-empty string.", name);
    }
    return value;
  }

  private static String path(@Nullable String flowId) {
    return "/v1/flows/" + segment(flowId, "flow_id");
  }

  private @Nullable Map<String, ?> call(ApiRequest request, RequestOptions options) {
    return Links.asMap(core.requester.request(request.options(options)).data);
  }

  private Flow flow(String method, String p, @Nullable Map<String, ?> body, RequestOptions options) {
    ApiRequest r = new ApiRequest(method, p);
    if (body != null) {
      r.body(body);
    }
    return new Flow(call(r, options));
  }

  /**
   * Every flow matching the filters, fetching pages lazily as you iterate.
   *
   * <pre>{@code
   * for (FlowListItem f : clikgate.flows().list(ListFlowsParams.builder().status("live").build())) System.out.println(f.getName());
   * }</pre>
   */
  public Iterable<FlowListItem> list(ListFlowsParams params) {
    return list(params, RequestOptions.NONE);
  }

  /** {@link #list(ListFlowsParams)} for every flow. */
  public Iterable<FlowListItem> list() {
    return list(ListFlowsParams.none(), RequestOptions.NONE);
  }

  /** {@link #list(ListFlowsParams)} with per-call options. */
  public Iterable<FlowListItem> list(ListFlowsParams params, RequestOptions options) {
    return new Pager<>(cursor -> new Page<>(call(new ApiRequest("GET", "/v1/flows", params.query(cursor)), options), FlowListItem::new));
  }

  /**
   * One page of flows with the period totals (live flows, the plan's limit, conversions and revenue).
   *
   * <pre>{@code
   * FlowPage page = clikgate.flows().listPage(ListFlowsParams.builder().limit(50).build());
   * FlowPage next = clikgate.flows().listPage(ListFlowsParams.builder().limit(50).startingAfter(page.getNextCursor()).build());
   * }</pre>
   */
  public FlowPage listPage(ListFlowsParams params) {
    return listPage(params, RequestOptions.NONE);
  }

  /** {@link #listPage(ListFlowsParams)} with per-call options. */
  public FlowPage listPage(ListFlowsParams params, RequestOptions options) {
    return new FlowPage(call(new ApiRequest("GET", "/v1/flows", params.query(null)), options));
  }

  /**
   * A flow by ID, with its definition and approval state.
   *
   * <pre>{@code
   * Flow flow = clikgate.flows().get("flw_01J…");
   * }</pre>
   */
  public Flow get(String flowId) {
    return get(flowId, RequestOptions.NONE);
  }

  /** {@link #get(String)} with per-call options. */
  public Flow get(String flowId, RequestOptions options) {
    return flow("GET", path(flowId), null, options);
  }

  /**
   * Create a flow (a draft), from a definition or a ready-made flow ({@code templateKey}).
   *
   * <pre>{@code
   * Flow flow = clikgate.flows().create(FlowParams.builder().name("Welcome series").templateKey("welcome").build());
   * }</pre>
   */
  public Flow create(FlowParams params) {
    return create(params, RequestOptions.NONE);
  }

  /** {@link #create(FlowParams)} with per-call options. */
  public Flow create(FlowParams params, RequestOptions options) {
    return flow("POST", "/v1/flows", params.wire(), options);
  }

  /**
   * Change a flow's name, description, definition or canvas; only the fields you set are sent. Changes to a live flow
   * go to its draft until you publish.
   *
   * <pre>{@code
   * clikgate.flows().update("flw_01J…", FlowParams.builder().name("Welcome, shorter").build());
   * }</pre>
   */
  public Flow update(String flowId, FlowParams params) {
    return update(flowId, params, RequestOptions.NONE);
  }

  /** {@link #update(String, FlowParams)} with per-call options. */
  public Flow update(String flowId, FlowParams params, RequestOptions options) {
    String p = path(flowId);
    return flow("PATCH", p, params.wire(), options);
  }

  /**
   * Archive a flow: everyone leaves it and it stops. Returns the flow ({@code status} {@code archived}).
   *
   * <pre>{@code
   * clikgate.flows().archive("flw_01J…");
   * }</pre>
   */
  public Flow archive(String flowId) {
    return archive(flowId, RequestOptions.NONE);
  }

  /** {@link #archive(String)} with per-call options. */
  public Flow archive(String flowId, RequestOptions options) {
    return flow("DELETE", path(flowId), null, options);
  }

  /**
   * Check a flow's draft before publishing: problems, whether it needs approval and how many people wait at steps
   * the draft removes.
   *
   * <pre>{@code
   * FlowCheck check = clikgate.flows().check("flw_01J…");
   * if (!check.isOk()) check.getProblems().forEach(p -> System.out.println(p.getMessage()));
   * }</pre>
   */
  public FlowCheck check(String flowId) {
    return check(flowId, PublishFlowParams.none(), RequestOptions.NONE);
  }

  /** {@link #check(String)} with the publish options to check against. */
  public FlowCheck check(String flowId, PublishFlowParams params) {
    return check(flowId, params, RequestOptions.NONE);
  }

  /** {@link #check(String, PublishFlowParams)} with per-call options. */
  public FlowCheck check(String flowId, PublishFlowParams params, RequestOptions options) {
    String p = path(flowId) + "/check";
    return new FlowCheck(call(new ApiRequest("POST", p).body(params.wire()), options));
  }

  /**
   * Publish a flow's draft. When your organisation needs approval, the flow waits for it
   * ({@code waiting_for_approval}). {@code PermissionException} {@code publish_not_allowed} when your key's role
   * can't publish; {@code ConflictException} {@code live_flow_limit} at the plan's limit.
   *
   * <pre>{@code
   * Flow flow = clikgate.flows().publish("flw_01J…", PublishFlowParams.builder().movePolicy("stay").note("Shorter wait").build());
   * }</pre>
   */
  public Flow publish(String flowId) {
    return publish(flowId, PublishFlowParams.none(), RequestOptions.NONE);
  }

  /** {@link #publish(String)} with options. */
  public Flow publish(String flowId, PublishFlowParams params) {
    return publish(flowId, params, RequestOptions.NONE);
  }

  /** {@link #publish(String, PublishFlowParams)} with per-call options. */
  public Flow publish(String flowId, PublishFlowParams params, RequestOptions options) {
    String p = path(flowId) + "/publish";
    return flow("POST", p, params.wire(), options);
  }

  /** Approve a flow waiting for approval. */
  public Flow approve(String flowId) {
    return approve(flowId, RequestOptions.NONE);
  }

  /** {@link #approve(String)} with per-call options. */
  public Flow approve(String flowId, RequestOptions options) {
    return flow("POST", path(flowId) + "/approve", null, options);
  }

  /**
   * Send a flow waiting for approval back, with the reason.
   *
   * <pre>{@code
   * clikgate.flows().reject("flw_01J…", "Wrong discount");
   * }</pre>
   */
  public Flow reject(String flowId, String reason) {
    return reject(flowId, reason, RequestOptions.NONE);
  }

  /** {@link #reject(String, String)} with per-call options. */
  public Flow reject(String flowId, String reason, RequestOptions options) {
    String p = path(flowId) + "/reject";
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("reason", required(reason, "reason"));
    return flow("POST", p, body, options);
  }

  /** Pause a live flow: people stay where they are until you resume it. */
  public Flow pause(String flowId) {
    return pause(flowId, RequestOptions.NONE);
  }

  /** {@link #pause(String)} with per-call options. */
  public Flow pause(String flowId, RequestOptions options) {
    return flow("POST", path(flowId) + "/pause", null, options);
  }

  /** Resume a paused flow. */
  public Flow resume(String flowId) {
    return resume(flowId, RequestOptions.NONE);
  }

  /** {@link #resume(String)} with per-call options. */
  public Flow resume(String flowId, RequestOptions options) {
    return flow("POST", path(flowId) + "/resume", null, options);
  }

  /** Copy a flow as a new draft. Returns the copy. */
  public Flow duplicate(String flowId) {
    return duplicate(flowId, RequestOptions.NONE);
  }

  /** {@link #duplicate(String)} with per-call options. */
  public Flow duplicate(String flowId, RequestOptions options) {
    return flow("POST", path(flowId) + "/duplicate", null, options);
  }

  /** Every version of a flow, newest first (not paged). */
  public FlowVersionList versions(String flowId) {
    return versions(flowId, RequestOptions.NONE);
  }

  /** {@link #versions(String)} with per-call options. */
  public FlowVersionList versions(String flowId, RequestOptions options) {
    return new FlowVersionList(call(new ApiRequest("GET", path(flowId) + "/versions"), options));
  }

  /**
   * One version of a flow, with its definition.
   *
   * <pre>{@code
   * FlowVersion version = clikgate.flows().getVersion("flw_01J…", "flv_01J…");
   * }</pre>
   */
  public FlowVersion getVersion(String flowId, String versionId) {
    return getVersion(flowId, versionId, RequestOptions.NONE);
  }

  /** {@link #getVersion(String, String)} with per-call options. */
  public FlowVersion getVersion(String flowId, String versionId, RequestOptions options) {
    String p = path(flowId) + "/versions/" + segment(versionId, "version_id");
    return new FlowVersion(call(new ApiRequest("GET", p), options));
  }

  /** Make an older version the flow's draft again. */
  public Flow restoreVersion(String flowId, String versionId) {
    return restoreVersion(flowId, versionId, RequestOptions.NONE);
  }

  /** {@link #restoreVersion(String, String)} with per-call options. */
  public Flow restoreVersion(String flowId, String versionId, RequestOptions options) {
    String p = path(flowId) + "/versions/" + segment(versionId, "version_id") + "/restore";
    return flow("POST", p, null, options);
  }

  private static List<String> customerIds(@Nullable List<String> customerIds) {
    boolean ok = customerIds != null && !customerIds.isEmpty();
    if (ok) {
      for (Object id : customerIds) {
        if (!(id instanceof String)) {
          ok = false;
          break;
        }
      }
    }
    if (!ok || customerIds == null) {
      throw ErrorMapper.local("invalid_argument", "customer_ids must be a non-empty list of customer IDs.", "customer_ids");
    }
    return new ArrayList<>(customerIds);
  }

  private FlowPeopleResult people(String p, Map<String, Object> body, RequestOptions options) {
    return new FlowPeopleResult(call(new ApiRequest("POST", p).body(body), options));
  }

  /**
   * Add people to a live flow that starts by hand, by your own customer IDs (1 to 10,000 per call). The flow's entry
   * checks still apply. {@code getUnknown()} counts the IDs Clikgate doesn't know; they are never listed back.
   *
   * <pre>{@code
   * FlowPeopleResult result = clikgate.flows().addPeople("flw_01J…", Arrays.asList(user.getId()));
   * }</pre>
   */
  public FlowPeopleResult addPeople(String flowId, @Nullable List<String> customerIds) {
    return addPeople(flowId, customerIds, RequestOptions.NONE);
  }

  /** {@link #addPeople(String, List)} with per-call options. */
  public FlowPeopleResult addPeople(String flowId, @Nullable List<String> customerIds, RequestOptions options) {
    String p = path(flowId) + "/people";
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("customer_ids", customerIds(customerIds));
    return people(p, body, options);
  }

  /**
   * Add the members of a segment ({@code seg_…}) to a live flow that starts by hand.
   *
   * <pre>{@code
   * clikgate.flows().addSegment("flw_01J…", "seg_01J…");
   * }</pre>
   */
  public FlowPeopleResult addSegment(String flowId, String segmentId) {
    return addSegment(flowId, segmentId, RequestOptions.NONE);
  }

  /** {@link #addSegment(String, String)} with per-call options. */
  public FlowPeopleResult addSegment(String flowId, String segmentId, RequestOptions options) {
    String p = path(flowId) + "/people";
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("segment_id", required(segmentId, "segment_id"));
    return people(p, body, options);
  }

  /**
   * Take people out of a flow by your own customer IDs (1 to 10,000 per call).
   *
   * <pre>{@code
   * clikgate.flows().removePeople("flw_01J…", Arrays.asList(user.getId()));
   * }</pre>
   */
  public FlowPeopleResult removePeople(String flowId, @Nullable List<String> customerIds) {
    return removePeople(flowId, customerIds, RequestOptions.NONE);
  }

  /** {@link #removePeople(String, List)} with per-call options. */
  public FlowPeopleResult removePeople(String flowId, @Nullable List<String> customerIds, RequestOptions options) {
    String p = path(flowId) + "/people/remove";
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("customer_ids", customerIds(customerIds));
    return people(p, body, options);
  }

  /** Take everyone out of a flow. */
  public FlowPeopleResult removeEveryone(String flowId) {
    return removeEveryone(flowId, RequestOptions.NONE);
  }

  /** {@link #removeEveryone(String)} with per-call options. */
  public FlowPeopleResult removeEveryone(String flowId, RequestOptions options) {
    String p = path(flowId) + "/people/remove";
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("everyone", Boolean.TRUE);
    return people(p, body, options);
  }

  /**
   * A flow's results for a period: totals, why people ended or didn't enter, the daily trend and the lift against
   * the control group. Counts are null when 1 to 9 or hidden.
   *
   * <pre>{@code
   * FlowResults results = clikgate.flows().results("flw_01J…", FlowReportParams.builder().from(LocalDate.now().minusDays(7)).build());
   * Integer converted = results.getTotals().getConverted();   // null: fewer than 10
   * }</pre>
   */
  public FlowResults results(String flowId) {
    return results(flowId, FlowReportParams.none(), RequestOptions.NONE);
  }

  /** {@link #results(String)} for a version or period. */
  public FlowResults results(String flowId, FlowReportParams params) {
    return results(flowId, params, RequestOptions.NONE);
  }

  /** {@link #results(String, FlowReportParams)} with per-call options. */
  public FlowResults results(String flowId, FlowReportParams params, RequestOptions options) {
    return new FlowResults(call(new ApiRequest("GET", path(flowId) + "/results", params.query()), options));
  }

  /**
   * Delivery counts per push step of a flow (push messages Clikgate sent for you), with the failure reasons (scope
   * {@code flows:read}).
   *
   * <pre>{@code
   * FlowPushResults push = clikgate.flows().pushResults("flw_01J…");
   * for (FlowPushStepResult step : push.getData()) System.out.println(step.getStepId() + " " + step.getDelivered());
   * }</pre>
   */
  public FlowPushResults pushResults(String flowId) {
    return pushResults(flowId, null, RequestOptions.NONE);
  }

  /** {@link #pushResults(String)} for one push step. */
  public FlowPushResults pushResults(String flowId, @Nullable String stepId) {
    return pushResults(flowId, stepId, RequestOptions.NONE);
  }

  /** {@link #pushResults(String, String)} with per-call options ({@code stepId} null for every push step). */
  public FlowPushResults pushResults(String flowId, @Nullable String stepId, RequestOptions options) {
    Map<String, Object> query = new LinkedHashMap<>();
    String p = path(flowId) + "/push-results";
    if (stepId != null && !stepId.isEmpty()) {
      query.put("step_id", stepId);
    }
    return new FlowPushResults(call(new ApiRequest("GET", p, query), options));
  }

  /** The flow map with numbers: how many people reached each step and took each arrow. */
  public FlowPerformance performance(String flowId) {
    return performance(flowId, FlowReportParams.none(), RequestOptions.NONE);
  }

  /** {@link #performance(String)} for a version or period. */
  public FlowPerformance performance(String flowId, FlowReportParams params) {
    return performance(flowId, params, RequestOptions.NONE);
  }

  /** {@link #performance(String, FlowReportParams)} with per-call options. */
  public FlowPerformance performance(String flowId, FlowReportParams params, RequestOptions options) {
    return new FlowPerformance(call(new ApiRequest("GET", path(flowId) + "/performance", params.query()), options));
  }

  /** Every A/B test of a flow (split and variants steps) with each path's results. */
  public FlowAbTests abTests(String flowId) {
    return abTests(flowId, FlowReportParams.none(), RequestOptions.NONE);
  }

  /** {@link #abTests(String)} for a version or period. */
  public FlowAbTests abTests(String flowId, FlowReportParams params) {
    return abTests(flowId, params, RequestOptions.NONE);
  }

  /** {@link #abTests(String, FlowReportParams)} with per-call options. */
  public FlowAbTests abTests(String flowId, FlowReportParams params, RequestOptions options) {
    return new FlowAbTests(call(new ApiRequest("GET", path(flowId) + "/ab-tests", params.query()), options));
  }

  /**
   * One A/B test split by a category ({@code source}, {@code campaign}, {@code partner}, {@code agent},
   * {@code segment}, {@code platform}, {@code app_language}, {@code country}, {@code has_app}, {@code paid_before},
   * {@code customer_kind}). For looking, not deciding.
   *
   * <pre>{@code
   * AbTestBreakdown breakdown = clikgate.flows().abTestBreakdown("flw_01J…", "stp_split_1", "platform");
   * }</pre>
   */
  public AbTestBreakdown abTestBreakdown(String flowId, String stepId, String category) {
    return abTestBreakdown(flowId, stepId, category, RequestOptions.NONE);
  }

  /** {@link #abTestBreakdown(String, String, String)} with per-call options. */
  public AbTestBreakdown abTestBreakdown(String flowId, String stepId, String category, RequestOptions options) {
    return abTestBreakdown(flowId, stepId, category, null, options);
  }

  /**
   * {@link #abTestBreakdown(String, String, String)} for one version of the flow ({@code flv_…}; null: every version).
   *
   * <pre>{@code
   * clikgate.flows().abTestBreakdown("flw_01J…", "stp_split_1", "platform", "flv_01J…", RequestOptions.NONE);
   * }</pre>
   */
  public AbTestBreakdown abTestBreakdown(String flowId, String stepId, String category, @Nullable String versionId, RequestOptions options) {
    String p = path(flowId) + "/ab-tests/" + segment(stepId, "step_id") + "/breakdown";
    Map<String, Object> query = new LinkedHashMap<>();
    query.put("category", required(category, "category"));
    if (versionId != null && !versionId.isEmpty()) {
      query.put("version_id", versionId);
    }
    return new AbTestBreakdown(call(new ApiRequest("GET", p, query), options));
  }

  /**
   * End an A/B test by picking the path everyone takes from now on.
   *
   * <pre>{@code
   * clikgate.flows().pickAbTestWinner("flw_01J…", "stp_split_1", "b");
   * }</pre>
   */
  public Flow pickAbTestWinner(String flowId, String stepId, String pathKey) {
    return pickAbTestWinner(flowId, stepId, pathKey, RequestOptions.NONE);
  }

  /** {@link #pickAbTestWinner(String, String, String)} with per-call options. */
  public Flow pickAbTestWinner(String flowId, String stepId, String pathKey, RequestOptions options) {
    String p = path(flowId) + "/ab-tests/" + segment(stepId, "step_id") + "/winner";
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("path_key", required(pathKey, "path_key"));
    return flow("POST", p, body, options);
  }

  /**
   * A flow's results split by a category (the categories of {@link #abTestBreakdown}).
   *
   * <pre>{@code
   * FlowBreakdown byCountry = clikgate.flows().breakdown("flw_01J…", "country");
   * }</pre>
   */
  public FlowBreakdown breakdown(String flowId, String category) {
    return breakdown(flowId, category, FlowReportParams.none(), RequestOptions.NONE);
  }

  /** {@link #breakdown(String, String)} for a version or period. */
  public FlowBreakdown breakdown(String flowId, String category, FlowReportParams params) {
    return breakdown(flowId, category, params, RequestOptions.NONE);
  }

  /** {@link #breakdown(String, String, FlowReportParams)} with per-call options. */
  public FlowBreakdown breakdown(String flowId, String category, FlowReportParams params, RequestOptions options) {
    String p = path(flowId) + "/breakdown";
    Map<String, Object> query = new LinkedHashMap<>();
    query.put("category", required(category, "category"));
    query.putAll(params.query());
    return new FlowBreakdown(call(new ApiRequest("GET", p, query), options));
  }

  /**
   * A flow report as a CSV file: {@code report} {@code results} (default), {@code steps} or {@code ab_tests}.
   * Returns the file's text; never logged.
   *
   * <pre>{@code
   * String csv = clikgate.flows().export("flw_01J…", FlowReportParams.builder().report("steps").build());
   * }</pre>
   */
  public String export(String flowId) {
    return export(flowId, FlowReportParams.none(), RequestOptions.NONE);
  }

  /** {@link #export(String)} with a report, version and period. */
  public String export(String flowId, FlowReportParams params) {
    return export(flowId, params, RequestOptions.NONE);
  }

  /** {@link #export(String, FlowReportParams)} with per-call options. */
  public String export(String flowId, FlowReportParams params, RequestOptions options) {
    TransportResponse res = core.requester.send(new ApiRequest("GET", path(flowId) + "/export", params.query()).options(options));
    return new String(res.getBody(), StandardCharsets.UTF_8);
  }
}
