package com.clikgate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.clikgate.exception.ClikgateException;
import com.clikgate.exception.InvalidRequestException;
import com.clikgate.exception.NotFoundException;
import com.clikgate.http.Clock;
import com.clikgate.http.RequestOptions;
import com.clikgate.internal.Json;
import com.clikgate.model.EventType;
import com.clikgate.model.FlowPushResults;
import com.clikgate.model.FlowPushStepResult;
import com.clikgate.model.PushCredential;
import com.clikgate.model.PushCredentialList;
import com.clikgate.model.PushProvider;
import com.clikgate.model.PushSendingSettings;
import com.clikgate.model.PushSendingStatus;
import com.clikgate.model.PushTestResult;
import com.clikgate.model.WebhookEvent;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;

class PushTest {
  private static final String APP = "app_01JCK8Z9V7Q4M2N6P8R0S2T4AP";
  private static final String P8 = "-----BEGIN PRIVATE KEY-----\nPUSHSECRETP8KEYTEXT000\n-----END PRIVATE KEY-----";
  private static final String ACCOUNT_SECRET = "SERVICEACCOUNTSECRETKEY";
  private static final String TOKEN = "fcm-test-device-token-7Hq2KxP0aZ";
  private static final String CREDENTIAL =
      "{\"id\":\"pcr_1\",\"object\":\"push_credential\",\"app_id\":\"" + APP + "\",\"provider\":\"apns\",\"status\":\"untested\",\"apns_key_id\":\"ABC123DEFG\","
          + "\"apns_team_id\":\"DEF123GHIJ\",\"apns_topic\":\"com.shop.app\",\"apns_environment\":\"production\",\"fcm_project_id\":null,\"fcm_client_email\":null,"
          + "\"last_tested_at\":null,\"last_error\":null,\"created_at\":\"2026-10-26T11:00:00Z\",\"updated_at\":\"2026-10-26T11:00:00Z\",\"livemode\":false,\"key_version\":2}";

  private final List<String> logs = new ArrayList<>();
  private final List<String> errors = new ArrayList<>();

