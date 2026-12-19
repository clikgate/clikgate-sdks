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
import com.clikgate.http.RequestOptions;
import com.clikgate.internal.Json;
import com.clikgate.model.CustomerImport;
import com.clikgate.model.DiscountCodeUpload;
import com.clikgate.model.EventType;
import com.clikgate.model.Flow;
import com.clikgate.model.FlowAction;
import com.clikgate.model.FlowConversion;
import com.clikgate.model.FlowEntry;
import com.clikgate.model.FlowListItem;
import com.clikgate.model.FlowPeopleResult;
import com.clikgate.model.FlowResults;
import com.clikgate.model.FlowStepFailure;
import com.clikgate.model.SendRequestFailure;
import com.clikgate.model.WebhookEvent;
import com.clikgate.model.WebsiteMessage;
import com.clikgate.model.WebsiteMessageChecks;
import com.clikgate.model.WebsiteMessagePage;
import com.clikgate.model.WebsiteMessageProblem;
import com.clikgate.model.WebsiteMessageResults;
import com.clikgate.model.WebsiteMessageVersion;
import com.clikgate.model.WebsiteMessageVersionList;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class FlowsTest {
  private static final String FLOW_ID = "flw_01JCK8Z9V7Q4M2N6P8R0S2T4FL";
  private static final String FLOW =
      "{\"object\":\"flow\",\"id\":\"" + FLOW_ID + "\",\"name\":\"Welcome\",\"status\":\"live\",\"stopped\":false,\"live_version\":2,"
          + "\"has_unpublished_changes\":true,\"definition\":{\"steps\":[{\"id\":\"stp_1\",\"type\":\"wait\"}]},\"canvas\":{},"
          + "\"people_in_flow\":null,\"people_in_flow_text\":\"Fewer than 10\",\"approval\":{\"required\":true,\"rejection_reason\":null},"
          + "\"created_at\":\"2026-12-01T09:00:00Z\",\"livemode\":false}";

  private static Clikgate client(TypedSurfaceTest.Scripted t) {
    return Clikgate.builder().apiKey("cg_test_unit000000000000").transport(t).privateMode(PrivateMode.OFF).maxRetries(0).shutdownHooks(false).build();
  }

  @Test
  void flowModelReadsTheWireFields() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, FLOW);
    Flow flow = client(t).flows().get(FLOW_ID);
    assertEquals(FLOW_ID, flow.getId());
    assertEquals(Integer.valueOf(2), flow.getLiveVersion());
    assertTrue(flow.hasUnpublishedChanges());
    assertNull(flow.getPeopleInFlow());
    assertEquals("Fewer than 10", flow.getPeopleInFlowText());
    assertTrue(flow.getApproval().isRequired());
    assertEquals(Instant.parse("2026-12-01T09:00:00Z"), flow.getCreatedAt());
    assertEquals(1, ((List<?>) flow.getDefinition().get("steps")).size());
    assertEquals("GET", t.requests.get(0).getMethod());
    assertEquals("/v1/flows/" + FLOW_ID, t.path(0));
  }

  @Test
  void listPagesWithStartingAfterAndKeepsTheFilters() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"flow\",\"id\":\"flw_1\",\"conversions\":null,\"hidden\":{\"conversions\":\"fewer_than_10\"}}],\"has_more\":true,\"next_cursor\":\"cur_1\"}")
        .then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"flow\",\"id\":\"flw_2\",\"conversions\":12}],\"has_more\":false,\"next_cursor\":null}");
    List<FlowListItem> items = new ArrayList<>();
    for (FlowListItem f : client(t).flows().list(ListFlowsParams.builder().status("live").from(LocalDate.of(2026, 11, 17)).to("2026-12-16").limit(1).build())) {
      items.add(f);
    }
    assertEquals(2, items.size());
    assertNull(items.get(0).getConversions());
    assertEquals("fewer_than_10", items.get(0).getHidden().get("conversions"));
    assertEquals(Integer.valueOf(12), items.get(1).getConversions());
    assertTrue(items.get(1).getHidden().isEmpty());
    assertEquals("/v1/flows?status=live&from=2026-11-17&to=2026-12-16&limit=1", t.path(0));
    assertEquals("/v1/flows?status=live&from=2026-11-17&to=2026-12-16&limit=1&starting_after=cur_1", t.path(1));
  }

  @Test
  void peopleGoInTheBodyAndBodiesMatchTheSpec() throws Exception {
    String people = "{\"object\":\"flow_people_request\",\"accepted\":2,\"unknown\":1,\"livemode\":false}";
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, people).then(200, people).then(200, people).then(200, people)
        .then(200, FLOW).then(200, FLOW).then(200, "{\"object\":\"flow_check\",\"ok\":true,\"problems\":[]}");
    Clikgate c = client(t);
    FlowPeopleResult r = c.flows().addPeople(FLOW_ID, Arrays.asList("CUS-1042", "CUS-2077"));
    assertEquals(Integer.valueOf(1), r.getUnknown());
    c.flows().addSegment(FLOW_ID, "seg_1");
    c.flows().removePeople(FLOW_ID, Collections.singletonList("CUS-1042"));
    c.flows().removeEveryone(FLOW_ID);
    c.flows().approve(FLOW_ID);
    c.flows().publish(FLOW_ID);
    assertTrue(c.flows().check(FLOW_ID).isOk());
    assertEquals("/v1/flows/" + FLOW_ID + "/people", t.path(0));
    assertEquals(Arrays.asList("CUS-1042", "CUS-2077"), t.body(0).get("customer_ids"));
    assertEquals("seg_1", t.body(1).get("segment_id"));
    assertEquals("/v1/flows/" + FLOW_ID + "/people/remove", t.path(2));
    assertEquals(Boolean.TRUE, t.body(3).get("everyone"));
    for (int i = 0; i < 4; i++) {
      assertFalse(t.requests.get(i).getUrl().contains("CUS-"));
    }
    assertNull(t.requests.get(4).getBody());
    assertTrue(t.body(5).isEmpty());
    assertTrue(t.body(6).isEmpty());
    assertNotNull(t.requests.get(5).getHeaders().get("Idempotency-Key"));
  }

  @Test
  void reportsSendThePeriodAndKeepNullCounts() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(200, "{\"object\":\"flow_results\",\"date_from\":\"2026-11-17\",\"totals\":{\"entered\":1204,\"control\":null,\"conversion_rate\":0.176,\"confirmed_revenue_minor\":9800000,\"hidden\":{\"control\":\"fewer_than_10\"}},"
            + "\"ended_by_reason\":[{\"reason\":\"completed\",\"count\":640}],\"trend\":[{\"day\":\"2026-12-15\",\"converted\":null}],\"lift\":{\"available\":false,\"verdict\":\"fewer_than_10\"}}")
        .then(200, "{\"object\":\"flow_breakdown\",\"rows\":[]}")
        .then(200, "{\"object\":\"ab_breakdown\",\"rows\":[]}");
    Clikgate c = client(t);
    FlowResults results = c.flows().results(FLOW_ID, FlowReportParams.builder().versionId("flv_1").from(LocalDate.of(2026, 11, 17)).build());
    assertEquals(LocalDate.of(2026, 11, 17), results.getDateFrom());
    assertEquals(Integer.valueOf(1204), results.getTotals().getEntered());
    assertNull(results.getTotals().getControl());
    assertEquals(Double.valueOf(0.176), results.getTotals().getConversionRate());
    assertEquals(Long.valueOf(9800000L), results.getTotals().getConfirmedRevenueMinor());
    assertEquals(Integer.valueOf(640), results.getEndedByReason().get(0).getCount());
    assertNull(results.getTrend().get(0).getConverted());
    assertEquals(LocalDate.of(2026, 12, 15), results.getTrend().get(0).getDay());
    assertFalse(results.getLift().isAvailable());
    c.flows().breakdown(FLOW_ID, "country", FlowReportParams.builder().to("2026-12-16").build());
    c.flows().abTestBreakdown(FLOW_ID, "stp_split_1", "platform");
    assertEquals("/v1/flows/" + FLOW_ID + "/results?version_id=flv_1&from=2026-11-17", t.path(0));
    assertEquals("/v1/flows/" + FLOW_ID + "/breakdown?category=country&to=2026-12-16", t.path(1));
    assertEquals("/v1/flows/" + FLOW_ID + "/ab-tests/stp_split_1/breakdown?category=platform", t.path(2));
  }

  @Test
  void reportsForOneVersionAndTheOldOverloads() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(200, "{\"tests\":[]}").then(200, "{\"rows\":[]}").then(200, "{\"rows\":[]}").then(200, "{\"rows\":[]}").then(200, "day\n");
    Clikgate c = client(t);
    FlowReportParams version = FlowReportParams.builder().versionId("flv_1").build();
    c.flows().abTests(FLOW_ID, version);
    c.flows().breakdown(FLOW_ID, "country", version);
    c.flows().abTestBreakdown(FLOW_ID, "stp_1", "platform", "flv_1", RequestOptions.NONE);
    c.flows().abTestBreakdown(FLOW_ID, "stp_1", "platform", RequestOptions.NONE);
    c.flows().export(FLOW_ID, FlowReportParams.builder().report("steps").versionId("flv_1").build());
    assertEquals("/v1/flows/" + FLOW_ID + "/ab-tests?version_id=flv_1", t.path(0));
    assertEquals("/v1/flows/" + FLOW_ID + "/breakdown?category=country&version_id=flv_1", t.path(1));
    assertEquals("/v1/flows/" + FLOW_ID + "/ab-tests/stp_1/breakdown?category=platform&version_id=flv_1", t.path(2));
    assertEquals("/v1/flows/" + FLOW_ID + "/ab-tests/stp_1/breakdown?category=platform", t.path(3));
    assertEquals("/v1/flows/" + FLOW_ID + "/export?report=steps&version_id=flv_1", t.path(4));
  }

  @Test
  void exportReturnsTheCsvText() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, "day,entered\n2026-12-15,40\n");
    assertEquals("day,entered\n2026-12-15,40\n", client(t).flows().export(FLOW_ID, FlowReportParams.builder().report("steps").build()));
    assertEquals("/v1/flows/" + FLOW_ID + "/export?report=steps", t.path(0));
  }

  @Test
  void localChecksNameTheArgumentAndSendNothing() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted();
    Clikgate c = client(t);
    assertEquals("flow_id", assertThrows(InvalidRequestException.class, () -> c.flows().get("")).getParam());
    assertEquals("version_id", assertThrows(InvalidRequestException.class, () -> c.flows().getVersion(FLOW_ID, "")).getParam());
    assertEquals("step_id", assertThrows(InvalidRequestException.class, () -> c.flows().abTestBreakdown(FLOW_ID, "", "platform")).getParam());
    assertEquals("category", assertThrows(InvalidRequestException.class, () -> c.flows().breakdown(FLOW_ID, "")).getParam());
    assertEquals("reason", assertThrows(InvalidRequestException.class, () -> c.flows().reject(FLOW_ID, "")).getParam());
    assertEquals("path_key", assertThrows(InvalidRequestException.class, () -> c.flows().pickAbTestWinner(FLOW_ID, "stp_1", "")).getParam());
    assertEquals("segment_id", assertThrows(InvalidRequestException.class, () -> c.flows().addSegment(FLOW_ID, "")).getParam());
    InvalidRequestException e = assertThrows(InvalidRequestException.class, () -> c.flows().addPeople(FLOW_ID, Collections.<String>emptyList()));
    assertEquals("customer_ids", e.getParam());
    assertEquals("invalid_argument", e.getCode());
    assertNull(e.getHttpStatus());
    assertEquals("customer_ids", assertThrows(InvalidRequestException.class, () -> c.flows().removePeople(FLOW_ID, null)).getParam());
    assertEquals("message_id", assertThrows(InvalidRequestException.class, () -> c.websiteMessages().get("")).getParam());
    assertEquals("variant", assertThrows(InvalidRequestException.class, () -> c.websiteMessages().pickWinner("iam_1", "")).getParam());
    assertEquals("category", assertThrows(InvalidRequestException.class, () -> c.websiteMessages().abBreakdown("iam_1", "")).getParam());
    assertEquals("list_id", assertThrows(InvalidRequestException.class, () -> c.discountCodeLists().get("")).getParam());
    assertEquals("codes", assertThrows(InvalidRequestException.class, () -> c.discountCodeLists().addCodes("dcl_1", Collections.<String>emptyList())).getParam());
    assertEquals("rows", assertThrows(InvalidRequestException.class, () -> c.customerImports().importRows(Collections.<ImportRow>emptyList())).getParam());
    assertEquals("import_id", assertThrows(InvalidRequestException.class, () -> c.customerImports().get("")).getParam());
    assertTrue(t.requests.isEmpty());
  }

  @Test
  void apiErrorsMapToTheirClasses() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(403, "{\"error\":{\"type\":\"permission_error\",\"code\":\"flows_unavailable\",\"message\":\"Flows aren't on your plan.\"}}")
        .then(409, "{\"error\":{\"type\":\"conflict\",\"code\":\"flow_not_manual\",\"message\":\"This flow doesn't start by hand.\"}}");
    Clikgate c = client(t);
    assertEquals("flows_unavailable", assertThrows(PermissionException.class, () -> c.flows().listPage(ListFlowsParams.none())).getCode());
    ConflictException e = assertThrows(ConflictException.class, () -> c.flows().addPeople(FLOW_ID, Collections.singletonList("CUS-1042")));
    assertEquals("flow_not_manual", e.getCode());
    assertFalse(String.valueOf(e).contains("CUS-1042"));
  }

  @Test
  void websiteMessagesSendTheGivenFields() throws Exception {
    String message = "{\"object\":\"website_message\",\"id\":\"iam_1\",\"status\":\"draft\",\"format\":\"top_bar\",\"content\":{\"blocks\":[]},\"experiment\":null,\"domains\":[\"shop.example.ng\"],\"used_in_flows\":[{\"id\":\"flw_1\",\"name\":\"W\"}],\"version\":3}";
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(201, message).then(200, message)
        .then(200, "{\"object\":\"website_message_results\",\"totals\":{\"views\":15400,\"people\":null,\"click_rate\":0.042},\"variants\":[{\"key\":\"a\",\"people\":null}],\"pages\":[],\"verdict\":null}");
    Clikgate c = client(t);
    WebsiteMessage m = c.websiteMessages().create(WebsiteMessageParams.builder().name("Free delivery bar").format("top_bar")
        .content(Collections.singletonMap("blocks", Collections.emptyList())).domains("shop.example.ng").build());
    assertEquals("iam_1", m.getId());
    assertNull(m.getExperiment());
    assertEquals(Arrays.asList("shop.example.ng"), m.getDomains());
    assertEquals("flw_1", m.getUsedInFlows().get(0).get("id"));
    assertEquals(Integer.valueOf(3), m.getVersion());
    Map<String, Object> body = t.body(0);
    assertEquals(4, body.size());
    assertEquals("top_bar", body.get("format"));
    c.websiteMessages().pickWinner("iam_1", "b");
    assertEquals("/v1/website-messages/iam_1/winner", t.path(1));
    assertEquals("b", t.body(1).get("variant"));
    WebsiteMessageResults results = c.websiteMessages().results("iam_1", FlowReportParams.builder().from("2026-11-17").build());
    assertEquals(Integer.valueOf(15400), results.getTotals().getViews());
    assertNull(results.getTotals().getPeople());
    assertNull(results.getVariants().get(0).getPeople());
    assertNull(results.getVerdict());
    assertEquals("/v1/website-messages/iam_1/results?from=2026-11-17", t.path(2));
  }

  @Test
  void discountCodesAndImportsGoInTheBody() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(200, "{\"object\":\"discount_code_upload\",\"added\":2,\"duplicates\":1,\"refused\":1,\"refused_by_reason\":{\"looks_personal\":1},\"refused_rows\":{\"looks_personal\":[4]},\"list\":{\"id\":\"dcl_1\",\"available\":482}}")
        .then(200, "{\"object\":\"customer_import\",\"id\":\"cim_1\",\"status\":\"queued\",\"total_rows\":2,\"refused_by_reason\":{},\"refused_rows\":{}}")
        .then(204, "");
    Clikgate c = client(t);
    DiscountCodeUpload upload = c.discountCodeLists().addCodes("dcl_1", Arrays.asList("XMAS-7Q2A", "08031234567"));
    assertEquals(Long.valueOf(1L), upload.getRefusedByReason().get("looks_personal"));
    assertEquals(Arrays.asList(4L), upload.getRefusedRows().get("looks_personal"));
    assertEquals(Integer.valueOf(482), upload.getList().getAvailable());
    assertEquals(Arrays.asList("XMAS-7Q2A", "08031234567"), t.body(0).get("codes"));
    CustomerImport job = c.customerImports().importRows(Arrays.asList(
        ImportRow.builder().customerId("CUS-1042").customerSince(Instant.parse("2024-03-01T00:00:00Z")).attribute("plan", "gold")
            .payment(ImportPayment.of(250000, "NGN", Instant.parse("2026-11-02T10:00:00Z"))).build(),
        ImportRow.of("CUS-2077")));
    assertEquals("queued", job.getStatus());
    assertEquals("/v1/customer-imports/rows", t.path(1));
    assertEquals(
        Json.parse(("{\"rows\":[{\"customer_id\":\"CUS-1042\",\"customer_since\":\"2024-03-01T00:00:00Z\",\"attributes\":{\"plan\":\"gold\"},"
            + "\"payments\":[{\"amount_minor\":250000,\"currency\":\"NGN\",\"paid_at\":\"2026-11-02T10:00:00Z\"}]},{\"customer_id\":\"CUS-2077\"}]}").getBytes("UTF-8")),
        t.body(1));
    assertFalse(String.valueOf(ImportRow.of("CUS-1042")).contains("CUS-1042"));
    c.discountCodeLists().delete("dcl_1");
    assertEquals("DELETE", t.requests.get(2).getMethod());
  }

  @SuppressWarnings("unchecked")
  private static WebhookEvent event(String type, String object) throws Exception {
    return new WebhookEvent((Map<String, Object>) Json.parse(("{\"id\":\"evt_1\",\"object\":\"event\",\"type\":\"" + type + "\",\"data\":{\"object\":" + object + "}}").getBytes("UTF-8")));
  }

  @Test
  void flowWebhookAccessorsMatchOnlyTheirTypes() throws Exception {
    WebhookEvent entered = event(EventType.FLOW_ENTERED, "{\"object\":\"flow_entry\",\"flow_id\":\"flw_1\",\"entry_id\":\"fle_1\",\"customer_id\":\"CUS-1\",\"how\":\"api\",\"control\":false,\"entered_at\":\"2026-10-26T11:58:00Z\"}");
    FlowEntry entry = entered.asFlowEntry();
    assertNotNull(entry);
    assertEquals("api", entry.getHow());
    assertEquals(Boolean.FALSE, entry.getControl());
    assertNull(entry.getExitReason());
    assertNull(entered.asFlowConversion());
    assertNull(entered.asFlowStepFailure());
    WebhookEvent exited = event(EventType.FLOW_EXITED, "{\"object\":\"flow_entry\",\"customer_id\":null,\"exit_reason\":\"reached_goal\"}");
    assertEquals("reached_goal", exited.asFlowEntry().getExitReason());
    assertNull(exited.asFlowEntry().getCustomerId());
    WebhookEvent converted = event(EventType.FLOW_CONVERTED, "{\"object\":\"flow_conversion\",\"amount_minor\":750000,\"currency\":\"NGN\"}");
    FlowConversion conversion = converted.asFlowConversion();
    assertEquals(Long.valueOf(750000L), conversion.getAmountMinor());
    assertNull(converted.asFlowEntry());
    WebhookEvent failed = event(EventType.FLOW_STEP_FAILED, "{\"object\":\"flow_step_result\",\"step_id\":\"stp_hook_1\",\"attempts\":3}");
    FlowStepFailure failure = failed.asFlowStepFailure();
    assertEquals(Integer.valueOf(3), failure.getAttempts());
    assertNull(failed.asFlowEntry());
    assertNull(event(EventType.SEGMENT_ENTERED, "{}").asFlowEntry());
    assertNull(failed.asFlowAction());
    SendRequestFailure unsent =
        event(EventType.SEND_REQUEST_FAILED, "{\"object\":\"send_request\",\"id\":\"srq_1\",\"channel\":\"sms\",\"code\":\"no_contact\"}").asSendRequestFailure();
    assertEquals("no_contact", unsent.getCode());
    assertNull(unsent.getCustomerId());
    assertNull(event(EventType.SEND_REQUEST_CREATED, "{\"object\":\"send_request\"}").asSendRequestFailure());
    assertEquals(112, EventType.ALL.size());
    assertTrue(EventType.ALL.containsAll(Arrays.asList("flow.action", "flow.converted", "flow.entered", "flow.exited", "flow.step_failed")));
  }

  @Test
  void flowActionAccessorGivesTheModelAndKeepsDetailsOutOfToString() throws Exception {
    WebhookEvent action = event(EventType.FLOW_ACTION, "{\"object\":\"flow_action\",\"event_name\":\"vip_gift\",\"flow_id\":\"flw_1\",\"step_id\":\"stp_tell_1\",\"entry_id\":\"fle_1\",\"details\":{\"tier\":\"gold\",\"amount\":5000},\"in_quiet_hours\":false,\"test\":true,\"customer_id\":\"CUS-SECRET-1\",\"livemode\":false,\"future_field\":1}");
    FlowAction a = action.asFlowAction();
    assertNotNull(a);
    assertEquals("vip_gift", a.getEventName());
    assertEquals("flw_1", a.getFlowId());
    assertEquals("stp_tell_1", a.getStepId());
    assertEquals("fle_1", a.getEntryId());
    assertEquals("gold", a.getDetails().get("tier"));
    assertEquals(5000, ((Number) a.getDetails().get("amount")).intValue());
    assertEquals(Boolean.FALSE, a.getInQuietHours());
    assertEquals(Boolean.TRUE, a.getTest());
    assertEquals("CUS-SECRET-1", a.getCustomerId());
    assertEquals(Boolean.FALSE, a.getLivemode());
    assertEquals(1, ((Number) a.toMap().get("future_field")).intValue());
    assertFalse(a.toString().contains("CUS-SECRET-1"));
    assertFalse(a.toString().contains("gold"));
    assertNull(action.asFlowStepFailure());
    assertNull(action.asFlowEntry());
    WebhookEvent unnamed = event(EventType.FLOW_ACTION, "{\"object\":\"flow_action\",\"event_name\":null,\"test\":true}");
    assertTrue(unnamed.asFlowAction().toMap().containsKey("customer_id"));
    assertNull(unnamed.asFlowAction().getEventName());
    assertNull(unnamed.asFlowAction().getCustomerId());
    assertTrue(unnamed.asFlowAction().getDetails().isEmpty());
    assertNull(event(EventType.FLOW_STEP_FAILED, "{\"object\":\"flow_step_result\"}").asFlowAction());
    assertNull(event("flow.action_later", "{\"object\":\"flow_action\"}").asFlowAction());
  }

  @Test
  void websiteMessagesSendQAndParseTypedVersionsAndChecks() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"website_message\",\"id\":\"iam_1\"}],\"has_more\":false,\"next_cursor\":null,\"live_messages\":1,\"live_message_limit\":null}")
        .then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"website_message\",\"id\":\"iam_2\"}],\"has_more\":false,\"next_cursor\":null}")
        .then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"website_message_version\",\"id\":\"iav_1\",\"message_id\":\"iam_1\",\"version\":2,\"snapshot\":{\"name\":\"Free delivery bar\"},\"published_by\":\"usr_1\",\"approved_by\":null,\"created_at\":\"2026-12-01T10:00:00Z\",\"livemode\":true}]}")
        .then(200, "{\"object\":\"website_message_checks\",\"ready\":false,\"approval_required\":true,\"problems\":[{\"path\":\"content.blocks[0].text\",\"code\":\"missing_translation\",\"message\":\"Add the French text.\",\"severity\":\"error\"}],\"language_summary\":\"en, fr\",\"livemode\":true}");
    Clikgate c = client(t);
    WebsiteMessagePage page = c.websiteMessages().listPage(ListWebsiteMessagesParams.builder().status("live").q("50% off_now").limit(10).build());
    assertEquals("iam_1", page.getData().get(0).getId());
    assertEquals("/v1/website-messages?status=live&q=50%25%20off_now&limit=10", t.path(0));
    List<WebsiteMessage> items = new ArrayList<>();
    for (WebsiteMessage m : c.websiteMessages().list(ListWebsiteMessagesParams.builder().q("Delivery").build())) {
      items.add(m);
    }
    assertEquals("iam_2", items.get(0).getId());
    assertEquals("/v1/website-messages?q=Delivery", t.path(1));
    WebsiteMessageVersionList versions = c.websiteMessages().versions("iam_1");
    assertEquals("/v1/website-messages/iam_1/versions", t.path(2));
    WebsiteMessageVersion v = versions.getData().get(0);
    assertEquals("iav_1", v.getId());
    assertEquals("iam_1", v.getMessageId());
    assertEquals(Integer.valueOf(2), v.getVersion());
    assertEquals("Free delivery bar", v.getSnapshot().get("name"));
    assertEquals("usr_1", v.getPublishedBy());
    assertNull(v.getApprovedBy());
    assertEquals(Instant.parse("2026-12-01T10:00:00Z"), v.getCreatedAt());
    assertEquals(Boolean.TRUE, v.getLivemode());
    WebsiteMessageChecks checks = c.websiteMessages().checks("iam_1");
    assertEquals("/v1/website-messages/iam_1/checks", t.path(3));
    assertFalse(checks.isReady());
    assertTrue(checks.isApprovalRequired());
    WebsiteMessageProblem problem = checks.getProblems().get(0);
    assertEquals("content.blocks[0].text", problem.getPath());
    assertEquals("missing_translation", problem.getCode());
    assertEquals("Add the French text.", problem.getMessage());
    assertEquals("error", problem.getSeverity());
    assertEquals("en, fr", checks.getLanguageSummary());
    assertEquals(Boolean.TRUE, checks.getLivemode());
  }
}
