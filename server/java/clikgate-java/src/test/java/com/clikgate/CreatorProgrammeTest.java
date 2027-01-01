package com.clikgate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.clikgate.exception.ConflictException;
import com.clikgate.exception.InvalidRequestException;
import com.clikgate.exception.PermissionException;
import com.clikgate.internal.Json;
import com.clikgate.model.CreatorCommission;
import com.clikgate.model.CreatorDecisionSettings;
import com.clikgate.model.CreatorEarning;
import com.clikgate.model.CreatorMilestoneList;
import com.clikgate.model.CreatorPage;
import com.clikgate.model.CreatorReward;
import com.clikgate.model.CreatorStatementAdjustment;
import com.clikgate.model.CreatorStatementAdjustmentList;
import com.clikgate.model.CreatorUserLink;
import com.clikgate.model.DeliveryFailReason;
import com.clikgate.model.EventType;
import com.clikgate.model.RejectReason;
import com.clikgate.model.WebhookEvent;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;

class CreatorProgrammeTest {
  private static final String EXTERNAL_USER_ID = "app-user-secret-7781";
  private static final String NOTE = "KYC secret note";
  private static final String EMAIL = "tola-secret@example.com";
  private static final String EARNING =
      "{\"object\":\"partner_earning\",\"id\":\"pen_1\",\"program_id\":\"ppg_1\",\"partner_id\":\"prt_1\",\"kind\":\"rule\",\"status\":\"approved\","
          + "\"reward_type\":\"in_app\",\"amount_minor\":0,\"currency\":\"NGN\",\"reward_label\":\"1 month Premium\",\"reward_key\":\"premium_1m\",\"quantity\":1,"
          + "\"value_minor\":250000,\"hold_until\":\"2027-01-10T00:00:00Z\",\"hold_extended_days\":30,\"delivery\":\"server\",\"delivery_status\":\"requested\","
          + "\"livemode\":true,\"future_field\":\"kept\"}";

  private final List<String> logs = new ArrayList<>();

  private Clikgate client(TypedSurfaceTest.Scripted t) {
    return Clikgate.builder()
        .apiKey("cg_live_unit000000000000")
        .transport(t)
        .privateMode(PrivateMode.OFF)
        .maxRetries(0)
        .shutdownHooks(false)
        .logger(
            new ClikgateLogger() {
              @Override
              public void warn(String code, String message) {
                logs.add(code + " " + message);
              }

              @Override
              public void error(String code, String message) {
                logs.add(code + " " + message);
              }

              @Override
              public void debug(String code, String message) {
                logs.add(code + " " + message);
              }
            })
        .build();
  }

  private static Object json(String s) throws java.io.IOException {
    return Json.parse(s.getBytes(StandardCharsets.UTF_8));
  }

  private boolean logged(String secret) {
    for (String l : logs) {
      if (l.contains(secret)) {
        return true;
      }
    }
    return false;
  }

