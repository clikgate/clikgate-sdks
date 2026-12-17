package com.clikgate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.clikgate.exception.InvalidRequestException;
import com.clikgate.exception.PermissionException;
import com.clikgate.exception.PrivateModeFieldRejectedException;
import com.clikgate.http.Clock;
import com.clikgate.internal.Json;
import com.clikgate.model.CartEventsResult;
import com.clikgate.model.EventType;
import com.clikgate.model.Install;
import com.clikgate.model.PushResultOutcome;
import com.clikgate.model.PushResults;
import com.clikgate.model.UninstallCheckRequest;
import com.clikgate.model.WebhookEvent;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class InstallationsTest {
  private static final String APP = "app_01JCK8Z9V7Q4M2N6P8R0S2T4AP";
  private static final String INST = "6a1f0c2e-0000-4000-8000-000000000001";
  private static final String UCR = "ucr_01JCK8Z9V7Q4M2N6P8R0S2T4UC";
  private static final String OUTCOME = "{\"object\":\"push_results\",\"results\":[{\"index\":0,\"installation_id\":\"" + INST + "\",\"outcome\":\"applied\"}],\"livemode\":false}";

  private static Clikgate client(TypedSurfaceTest.Scripted t) {
    return Clikgate.builder()
        .apiKey("cg_test_unit000000000000")
        .transport(t)
        .privateMode(PrivateMode.OFF)
        .maxRetries(0)
        .shutdownHooks(false)
        .clock(
            new Clock() {
              @Override
              public long nowMillis() {
                return Instant.parse("2026-10-26T12:00:00Z").toEpochMilli();
              }

              @Override
              public void sleep(Duration d) {}
            })
        .build();
  }

  @SuppressWarnings("unchecked")
  private static Map<String, Object> onlyItem(TypedSurfaceTest.Scripted t) throws Exception {
    List<Object> results = (List<Object>) t.body(0).get("results");
    assertEquals(1, results.size());
    return (Map<String, Object>) results.get(0);
  }

  @Test
  void reportUninstalledSendsOneItemAndReturnsItsOutcome() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, OUTCOME);
    PushResultOutcome outcome =
        client(t).installations().reportUninstalled(INST, ReportPushResultParams.builder().appId(APP).provider("apns").observedAt("2026-10-26T11:58:00+01:00").build());
    assertEquals("applied", outcome.getOutcome());
    assertEquals(Integer.valueOf(0), outcome.getIndex());
    assertEquals(INST, outcome.getInstallationId());
    assertEquals("POST", t.requests.get(0).getMethod());
    assertEquals("/v1/installations/push-results", t.path(0));
    assertNotNull(t.requests.get(0).getHeaders().get("Idempotency-Key"));
    Map<String, Object> item = onlyItem(t);
    assertEquals(APP, item.get("app_id"));
    assertEquals(INST, item.get("installation_id"));
    assertEquals("unregistered", item.get("result"));
    assertEquals("2026-10-26T11:58:00+01:00", item.get("observed_at"));
    assertEquals("apns", item.get("provider"));
    assertFalse(item.containsKey("check_request_id"));
    assertFalse(outcome.toString().contains(INST));
  }

  @Test
  void observedAtDefaultsToTheClockAndInstantsAreSentInUtc() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, OUTCOME).then(200, OUTCOME);
    Clikgate c = client(t);
    c.installations().reportStillInstalled(INST, ReportPushResultParams.of(APP));
    assertEquals("2026-10-26T12:00:00Z", onlyItem(t).get("observed_at"));
    assertEquals("still_installed", onlyItem(t).get("result"));
    assertFalse(onlyItem(t).containsKey("provider"));
    c.installations().reportStillInstalled(INST, ReportPushResultParams.builder().appId(APP).observedAt(Instant.parse("2026-10-26T11:58:00.250Z")).build());
    assertEquals("2026-10-26T11:58:00.250Z", ((Map<?, ?>) ((List<?>) t.body(1).get("results")).get(0)).get("observed_at"));
  }

  @Test
  void reportNoPushTokenSendsTheCheckRequestButNoProvider() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, OUTCOME);
    client(t).installations().reportNoPushToken(INST, ReportPushResultParams.builder().appId(APP).provider("fcm").checkRequestId(UCR).build());
    Map<String, Object> item = onlyItem(t);
    assertEquals("no_push_token", item.get("result"));
    assertEquals(UCR, item.get("check_request_id"));
    assertFalse(item.containsKey("provider"));
  }

  @Test
  void reportPushResultsSendsTheItemsInOrderAndTypesEveryOutcome() throws Exception {
    String answer =
        "{\"object\":\"push_results\",\"results\":[{\"index\":0,\"installation_id\":\"a\",\"outcome\":\"applied\"},{\"index\":1,\"outcome\":\"queued_for_review\",\"extra\":1}],\"livemode\":true}";
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, answer);
    PushResults results =
        client(t).installations().reportPushResults(Arrays.asList(
            PushResult.builder().appId(APP).installationId("a").result("unregistered").provider("apns").build(),
            PushResult.builder().appId(APP).installationId("b").result("still_installed").checkRequestId(UCR).observedAt("2026-10-26T11:00:00Z").build()));
    assertEquals(2, results.getResults().size());
    assertEquals("queued_for_review", results.getResults().get(1).getOutcome());
    assertEquals(1, ((Number) results.getResults().get(1).get("extra")).intValue());
    assertEquals(Boolean.TRUE, results.getLivemode());
    List<?> sent = (List<?>) t.body(0).get("results");
    assertEquals("b", ((Map<?, ?>) sent.get(1)).get("installation_id"));
    assertEquals("2026-10-26T12:00:00Z", ((Map<?, ?>) sent.get(0)).get("observed_at"));
    assertEquals("2026-10-26T11:00:00Z", ((Map<?, ?>) sent.get(1)).get("observed_at"));
    assertFalse(results.toString().contains("\"a\"") || results.toString().contains("installation_id=a"));
  }

  @Test
  void localChecksSendNothingAndNeverShowTheInstallationId() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted();
    Clikgate c = client(t);
    InvalidRequestException e = assertThrows(InvalidRequestException.class, () -> c.installations().reportPushResults(Collections.<PushResult>emptyList()));
    assertEquals("invalid_argument", e.getCode());
    assertEquals("items", e.getParam());
    assertNull(e.getHttpStatus());
    assertEquals("items", assertThrows(InvalidRequestException.class, () -> c.installations().reportPushResults(null)).getParam());

    List<PushResult> many = new ArrayList<>();
    for (int i = 0; i < 501; i++) {
      many.add(PushResult.builder().appId(APP).installationId(INST).result("unregistered").build());
    }
    e = assertThrows(InvalidRequestException.class, () -> c.installations().reportPushResults(many));
    assertEquals("too_many_items", e.getCode());
    assertEquals("items", e.getParam());

    e = assertThrows(InvalidRequestException.class, () -> c.installations().reportUninstalled("", ReportPushResultParams.of(APP)));
    assertEquals("installation_id", e.getParam());
    e = assertThrows(InvalidRequestException.class, () -> c.installations().reportStillInstalled(INST, ReportPushResultParams.of("")));
    assertEquals("app_id", e.getParam());
    assertFalse(e.getMessage().contains(INST));

    e = assertThrows(InvalidRequestException.class, () -> c.installations().reportPushResults(Arrays.asList(
        PushResult.builder().appId(APP).installationId(INST).result("unregistered").build(),
        PushResult.builder().appId(APP).installationId(INST).build())));
    assertEquals("result", e.getParam());
    assertEquals(Integer.valueOf(1), e.getIndex());
    e = assertThrows(InvalidRequestException.class, () -> c.installations().reportPushResults(Collections.singletonList(PushResult.builder().appId("").installationId(INST).result("unregistered").build())));
    assertEquals("app_id", e.getParam());
    assertEquals(Integer.valueOf(0), e.getIndex());
    assertFalse(e.getMessage().contains(INST));
    assertTrue(t.requests.isEmpty());
    assertFalse(PushResult.builder().installationId(INST).build().toString().contains(INST));
  }

  @Test
  void apiErrorsAreTyped() {
    TypedSurfaceTest.Scripted t =
        new TypedSurfaceTest.Scripted().then(403, "{\"error\":{\"type\":\"permission\",\"code\":\"insufficient_scope\",\"message\":\"The key needs installs:write.\"}}");
    PermissionException e = assertThrows(PermissionException.class, () -> client(t).installations().reportUninstalled(INST, ReportPushResultParams.of(APP)));
    assertEquals("insufficient_scope", e.getCode());
    assertFalse(e.getMessage().contains(INST));
  }

  @Test
  void getCheckRequestReadsTheAnswers() throws Exception {
    String body =
        "{\"object\":\"uninstall_check_request\",\"id\":\"" + UCR + "\",\"app_id\":\"" + APP + "\",\"platform\":\"ios\",\"respond_by\":\"2026-10-27T12:00:00Z\","
            + "\"status\":\"partly_answered\",\"reason\":\"schedule\",\"sent_at\":\"2026-10-26T12:00:00Z\",\"installations_count\":2,\"answered_count\":1,\"livemode\":false,"
            + "\"installations\":[{\"installation_id\":\"" + INST + "\",\"answered\":true,\"result\":\"unregistered\"},{\"installation_id\":\"x2\",\"answered\":false,\"result\":null}]}";
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, body);
    UninstallCheckRequest r = client(t).installations().getCheckRequest(UCR);
    assertEquals("GET", t.requests.get(0).getMethod());
    assertEquals("/v1/uninstall-check-requests/" + UCR, t.path(0));
    assertNull(t.requests.get(0).getBody());
    assertNull(t.requests.get(0).getHeaders().get("Idempotency-Key"));
    assertEquals("partly_answered", r.getStatus());
    assertEquals("schedule", r.getReason());
    assertEquals(Integer.valueOf(2), r.getInstallationsCount());
    assertEquals(Integer.valueOf(1), r.getAnsweredCount());
    assertEquals(Instant.parse("2026-10-27T12:00:00Z"), r.getRespondBy());
    assertEquals(Boolean.TRUE, r.getInstallations().get(0).getAnswered());
    assertEquals("unregistered", r.getInstallations().get(0).getResult());
    assertNull(r.getInstallations().get(1).getResult());
    assertFalse(r.toString().contains(INST));
    assertEquals("request_id", assertThrows(InvalidRequestException.class, () -> client(t).installations().getCheckRequest("")).getParam());
  }

  @Test
  void apnsHelper() {
    assertEquals(PushResult.DELIVERED, Installations.pushResultFromApns(200));
    assertEquals(PushResult.UNREGISTERED, Installations.pushResultFromApns(410, "{\"reason\":\"Unregistered\",\"timestamp\":1793015880000}"));
    assertEquals(PushResult.UNREGISTERED, Installations.pushResultFromApns(410, "{\"reason\":\"Unregistered\"}".getBytes(StandardCharsets.UTF_8)));
    assertEquals(PushResult.UNREGISTERED, Installations.pushResultFromApns(410, Collections.singletonMap("reason", "Unregistered")));
    assertEquals(PushResult.OTHER, Installations.pushResultFromApns(410, "{\"reason\":\"ExpiredToken\"}"));
    assertEquals(PushResult.OTHER, Installations.pushResultFromApns(410, "Unregistered"));
    assertEquals(PushResult.OTHER, Installations.pushResultFromApns(410, (String) null));
    assertEquals(PushResult.OTHER, Installations.pushResultFromApns(400, "{\"reason\":\"BadDeviceToken\"}"));
    assertEquals(PushResult.OTHER, Installations.pushResultFromApns(500, "{\"reason\":\"InternalServerError\"}"));
  }

  @Test
  void fcmHelper() throws Exception {
    assertEquals(PushResult.DELIVERED, Installations.pushResultFromFcm());
    assertEquals(PushResult.DELIVERED, Installations.pushResultFromFcm((String) null));
    assertEquals(PushResult.DELIVERED, Installations.pushResultFromFcm(""));
    assertEquals(PushResult.UNREGISTERED, Installations.pushResultFromFcm("UNREGISTERED"));
    assertEquals(PushResult.UNREGISTERED, Installations.pushResultFromFcm("not_found"));
    assertEquals(PushResult.UNREGISTERED, Installations.pushResultFromFcm("messaging/registration-token-not-registered"));
    assertEquals(PushResult.UNREGISTERED, Installations.pushResultFromFcm("registration-token-not-registered"));
    assertEquals(PushResult.OTHER, Installations.pushResultFromFcm("INVALID_ARGUMENT"));
    assertEquals(PushResult.OTHER, Installations.pushResultFromFcm("SENDER_ID_MISMATCH"));
    assertEquals(PushResult.UNREGISTERED, Installations.pushResultFromFcm(json("{\"error\":{\"code\":404,\"status\":\"NOT_FOUND\",\"details\":[{\"errorCode\":\"UNREGISTERED\"}]}}")));
    assertEquals(PushResult.UNREGISTERED, Installations.pushResultFromFcm(json("{\"error\":{\"code\":404,\"status\":\"NOT_FOUND\"}}")));
    assertEquals(PushResult.OTHER, Installations.pushResultFromFcm(json("{\"error\":{\"code\":429,\"status\":\"RESOURCE_EXHAUSTED\",\"details\":[{\"errorCode\":\"QUOTA_EXCEEDED\"}]}}")));
    assertEquals(PushResult.OTHER, Installations.pushResultFromFcm(json("{\"error\":{\"code\":500}}")));
    assertEquals(PushResult.OTHER, Installations.pushResultFromFcm(new LinkedHashMap<String, Object>()));
  }

  @SuppressWarnings("unchecked")
  private static Map<String, Object> json(String s) throws Exception {
    return (Map<String, Object>) Json.parse(s);
  }

  @SuppressWarnings("unchecked")
  private static WebhookEvent event(String type, String object) throws Exception {
    return new WebhookEvent((Map<String, Object>) Json.parse("{\"id\":\"evt_1\",\"object\":\"event\",\"type\":\"" + type + "\",\"data\":{\"object\":" + object + "}}"));
  }

  @Test
  void uninstallCheckRequestWebhookAndUninstallSource() throws Exception {
    WebhookEvent ev =
        event(EventType.INSTALLATION_UNINSTALL_CHECK_REQUESTED,
            "{\"object\":\"uninstall_check_request\",\"id\":\"" + UCR + "\",\"app_id\":\"" + APP + "\",\"platform\":\"android\",\"respond_by\":\"2026-10-27T12:00:00Z\",\"installations\":[{\"installation_id\":\"" + INST + "\"}]}");
    UninstallCheckRequest r = ev.asUninstallCheckRequest();
    assertNotNull(r);
    assertEquals(UCR, r.getId());
    assertEquals("android", r.getPlatform());
    assertEquals(INST, r.getInstallations().get(0).getInstallationId());
    assertNull(r.getInstallations().get(0).getAnswered());
    assertNull(r.getStatus());
    assertTrue(r.toMap().containsKey("status"));
    assertNull(r.getAnsweredCount());
    assertNull(ev.asInstall());

    WebhookEvent uninstalled = event(EventType.INSTALL_UNINSTALLED, "{\"object\":\"install\",\"id\":\"ins_1\",\"uninstall_status\":\"uninstalled\",\"uninstall_source\":\"server_report\"}");
    assertNull(uninstalled.asUninstallCheckRequest());
    Install install = uninstalled.asInstall();
    assertEquals("server_report", install.getUninstallSource());
    assertTrue(EventType.ALL.contains("installation.uninstall_check_requested"));
  }

  @Test
  void reportCartEventsSendsTheEventsAsGiven() throws Exception {
    TypedSurfaceTest.Scripted t =
        new TypedSurfaceTest.Scripted().then(200, "{\"object\":\"cart_events\",\"accepted\":2,\"duplicates\":0,\"dropped\":0,\"not_stored\":null,\"livemode\":false}");
    Map<String, Object> consent = new LinkedHashMap<>();
    consent.put("analytics", "granted");
    CartEventsResult r =
        client(t).carts().reportEvents(ReportCartEventsParams.builder()
            .customerId("CUS-CART-1042")
            .consent(consent)
            .event(CartEvent.builder().eventId("cart-7f3a9c21").type(CartEvent.ADD_TO_CART).productId("sku_123").quantity(2).unitAmountMinor(450000).currency("NGN").occurredAt("2026-10-26T11:30:00Z").build())
            .event(CartEvent.builder().eventId("cart-7f3a9c22").type(CartEvent.CHECKOUT_STARTED).build())
            .build());
    assertEquals(2, r.getAccepted());
    assertNull(r.getNotStored());
    assertEquals("/v1/carts/events", t.path(0));
    assertNotNull(t.requests.get(0).getHeaders().get("Idempotency-Key"));
    Map<String, Object> body = t.body(0);
    assertEquals("CUS-CART-1042", body.get("customer_id"));
    assertFalse(body.containsKey("click_id"));
    assertEquals(consent, body.get("consent"));
    List<?> events = (List<?>) body.get("events");
    Map<?, ?> first = (Map<?, ?>) events.get(0);
    assertEquals(450000, ((Number) first.get("unit_amount_minor")).intValue());
    assertEquals(2, ((Number) first.get("quantity")).intValue());
    assertEquals("2026-10-26T11:30:00Z", first.get("occurred_at"));
    Map<?, ?> second = (Map<?, ?>) events.get(1);
    assertEquals(Arrays.asList("event_id", "type", "occurred_at"), new ArrayList<>(second.keySet()));
    assertEquals("2026-10-26T12:00:00Z", second.get("occurred_at"));
  }

  @Test
  void cartEventsChecksAndErrors() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted();
    InvalidRequestException e =
        assertThrows(InvalidRequestException.class, () -> client(t).carts().reportEvents(ReportCartEventsParams.builder().customerId("CUS-CART-1042").build()));
    assertEquals("invalid_argument", e.getCode());
    assertEquals("events", e.getParam());
    assertFalse(e.getMessage().contains("CUS-CART-1042"));
    assertTrue(t.requests.isEmpty());
    assertFalse(ReportCartEventsParams.builder().customerId("CUS-CART-1042").build().toString().contains("CUS-CART-1042"));

    TypedSurfaceTest.Scripted t2 =
        new TypedSurfaceTest.Scripted().then(422, "{\"error\":{\"type\":\"invalid_request\",\"code\":\"private_mode_field_rejected\",\"message\":\"customer_id is not accepted in private mode.\",\"param\":\"customer_id\"}}");
    PrivateModeFieldRejectedException p =
        assertThrows(PrivateModeFieldRejectedException.class, () -> client(t2).carts().reportEvents(ReportCartEventsParams.builder().customerId("CUS-CART-1042").event(CartEvent.builder().eventId("cart-00000001").type("cart_viewed").build()).build()));
    assertEquals("customer_id", p.getField());
    assertFalse(p.getMessage().contains("CUS-CART-1042"));
  }
}
