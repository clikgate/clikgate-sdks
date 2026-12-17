package com.clikgate;

import com.clikgate.http.RequestOptions;
import com.clikgate.internal.ApiRequest;
import com.clikgate.internal.Core;
import com.clikgate.internal.ErrorMapper;
import com.clikgate.internal.Requester;
import com.clikgate.model.GroupMembersChange;
import com.clikgate.model.Page;
import com.clikgate.model.Segment;
import com.clikgate.model.SegmentList;
import com.clikgate.model.SegmentMember;
import com.clikgate.model.SegmentMemberPage;
import com.clikgate.model.SegmentSummary;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Segments: named groups of customers defined by rules, whose membership updates by itself, and manual groups you add
 * people to. Growth plan and above.
 */
public final class Segments {
  private final Core core;

  Segments(Core core) {
    this.core = core;
  }

  private static String path(String segmentId) {
    return "/v1/segments/" + Requester.encodePathSegment(Requester.requireId(segmentId, "segment_id"));
  }

  /**
   * Every segment, with the plan's limit and how many are used.
   *
   * <pre>{@code
   * SegmentList segments = clikgate.segments().list();
   * }</pre>
   */
  public SegmentList list() {
    return list(RequestOptions.NONE);
  }

  /** {@link #list()} with per-call options. */
  public SegmentList list(RequestOptions options) {
    return new SegmentList(Links.asMap(core.requester.request(new ApiRequest("GET", "/v1/segments").options(options)).data));
  }

  /**
   * A segment by ID. {@code getSize()} is null when fewer than 10 customers are in it.
   *
   * <pre>{@code
   * Segment segment = clikgate.segments().get("seg_01J…");
   * }</pre>
   */
  public Segment get(String segmentId) {
    return get(segmentId, RequestOptions.NONE);
  }

  /** {@link #get(String)} with per-call options. */
  public Segment get(String segmentId, RequestOptions options) {
    return new Segment(Links.asMap(core.requester.request(new ApiRequest("GET", path(segmentId)).options(options)).data));
  }

  /**
   * Create a segment from rules, or a manual group ({@code kind("manual")}, no rules) that you add people to.
   *
   * <pre>{@code
   * Segment segment = clikgate.segments().create(CreateSegmentParams.builder().name("Ready to buy again").rules(rules).build());
   * Segment group = clikgate.segments().create(CreateSegmentParams.builder().name("Beta testers").kind("manual").build());
   * }</pre>
   */
  public Segment create(CreateSegmentParams params) {
    return create(params, RequestOptions.NONE);
  }

  /** {@link #create(CreateSegmentParams)} with per-call options. */
  public Segment create(CreateSegmentParams params, RequestOptions options) {
    return new Segment(Links.asMap(core.requester.request(new ApiRequest("POST", "/v1/segments").body(params.wire()).options(options)).data));
  }

  /**
   * Change a segment's name, description or rules; only the fields you set are sent.
   *
   * <pre>{@code
   * clikgate.segments().update("seg_01J…", UpdateSegmentParams.builder().name("Buying again soon").build());
   * }</pre>
   */
  public Segment update(String segmentId, UpdateSegmentParams params) {
    return update(segmentId, params, RequestOptions.NONE);
  }

  /** {@link #update(String, UpdateSegmentParams)} with per-call options. */
  public Segment update(String segmentId, UpdateSegmentParams params, RequestOptions options) {
    String p = path(segmentId);
    return new Segment(Links.asMap(core.requester.request(new ApiRequest("PATCH", p).body(params.wire()).options(options)).data));
  }

  /**
   * Delete a segment. A segment another segment uses can't be deleted ({@code ConflictException},
   * {@code segment_in_use}).
   *
   * <pre>{@code
   * clikgate.segments().delete("seg_01J…");
   * }</pre>
   */
  public void delete(String segmentId) {
    delete(segmentId, RequestOptions.NONE);
  }

  /** {@link #delete(String)} with per-call options. */
  public void delete(String segmentId, RequestOptions options) {
    core.requester.request(new ApiRequest("DELETE", path(segmentId)).options(options));
  }

  /**
   * One page of a segment's members, newest first, with the exact total.
   *
   * @param limit page size (1-100), or null for the API's default
   * @param startingAfter a page's {@code getNextCursor()}, or null for the first page
   */
  public SegmentMemberPage membersPage(String segmentId, @Nullable Integer limit, @Nullable String startingAfter) {
    return membersPage(segmentId, limit, startingAfter, RequestOptions.NONE);
  }