  @Test
  void decisionsCallTheEarningRoutesAndNeverLogTheNote() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, EARNING).then(200, EARNING).then(200, EARNING).then(200, EARNING);
    CreatorProgramme cp = client(t).creatorProgramme();
    CreatorEarning approved = cp.approve("ppg_1", "pen_1");
    assertEquals("POST", t.requests.get(0).getMethod());
    assertEquals("/v1/partner-programs/ppg_1/earnings/pen_1/approve", t.path(0));
    assertNull(t.requests.get(0).getBody());
    assertEquals("approved", approved.getStatus());
    assertEquals("1 month Premium", approved.getRewardLabel());
    assertEquals(Long.valueOf(250000L), approved.getValueMinor());
    assertEquals(Integer.valueOf(30), approved.getHoldExtendedDays());
    assertEquals(Instant.parse("2027-01-10T00:00:00Z"), approved.getHoldUntil());
    assertEquals(Boolean.TRUE, approved.getLivemode());
    assertEquals("kept", approved.get("future_field"));

    cp.reject("ppg_1", "pen_1", RejectEarningParams.builder().reasonCode(RejectReason.NOT_ELIGIBLE).note(NOTE).build());
    assertEquals("/v1/partner-programs/ppg_1/earnings/pen_1/reject", t.path(1));
    assertEquals(json("{\"reason_code\":\"not_eligible\",\"note\":\"KYC secret note\"}"), t.body(1));

    cp.hold("ppg_1", "pen_1", HoldEarningParams.builder().days(30).reasonCode(RejectReason.OTHER).build());
    assertEquals(json("{\"days\":30,\"reason_code\":\"other\"}"), t.body(2));

    cp.reverse("ppg_1", "pen_1", ReverseEarningParams.builder().reasonCode(RejectReason.REFUNDED).build());
    assertEquals("/v1/partner-programs/ppg_1/earnings/pen_1/reverse", t.path(3));
    assertEquals(json("{\"reason_code\":\"refunded\"}"), t.body(3));
    assertFalse(logged(NOTE));
  }

  @Test
  void deliveryCalls() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, EARNING).then(200, EARNING).then(200, EARNING).then(200, EARNING).then(200, EARNING);
    CreatorProgramme cp = client(t).creatorProgramme();
    cp.markDelivered("ppg_1", "pen_1", MarkDeliveredParams.builder().reference("GRANT-1").build());
    assertEquals("/v1/partner-programs/ppg_1/earnings/pen_1/delivered", t.path(0));
    assertEquals(json("{\"reference\":\"GRANT-1\"}"), t.body(0));
    cp.markDelivered("ppg_1", "pen_1");
    assertEquals(json("{}"), t.body(1));
    cp.markDeliveryFailed("ppg_1", "pen_1", MarkDeliveryFailedParams.builder().reason(DeliveryFailReason.USER_NOT_FOUND).build());
    assertEquals("/v1/partner-programs/ppg_1/earnings/pen_1/delivery-failed", t.path(2));
    assertEquals(json("{\"reason\":\"user_not_found\"}"), t.body(2));
    cp.retryDelivery("ppg_1", "pen_1");
    assertEquals("/v1/partner-programs/ppg_1/earnings/pen_1/retry-delivery", t.path(3));
    assertNull(t.requests.get(3).getBody());
    cp.markGiven("ppg_1", "pen_1");
    assertEquals("/v1/partner-programs/ppg_1/earnings/pen_1/mark-given", t.path(4));
    assertEquals(json("{}"), t.body(4));
  }

  @Test
  void linksAndAdjustmentsNeverLogTheValues() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(200, "{\"object\":\"partner_user_link\",\"partner_id\":\"prt_1\",\"program_id\":\"ppg_1\",\"linked\":true,\"external_user_id\":\"" + EXTERNAL_USER_ID
            + "\",\"person_id\":\"per_1\",\"linked_at\":\"2027-01-02T09:00:00Z\",\"livemode\":true}")
        .then(200, "{\"object\":\"partner_user_link\",\"partner_id\":\"prt_1\",\"linked\":false,\"external_user_id\":null,\"person_id\":null,\"livemode\":true}")
        .then(201, "{\"object\":\"partner_statement_adjustment\",\"id\":\"psa_1\",\"month\":\"2026-12\",\"text\":\"" + NOTE + "\",\"amount_minor\":-500000,\"currency\":\"NGN\",\"livemode\":true}");
    CreatorProgramme cp = client(t).creatorProgramme();
    CreatorUserLink link = cp.linkUser("ppg_1", "prt_1", LinkCreatorUserParams.builder().externalUserId(EXTERNAL_USER_ID).personId("per_1").build());
    assertEquals("PUT", t.requests.get(0).getMethod());
    assertEquals("/v1/partner-programs/ppg_1/partners/prt_1/external-user", t.path(0));
    assertEquals(json("{\"external_user_id\":\"" + EXTERNAL_USER_ID + "\",\"person_id\":\"per_1\"}"), t.body(0));
    assertEquals(Boolean.TRUE, link.getLinked());
    assertEquals(EXTERNAL_USER_ID, link.getExternalUserId());
    CreatorUserLink unlinked = cp.unlinkUser("ppg_1", "prt_1");
    assertEquals("DELETE", t.requests.get(1).getMethod());
    assertNull(t.requests.get(1).getBody());
    assertEquals(Boolean.FALSE, unlinked.getLinked());
    assertNull(unlinked.getExternalUserId());
    CreatorStatementAdjustment adj =
        cp.addStatementAdjustment("ppg_1", "prt_1", AddStatementAdjustmentParams.builder().month("2026-12").text(NOTE).amountMinor(-500000L).build());
    assertEquals("/v1/partner-programs/ppg_1/statements/2026-12/partners/prt_1/adjustments", t.path(2));
    assertEquals(json("{\"text\":\"" + NOTE + "\",\"amount_minor\":-500000}"), t.body(2));
    assertEquals("psa_1", adj.getId());
    assertEquals(Long.valueOf(-500000L), adj.getAmountMinor());
    assertFalse(logged(EXTERNAL_USER_ID));
    assertFalse(logged(NOTE));
    String params = String.valueOf(LinkCreatorUserParams.builder().externalUserId(EXTERNAL_USER_ID).build())
        + AddStatementAdjustmentParams.builder().text(NOTE).build()
        + RejectEarningParams.builder().reasonCode("other").note(NOTE).build();
    assertFalse(params.contains(EXTERNAL_USER_ID) || params.contains(NOTE));
  }

  @Test
  void listsPageLazilyAndCreatorsAreTyped() throws Exception {
    String creator = "{\"object\":\"partner\",\"id\":\"prt_1\",\"program_id\":\"ppg_1\",\"status\":\"active\",\"display_name\":\"Tola\",\"email\":\"" + EMAIL
        + "\",\"code\":\"TOLA\",\"external_user_id\":null,\"livemode\":true}";
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(200, "{\"object\":\"list\",\"data\":[" + EARNING + "],\"has_more\":true,\"next_cursor\":\"pen_1\"}")
        .then(200, "{\"object\":\"list\",\"data\":[" + EARNING.replace("\"pen_1\"", "\"pen_2\"") + "],\"has_more\":false,\"next_cursor\":null}")
        .then(200, "{\"object\":\"list\",\"data\":[" + creator + "],\"has_more\":false,\"next_cursor\":null}")
        .then(200, creator)
        .then(201, creator);
    CreatorProgramme cp = client(t).creatorProgramme();
    List<String> ids = new ArrayList<>();
    for (CreatorEarning e : cp.listEarnings("ppg_1", ListCreatorEarningsParams.builder().status("awaiting_decision").rewardType("in_app").build())) {
      ids.add(e.getId());
    }
    assertEquals(Arrays.asList("pen_1", "pen_2"), ids);
    assertEquals("/v1/partner-programs/ppg_1/earnings?status=awaiting_decision&reward_type=in_app", t.path(0));
    assertEquals("/v1/partner-programs/ppg_1/earnings?status=awaiting_decision&reward_type=in_app&starting_after=pen_1", t.path(1));
    CreatorPage page = cp.listCreatorsPage("ppg_1", ListCreatorsParams.builder().search("tola").groupId("pgr_1").build());
    assertEquals("/v1/partner-programs/ppg_1/partners?search=tola&group_id=pgr_1", t.path(2));
    assertEquals("TOLA", page.getData().get(0).getCode());
    assertFalse(page.hasMore());
    assertEquals("prt_1", cp.getCreator("ppg_1", "prt_1").getId());
    assertEquals("/v1/partner-programs/ppg_1/partners/prt_1", t.path(3));
    cp.addCreator(
        "ppg_1",
        AddCreatorParams.builder().displayName("Tola").email(EMAIL).handles("@tola").sendInvitation(false).externalUserId(EXTERNAL_USER_ID).build());
    assertEquals(
        json("{\"display_name\":\"Tola\",\"email\":\"" + EMAIL + "\",\"handles\":[\"@tola\"],\"send_invitation\":false,\"external_user_id\":\"" + EXTERNAL_USER_ID + "\"}"),
        t.body(4));
  }

  private static void local(String param, Executable call) {
    InvalidRequestException e = assertThrows(InvalidRequestException.class, call);
    assertEquals("invalid_argument", e.getCode());
    assertEquals(param, e.getParam());
    assertNull(e.getHttpStatus());
  }

  @Test
  void localChecksSendNothing() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted();
    CreatorProgramme cp = client(t).creatorProgramme();
    local("program_id", () -> cp.approve("", "pen_1"));
    local("earning_id", () -> cp.approve("ppg_1", ""));
    local("partner_id", () -> cp.getCreator("ppg_1", ""));
    local("reason_code", () -> cp.reject("ppg_1", "pen_1", RejectEarningParams.builder().build()));
    local("days", () -> cp.hold("ppg_1", "pen_1", HoldEarningParams.builder().reasonCode("other").build()));
    local("reason_code", () -> cp.hold("ppg_1", "pen_1", HoldEarningParams.builder().days(30).build()));
    local("reason", () -> cp.markDeliveryFailed("ppg_1", "pen_1", MarkDeliveryFailedParams.builder().build()));
    local("external_user_id", () -> cp.linkUser("ppg_1", "prt_1", LinkCreatorUserParams.builder().externalUserId("").build()));
    local("month", () -> cp.addStatementAdjustment("ppg_1", "prt_1", AddStatementAdjustmentParams.builder().month("").text("x").build()));
    local("text", () -> cp.addStatementAdjustment("ppg_1", "prt_1", AddStatementAdjustmentParams.builder().month("2026-12").text("").build()));
    assertTrue(t.requests.isEmpty());
  }

  @Test
  void settingsLinkedUserAndAdjustmentList() throws Exception {
    String milestone = "{\"object\":\"partner_milestone\",\"id\":\"pml_1\",\"program_id\":\"ppg_1\",\"trigger\":\"install\",\"goal_key\":null,\"count\":100,\"amount_minor\":null,\"reward\":{\"type\":\"in_app\",\"label\":\"1 month Premium\",\"reward_key\":\"premium_1m\",\"quantity\":1,\"value_minor\":250000,\"delivery\":\"server\"},\"created_at\":\"2027-01-02T09:00:00Z\",\"livemode\":true}";
    String settings = "{\"object\":\"partner_decision_settings\",\"program_id\":\"ppg_1\",\"decision_mode\":\"business\",\"decision_timeout_days\":14,\"decision_timeout_action\":\"reject\",\"delivery_overdue_hours\":72,\"livemode\":true}";
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(200, "{\"object\":\"partner_user_link\",\"partner_id\":\"prt_1\",\"linked\":true,\"external_user_id\":\"" + EXTERNAL_USER_ID + "\",\"linked_by\":\"usr_1\",\"livemode\":true}")
        .then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"partner_statement_adjustment\",\"id\":\"psa_1\",\"month\":\"2026-12\",\"text\":\"" + NOTE + "\",\"amount_minor\":-500000,\"created_by\":\"usr_1\"}]}")
        .then(200, settings)
        .then(200, settings)
        .then(200, "{\"object\":\"list\",\"data\":[" + milestone + "]}")
        .then(200, "{\"object\":\"list\",\"data\":[" + milestone + "]}")
        .then(200, "{\"object\":\"list\",\"data\":[]}");
    CreatorProgramme cp = client(t).creatorProgramme();

    CreatorUserLink link = cp.getLinkedUser("ppg_1", "prt_1");
    assertEquals("GET", t.requests.get(0).getMethod());
    assertEquals("/v1/partner-programs/ppg_1/partners/prt_1/external-user", t.path(0));
    assertEquals("usr_1", link.getLinkedBy());

    CreatorStatementAdjustmentList notes = cp.listStatementAdjustments("ppg_1", "prt_1", "2026-12");
    assertEquals("GET", t.requests.get(1).getMethod());
    assertEquals("/v1/partner-programs/ppg_1/statements/2026-12/partners/prt_1/adjustments", t.path(1));
    assertEquals("usr_1", notes.getData().get(0).getCreatedBy());

    assertEquals("business", cp.getDecisionSettings("ppg_1").getDecisionMode());
    assertEquals("/v1/partner-programs/ppg_1/decision-settings", t.path(2));

    CreatorDecisionSettings updated = cp.updateDecisionSettings("ppg_1", UpdateDecisionSettingsParams.builder().decisionMode("business").deliveryOverdueHours(24).build());
    assertEquals("PUT", t.requests.get(3).getMethod());
    assertEquals(json("{\"decision_mode\":\"business\",\"delivery_overdue_hours\":24}"), t.body(3));
    assertEquals(Integer.valueOf(14), updated.getDecisionTimeoutDays());

    CreatorMilestoneList list = cp.getMilestones("ppg_1");
    assertEquals("/v1/partner-programs/ppg_1/milestones", t.path(4));
    assertEquals("premium_1m", list.getData().get(0).getReward().getRewardKey());
    assertEquals(Long.valueOf(100L), list.getData().get(0).getCount());
    assertNull(list.getData().get(0).getAmountMinor());

    cp.updateMilestones("ppg_1", Arrays.asList(CreatorMilestoneInput.builder().id("pml_1").trigger("install").count(100L)
        .reward(CreatorMilestoneRewardInput.builder().type("in_app").label("1 month Premium").rewardKey("premium_1m").quantity(1L).build()).build()));
    assertEquals("PUT", t.requests.get(5).getMethod());
    assertEquals(
        json("{\"milestones\":[{\"id\":\"pml_1\",\"trigger\":\"install\",\"count\":100,\"reward\":{\"type\":\"in_app\",\"label\":\"1 month Premium\",\"reward_key\":\"premium_1m\",\"quantity\":1}}]}"),
        t.body(5));
    assertTrue(cp.updateMilestones("ppg_1", new ArrayList<CreatorMilestoneInput>()).getData().isEmpty());
    assertEquals(json("{\"milestones\":[]}"), t.body(6));

    assertEquals("milestones", assertThrows(InvalidRequestException.class, () -> cp.updateMilestones("ppg_1", null)).getParam());
    assertEquals("month", assertThrows(InvalidRequestException.class, () -> cp.listStatementAdjustments("ppg_1", "prt_1", "")).getParam());
    assertEquals(7, t.requests.size());
    assertFalse(logged(EXTERNAL_USER_ID));
  }

  @Test
  void refusalsAreTypedErrors() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(403, "{\"error\":{\"type\":\"permission\",\"code\":\"creator_rewards_automation_unavailable\",\"message\":\"Not on.\"}}")
        .then(409, "{\"error\":{\"type\":\"conflict\",\"code\":\"clikgate_checks_flagged\",\"message\":\"Flagged.\"}}")
        .then(409, "{\"error\":{\"type\":\"conflict\",\"code\":\"settled_use_adjustment\",\"message\":\"Paid.\"}}")
        .then(422, "{\"error\":{\"type\":\"invalid_request\",\"code\":\"hold_extension_limit\",\"param\":\"days\",\"message\":\"Too long.\"}}")
        .then(422, "{\"error\":{\"type\":\"invalid_request\",\"code\":\"test_mode_required\",\"message\":\"Test keys only.\"}}")
        .then(403, "{\"error\":{\"type\":\"permission\",\"code\":\"live_mode_required\",\"message\":\"Live keys only.\"}}");
    CreatorProgramme cp = client(t).creatorProgramme();
    assertEquals("creator_rewards_automation_unavailable", assertThrows(PermissionException.class, () -> cp.approve("ppg_1", "pen_1")).getCode());
    assertEquals("clikgate_checks_flagged", assertThrows(ConflictException.class, () -> cp.approve("ppg_1", "pen_1")).getCode());
    assertEquals(
        "settled_use_adjustment",
        assertThrows(ConflictException.class, () -> cp.reverse("ppg_1", "pen_1", ReverseEarningParams.builder().reasonCode("refunded").build())).getCode());
    InvalidRequestException hold = assertThrows(
        InvalidRequestException.class, () -> cp.hold("ppg_1", "pen_1", HoldEarningParams.builder().days(30).reasonCode("other").build()));
    assertEquals("hold_extension_limit", hold.getCode());
    assertEquals("days", hold.getParam());
    assertEquals("test_mode_required", assertThrows(InvalidRequestException.class, () -> cp.createTestReward("ppg_1")).getCode());
    PermissionException live = assertThrows(
        PermissionException.class, () -> cp.linkUser("ppg_1", "prt_1", LinkCreatorUserParams.builder().externalUserId(EXTERNAL_USER_ID).build()));
    assertEquals("live_mode_required", live.getCode());
    assertFalse(String.valueOf(live.getMessage()).contains(EXTERNAL_USER_ID));
    assertEquals("/v1/partner-programs/ppg_1/test-reward", t.path(4));
  }

  @Test
  void reasonCodeConstants() {
    assertEquals(Arrays.asList("duplicate_customer", "refunded", "account_closed", "terms_broken", "not_eligible", "other"), RejectReason.all());
    assertEquals(Arrays.asList("user_not_found", "account_closed", "not_eligible", "other"), DeliveryFailReason.all());
  }

  private static WebhookEvent verify(String type, String object) throws Exception {
    String secret = "whsec_unit_creators";
    String body = "{\"id\":\"evt_1\",\"object\":\"event\",\"type\":\"" + type + "\",\"api_version\":\"2026-10-01\",\"livemode\":true,\"data\":{\"object\":" + object + "}}";
    long now = 1_793_016_000L;
    Mac mac = Mac.getInstance("HmacSHA256");
    mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
    StringBuilder hex = new StringBuilder();
    for (byte b : mac.doFinal((now + "." + body).getBytes(StandardCharsets.UTF_8))) {
      hex.append(String.format("%02x", b));
    }
    return Webhooks.verify(body.getBytes(StandardCharsets.UTF_8), "t=" + now + ",v1=" + hex, secret, 300, now);
  }

  @Test
  void typedWebhookAccessorsMatchByFamily() throws Exception {
    WebhookEvent reward = verify(
        EventType.PARTNER_REWARD_DELIVERY_REQUESTED,
        "{\"object\":\"partner_reward\",\"earning_id\":\"pen_1\",\"idempotency_key\":\"pen_1\",\"quantity\":1,\"external_user_id\":null,"
            + "\"partner\":{\"id\":\"prt_1\",\"code\":\"TOLA\",\"display_name\":\"Tola\",\"email\":\"" + EMAIL + "\"},\"action\":{\"kind\":\"goal\",\"goal_key\":\"signed_up\"},"
            + "\"checks\":{\"result\":\"passed\"},\"livemode\":true}");
    CreatorReward r = reward.asCreatorReward();
    assertNotNull(r);
    assertEquals("pen_1", r.getIdempotencyKey());
    assertEquals("TOLA", r.getPartner().getCode());
    assertEquals("goal", r.getAction().getKind());
    assertEquals("passed", r.getChecks().getResult());
    assertEquals(Long.valueOf(1L), r.getQuantity());
    assertNull(reward.asCreator());
    assertNull(reward.asCreatorCommission());

    WebhookEvent commission = verify(
        EventType.PARTNER_EARNING_DECISION_NEEDED,
        "{\"object\":\"partner_commission\",\"earning_id\":\"pen_1\",\"idempotency_key\":\"partner_earning.decision_needed:pen_1\",\"status\":\"needs_decision\","
            + "\"action\":{\"kind\":\"order\",\"order_id\":\"#1\",\"amount_minor\":4500000},\"delivery_fail_reason\":null}");
    CreatorCommission cm = commission.asCreatorCommission();
    assertNotNull(cm);
    assertEquals("pen_1", cm.getEarningId());
    assertEquals("#1", cm.getAction().getOrderId());
    assertNull(cm.getId());
    assertNull(commission.asCreatorReward());

    WebhookEvent approved = verify(
        EventType.PARTNER_EARNING_APPROVED,
        "{\"object\":\"partner_earning\",\"id\":\"pen_2\",\"kind\":\"rule\",\"post_tag_id\":\"ptg_1\",\"approved_at\":\"2027-01-02T09:00:00Z\"}");
    assertEquals("pen_2", approved.asCreatorCommission().getId());
    assertEquals("ptg_1", approved.asCreatorCommission().getPostTagId());

    WebhookEvent linked = verify(
        EventType.PARTNER_USER_LINKED,
        "{\"object\":\"partner_user_link\",\"partner_id\":\"prt_1\",\"program_id\":\"ppg_1\",\"external_user_id\":\"u1\",\"linked_at\":\"2027-01-02T09:00:00Z\",\"livemode\":true}");
    assertEquals("u1", linked.asCreatorUserLink().getExternalUserId());
    assertNull(linked.asCreator());
    assertNull(linked.asCreatorMilestone());
    WebhookEvent unlinked = verify(
        EventType.PARTNER_USER_UNLINKED,
        "{\"object\":\"partner_user_link\",\"partner_id\":\"prt_1\",\"program_id\":\"ppg_1\",\"external_user_id\":null,\"linked_at\":null,\"livemode\":true}");
    assertEquals("prt_1", unlinked.asCreatorUserLink().getPartnerId());
    assertNull(unlinked.asCreatorUserLink().getExternalUserId());
    assertNull(unlinked.asCreator());
    WebhookEvent partner = verify("partner.approved", "{\"object\":\"partner\",\"id\":\"prt_1\"}");
    assertEquals("prt_1", partner.asCreator().getId());
    assertNull(partner.asCreatorUserLink());

    WebhookEvent milestone = verify(
        EventType.PARTNER_MILESTONE_REACHED,
        "{\"object\":\"partner_milestone_award\",\"id\":\"pma_1\",\"milestone_id\":\"pml_1\",\"trigger\":\"goal\",\"goal_key\":null,\"count\":10,\"earning_id\":null,"
            + "\"reached_at\":\"2027-01-02T09:00:00Z\"}");
    assertEquals(Long.valueOf(10L), milestone.asCreatorMilestone().getCount());
    assertEquals("pma_1", milestone.asCreatorMilestone().getId());
    assertEquals("pml_1", milestone.asCreatorMilestone().getMilestoneId());
    assertEquals(Instant.parse("2027-01-02T09:00:00Z"), milestone.asCreatorMilestone().getReachedAt());
    assertEquals("goal", milestone.asCreatorMilestone().getTrigger());
    assertNull(milestone.asCreatorMilestone().getGoalKey());
    assertNull(milestone.asCreator());
  }
}
