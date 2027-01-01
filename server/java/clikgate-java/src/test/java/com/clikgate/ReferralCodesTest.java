package com.clikgate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.clikgate.exception.ConflictException;
import com.clikgate.exception.InvalidRequestException;
import com.clikgate.exception.PermissionException;
import com.clikgate.exception.RateLimitException;
import com.clikgate.internal.Json;
import com.clikgate.model.ReferralCode;
import com.clikgate.model.ReferralCodeCheck;
import com.clikgate.model.ReferralCodePage;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class ReferralCodesTest {
  private static final String CODE =
      "{\"object\":\"referral_code\",\"id\":\"cod_1\",\"code\":\"LAGOSFAIR\",\"origin\":\"custom\",\"status\":\"active\",\"program_id\":\"rpg_1\","
          + "\"owner\":{\"type\":\"person\",\"referrer_id\":\"rfr_1\",\"partner_id\":null,\"display_name\":\"Ada\"},\"label\":\"Lagos trade fair\","
          + "\"valid_from\":null,\"valid_until\":\"2027-02-01T00:00:00Z\",\"max_uses\":500,\"platforms\":[\"ios\",\"android\"],\"countries\":[\"NG\"],"
          + "\"uses\":12,\"first_used_at\":\"2026-12-20T10:00:00Z\",\"locked\":true,\"link_id\":\"lnk_1\",\"url\":\"https://ciz.to/abc123\","
          + "\"code_url\":\"https://inv.example.ng/r/LAGOSFAIR\",\"qr_path\":\"/v1/links/lnk_1/qr\",\"created_by\":{\"type\":\"user\",\"id\":\"usr_1\"},"
          + "\"created_at\":\"2026-12-18T09:00:00Z\",\"updated_at\":\"2026-12-20T10:00:00Z\",\"stats\":{\"uses\":12,\"sign_ups\":7,\"goals\":15,"
          + "\"new_paying_customers\":3,\"confirmed_revenue\":[{\"currency\":\"NGN\",\"amount_minor\":1250000}]},\"livemode\":false,\"future_field\":1}";

  private static Clikgate client(TypedSurfaceTest.Scripted t) {
    return Clikgate.builder().apiKey("cg_test_unit000000000000").transport(t).privateMode(PrivateMode.OFF).maxRetries(0).shutdownHooks(false).build();
  }

  @Test
  void theModelReadsTheWireFields() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, CODE);
    ReferralCode code = client(t).referralCodes().get("cod_1");
    assertEquals("cod_1", code.getId());
    assertEquals("LAGOSFAIR", code.getCode());
    assertEquals("custom", code.getOrigin());
    assertEquals("person", code.getOwner().getType());
    assertEquals("rfr_1", code.getOwner().getReferrerId());
    assertNull(code.getOwner().getPartnerId());
    assertEquals("Ada", code.getOwner().getDisplayName());
    assertNull(code.getValidFrom());
    assertEquals(Instant.parse("2027-02-01T00:00:00Z"), code.getValidUntil());
    assertEquals(Integer.valueOf(500), code.getMaxUses());
    assertEquals(Arrays.asList("ios", "android"), code.getPlatforms());
    assertEquals(Arrays.asList("NG"), code.getCountries());
    assertEquals(12L, code.getUses());
    assertTrue(code.isLocked());
    assertEquals("https://ciz.to/abc123", code.getUrl());
    assertEquals("https://inv.example.ng/r/LAGOSFAIR", code.getCodeUrl());
    assertEquals("/v1/links/lnk_1/qr", code.getQrPath());
    assertEquals("usr_1", code.getCreatedBy().getId());
    assertEquals(7L, code.getStats().getSignUps());
    assertEquals(3L, code.getStats().getNewPayingCustomers());
    assertEquals("NGN", code.getStats().getConfirmedRevenue().get(0).getCurrency());
    assertEquals(1250000L, code.getStats().getConfirmedRevenue().get(0).getAmountMinor());
    assertEquals(Boolean.FALSE, code.getLivemode());
    assertEquals(1, ((Number) code.get("future_field")).intValue());
    assertEquals("GET", t.requests.get(0).getMethod());
    assertEquals("/v1/referral-codes/cod_1", t.path(0));
  }

  @Test
  void createSendsTheOwnerWithTheCustomerIdAsCustomerUserId() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(201, CODE).then(201, CODE).then(201, CODE).then(201, CODE).then(201, CODE);
    Clikgate c = client(t);
    c.referralCodes().create(CreateReferralCodeParams.builder().programId("rpg_1").owner(ReferralCodeOwner.customer("user-42", "Ada")).code("lagosfair")
        .validUntil(Instant.parse("2027-02-01T00:00:00Z")).maxUses(500).platforms("ios", "android").countries(Arrays.asList("NG")).label("Lagos trade fair").build());
    assertEquals("POST", t.requests.get(0).getMethod());
    assertEquals("/v1/referral-codes", t.path(0));
    assertEquals(
        Json.parse(("{\"program_id\":\"rpg_1\",\"owner\":{\"type\":\"person\",\"customer_user_id\":\"user-42\",\"display_name\":\"Ada\"},\"code\":\"lagosfair\","
            + "\"valid_until\":\"2027-02-01T00:00:00Z\",\"max_uses\":500,\"platforms\":[\"ios\",\"android\"],\"countries\":[\"NG\"],\"label\":\"Lagos trade fair\"}").getBytes("UTF-8")),
        t.body(0));
    c.referralCodes().create(CreateReferralCodeParams.builder().programId("rpg_1").owner(ReferralCodeOwner.partner("prt_1")).generate(true).build());
    assertEquals(Json.parse("{\"program_id\":\"rpg_1\",\"owner\":{\"type\":\"partner\",\"partner_id\":\"prt_1\"},\"generate\":true}".getBytes("UTF-8")), t.body(1));
    c.referralCodes().create(CreateReferralCodeParams.builder().programId("rpg_1").owner(ReferralCodeOwner.campaign("Radio Lagos")).code("RADIOLAGOS").build());
    assertEquals(Json.parse("{\"type\":\"campaign\",\"name\":\"Radio Lagos\"}".getBytes("UTF-8")), t.body(2).get("owner"));
    c.referralCodes().create(CreateReferralCodeParams.builder().programId("rpg_1").owner(ReferralCodeOwner.campaignReferrer("rfr_9")).code("X1Y2").validFromRfc3339("2026-12-24T00:00:00Z").build());
    assertEquals(Json.parse("{\"type\":\"campaign\",\"referrer_id\":\"rfr_9\"}".getBytes("UTF-8")), t.body(3).get("owner"));
    assertEquals("2026-12-24T00:00:00Z", t.body(3).get("valid_from"));
    c.referralCodes().create(CreateReferralCodeParams.builder().programId("rpg_1").owner(ReferralCodeOwner.referrer("rfr_1")).code("ADA42").build());
    assertEquals(Json.parse("{\"type\":\"person\",\"referrer_id\":\"rfr_1\"}".getBytes("UTF-8")), t.body(4).get("owner"));
  }

  @Test
  void updateSendsOnlyTheGivenFieldsAndNullClears() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, CODE).then(200, CODE);
    Clikgate c = client(t);
    c.referralCodes().update("cod_1", UpdateReferralCodeParams.builder().maxUses(1000).validUntil(null).label(null).build());
    assertEquals("PATCH", t.requests.get(0).getMethod());
    assertEquals("/v1/referral-codes/cod_1", t.path(0));
    Map<String, Object> body = t.body(0);
    assertEquals(3, body.size());
    assertEquals(1000, ((Number) body.get("max_uses")).intValue());
    assertTrue(body.containsKey("valid_until") && body.get("valid_until") == null);
    assertTrue(body.containsKey("label") && body.get("label") == null);
    c.referralCodes().update("cod_1", UpdateReferralCodeParams.builder().owner(ReferralCodeOwner.customer("user-77")).code("LAGOS2027").platforms("web")
        .validFrom(Instant.parse("2027-01-01T00:00:00Z")).maxUses(null).validFrom((Instant) null).build());
    assertEquals(
        Json.parse("{\"owner\":{\"type\":\"person\",\"customer_user_id\":\"user-77\"},\"code\":\"LAGOS2027\",\"platforms\":[\"web\"],\"valid_from\":null,\"max_uses\":null}".getBytes("UTF-8")),
        t.body(1));
  }

  @Test
  void listPagesWithStartingAfterAndKeepsTheFilters() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(200, "{\"object\":\"list\",\"data\":[" + CODE + "],\"has_more\":true,\"next_cursor\":\"cod_1\"}")
        .then(200, "{\"object\":\"list\",\"data\":[{\"object\":\"referral_code\",\"id\":\"cod_2\",\"origin\":\"program\",\"created_by\":null}],\"has_more\":false,\"next_cursor\":null}");
    List<ReferralCode> items = new ArrayList<>();
    for (ReferralCode code : client(t).referralCodes().list(ListReferralCodesParams.builder().programId("rpg_1").ownerType("person").q("lagos").limit(1).build())) {
      items.add(code);
    }
    assertEquals(2, items.size());
    assertNull(items.get(1).getCreatedBy());
    assertNull(items.get(1).getStats());
    assertEquals("/v1/referral-codes?program_id=rpg_1&owner_type=person&q=lagos&limit=1", t.path(0));
    assertEquals("/v1/referral-codes?program_id=rpg_1&owner_type=person&q=lagos&limit=1&starting_after=cod_1", t.path(1));
  }

  @Test
  void listPageReturnsOnePage() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, "{\"object\":\"list\",\"data\":[" + CODE + "],\"has_more\":true,\"next_cursor\":\"cod_1\"}");
    ReferralCodePage page = client(t).referralCodes().listPage(ListReferralCodesParams.builder().status("disabled").startingAfter("cod_0").build());
    assertTrue(page.hasMore());
    assertEquals("cod_1", page.getNextCursor());
    assertEquals("LAGOSFAIR", page.getData().get(0).getCode());
    assertEquals("/v1/referral-codes?status=disabled&starting_after=cod_0", t.path(0));
  }

  @Test
  void disableEnableCheckAndSuggest() throws Exception {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted().then(200, CODE).then(200, CODE)
        .then(200, "{\"object\":\"referral_code_check\",\"code\":\"LAGOSFAIR\",\"available\":false,\"reason\":\"taken\",\"message\":\"This code is already in use\",\"suggestions\":[\"K7M2QX9A\",\"P4N8RT2W\",\"H6J9VB3C\"],\"livemode\":false}")
        .then(200, "{\"object\":\"referral_code_suggestion\",\"code\":\"K7M2QX9A\",\"livemode\":false}");
    Clikgate c = client(t);
    c.referralCodes().disable("cod_1");
    assertEquals("/v1/referral-codes/cod_1/disable", t.path(0));
    assertNull(t.requests.get(0).getBody());
    c.referralCodes().enable("cod_1");
    assertEquals("/v1/referral-codes/cod_1/enable", t.path(1));
    ReferralCodeCheck check = c.referralCodes().check("lagosfair");
    assertFalse(check.isAvailable());
    assertEquals("taken", check.getReason());
    assertEquals(3, check.getSuggestions().size());
    assertEquals("/v1/referral-codes/check", t.path(2));
    assertEquals("lagosfair", t.body(2).get("code"));
    assertEquals("K7M2QX9A", c.referralCodes().suggest().getCode());
    assertEquals("POST", t.requests.get(3).getMethod());
    assertEquals("/v1/referral-codes/generate", t.path(3));
    assertNull(t.requests.get(3).getBody());
  }

  @Test
  void localChecksSendNothing() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted();
    Clikgate c = client(t);
    InvalidRequestException e = assertThrows(InvalidRequestException.class, () -> c.referralCodes().get(""));
    assertEquals("code_id", e.getParam());
    assertEquals("invalid_argument", e.getCode());
    assertNull(e.getHttpStatus());
    assertEquals("code_id", assertThrows(InvalidRequestException.class, () -> c.referralCodes().update("", UpdateReferralCodeParams.builder().label("x").build())).getParam());
    assertEquals("code_id", assertThrows(InvalidRequestException.class, () -> c.referralCodes().disable("")).getParam());
    assertEquals("code_id", assertThrows(InvalidRequestException.class, () -> c.referralCodes().enable("")).getParam());
    assertEquals("program_id", assertThrows(InvalidRequestException.class,
        () -> c.referralCodes().create(CreateReferralCodeParams.builder().programId("").owner(ReferralCodeOwner.referrer("rfr_1")).generate(true).build())).getParam());
    assertEquals("owner", assertThrows(InvalidRequestException.class,
        () -> c.referralCodes().create(CreateReferralCodeParams.builder().programId("rpg_1").generate(true).build())).getParam());
    assertEquals("customer_id", assertThrows(InvalidRequestException.class,
        () -> c.referralCodes().create(CreateReferralCodeParams.builder().programId("rpg_1").owner(ReferralCodeOwner.customer("")).generate(true).build())).getParam());
    assertEquals("customer_id", assertThrows(InvalidRequestException.class,
        () -> c.referralCodes().update("cod_1", UpdateReferralCodeParams.builder().owner(ReferralCodeOwner.customer("")).build())).getParam());
    assertEquals("code", assertThrows(InvalidRequestException.class, () -> c.referralCodes().check("")).getParam());
    assertTrue(t.requests.isEmpty());
  }

  @Test
  void apiErrorsMapToTheirClassesAndKeepSuggestions() {
    TypedSurfaceTest.Scripted t = new TypedSurfaceTest.Scripted()
        .then(409, "{\"error\":{\"type\":\"conflict\",\"code\":\"code_taken\",\"message\":\"This code is already in use\",\"param\":\"code\",\"suggestions\":[\"K7M2QX9A\",\"P4N8RT2W\",\"H6J9VB3C\"]}}")
        .then(403, "{\"error\":{\"type\":\"permission\",\"code\":\"custom_referral_codes_unavailable\",\"message\":\"Custom referral codes are not turned on for your organization.\"}}")
        .then(429, "{\"error\":{\"type\":\"rate_limit\",\"code\":\"daily_code_limit\",\"message\":\"Daily limit reached.\"}}");
    Clikgate c = client(t);
    CreateReferralCodeParams params = CreateReferralCodeParams.builder().programId("rpg_1").owner(ReferralCodeOwner.customer("user-42", "Ada")).code("LAGOSFAIR").build();
    ConflictException e = assertThrows(ConflictException.class, () -> c.referralCodes().create(params));
    assertEquals("code_taken", e.getCode());
    assertEquals("code", e.getParam());
    assertEquals(Arrays.asList("K7M2QX9A", "P4N8RT2W", "H6J9VB3C"), e.getRaw().get("suggestions"));
    assertFalse(String.valueOf(e).contains("user-42"));
    assertEquals("custom_referral_codes_unavailable", assertThrows(PermissionException.class, () -> c.referralCodes().suggest()).getCode());
    assertEquals("daily_code_limit", assertThrows(RateLimitException.class, () -> c.referralCodes().create(params)).getCode());
  }

  @Test
  void inputsNeverPrintTheCustomerIdOrDisplayName() {
    ReferralCodeOwner owner = ReferralCodeOwner.customer("user-42", "Ada Lovelace");
    assertFalse(String.valueOf(owner).contains("user-42"));
    assertFalse(String.valueOf(owner).contains("Ada Lovelace"));
    String create = String.valueOf(CreateReferralCodeParams.builder().programId("rpg_1").owner(owner).build());
    assertFalse(create.contains("user-42") || create.contains("Ada Lovelace"));
    String update = String.valueOf(UpdateReferralCodeParams.builder().owner(owner).build());
    assertFalse(update.contains("user-42") || update.contains("Ada Lovelace"));
  }
}