  /** {@link #membersPage(String, Integer, String)} with per-call options. */
  public SegmentMemberPage membersPage(String segmentId, @Nullable Integer limit, @Nullable String startingAfter, RequestOptions options) {
    return new SegmentMemberPage(Links.asMap(fetchMembers(segmentId, limit, startingAfter, options)));
  }

  private @Nullable Object fetchMembers(String segmentId, @Nullable Integer limit, @Nullable String startingAfter, RequestOptions options) {
    Map<String, Object> query = new LinkedHashMap<>();
    if (limit != null) {
      query.put("limit", limit);
    }
    if (startingAfter != null) {
      query.put("starting_after", startingAfter);
    }
    return core.requester.request(new ApiRequest("GET", path(segmentId) + "/members", query).options(options)).data;
  }

  /**
   * Every member of a segment, fetching pages lazily as you iterate.
   *
   * <pre>{@code
   * for (SegmentMember m : clikgate.segments().members("seg_01J…")) System.out.println(m.getCustomerId());
   * }</pre>
   */
  public Iterable<SegmentMember> members(String segmentId) {
    return members(segmentId, null, RequestOptions.NONE);
  }

  /** {@link #members(String)} with a page size (1-100). */
  public Iterable<SegmentMember> members(String segmentId, @Nullable Integer limit) {
    return members(segmentId, limit, RequestOptions.NONE);
  }

  /** {@link #members(String, Integer)} with per-call options. */
  public Iterable<SegmentMember> members(String segmentId, @Nullable Integer limit, RequestOptions options) {
    path(segmentId);
    return new Pager<>(cursor -> new Page<>(Links.asMap(fetchMembers(segmentId, limit, cursor, options)), SegmentMember::new));
  }

  /**
   * Add people to a manual group by your own customer IDs (1 to 1000 per call). IDs not in the Customer Trail are
   * counted in {@code getNotFound()}. A rules segment answers {@code ConflictException} ({@code not_a_manual_group}).
   *
   * <pre>{@code
   * GroupMembersChange change = clikgate.segments().addMembers("seg_01J…", Arrays.asList(user.getId()));
   * }</pre>
   */
  public GroupMembersChange addMembers(String segmentId, @Nullable List<String> customerIds) {
    return addMembers(segmentId, customerIds, RequestOptions.NONE);
  }

  /** {@link #addMembers(String, List)} with per-call options. */
  public GroupMembersChange addMembers(String segmentId, @Nullable List<String> customerIds, RequestOptions options) {
    return changeMembers(path(segmentId) + "/members", customerIds, options);
  }

  /**
   * Remove people from a manual group by your own customer IDs (1 to 1000 per call).
   *
   * <pre>{@code
   * clikgate.segments().removeMembers("seg_01J…", Arrays.asList(user.getId()));
   * }</pre>
   */
  public GroupMembersChange removeMembers(String segmentId, @Nullable List<String> customerIds) {
    return removeMembers(segmentId, customerIds, RequestOptions.NONE);
  }

  /** {@link #removeMembers(String, List)} with per-call options. */
  public GroupMembersChange removeMembers(String segmentId, @Nullable List<String> customerIds, RequestOptions options) {
    return changeMembers(path(segmentId) + "/members/remove", customerIds, options);
  }

  private GroupMembersChange changeMembers(String p, @Nullable List<String> customerIds, RequestOptions options) {
    boolean ok = customerIds != null && !customerIds.isEmpty();
    if (ok) {
      for (Object id : customerIds) {
        if (!(id instanceof String)) {
          ok = false;
          break;
        }
      }
    }
    if (!ok) {
      throw ErrorMapper.local("invalid_argument", "customer_ids must be a non-empty list of customer IDs.", "customer_ids");
    }
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("customer_ids", new ArrayList<>(customerIds));
    return new GroupMembersChange(Links.asMap(core.requester.request(new ApiRequest("POST", p).body(body).options(options)).data));
  }

  /**
   * A segment's page: size history, joined and left in the last 7 and 30 days, sample members and where it is used.
   *
   * <pre>{@code
   * SegmentSummary summary = clikgate.segments().summary("seg_01J…");
   * }</pre>
   */
  public SegmentSummary summary(String segmentId) {
    return summary(segmentId, RequestOptions.NONE);
  }

  /** {@link #summary(String)} with per-call options. */
  public SegmentSummary summary(String segmentId, RequestOptions options) {
    return new SegmentSummary(Links.asMap(core.requester.request(new ApiRequest("GET", path(segmentId) + "/summary").options(options)).data));
  }
}
