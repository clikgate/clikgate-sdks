package com.clikgate;

import com.clikgate.http.RequestOptions;
import com.clikgate.internal.ApiRequest;
import com.clikgate.internal.Core;
import com.clikgate.internal.ErrorMapper;
import com.clikgate.internal.Requester;
import com.clikgate.model.Creator;
import com.clikgate.model.CreatorEarning;
import com.clikgate.model.CreatorEarningPage;
import com.clikgate.model.CreatorPage;
import com.clikgate.model.CreatorDecisionSettings;
import com.clikgate.model.CreatorMilestoneList;
import com.clikgate.model.CreatorStatementAdjustment;
import com.clikgate.model.CreatorStatementAdjustmentList;
import com.clikgate.model.CreatorUserLink;
import com.clikgate.model.Page;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Your creator programme from your own server: read the creators and what they earned, approve, reject or hold an
 * earning when the programme's decision mode is "Business decides", confirm an in-app reward you gave (or say you
 * couldn't), link a creator to a user of your app, and add an adjustment note to a creator's next statement.
 * Clikgate records; you give: nothing here moves money, issues credit or holds value.
 *
 * <p>The reads need API scope {@code partners}; the writes need {@code partners} and {@code partners:decide}. Every
 * call except {@code listEarnings}, {@code listCreators}, {@code getCreator} and {@code addCreator} needs creator
 * rewards automation turned on for your organisation (else a {@code PermissionException} with
 * {@code creator_rewards_automation_unavailable}). Decisions and delivery calls act on your key's own environment (a
 * test key on test earnings); user links and statement adjustments take live keys only ({@code live_mode_required}),
 * and {@link #createTestReward(String)} takes test keys only ({@code test_mode_required}). External user IDs, customer
 * IDs, emails, notes and adjustment texts are never logged.
 */
public final class CreatorProgramme {
  private final Core core;

  CreatorProgramme(Core core) {
    this.core = core;
  }

  private static String base(@Nullable String programId) {
    return "/v1/partner-programs/" + Requester.encodePathSegment(Requester.requireId(programId, "program_id"));
  }

  private static String earning(@Nullable String programId, @Nullable String earningId) {
    String b = base(programId);
    return b + "/earnings/" + Requester.encodePathSegment(Requester.requireId(earningId, "earning_id"));
  }

  private static String partner(@Nullable String programId, @Nullable String partnerId) {
    String b = base(programId);
    return b + "/partners/" + Requester.encodePathSegment(Requester.requireId(partnerId, "partner_id"));
  }

  private @Nullable Map<String, ?> call(ApiRequest request, RequestOptions options) {
    return Links.asMap(core.requester.request(request.options(options)).data);
  }

  private CreatorEarning earningCall(ApiRequest request, RequestOptions options) {
    return new CreatorEarning(call(request, options));
  }

  private static Map<String, Object> reason(@Nullable Object code, @Nullable Object note) {
    if (!(code instanceof String) || ((String) code).isEmpty()) {
      throw ErrorMapper.local(
          "invalid_argument",
          "reasonCode is required: duplicate_customer, refunded, account_closed, terms_broken, not_eligible or other.",
          "reason_code");
    }
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("reason_code", code);
    if (note != null) {
      body.put("note", note);
    }
    return body;
  }

  /**
   * Every earning of a programme matching the filters, fetching pages lazily as you iterate. {@code status} takes
   * the earning statuses and the work lists {@code awaiting_decision}, {@code waiting_for_link},
   * {@code delivery_failed} and {@code delivery_overdue}.
   *
   * <pre>{@code
   * for (CreatorEarning e : clikgate.creatorProgramme().listEarnings(programId,
   *     ListCreatorEarningsParams.builder().status("delivery_failed").build())) { ... }
   * }</pre>
   */
  public Iterable<CreatorEarning> listEarnings(String programId, ListCreatorEarningsParams params) {
    return listEarnings(programId, params, RequestOptions.NONE);
  }

  /** Every earning of a programme. */
  public Iterable<CreatorEarning> listEarnings(String programId) {
    return listEarnings(programId, ListCreatorEarningsParams.NONE, RequestOptions.NONE);
  }

  /** {@link #listEarnings(String, ListCreatorEarningsParams)} with per-call options. */
  public Iterable<CreatorEarning> listEarnings(String programId, ListCreatorEarningsParams params, RequestOptions options) {
    String path = base(programId) + "/earnings";
    Map<String, Object> q0 = params.query();
    return new Pager<>(
        cursor -> {
          Map<String, Object> q = new LinkedHashMap<>(q0);
          if (cursor != null) {
            q.put("starting_after", cursor);
          }
          return new Page<>(call(new ApiRequest("GET", path, q), options), CreatorEarning::new);
        });
  }

  /**
   * One page of a programme's earnings.
   *
   * <pre>{@code
   * CreatorEarningPage page = clikgate.creatorProgramme().listEarningsPage(programId,
   *     ListCreatorEarningsParams.builder().status("awaiting_decision").limit(50).build());
   * }</pre>
   */
  public CreatorEarningPage listEarningsPage(String programId, ListCreatorEarningsParams params) {
    return listEarningsPage(programId, params, RequestOptions.NONE);
  }

  /** {@link #listEarningsPage(String, ListCreatorEarningsParams)} with per-call options. */
  public CreatorEarningPage listEarningsPage(String programId, ListCreatorEarningsParams params, RequestOptions options) {
    String path = base(programId) + "/earnings";
    return new CreatorEarningPage(call(new ApiRequest("GET", path, params.query()), options));
  }

  /**
   * Every creator of a programme matching the filters, fetching pages lazily as you iterate.
   *
   * <pre>{@code
   * for (Creator c : clikgate.creatorProgramme().listCreators(programId)) { ... }
   * }</pre>
   */
  public Iterable<Creator> listCreators(String programId, ListCreatorsParams params) {
    return listCreators(programId, params, RequestOptions.NONE);
  }

  /** Every creator of a programme. */
  public Iterable<Creator> listCreators(String programId) {
    return listCreators(programId, ListCreatorsParams.NONE, RequestOptions.NONE);
  }

  /** {@link #listCreators(String, ListCreatorsParams)} with per-call options. */
  public Iterable<Creator> listCreators(String programId, ListCreatorsParams params, RequestOptions options) {
    String path = base(programId) + "/partners";
    Map<String, Object> q0 = params.query();
    return new Pager<>(
        cursor -> {
          Map<String, Object> q = new LinkedHashMap<>(q0);
          if (cursor != null) {
            q.put("starting_after", cursor);
          }
          return new Page<>(call(new ApiRequest("GET", path, q), options), Creator::new);
        });
  }

  /**
   * One page of a programme's creators.
   *
   * <pre>{@code
   * CreatorPage page = clikgate.creatorProgramme().listCreatorsPage(programId, ListCreatorsParams.builder().search("tola").build());
   * }</pre>
   */
  public CreatorPage listCreatorsPage(String programId, ListCreatorsParams params) {
    return listCreatorsPage(programId, params, RequestOptions.NONE);
  }

  /** {@link #listCreatorsPage(String, ListCreatorsParams)} with per-call options. */
  public CreatorPage listCreatorsPage(String programId, ListCreatorsParams params, RequestOptions options) {
    String path = base(programId) + "/partners";
    return new CreatorPage(call(new ApiRequest("GET", path, params.query()), options));
  }

  /**
   * A creator by ID.
   *
   * <pre>{@code
   * Creator creator = clikgate.creatorProgramme().getCreator(programId, "prt_01J…");
   * }</pre>
   */
  public Creator getCreator(String programId, String partnerId) {
    return getCreator(programId, partnerId, RequestOptions.NONE);
  }

  /** {@link #getCreator(String, String)} with per-call options. */
  public Creator getCreator(String programId, String partnerId, RequestOptions options) {
    return new Creator(call(new ApiRequest("GET", partner(programId, partnerId)), options));
  }

  /**
   * Add a creator to the programme. {@code externalUserId} (your own user ID) links the creator to that user of your
   * app as it adds them; {@code sendInvitation} defaults to true on the API.
   *
   * <pre>{@code
   * Creator creator = clikgate.creatorProgramme().addCreator(programId,
   *     AddCreatorParams.builder().displayName("Tola Styles").email("tola@example.com").externalUserId(user.getId()).build());
   * }</pre>
   */
  public Creator addCreator(String programId, AddCreatorParams params) {
    return addCreator(programId, params, RequestOptions.NONE);
  }

  /** {@link #addCreator(String, AddCreatorParams)} with per-call options. */
  public Creator addCreator(String programId, AddCreatorParams params, RequestOptions options) {
    String path = base(programId) + "/partners";
    return new Creator(call(new ApiRequest("POST", path).body(params.wire()), options));
  }

  /**
   * Approve an earning early (decision mode "Business decides"). Clikgate's own checks come first: an earning they
   * flagged or are holding throws a {@code ConflictException} ({@code clikgate_checks_flagged}); a rejected or reversed
   * one {@code earning_not_decidable}.
   *
   * <pre>{@code
   * CreatorEarning earning = clikgate.creatorProgramme().approve(programId, earningId);
   * }</pre>
   */
  public CreatorEarning approve(String programId, String earningId) {
    return approve(programId, earningId, RequestOptions.NONE);
  }

  /** {@link #approve(String, String)} with per-call options. */
  public CreatorEarning approve(String programId, String earningId, RequestOptions options) {
    return earningCall(new ApiRequest("POST", earning(programId, earningId) + "/approve"), options);
  }

  /**
   * Reject an earning with a reason code ({@code RejectReason}) and an optional note (up to 300 characters; creators
   * never see it). An approved earning is reversed instead ({@code ConflictException}
   * {@code earning_approved_use_reverse}); a rejected or reversed one is {@code earning_not_decidable}.
   *
   * <pre>{@code
   * clikgate.creatorProgramme().reject(programId, earningId,
   *     RejectEarningParams.builder().reasonCode(RejectReason.NOT_ELIGIBLE).note("KYC not passed").build());
   * }</pre>
   */
  public CreatorEarning reject(String programId, String earningId, RejectEarningParams params) {
    return reject(programId, earningId, params, RequestOptions.NONE);
  }

  /** {@link #reject(String, String, RejectEarningParams)} with per-call options. */
  public CreatorEarning reject(String programId, String earningId, RejectEarningParams params, RequestOptions options) {
    String path = earning(programId, earningId) + "/reject";
    Map<String, Object> body = reason(params.value("reason_code"), params.value("note"));
    return earningCall(new ApiRequest("POST", path).body(body), options);
  }

  /**
   * Hold an earning longer: pushes the end of the hold back by {@code days} (1 to 90). An earning can be held at most
   * 90 extra days in all ({@code InvalidRequestException} {@code hold_extension_limit}, param {@code days}). An
   * earning Clikgate's checks flagged is {@code ConflictException} {@code clikgate_checks_flagged}.
   *
   * <pre>{@code
   * clikgate.creatorProgramme().hold(programId, earningId,
   *     HoldEarningParams.builder().days(30).reasonCode(RejectReason.OTHER).note("Waiting for the first repayment").build());
   * }</pre>
   */
  public CreatorEarning hold(String programId, String earningId, HoldEarningParams params) {
    return hold(programId, earningId, params, RequestOptions.NONE);
  }

  /** {@link #hold(String, String, HoldEarningParams)} with per-call options. */
  public CreatorEarning hold(String programId, String earningId, HoldEarningParams params, RequestOptions options) {
    String path = earning(programId, earningId) + "/hold";
    Object days = params.value("days");
    if (days == null) {
      throw ErrorMapper.local("invalid_argument", "days is required: the extra hold days (1 to 90).", "days");
    }
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("days", days);
    body.putAll(reason(params.value("reason_code"), params.value("note")));
    return earningCall(new ApiRequest("POST", path).body(body), options);
  }

  /**
   * Reverse an approved earning before it is paid or its reward given (not approved yet: {@code ConflictException}
   * {@code earning_not_approved_use_reject}; already reversed: {@code earning_not_reversible}). After it is paid or
   * given it throws {@code settled_use_adjustment}: add a statement adjustment note instead.
   *
   * <pre>{@code
   * clikgate.creatorProgramme().reverse(programId, earningId, ReverseEarningParams.builder().reasonCode(RejectReason.REFUNDED).build());
   * }</pre>
   */
  public CreatorEarning reverse(String programId, String earningId, ReverseEarningParams params) {
    return reverse(programId, earningId, params, RequestOptions.NONE);
  }

  /** {@link #reverse(String, String, ReverseEarningParams)} with per-call options. */
  public CreatorEarning reverse(String programId, String earningId, ReverseEarningParams params, RequestOptions options) {
    String path = earning(programId, earningId) + "/reverse";
    Map<String, Object> body = reason(params.value("reason_code"), params.value("note"));
    return earningCall(new ApiRequest("POST", path).body(body), options);
  }

  /**
   * Confirm you gave an in-app reward (after {@code partner_reward.delivery_requested}). Idempotent: a second call
   * answers with the same earning. Delivery calls need an approved earning ({@code ConflictException}
   * {@code earning_not_approved}).
   *
   * <pre>{@code
   * CreatorReward reward = event.asCreatorReward();
   * clikgate.creatorProgramme().markDelivered(reward.getProgramId(), reward.getEarningId(),
   *     MarkDeliveredParams.builder().reference(grant.getId()).build());
   * }</pre>
   */
  public CreatorEarning markDelivered(String programId, String earningId, MarkDeliveredParams params) {
    return markDelivered(programId, earningId, params, RequestOptions.NONE);
  }

  /** {@link #markDelivered(String, String, MarkDeliveredParams)} without a reference. */
  public CreatorEarning markDelivered(String programId, String earningId) {
    return markDelivered(programId, earningId, MarkDeliveredParams.builder().build(), RequestOptions.NONE);
  }

  /** {@link #markDelivered(String, String, MarkDeliveredParams)} with per-call options. */
  public CreatorEarning markDelivered(String programId, String earningId, MarkDeliveredParams params, RequestOptions options) {
    String path = earning(programId, earningId) + "/delivered";
    return earningCall(new ApiRequest("POST", path).body(params.wire()), options);
  }

  /**
   * Say an in-app reward couldn't be given, with a reason ({@code DeliveryFailReason}) and an optional note. A reward
   * already confirmed as given is {@code ConflictException} {@code reward_given}.
   *
   * <pre>{@code
   * clikgate.creatorProgramme().markDeliveryFailed(programId, earningId,
   *     MarkDeliveryFailedParams.builder().reason(DeliveryFailReason.USER_NOT_FOUND).build());
   * }</pre>
   */
  public CreatorEarning markDeliveryFailed(String programId, String earningId, MarkDeliveryFailedParams params) {
    return markDeliveryFailed(programId, earningId, params, RequestOptions.NONE);
  }

  /** {@link #markDeliveryFailed(String, String, MarkDeliveryFailedParams)} with per-call options. */
  public CreatorEarning markDeliveryFailed(String programId, String earningId, MarkDeliveryFailedParams params, RequestOptions options) {
    String path = earning(programId, earningId) + "/delivery-failed";
    Object reason = params.value("reason");
    if (!(reason instanceof String) || ((String) reason).isEmpty()) {
      throw ErrorMapper.local("invalid_argument", "reason is required: user_not_found, account_closed, not_eligible or other.", "reason");
    }
    return earningCall(new ApiRequest("POST", path).body(params.wire()), options);
  }

  /**
   * Ask Clikgate to send the delivery request again, with the same {@code idempotency_key}.
   *
   * <pre>{@code
   * clikgate.creatorProgramme().retryDelivery(programId, earningId);
   * }</pre>
   */
  public CreatorEarning retryDelivery(String programId, String earningId) {
    return retryDelivery(programId, earningId, RequestOptions.NONE);
  }

  /** {@link #retryDelivery(String, String)} with per-call options. */
  public CreatorEarning retryDelivery(String programId, String earningId, RequestOptions options) {
    return earningCall(new ApiRequest("POST", earning(programId, earningId) + "/retry-delivery"), options);
  }

  /**
   * Record a reward you gave by hand.
   *
   * <pre>{@code
   * clikgate.creatorProgramme().markGiven(programId, earningId, MarkDeliveredParams.builder().reference("HAMPER-42").build());
   * }</pre>
   */
  public CreatorEarning markGiven(String programId, String earningId, MarkDeliveredParams params) {
    return markGiven(programId, earningId, params, RequestOptions.NONE);
  }

  /** {@link #markGiven(String, String, MarkDeliveredParams)} without a reference. */
  public CreatorEarning markGiven(String programId, String earningId) {
    return markGiven(programId, earningId, MarkDeliveredParams.builder().build(), RequestOptions.NONE);
  }

  /** {@link #markGiven(String, String, MarkDeliveredParams)} with per-call options. */
  public CreatorEarning markGiven(String programId, String earningId, MarkDeliveredParams params, RequestOptions options) {
    String path = earning(programId, earningId) + "/mark-given";
    return earningCall(new ApiRequest("POST", path).body(params.wire()), options);
  }

  /**
   * Link a creator to a user of your app by your own user ID (1 to 128 characters; never an email or phone number).
   * One link per creator: a new link replaces the old one.
   *
   * <pre>{@code
   * CreatorUserLink link = clikgate.creatorProgramme().linkUser(programId, partnerId,
   *     LinkCreatorUserParams.builder().externalUserId(user.getId()).build());
   * }</pre>
   */
  public CreatorUserLink linkUser(String programId, String partnerId, LinkCreatorUserParams params) {
    return linkUser(programId, partnerId, params, RequestOptions.NONE);
  }

  /** {@link #linkUser(String, String, LinkCreatorUserParams)} with per-call options. */
  public CreatorUserLink linkUser(String programId, String partnerId, LinkCreatorUserParams params, RequestOptions options) {
    String path = partner(programId, partnerId) + "/external-user";
    Object id = params.value("external_user_id");
    Requester.requireId(id instanceof String ? (String) id : null, "external_user_id");
    return new CreatorUserLink(call(new ApiRequest("PUT", path).body(params.wire()), options));
  }

  /**
   * Remove a creator's link to a user of your app ({@code linked} false).
   *
   * <pre>{@code
   * clikgate.creatorProgramme().unlinkUser(programId, partnerId);
   * }</pre>
   */
  public CreatorUserLink unlinkUser(String programId, String partnerId) {
    return unlinkUser(programId, partnerId, RequestOptions.NONE);
  }

  /** {@link #unlinkUser(String, String)} with per-call options. */
  public CreatorUserLink unlinkUser(String programId, String partnerId, RequestOptions options) {
    return new CreatorUserLink(call(new ApiRequest("DELETE", partner(programId, partnerId) + "/external-user"), options));
  }

  /**
   * Add an adjustment note to a creator's statement. {@code month} is the statement month ({@code YYYY-MM}); the text
   * is up to 300 characters; the signed amount in minor units is shown on the statement only: nothing is collected or
   * paid.
   *
   * <pre>{@code
   * clikgate.creatorProgramme().addStatementAdjustment(programId, partnerId, AddStatementAdjustmentParams.builder()
   *     .month("2026-12").text("Bonus counted twice; corrected here.").amountMinor(-500000L).build());
   * }</pre>
   */
  public CreatorStatementAdjustment addStatementAdjustment(String programId, String partnerId, AddStatementAdjustmentParams params) {
    return addStatementAdjustment(programId, partnerId, params, RequestOptions.NONE);
  }

  /** {@link #addStatementAdjustment(String, String, AddStatementAdjustmentParams)} with per-call options. */
  public CreatorStatementAdjustment addStatementAdjustment(
      String programId, String partnerId, AddStatementAdjustmentParams params, RequestOptions options) {
    String b = base(programId);
    String p = Requester.encodePathSegment(Requester.requireId(partnerId, "partner_id"));
    Object monthValue = params.value("month");
    String month = Requester.encodePathSegment(Requester.requireId(monthValue instanceof String ? (String) monthValue : null, "month"));
    Object text = params.value("text");
    if (!(text instanceof String) || ((String) text).isEmpty()) {
      throw ErrorMapper.local("invalid_argument", "text is required (up to 300 characters).", "text");
    }
    Map<String, Object> body = params.wire();
    body.remove("month");
    String path = b + "/statements/" + month + "/partners/" + p + "/adjustments";
    return new CreatorStatementAdjustment(call(new ApiRequest("POST", path).body(body), options));
  }

  /**
   * Make one test in-app reward (test keys only, else {@code InvalidRequestException} {@code test_mode_required};
   * {@code livemode} false, never counted) that your webhook handler can approve and confirm.
   *
   * <pre>{@code
   * CreatorEarning earning = testClient.creatorProgramme().createTestReward(programId);
   * }</pre>
   */
  public CreatorEarning createTestReward(String programId) {
    return createTestReward(programId, RequestOptions.NONE);
  }

  /** {@link #createTestReward(String)} with per-call options. */
  public CreatorEarning createTestReward(String programId, RequestOptions options) {
    return earningCall(new ApiRequest("POST", base(programId) + "/test-reward"), options);
  }

  /**
   * The user of your app a creator is linked to ({@code linked} false when none). Never log the external user ID.
   *
   * <pre>{@code
   * CreatorUserLink link = clikgate.creatorProgramme().getLinkedUser(programId, partnerId);
   * }</pre>
   */
  public CreatorUserLink getLinkedUser(String programId, String partnerId) {
    return getLinkedUser(programId, partnerId, RequestOptions.NONE);
  }

  /** {@link #getLinkedUser(String, String)} with per-call options. */
  public CreatorUserLink getLinkedUser(String programId, String partnerId, RequestOptions options) {
    return new CreatorUserLink(call(new ApiRequest("GET", partner(programId, partnerId) + "/external-user"), options));
  }

  /**
   * The adjustment notes on a creator's statement for one month ({@code YYYY-MM}). Not paged.
   *
   * <pre>{@code
   * for (CreatorStatementAdjustment note : clikgate.creatorProgramme().listStatementAdjustments(programId, partnerId, "2026-12").getData()) { ... }
   * }</pre>
   */
  public CreatorStatementAdjustmentList listStatementAdjustments(String programId, String partnerId, String month) {
    return listStatementAdjustments(programId, partnerId, month, RequestOptions.NONE);
  }

  /** {@link #listStatementAdjustments(String, String, String)} with per-call options. */
  public CreatorStatementAdjustmentList listStatementAdjustments(String programId, String partnerId, String month, RequestOptions options) {
    String b = base(programId);
    String p = Requester.encodePathSegment(Requester.requireId(partnerId, "partner_id"));
    String m = Requester.encodePathSegment(Requester.requireId(month, "month"));
    return new CreatorStatementAdjustmentList(call(new ApiRequest("GET", b + "/statements/" + m + "/partners/" + p + "/adjustments"), options));
  }

  /**
   * The programme's decision settings: the decision mode, the time to decide and what happens without a decision, and
   * the hours before an unconfirmed in-app reward shows as overdue.
   */
  public CreatorDecisionSettings getDecisionSettings(String programId) {
    return getDecisionSettings(programId, RequestOptions.NONE);
  }

  /** {@link #getDecisionSettings(String)} with per-call options. */
  public CreatorDecisionSettings getDecisionSettings(String programId, RequestOptions options) {
    return new CreatorDecisionSettings(call(new ApiRequest("GET", base(programId) + "/decision-settings"), options));
  }

  /**
   * Change the decision settings (live keys and API scope {@code partners:manage}). Only the fields you set are sent.
   *
   * <pre>{@code
   * clikgate.creatorProgramme().updateDecisionSettings(programId,
   *     UpdateDecisionSettingsParams.builder().decisionMode("business").decisionTimeoutDays(14).build());
   * }</pre>
   */
  public CreatorDecisionSettings updateDecisionSettings(String programId, UpdateDecisionSettingsParams params) {
    return updateDecisionSettings(programId, params, RequestOptions.NONE);
  }

  /** {@link #updateDecisionSettings(String, UpdateDecisionSettingsParams)} with per-call options. */
  public CreatorDecisionSettings updateDecisionSettings(String programId, UpdateDecisionSettingsParams params, RequestOptions options) {
    String path = base(programId) + "/decision-settings";
    Map<String, Object> body = params == null ? new LinkedHashMap<>() : params.wire();
    return new CreatorDecisionSettings(call(new ApiRequest("PUT", path).body(body), options));
  }

  /** The programme's milestones. */
  public CreatorMilestoneList getMilestones(String programId) {
    return getMilestones(programId, RequestOptions.NONE);
  }

  /** {@link #getMilestones(String)} with per-call options. */
  public CreatorMilestoneList getMilestones(String programId, RequestOptions options) {
    return new CreatorMilestoneList(call(new ApiRequest("GET", base(programId) + "/milestones"), options));
  }

  /**
   * Replace the programme's milestones (live keys and API scope {@code partners:manage}; up to 20; an empty list
   * removes them all). Give each one {@code amountMinor} or a {@code reward}.
   *
   * <pre>{@code
   * clikgate.creatorProgramme().updateMilestones(programId,
   *     Arrays.asList(CreatorMilestoneInput.builder().trigger("paid_order").count(10L).amountMinor(1000000L).build()));
   * }</pre>
   */
  public CreatorMilestoneList updateMilestones(String programId, @Nullable List<CreatorMilestoneInput> milestones) {
    return updateMilestones(programId, milestones, RequestOptions.NONE);
  }

  /** {@link #updateMilestones(String, List)} with per-call options. */
  public CreatorMilestoneList updateMilestones(String programId, @Nullable List<CreatorMilestoneInput> milestones, RequestOptions options) {
    String path = base(programId) + "/milestones";
    if (milestones == null) {
      throw ErrorMapper.local("invalid_argument", "milestones is required (a list; an empty list removes them all).", "milestones");
    }
    List<Map<String, Object>> list = new ArrayList<>();
    for (CreatorMilestoneInput m : milestones) {
      list.add(m.wire());
    }
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("milestones", list);
    return new CreatorMilestoneList(call(new ApiRequest("PUT", path).body(body), options));
  }
}
