package com.clikgate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.clikgate.exception.InvalidRequestException;
import com.clikgate.exception.NotFoundException;
import com.clikgate.internal.Json;
import com.clikgate.model.Customer;
import com.clikgate.model.CustomerDeletion;
import com.clikgate.model.CustomerStatusChange;
import com.clikgate.model.EventType;
import com.clikgate.model.SegmentMember;
import com.clikgate.model.SegmentMembership;
import com.clikgate.model.WebhookEvent;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class CustomersTest {
  private static final String CUSTOMER_ID = "CUS-77-secret";
  private static final String CUSTOMER =
      "{\"object\":\"customer\",\"id\":\"ctm_1\",\"customer_id\":\"" + CUSTOMER_ID + "\",\"customer_id_verified\":true,"
          + "\"first_arrived_from\":{\"channel\":\"instagram\",\"campaign_id\":null,\"link_id\":\"lnk_1\",\"partner_id\":null},\"referred\":false,"
          + "\"confirmed_payments\":3,\"paid_so_far\":{\"amount_minor\":4500000,\"currency\":\"NGN\"},\"goals_reached\":2,"
          + "\"status\":{\"key\":\"repeat\",\"name\":\"Repeat\",\"changed_at\":null},\"segments\":[{\"id\":\"seg_1\",\"name\":\"A\"}],"
          + "\"attributes\":{\"plan\":\"gold\"},\"livemode\":false}";

  private static Clikgate client(TypedSurfaceTest.Scripted t) {
    return Clikgate.builder().apiKey("cg_test_unit000000000000").transport(t).privateMode(PrivateMode.OFF).maxRetries(0).shutdownHooks(false).build();
  }

  @Test
  void customerIdsGoInTheBodyNeverInTheUrl() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(200, CUSTOMER)
        .then(200, "{\"object\":\"customer_timeline\",\"customer\":\"ctm_1\",\"data\":[],\"has_more\":false,\"next_cursor\":null}")
        .then(200, CUSTOMER)
        .then(201, "{\"object\":\"customer_deletion\",\"id\":\"ctd_1\",\"status\":\"done\",\"removed\":{}}");
    Clikgate c = client(t);
    Customer customer = c.customers().get(CUSTOMER_ID);
    assertEquals("repeat", customer.getStatus().getKey());
    assertEquals(4500000L, customer.getPaidSoFar().getAmountMinor());
    assertEquals("instagram", customer.getFirstArrivedFrom().getChannel());
    assertEquals("seg_1", customer.getSegments().get(0).getId());
    assertEquals(CUSTOMER_ID, customer.getCustomerId());
    c.customers().timeline(CUSTOMER_ID, CustomerTimelineParams.builder().before(Instant.parse("2026-10-26T11:00:00Z")).limit(20).build());
    Map<String, Object> attributes = new LinkedHashMap<>();
    attributes.put("plan", "gold");
    attributes.put("trial_source", null);
    c.customers().setAttributes(CUSTOMER_ID, attributes);
    CustomerDeletion deletion = c.customers().delete(CUSTOMER_ID);
    assertEquals("ctd_1", deletion.getId());
    List<String> paths = new ArrayList<>();
    for (int i = 0; i < 4; i++) {
      assertEquals("POST", t.requests.get(i).getMethod());
      assertFalse(t.requests.get(i).getUrl().contains(CUSTOMER_ID));
      assertFalse(t.requests.get(i).getUrl().contains("?"));
      assertEquals(CUSTOMER_ID, t.body(i).get("customer_id"));
      assertNotNull(t.requests.get(i).getHeaders().get("Idempotency-Key"));
      paths.add(t.path(i));
    }
    assertEquals(Arrays.asList("/v1/customers/lookup", "/v1/customers/timeline", "/v1/customers/attributes", "/v1/customer-deletions"), paths);
    assertEquals("2026-10-26T11:00:00Z", t.body(1).get("before"));
    assertEquals(20, ((Number) t.body(1).get("limit")).intValue());
    @SuppressWarnings("unchecked")
    Map<String, Object> sent = (Map<String, Object>) t.body(2).get("attributes");
    assertTrue(sent.containsKey("trial_source"));
    assertNull(sent.get("trial_source"));
  }

  @Test
  void localChecksNameTheArgumentNeverTheValue() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted();
    Clikgate c = client(t);
    InvalidRequestException e = assertThrows(InvalidRequestException.class, () -> c.customers().get(""));
    assertEquals("customer_id", e.getParam());
    assertEquals("invalid_argument", e.getCode());
    e = assertThrows(InvalidRequestException.class, () -> c.customers().setAttributes(CUSTOMER_ID, null));
    assertEquals("attributes", e.getParam());
    assertFalse(e.getMessage().contains(CUSTOMER_ID));
    assertEquals("deletion_id", assertThrows(InvalidRequestException.class, () -> c.customers().getDeletion("")).getParam());
    assertEquals("segment_id", assertThrows(InvalidRequestException.class, () -> c.segments().get("")).getParam());
    assertEquals("segment_id", assertThrows(InvalidRequestException.class, () -> c.segments().members("")).getParam());
    assertEquals("rules", assertThrows(InvalidRequestException.class, () -> c.segments().create(CreateSegmentParams.builder().name("A").build())).getParam());
    assertEquals("name", assertThrows(InvalidRequestException.class, () -> c.segments().create(CreateSegmentParams.builder().rules(Collections.<String, Object>emptyMap()).build())).getParam());
    assertTrue(t.requests.isEmpty());
  }

  @Test
  void notFoundNeverCarriesTheId() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(404, "{\"error\":{\"type\":\"not_found\",\"code\":\"customer_not_found\",\"message\":\"No customer with this customer ID.\",\"param\":\"customer_id\",\"request_id\":\"req_1\"}}");
    NotFoundException e = assertThrows(NotFoundException.class, () -> client(t).customers().get(CUSTOMER_ID));
    assertEquals("customer_not_found", e.getCode());
    assertFalse(e.getMessage().contains(CUSTOMER_ID));
    assertFalse(String.valueOf(e).contains(CUSTOMER_ID));
  }

  @Test
  void listPagesWithTheBodyCursorAndKeepsTheFilters() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(200, "{\"object\":\"list\",\"data\":[{\"id\":\"ctm_1\"}],\"has_more\":true,\"next_cursor\":\"c2\",\"columns\":[],\"private_mode\":false}")
        .then(200, "{\"object\":\"list\",\"data\":[{\"id\":\"ctm_2\"}],\"has_more\":false,\"next_cursor\":null,\"columns\":[],\"private_mode\":false}");
    ListCustomersParams params = ListCustomersParams.builder()
        .filters(CustomerFilters.builder().status("repeat").appInstalled(false).firstSeenFrom(LocalDate.of(2026, 9, 1)).build())
        .sort("-paid_minor")
        .build();
    List<String> ids = new ArrayList<>();
    for (Customer x : client(t).customers().list(params)) {
      ids.add(x.getId());
    }
    assertEquals(Arrays.asList("ctm_1", "ctm_2"), ids);
    Map<String, Object> second = t.body(1);
    assertEquals("c2", second.get("cursor"));
    assertEquals("-paid_minor", second.get("sort"));
    @SuppressWarnings("unchecked")
    Map<String, Object> filters = (Map<String, Object>) second.get("filters");
    assertEquals(Collections.singletonList("repeat"), filters.get("status"));
    assertEquals(Boolean.FALSE, filters.get("app_installed"));
    assertEquals("2026-09-01", filters.get("first_seen_from"));
    assertFalse(t.requests.get(0).getHeaders().get("Idempotency-Key").equals(t.requests.get(1).getHeaders().get("Idempotency-Key")));
  }

  @Test
  void segmentsCreateUpdateDeleteMembersAndSummary() throws Exception {
    String seg = "{\"object\":\"segment\",\"id\":\"seg_1\",\"name\":\"A\",\"rules\":{\"match\":\"all\",\"conditions\":[]},\"size\":3,\"size_text\":\"3 customers now\"}";
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(201, seg)
        .then(200, seg)
        .then(204, "")
        .then(200, "{\"object\":\"list\",\"data\":[{\"customer\":\"ctm_1\"}],\"has_more\":true,\"next_cursor\":\"ctm_1\",\"total\":2}")
        .then(200, "{\"object\":\"list\",\"data\":[{\"customer\":\"ctm_2\"}],\"has_more\":false,\"next_cursor\":null,\"total\":2}")
        .then(200, "{\"object\":\"segment_page\",\"segment\":" + seg + ",\"sample\":[]}")
        .then(200, "{\"object\":\"list\",\"data\":[" + seg + "],\"limit\":20,\"used\":1}");
    Clikgate c = client(t);
    Map<String, Object> rules = new LinkedHashMap<>();
    rules.put("match", "all");
    rules.put("conditions", new ArrayList<Object>());
    com.clikgate.model.Segment created = c.segments().create(CreateSegmentParams.builder().name("A").rules(rules).build());
    assertEquals(Long.valueOf(3), created.getSize());
    assertEquals("3 customers now", created.getSizeText());
    c.segments().update("seg_1", UpdateSegmentParams.builder().description(null).build());
    c.segments().delete("seg_1");
    List<String> members = new ArrayList<>();
    for (SegmentMember m : c.segments().members("seg_1", 1)) {
      members.add(m.getCustomer());
    }
    assertEquals(Arrays.asList("ctm_1", "ctm_2"), members);
    assertEquals("seg_1", c.segments().summary("seg_1").getSegment().getId());
    assertEquals(1L, c.segments().list().getUsed());
    assertEquals("{\"description\":null}", new String(t.requests.get(1).getBody(), "UTF-8"));
    assertEquals("PATCH", t.requests.get(1).getMethod());
    assertEquals("DELETE", t.requests.get(2).getMethod());
    assertTrue(t.path(4).endsWith("/v1/segments/seg_1/members?limit=1&starting_after=ctm_1"));
  }

  @SuppressWarnings("unchecked")
  private static WebhookEvent event(String type, String object) throws Exception {
    return new WebhookEvent((Map<String, Object>) Json.parse("{\"id\":\"evt_1\",\"object\":\"event\",\"type\":\"" + type + "\",\"data\":{\"object\":" + object + "}}"));
  }

  @Test
  void webhookAccessorsForCustomerAndSegmentEvents() throws Exception {
    WebhookEvent change = event(EventType.CUSTOMER_STATUS_CHANGED,
        "{\"object\":\"customer_status_change\",\"customer_id\":null,\"status\":\"inactive\",\"previous_status\":\"repeat\",\"occurred_at\":\"2026-10-26T11:00:00Z\",\"livemode\":false}");
    CustomerStatusChange s = change.asCustomerStatusChange();
    assertEquals("inactive", s.getStatus());
    assertEquals("repeat", s.getPreviousStatus());
    assertNull(s.getCustomerId());
    assertNull(change.asSegmentMembership());
    for (String type : Arrays.asList(EventType.SEGMENT_ENTERED, EventType.SEGMENT_LEFT)) {
      WebhookEvent ev = event(type, "{\"object\":\"segment_membership\",\"customer_id\":\"CUS-1\",\"segment_id\":\"seg_1\",\"occurred_at\":\"2026-10-26T11:00:00Z\"}");
      SegmentMembership m = ev.asSegmentMembership();
      assertEquals("seg_1", m.getSegmentId());
      assertEquals("CUS-1", m.getCustomerId());
      assertNull(ev.asCustomerStatusChange());
    }
    assertNull(event("segment.recounted", "{\"object\":\"segment\"}").asSegmentMembership());
    assertNull(event(EventType.CUSTOMER_STATUS_CHANGED, "\"nope\"").asCustomerStatusChange());
    assertTrue(EventType.ALL.contains("inapp_message.published"));
    assertEquals(112, EventType.ALL.size());
  }

  @Test
  void tagsManualGroupsAndQuestionAnswersKeepCustomerIdsInBodiesAndReturnCsvText() throws Exception {
    String csv = "customer_id,status\r\nCUS-1,repeat\r\n\"Ọjà, ₦\",new\r\n";
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(200, CUSTOMER.replace("\"livemode\":false}", "\"tags\":[\"vip\"],\"livemode\":false}"))
        .then(200, csv)
        .then(201, "{\"object\":\"segment\",\"id\":\"seg_1\",\"kind\":\"manual\",\"rules\":{}}")
        .then(200, "{\"object\":\"group_members_change\",\"changed\":1,\"unchanged\":0,\"not_found\":0,\"size\":3,\"size_text\":\"3 customers now\",\"livemode\":false}")
        .then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"question_answer\",\"id\":\"qan_1\",\"option_ids\":[],\"rating\":5}],\"has_more\":false,\"next_cursor\":null}")
        .then(200, csv);
    Clikgate c = client(t);
    assertEquals(Collections.singletonList("vip"), c.customers().setTags(CUSTOMER_ID, Collections.singletonList("vip"), null).getTags());
    assertEquals(csv, c.customers().export(ExportCustomersParams.builder().columns("customer_id", "status").build()));
    assertEquals("manual", c.segments().create(CreateSegmentParams.builder().name("Beta testers").kind("manual").build()).getKind());
    com.clikgate.model.GroupMembersChange change = c.segments().addMembers("seg_1", Collections.singletonList(CUSTOMER_ID));
    assertEquals(1L, change.getChanged());
    assertEquals(Long.valueOf(3), change.getSize());
    assertEquals("3 customers now", change.getSizeText());
    assertEquals(Integer.valueOf(5), c.questionAnswers().lookupPage(CUSTOMER_ID, null, null, null).getData().get(0).getRating());
    assertEquals(csv, c.questionAnswers().export("iam_1"));
    for (int i = 0; i < 6; i++) assertFalse(t.requests.get(i).getUrl().contains(CUSTOMER_ID));
    Map<String, Object> tags = t.body(0);
    assertEquals(CUSTOMER_ID, tags.get("customer_id"));
    assertEquals(Collections.singletonList("vip"), tags.get("add"));
    assertFalse(tags.containsKey("remove"));
    assertEquals(Arrays.asList("customer_id", "status"), t.body(1).get("columns"));
    assertEquals("manual", t.body(2).get("kind"));
    assertFalse(t.body(2).containsKey("rules"));
    assertEquals(Collections.singletonList(CUSTOMER_ID), t.body(3).get("customer_ids"));
    assertEquals("/v1/question-answers/export?message_id=iam_1", t.path(5));
  }

  @Test
  void tagsManualGroupsAndQuestionAnswersLocalChecks() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted();
    Clikgate c = client(t);
    assertEquals("customer_id", assertThrows(InvalidRequestException.class, () -> c.customers().setTags("", Collections.singletonList("vip"), null)).getParam());
    assertEquals("rules", assertThrows(InvalidRequestException.class, () -> c.segments().create(CreateSegmentParams.builder().name("Rules without rules").build())).getParam());
    assertEquals("customer_ids", assertThrows(InvalidRequestException.class, () -> c.segments().addMembers("seg_1", Collections.<String>emptyList())).getParam());
    assertEquals("customer_ids", assertThrows(InvalidRequestException.class, () -> c.segments().removeMembers("seg_1", null)).getParam());
    assertEquals("customer_ids", assertThrows(InvalidRequestException.class, () -> c.segments().addMembers("seg_1", Arrays.asList("CUS-1", null))).getParam());
    assertEquals("segment_id", assertThrows(InvalidRequestException.class, () -> c.segments().addMembers("", Collections.singletonList("CUS-1"))).getParam());
    assertEquals("message_id", assertThrows(InvalidRequestException.class, () -> c.questionAnswers().listPage("", null, null, null)).getParam());
    assertEquals("message_id", assertThrows(InvalidRequestException.class, () -> c.questionAnswers().list("")).getParam());
    assertEquals("message_id", assertThrows(InvalidRequestException.class, () -> c.questionAnswers().summary("")).getParam());
    assertEquals("message_id", assertThrows(InvalidRequestException.class, () -> c.questionAnswers().export("")).getParam());
    assertEquals("customer_id", assertThrows(InvalidRequestException.class, () -> c.questionAnswers().lookup("")).getParam());
    assertEquals("customer_id", assertThrows(InvalidRequestException.class, () -> c.questionAnswers().lookupPage("", null, null, null)).getParam());
    assertTrue(t.requests.isEmpty());
  }

  @Test
  void tagsInUseTagFilterExportColumnsAndPagedAnswerLookups() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(200, "{\"object\":\"list\",\"data\":[{\"tag\":\"vip\",\"customers\":1204,\"customers_text\":\"1,204 customers\"},{\"tag\":\"beta\",\"customers\":null,\"customers_text\":\"Fewer than 10\"}]}")
        .then(200, "a,b\r\n")
        .then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"question_answer\",\"id\":\"qan_1\"}],\"has_more\":true,\"next_cursor\":\"cur_2\"}")
        .then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"question_answer\",\"id\":\"qan_2\"}],\"has_more\":false,\"next_cursor\":null}");
    Clikgate c = client(t);
    com.clikgate.model.TagList tags = c.customers().listTags();
    assertEquals("vip", tags.getData().get(0).getTag());
    assertEquals(Long.valueOf(1204), tags.getData().get(0).getCustomers());
    assertNull(tags.getData().get(1).getCustomers());
    assertEquals("GET", t.requests.get(0).getMethod());
    assertEquals("/v1/customers/tags", t.path(0));
    c.customers().export(ExportCustomersParams.builder()
        .filters(CustomerFilters.builder().tag("vip", "beta").build())
        .columns(com.clikgate.model.ExportColumn.CUSTOMER_ID, com.clikgate.model.ExportColumn.PAID_SO_FAR_MINOR)
        .build());
    assertEquals(Arrays.asList("customer_id", "paid_so_far_minor"), t.body(1).get("columns"));
    @SuppressWarnings("unchecked")
    Map<String, Object> filters = (Map<String, Object>) t.body(1).get("filters");
    assertEquals(Arrays.asList("vip", "beta"), filters.get("tag"));
    List<String> ids = new ArrayList<>();
    for (com.clikgate.model.QuestionAnswer a : c.questionAnswers().lookup(CUSTOMER_ID, null, 1)) ids.add(a.getId());
    assertEquals(Arrays.asList("qan_1", "qan_2"), ids);
    assertFalse(t.body(2).containsKey("starting_after"));
    assertEquals("cur_2", t.body(3).get("starting_after"));
    assertEquals(CUSTOMER_ID, t.body(3).get("customer_id"));
    assertFalse(t.requests.get(2).getHeaders().get("Idempotency-Key").equals(t.requests.get(3).getHeaders().get("Idempotency-Key")));
    assertFalse(t.requests.get(3).getUrl().contains(CUSTOMER_ID));
  }
}