  private Clikgate client(TypedSurfaceTest.Scripted t) {
    return Clikgate.builder()
        .apiKey("cg_test_unit000000000000")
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
        .onError((e, ctx) -> errors.add(e.getMessage() + " " + ctx.getOperation() + " " + ctx.getEvents()))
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

  private void assertNoSecrets() {
    for (String line : logs) {
      assertFalse(line.contains("PUSHSECRETP8KEYTEXT") || line.contains(ACCOUNT_SECRET) || line.contains(TOKEN), line);
    }
    for (String line : errors) {
      assertFalse(line.contains("PUSHSECRETP8KEYTEXT") || line.contains(ACCOUNT_SECRET) || line.contains(TOKEN), line);
    }
  }

  private static InvalidRequestException local(String param, Executable call) {
    InvalidRequestException e = assertThrows(InvalidRequestException.class, call);
    assertEquals("invalid_argument", e.getCode());
    assertEquals(param, e.getParam());
    assertNull(e.getHttpStatus());
    return e;
  }

  @Test
  void getSendingStatusReadsTheTypedStatusAndSendsNoIdempotencyKey() throws Exception {
    TypedSurfaceTest.Scripted t =
        new TypedSurfaceTest.Scripted().then(200, "{\"object\":\"push_sending_status\",\"app_id\":\"" + APP + "\",\"clikgate_sends\":true,\"uninstall_checks\":false,"
            + "\"credentials\":[{\"provider\":\"fcm\",\"status\":\"valid\"}],\"can_turn_on\":true,\"devices_with_token\":1204,\"tokens_delete_at\":null,"
            + "\"last_7_days\":{\"delivered\":3810,\"failed\":22,\"pending\":3,\"opened\":640},\"livemode\":false,\"daily_cap\":200000}");
    PushSendingStatus s = client(t).push().getSendingStatus(APP);
    assertEquals("GET", t.requests.get(0).getMethod());
    assertEquals("/v1/apps/" + APP + "/push-sending", t.path(0));
    assertNull(t.requests.get(0).getHeaders().get("Idempotency-Key"));
    assertNull(t.requests.get(0).getBody());
    assertEquals("push_sending_status", s.getObject());
    assertEquals(APP, s.getAppId());
    assertTrue(s.isClikgateSends());
    assertFalse(s.isUninstallChecks());
    assertTrue(s.canTurnOn());
    assertEquals(PushProvider.FCM, s.getCredentials().get(0).getProvider());
    assertEquals("valid", s.getCredentials().get(0).getStatus());
    assertEquals(1204L, s.getDevicesWithToken());
    assertNull(s.getTokensDeleteAt());
    assertEquals(3810L, s.getLast7Days().getDelivered());
    assertEquals(22L, s.getLast7Days().getFailed());
    assertEquals(3L, s.getLast7Days().getPending());
    assertEquals(640L, s.getLast7Days().getOpened());
    assertEquals(200000L, ((Number) s.toMap().get("daily_cap")).longValue());
  }

  @Test
  void updateSendingSendsOnlyTheSwitchAndReturnsTheStoredSettings() throws Exception {
    TypedSurfaceTest.Scripted t =
        new TypedSurfaceTest.Scripted().then(200, "{\"id\":\"" + APP + "\",\"object\":\"app\",\"sdk_settings\":{\"uninstall_tracking\":{\"enabled\":false},"
            + "\"push_sending\":{\"clikgate_sends\":false,\"since\":\"2026-10-26T12:00:00Z\"}}}");
    PushSendingSettings s = client(t).push().updateSending(APP, UpdatePushSendingParams.builder().clikgateSends(false).build());
    assertEquals(1, t.requests.size());
    assertEquals("PATCH", t.requests.get(0).getMethod());
    assertEquals("/v1/apps/" + APP + "/sdk-settings", t.path(0));
    assertNotNull(t.requests.get(0).getHeaders().get("Idempotency-Key"));
    assertEquals(Json.parse("{\"push_sending\":{\"clikgate_sends\":false}}"), t.body(0));
    assertFalse(s.isClikgateSends());
    assertEquals("2026-10-26T12:00:00Z", s.toMap().get("since"));
  }

  @Test
  void updateSendingWithoutASettingOrAppIsRefusedBeforeSending() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted();
    Clikgate c = client(t);
    local("settings", () -> c.push().updateSending(APP, UpdatePushSendingParams.builder().build()));
    local("settings", () -> c.push().updateSending(APP, null));
    local("app_id", () -> c.push().updateSending("", UpdatePushSendingParams.builder().clikgateSends(true).build()));
    assertTrue(t.requests.isEmpty());
  }

