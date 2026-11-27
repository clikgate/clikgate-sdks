package com.clikgate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.clikgate.exception.ConflictException;
import com.clikgate.exception.InvalidRequestException;
import com.clikgate.internal.Json;
import com.clikgate.model.EventType;
import com.clikgate.model.ReferralAlreadyReferred;
import com.clikgate.model.ReferralProgram;
import com.clikgate.model.Referrer;
import com.clikgate.model.WebhookEvent;
import java.math.BigDecimal;
import java.util.Map;
import org.junit.jupiter.api.Test;

class DefaultProgramTest {
  private static final String KEY = "cg_test_unit000000000000";
  private static final String REFERRER = "{\"object\":\"referrer\",\"id\":\"rfr_1\",\"program_id\":\"rpg_default\",\"customer_user_id\":\"user_42\",\"code\":\"ADA42\"}";
  private static final String PROGRAM =
      "{\"object\":\"referral_program\",\"id\":\"rpg_1\",\"status\":\"active\",\"is_default\":true,\"default_for_app_id\":null,\"locked\":false,"
          + "\"archived_at\":null,\"qualification\":null,\"reward\":{\"referrer\":{\"amount_minor\":50000,\"currency\":\"NGN\"}}}";

  private static Clikgate client(TypedSurfaceTest.Scripted t) {
    return Clikgate.builder().apiKey(KEY).transport(t).privateMode(PrivateMode.OFF).maxRetries(0).shutdownHooks(false).build();
  }

  @Test
  void defaultReferrerPostsToTheDefaultProgramme() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(201, REFERRER).then(200, REFERRER);
    Clikgate c = client(t);
    Referrer r = c.referrals().getOrCreateDefaultReferrer(GetOrCreateReferrerParams.builder().customerId("user_42").displayName("Ada").build());
    assertTrue(r.isCreated());
    assertEquals("rpg_default", r.getProgramId());
    assertEquals("/v1/referral-programs/default/referrers", t.path(0));
    assertEquals("{customer_user_id=user_42, display_name=Ada}", String.valueOf(t.body(0)));
    assertFalse(c.referrals().getOrCreateDefaultReferrer(GetOrCreateReferrerParams.builder().customerId("user_42").appId("app_1").build()).isCreated());
    assertEquals("{customer_user_id=user_42, app_id=app_1}", String.valueOf(t.body(1)));
  }

  @Test
  void emptyAppIdIsRefusedLocallyAndNoDestinationIsAConflict() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(409, "{\"error\":{\"type\":\"conflict\",\"code\":\"no_destination\",\"message\":\"Add your website or app.\",\"param\":\"program_id\"}}");
    Clikgate c = client(t);
    InvalidRequestException local = assertThrows(InvalidRequestException.class,
        () -> c.referrals().getOrCreateDefaultReferrer(GetOrCreateReferrerParams.builder().customerId("user_42").appId("").build()));
    assertEquals("app_id", local.getParam());
    assertNull(local.getHttpStatus());
    assertEquals(0, t.requests.size());
    ConflictException e = assertThrows(ConflictException.class, () -> c.referrals().getOrCreateDefaultReferrer(GetOrCreateReferrerParams.of("user_42")));
    assertEquals("no_destination", e.getCode());
  }

  @Test
  void programmeMethods() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted();
    for (int i = 0; i < 6; i++) {
      t.then(200, PROGRAM);
    }
    Clikgate c = client(t);
    ReferralProgram archived = c.referrals().archiveProgram("rpg_1");
    assertEquals(new BigDecimal("500.00"), archived.getReward().getReferrer().getAmount());
    assertNull(archived.getQualification());
    assertTrue(archived.isDefault());
    c.referrals().restoreProgram("rpg_1");
    c.referrals().pauseProgram("rpg_1");
    c.referrals().resumeProgram("rpg_1");
    c.referrals().makeDefaultProgram("rpg_1");
    c.referrals().makeDefaultProgram("rpg_1", "app_1");
    String[] expected = {
      "DELETE /v1/referral-programs/rpg_1", "POST /v1/referral-programs/rpg_1/restore", "POST /v1/referral-programs/rpg_1/pause",
      "POST /v1/referral-programs/rpg_1/resume", "POST /v1/referral-programs/rpg_1/make-default", "POST /v1/referral-programs/rpg_1/make-default"
    };
    for (int i = 0; i < expected.length; i++) {
      assertEquals(expected[i], t.requests.get(i).getMethod() + " " + t.path(i));
    }
    for (int i = 0; i < 4; i++) {
      assertNull(t.requests.get(i).getBody());
    }
    assertEquals("{}", String.valueOf(t.body(4)));
    assertEquals("{app_id=app_1}", String.valueOf(t.body(5)));
  }

  @Test
  void asAlreadyReferred() throws Exception {
    String object = "{\"id\":\"ref_2\",\"object\":\"referral\",\"program_id\":\"rpg_2\",\"referrer_id\":\"rfr_1\",\"status\":\"already_referred\","
        + "\"reason\":\"already_referred\",\"winning_referral_id\":\"ref_1\",\"winning_program_id\":\"rpg_1\",\"created_at\":\"2026-11-24T09:00:00Z\"}";
    @SuppressWarnings("unchecked")
    Map<String, Object> raw = (Map<String, Object>) Json.parse("{\"id\":\"evt_1\",\"type\":\"referral.already_referred\",\"data\":{\"object\":" + object + "}}");
    WebhookEvent ev = new WebhookEvent(raw);
    assertEquals(EventType.REFERRAL_ALREADY_REFERRED, ev.getType());
    ReferralAlreadyReferred attempt = ev.asAlreadyReferred();
    assertEquals("rpg_1", attempt.getWinningProgramId());
    assertEquals("ref_1", ev.asReferral().getWinningReferralId());
    @SuppressWarnings("unchecked")
    Map<String, Object> other = (Map<String, Object>) Json.parse("{\"id\":\"evt_2\",\"type\":\"referral.qualified\",\"data\":{\"object\":" + object + "}}");
    assertNull(new WebhookEvent(other).asAlreadyReferred());
    assertTrue(EventType.ALL.contains("referral.already_referred"));
  }
}