  @Test
  void setApnsCredentialsPutsTheKeyAsGivenWithoutAnIdempotencyKey() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, CREDENTIAL).then(200, CREDENTIAL);
    Clikgate c = client(t);
    PushCredential k = c.push().setApnsCredentials(APP, ApnsCredentialsParams.builder().keyId("ABC123DEFG").teamId("DEF123GHIJ").topic("com.shop.app").p8(P8).build());
    assertEquals("PUT", t.requests.get(0).getMethod());
    assertEquals("/v1/apps/" + APP + "/push-credentials/apns", t.path(0));
    Map<String, Object> want = new LinkedHashMap<>();
    want.put("key_id", "ABC123DEFG");
    want.put("team_id", "DEF123GHIJ");
    want.put("topic", "com.shop.app");
    want.put("p8", P8);
    assertEquals(want, t.body(0));
    assertNull(t.requests.get(0).getHeaders().get("Idempotency-Key"));
    assertEquals("pcr_1", k.getId());
    assertEquals("push_credential", k.getObject());
    assertEquals(PushProvider.APNS, k.getProvider());
    assertEquals("untested", k.getStatus());
    assertEquals("ABC123DEFG", k.getApnsKeyId());
    assertEquals("DEF123GHIJ", k.getApnsTeamId());
    assertEquals("com.shop.app", k.getApnsTopic());
    assertEquals("production", k.getApnsEnvironment());
    assertNull(k.getFcmProjectId());
    assertEquals("2026-10-26T11:00:00Z", k.getCreatedAt());
    assertEquals(2L, ((Number) k.toMap().get("key_version")).longValue());

    c.push().setApnsCredentials(APP, ApnsCredentialsParams.builder().keyId("ABC123DEFG").teamId("DEF123GHIJ").topic("com.shop.app").p8(P8)
        .environment(ApnsCredentialsParams.ENVIRONMENT_SANDBOX).build(), RequestOptions.NONE);
    assertEquals("sandbox", t.body(1).get("environment"));
    assertNull(t.requests.get(1).getHeaders().get("Idempotency-Key"));
    assertNoSecrets();
  }

  @Test
  void setApnsCredentialsChecksEachFieldAndNeverPutsTheKeyInTheError() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted();
    Clikgate c = client(t);
    String[] params = {"key_id", "team_id", "topic", "p8"};
    for (String param : params) {
      ApnsCredentialsParams.Builder b = ApnsCredentialsParams.builder().keyId("ABC123DEFG").teamId("DEF123GHIJ").topic("com.shop.app").p8(P8);
      if (param.equals("key_id")) b.keyId("");
      if (param.equals("team_id")) b.teamId(null);
      if (param.equals("topic")) b.topic("");
      if (param.equals("p8")) b.p8("");
      ApnsCredentialsParams p = b.build();
      InvalidRequestException e = local(param, () -> c.push().setApnsCredentials(APP, p));
      assertFalse(e.getMessage().contains("PUSHSECRETP8KEYTEXT"));
    }
    local("key_id", () -> c.push().setApnsCredentials(APP, null));
    assertTrue(t.requests.isEmpty());
    assertFalse(ApnsCredentialsParams.builder().p8(P8).build().toString().contains("PUSHSECRETP8KEYTEXT"));
    assertNoSecrets();
  }

  @Test
  void setApnsCredentialsApiErrorsKeepTheKeyOut() {
    TypedSurfaceTest.Scripted t =
        new TypedSurfaceTest.Scripted().then(422, "{\"error\":{\"type\":\"invalid_request\",\"code\":\"invalid_apns_key\",\"message\":\"p8 is not a readable PKCS#8 EC private key.\",\"param\":\"p8\",\"request_id\":\"req_1\"}}");
    ClikgateException e =
        assertThrows(InvalidRequestException.class, () -> client(t).push().setApnsCredentials(APP, ApnsCredentialsParams.builder().keyId("ABC123DEFG").teamId("DEF123GHIJ").topic("com.shop.app").p8(P8).build()));
    assertEquals("invalid_apns_key", e.getCode());
    assertEquals("p8", e.getParam());
    assertEquals(Integer.valueOf(422), e.getHttpStatus());
    assertFalse(e.getMessage().contains("PUSHSECRETP8KEYTEXT"));
    assertNoSecrets();
  }

  @Test
  void setFcmCredentialsSendsTheServiceAccountAsGiven() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, CREDENTIAL).then(200, CREDENTIAL);
    Clikgate c = client(t);
    Map<String, Object> account = new LinkedHashMap<>();
    account.put("type", "service_account");
    account.put("private_key", ACCOUNT_SECRET);
    c.push().setFcmCredentials(APP, FcmCredentialsParams.builder().projectId("shop-prod").serviceAccountJson(account).build());
    assertEquals("PUT", t.requests.get(0).getMethod());
    assertEquals("/v1/apps/" + APP + "/push-credentials/fcm", t.path(0));
    assertNull(t.requests.get(0).getHeaders().get("Idempotency-Key"));
    assertEquals("shop-prod", t.body(0).get("project_id"));
    assertEquals(account, t.body(0).get("service_account_json"));

    String text = "{\"type\":\"service_account\",\"private_key\":\"" + ACCOUNT_SECRET + "\"}";
    c.push().setFcmCredentials(APP, FcmCredentialsParams.builder().projectId("shop-prod").serviceAccountJson(text).build());
    assertEquals(text, t.body(1).get("service_account_json"));
    assertFalse(FcmCredentialsParams.builder().projectId("shop-prod").serviceAccountJson(text).build().toString().contains(ACCOUNT_SECRET));
    assertNoSecrets();
  }

  @Test
  void setFcmCredentialsChecksTheProjectAndTheServiceAccount() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted();
    Clikgate c = client(t);
    local("project_id", () -> c.push().setFcmCredentials(APP, FcmCredentialsParams.builder().serviceAccountJson("{\"private_key\":\"" + ACCOUNT_SECRET + "\"}").build()));
    local("service_account_json", () -> c.push().setFcmCredentials(APP, FcmCredentialsParams.builder().projectId("shop-prod").serviceAccountJson("").build()));
    local("service_account_json", () -> c.push().setFcmCredentials(APP, FcmCredentialsParams.builder().projectId("shop-prod").serviceAccountJson(new LinkedHashMap<String, Object>()).build()));
    local("service_account_json", () -> c.push().setFcmCredentials(APP, FcmCredentialsParams.builder().projectId("shop-prod").build()));
    local("app_id", () -> c.push().setFcmCredentials(null, FcmCredentialsParams.builder().projectId("shop-prod").serviceAccountJson("{}").build()));
    assertTrue(t.requests.isEmpty());
    assertNoSecrets();
  }

  @Test
  void listCredentialsReadsEveryKey() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, "{\"object\":\"list\",\"data\":[" + CREDENTIAL + "]}");
    PushCredentialList list = client(t).push().listCredentials(APP);
    assertEquals("GET", t.requests.get(0).getMethod());
    assertEquals("/v1/apps/" + APP + "/push-credentials", t.path(0));
    assertNull(t.requests.get(0).getHeaders().get("Idempotency-Key"));
    assertEquals("list", list.getObject());
    assertEquals(1, list.getData().size());
    assertEquals("ABC123DEFG", list.getData().get(0).getApnsKeyId());
  }

  @Test
  void deleteCredentialsSendsNoIdempotencyKeyAndReturnsNothing() throws Exception {
    TypedSurfaceTest.Scripted t =
        new TypedSurfaceTest.Scripted().then(204, "").then(404, "{\"error\":{\"type\":\"not_found\",\"code\":\"resource_missing\",\"message\":\"No such push_credential.\",\"param\":\"provider\"}}");
    Clikgate c = client(t);
    c.push().deleteCredentials(APP, PushProvider.FCM);
    assertEquals("DELETE", t.requests.get(0).getMethod());
    assertEquals("/v1/apps/" + APP + "/push-credentials/fcm", t.path(0));
    assertNull(t.requests.get(0).getHeaders().get("Idempotency-Key"));
    assertNull(t.requests.get(0).getBody());
    assertThrows(NotFoundException.class, () -> c.push().deleteCredentials(APP, PushProvider.APNS));
    local("provider", () -> c.push().deleteCredentials(APP, ""));
    assertEquals(2, t.requests.size());
  }

  @Test
  void deleteCredentialsEncodesTheProvider() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(204, "");
    client(t).push().deleteCredentials(APP, "a/b");
    assertEquals("/v1/apps/" + APP + "/push-credentials/a%2Fb", t.path(0));
  }

  @Test
  void testCredentialsSendsTheTokenAndReadsTheAnswer() throws Exception {
    TypedSurfaceTest.Scripted t =
        new TypedSurfaceTest.Scripted()
            .then(200, "{\"object\":\"push_test_result\",\"provider\":\"fcm\",\"result\":\"accepted\",\"http_status\":200,\"provider_reason\":null,\"latency_ms\":182,\"livemode\":false}")
            .then(200, "{\"object\":\"push_test_result\",\"provider\":\"fcm\",\"result\":\"quota_exceeded\",\"http_status\":429,\"provider_reason\":\"QUOTA_EXCEEDED\",\"latency_ms\":95}");
    Clikgate c = client(t);
    PushTestResult r = c.push().testCredentials(APP, TestPushCredentialsParams.builder().provider(PushProvider.FCM).token(TOKEN).build());
    assertEquals("POST", t.requests.get(0).getMethod());
    assertEquals("/v1/apps/" + APP + "/push-credentials/test", t.path(0));
    assertNotNull(t.requests.get(0).getHeaders().get("Idempotency-Key"));
    Map<String, Object> want = new LinkedHashMap<>();
    want.put("provider", "fcm");
    want.put("token", TOKEN);
    assertEquals(want, t.body(0));
    assertEquals("push_test_result", r.getObject());
    assertEquals("accepted", r.getResult());
    assertEquals(Integer.valueOf(200), r.getHttpStatus());
    assertNull(r.getProviderReason());
    assertEquals(Long.valueOf(182), r.getLatencyMs());

    PushTestResult later = c.push().testCredentials(APP, TestPushCredentialsParams.builder().provider(PushProvider.FCM).token(TOKEN).validateOnly(true).build());
    assertEquals(Boolean.TRUE, t.body(1).get("validate_only"));
    assertEquals("quota_exceeded", later.getResult());
    assertEquals("QUOTA_EXCEEDED", later.getProviderReason());
    assertFalse(TestPushCredentialsParams.builder().provider("fcm").token(TOKEN).build().toString().contains(TOKEN));
    assertNoSecrets();
  }

  @Test
  void testCredentialsChecksTheProviderAndToken() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted();
    Clikgate c = client(t);
    local("provider", () -> c.push().testCredentials(APP, TestPushCredentialsParams.builder().token(TOKEN).build()));
    InvalidRequestException e = local("token", () -> c.push().testCredentials(APP, TestPushCredentialsParams.builder().provider("fcm").token("").build()));
    assertFalse(e.getMessage().contains(TOKEN));
    local("provider", () -> c.push().testCredentials(APP, null));
    assertTrue(t.requests.isEmpty());
    assertNoSecrets();
  }

  @Test
  void flowPushResultsSendsTheStepOnlyWhenGiven() throws Exception {
    String body = "{\"object\":\"list\",\"flow_id\":\"flw_1\",\"data\":[{\"step_id\":\"stp_push_1\",\"delivered\":912,\"failed\":14,\"pending\":2,\"opened\":180,"
        + "\"failed_by_reason\":{\"unregistered\":11,\"bad_token\":3}}]}";
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, body).then(200, body);
    Clikgate c = client(t);
    FlowPushResults r = c.flows().pushResults("flw_1");
    assertEquals("GET", t.requests.get(0).getMethod());
    assertEquals("/v1/flows/flw_1/push-results", t.path(0));
    assertNull(t.requests.get(0).getHeaders().get("Idempotency-Key"));
    assertEquals("flw_1", r.getFlowId());
    FlowPushStepResult step = r.getData().get(0);
    assertEquals("stp_push_1", step.getStepId());
    assertEquals(912L, step.getDelivered());
    assertEquals(14L, step.getFailed());
    assertEquals(2L, step.getPending());
    assertEquals(180L, step.getOpened());
    assertEquals(Long.valueOf(11), step.getFailedByReason().get("unregistered"));

    c.flows().pushResults("flw_1", "stp_push_2");
    assertEquals("/v1/flows/flw_1/push-results?step_id=stp_push_2", t.path(1));
    local("flow_id", () -> c.flows().pushResults(""));
    assertEquals(2, t.requests.size());
  }

  @SuppressWarnings("unchecked")
  @Test
  void asPushCredentialMatchesOnlyTheInvalidKeyEvent() throws Exception {
    WebhookEvent ev =
        new WebhookEvent((Map<String, Object>) Json.parse("{\"id\":\"evt_1\",\"object\":\"event\",\"type\":\"app.push_credentials_invalid\",\"data\":{\"object\":"
            + CREDENTIAL.replace("\"untested\"", "\"invalid\"").replace("\"last_error\":null", "\"last_error\":\"InvalidProviderToken\"")
            + ",\"provider_reason\":\"InvalidProviderToken\",\"http_status\":403}}"));
    PushCredential k = ev.asPushCredential();
    assertNotNull(k);
    assertEquals("invalid", k.getStatus());
    assertEquals("InvalidProviderToken", k.getLastError());
    assertEquals("InvalidProviderToken", ev.getData().get("provider_reason"));
    assertEquals(EventType.APP_PUSH_CREDENTIALS_INVALID, ev.getType());

    WebhookEvent other = new WebhookEvent((Map<String, Object>) Json.parse("{\"id\":\"evt_2\",\"object\":\"event\",\"type\":\"app.reengaged\",\"data\":{\"object\":{\"object\":\"install\"}}}"));
    assertNull(other.asPushCredential());
  }
}
