package com.clikgate.signing;

import static com.clikgate.signing.Vectors.key;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;

/**
 * The signed delivery settings and withdrawal notices: what the signer signs and refuses, what waits for a person, and
 * what an app does with them.
 */
class DeliveryTest {
  private static final String ORG = "org_01JE0000000000000000000000";
  private static final long NOW = 1796083260L;
  private static final String MESSAGE = "iam_01JE0000000000000000000010";

  private static Map<String, @Nullable Object> map(Object... pairs) {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2) out.put((String) pairs[i], pairs[i + 1]);
    return out;
  }

  private static List<@Nullable Object> list(Object... items) {
    return new ArrayList<>(Arrays.asList(items));
  }

  private static Map<String, @Nullable Object> inner() {
    return map("limits", map("per_day", 1L, "per_week", 3L, "overlays_per_session", 1L), "quiet", map("defaults", true, "screens", list("checkout"), "words", list()), "web_domains", null);
  }

  private static String settings(Map<String, @Nullable Object> change, Map<String, @Nullable Object> innerChange) {
    Map<String, @Nullable Object> inside = inner();
    inside.putAll(innerChange);
    Map<String, @Nullable Object> d = map("v", 1L, "type", "inapp_settings", "org", ORG, "mode", "live", "version", 7L, "not_after", NOW + 30 * 86400, "settings", inside);
    d.putAll(change);
    return CanonicalJson.write(d);
  }

  private static String settings() {
    return settings(map(), map());
  }

  private static String message(long version) {
    return CanonicalJson.write(
        map("v", 1L, "type", "inapp_message", "org", ORG, "mode", "live", "apps", "all", "message_id", MESSAGE, "version", version, "variant", null, "preview", false, "not_before", null, "not_after", NOW + 86400,
            "message", map("schema_version", 1L)));
  }

  private static Map<String, @Nullable Object> request(String purpose, List<String> documents) {
    return map(
        "protocol", 1L, "id", "sgr_01JE0000000000000000000061", "purpose", purpose, "organization_id", ORG, "mode", "live", "created_at", NOW, "expires_at", NOW + 900,
        "publisher", map("type", "user", "email", "ada@payease.com", "role", "marketing"), "approver", null, "documents", new ArrayList<Object>(documents));
  }

  /** A withdrawal request that brings the message it takes away, as the named key signed it. */
  private static Map<String, @Nullable Object> withdrawal(String notice, String shown, String keyName, String purpose) throws Exception {
    DocumentSignature signature = Signatures.sign(key(keyName).signingKey, purpose, utf8(shown));
    Map<String, @Nullable Object> request = request("withdraw", Collections.singletonList(notice));
    request.put("withdraws", map("documents", list(shown), "signatures", list(list(map("kid", signature.getKid(), "sig", signature.getSig())))));
    return request;
  }

  private static Map<String, @Nullable Object> withdrawal(String notice) throws Exception {
    return withdrawal(notice, message(4), "ed25519 live key 1", "inapp-message");
  }

  private static SigningOptions base() {
    return new SigningOptions().key(key("ed25519 live key 1").signingKey).env(Collections.<String, String>emptyMap()).now(() -> NOW * 1000).logger(SigningLogger.NONE);
  }

  private static Signer signer(SigningOptions options) {
    Signer signer = Signer.create(options);
    assertNotNull(signer);
    return signer;
  }

  private static Map<String, @Nullable Object> answer(Signer signer, Map<String, @Nullable Object> request) {
    return Js.object(Json.parse(signer.handle(request).toJson()));
  }

  private static List<String> codes(Map<String, @Nullable Object> response) {
    List<String> out = new ArrayList<>();
    if (response.get("reasons") instanceof List) {
      for (Object reason : Js.array(response.get("reasons"))) out.add((String) Js.object(reason).get("code"));
    }
    return out;
  }

  private static List<String> codes(Signer signer, String purpose, String... documents) {
    return codes(answer(signer, request(purpose, Arrays.asList(documents))));
  }

  private static DocumentSignature firstSignature(Map<String, @Nullable Object> response) {
    return DocumentSignature.from(Js.array(Js.array(response.get("signatures")).get(0)).get(0));
  }

  private static byte[] utf8(String text) {
    return text.getBytes(StandardCharsets.UTF_8);
  }

  private static Map<String, @Nullable Object> signed(String text, String purpose, String keyName) throws Exception {
    DocumentSignature signature = Signatures.sign(key(keyName).signingKey, purpose, utf8(text));
    return map("signed", text, "signatures", list(map("kid", signature.getKid(), "sig", signature.getSig())));
  }

  private static AppCheck.Trust app() {
    return new AppCheck.Trust(
        AppCheck.trustedKeys(Arrays.asList(key("ed25519 live key 1").publicKey().getText(), key("ed25519 backup key 1").publicKey().getText(), key("ed25519 test key 1").publicKey().getText())),
        "live",
        "android",
        "com.payease.app");
  }

  @Test
  void theTwoPurposesArePurposesOfTheirOwn() throws Exception {
    byte[] text = utf8(settings());
    SigningPublicKey live = key("ed25519 live key 1").publicKey();
    DocumentSignature signature = Signatures.sign(key("ed25519 live key 1").signingKey, "inapp-settings", text);
    assertTrue(Signatures.verify(live, "inapp-settings", text, signature));
    for (String other : new String[] {"inapp-message", "withdrawal", "revocation", "setup-check", "approval"}) assertFalse(Signatures.verify(live, other, text, signature), other);
  }

  @Test
  void settingsAreSignedForTheirOwnPurposeWithEveryKeyOfTheMode() {
    Signer signer = signer(base().backupKey(key("ed25519 backup key 1").signingKey));
    String text = settings();
    Map<String, @Nullable Object> response = answer(signer, request("settings", Collections.singletonList(text)));
    assertEquals("signed", response.get("status"));
    SigningPublicKey live = key("ed25519 live key 1").publicKey();
    List<String> kids = new ArrayList<>();
    for (Object one : Js.array(Js.array(response.get("signatures")).get(0))) kids.add((String) Js.object(one).get("kid"));
    assertEquals(Arrays.asList(live.getKeyId(), key("ed25519 backup key 1").publicKey().getKeyId()), kids);
    assertTrue(Signatures.verify(live, "inapp-settings", utf8(text), firstSignature(response)));
    assertFalse(Signatures.verify(live, "inapp-message", utf8(text), firstSignature(response)));
    assertFalse(response.containsKey("signed_documents"));
  }

  @Test
  void theCeilingsOfTheSettingsFileBoundTheSignedSettingsInEveryMode() {
    for (String mode : new String[] {"rules", "approval", "automatic"}) {
      Map<String, Object> rules = new LinkedHashMap<>();
      rules.put("mode", mode);
      rules.put("delivery", map("max_per_day", 2L, "max_per_week", 5L, "max_overlays_per_session", 1L));
      Signer signer = signer(base().rules(rules).approve(view -> view.approve(view.getDocumentsSha256(), "ngozi")));
      String over = settings(map(), map("limits", map("per_day", 3L, "per_week", 6L, "overlays_per_session", 2L)));
      List<@Nullable Object> expected =
          list(
              map("code", "limit_too_high", "message", "Your signing rules allow at most 2 a day", "document", 0L, "path", "/settings/limits/per_day", "value", "2"),
              map("code", "limit_too_high", "message", "Your signing rules allow at most 5 a week", "document", 0L, "path", "/settings/limits/per_week", "value", "5"),
              map("code", "limit_too_high", "message", "Your signing rules allow at most 1 a session", "document", 0L, "path", "/settings/limits/overlays_per_session", "value", "1"));
      assertTrue(Vectors.same(expected, answer(signer, request("settings", Collections.singletonList(over))).get("reasons")), mode);
      String inside = settings(map(), map("limits", map("per_day", 2L, "per_week", 5L, "overlays_per_session", 1L)));
      assertEquals("signed", answer(signer, request("settings", Collections.singletonList(inside))).get("status"), mode);
    }
  }

  @Test
  void theBuiltInQuietWordsStayOnUnlessTheSettingsFileSaysOtherwise() {
    String off = settings(map(), map("quiet", map("defaults", false, "screens", list(), "words", list())));
    List<@Nullable Object> expected = list(map("code", "quiet_defaults_required", "message", "Your signing rules keep the built-in quiet screens on", "document", 0L, "path", "/settings/quiet/defaults"));
    List<SigningOptions> refusing =
        Arrays.asList(base(), base().rules(Collections.<String, Object>singletonMap("delivery", map("allow_quiet_defaults_off", false))), base().rules(Collections.<String, Object>singletonMap("mode", "automatic")));
    for (SigningOptions options : refusing) assertTrue(Vectors.same(expected, answer(signer(options), request("settings", Collections.singletonList(off))).get("reasons")));
    Signer allowed = signer(base().rules(Collections.<String, Object>singletonMap("delivery", map("allow_quiet_defaults_off", true))));
    assertEquals("signed", answer(allowed, request("settings", Collections.singletonList(off))).get("status"));
  }

  @Test
  void theDeliveryCeilingsReadFromAFileAndFromCode() {
    SigningRules none = SigningRules.builtIn();
    assertEquals(Arrays.asList(50, 200, 5, false), Arrays.<Object>asList(none.getMaxPerDay(), none.getMaxPerWeek(), none.getMaxOverlaysPerSession(), none.isAllowQuietDefaultsOff()));
    SigningRules some = SigningRules.parse("delivery:\n  max_per_day: 2\n  allow_quiet_defaults_off: true\n");
    assertEquals(Arrays.asList(2, 200, 5, true), Arrays.<Object>asList(some.getMaxPerDay(), some.getMaxPerWeek(), some.getMaxOverlaysPerSession(), some.isAllowQuietDefaultsOff()));
    SigningRules code = SigningRules.fromMap(map("delivery", map("max_per_week", 9L)));
    assertEquals(9, code.getMaxPerWeek());
    for (String yaml :
        new String[] {"delivery:\n  max_per_day: 51\n", "delivery:\n  max_per_week: 0\n", "delivery:\n  max_overlays_per_session: 6\n", "delivery:\n  allow_quiet_defaults_off: maybe\n", "delivery:\n  per_day: 1\n"}) {
      assertThrows(SigningRules.RulesException.class, () -> SigningRules.parse(yaml), yaml);
    }
  }

  @Test
  void liveSettingsWaitForAPersonAndAWithdrawalNeverDoes() throws Exception {
    int[] asked = {0};
    Signer signer =
        signer(
            base()
                .testKey(key("ed25519 test key 1").signingKey)
                .rules(Collections.<String, Object>singletonMap("mode", "approval"))
                .approve(
                    view -> {
                      asked[0]++;
                      return ApprovalAnswer.pending();
                    }));
    assertEquals("held", answer(signer, request("settings", Collections.singletonList(settings()))).get("status"));
    assertEquals(1, asked[0]);
    // Test settings wait only when Test messages do
    Map<String, @Nullable Object> test = request("settings", Collections.singletonList(settings(map("mode", "test"), map())));
    test.put("mode", "test");
    assertEquals("signed", answer(signer, test).get("status"));
    assertEquals(1, asked[0]);
    String notice = Documents.writeWithdrawal(ORG, "live", MESSAGE, 4, NOW);
    Map<String, @Nullable Object> response = answer(signer, withdrawal(notice));
    assertEquals("signed", response.get("status"));
    assertEquals(1, asked[0]);
    assertTrue(Signatures.verify(key("ed25519 live key 1").publicKey(), "withdrawal", utf8(notice), firstSignature(response)));
  }

  @Test
  void aWithdrawalMustShowTheMessageThisSignerSigned() throws Exception {
    Signer signer = signer(base());
    String notice = Documents.writeWithdrawal(ORG, "live", MESSAGE, 4, NOW);
    List<String> refused = Collections.singletonList("withdrawal_not_proven");
    assertEquals(refused, codes(signer, "withdraw", notice));
    // Another key's signature, another purpose, and a later version than the one shown
    assertEquals(refused, codes(answer(signer, withdrawal(notice, message(4), "ed25519 live key 2", "inapp-message"))));
    assertEquals(refused, codes(answer(signer, withdrawal(notice, message(4), "ed25519 live key 1", "withdrawal"))));
    assertEquals(refused, codes(answer(signer, withdrawal(Documents.writeWithdrawal(ORG, "live", MESSAGE, 5, NOW)))));
    assertEquals(refused, codes(answer(signer, withdrawal(Documents.writeWithdrawal(ORG, "live", "iam_01JE0000000000000000000099", 4, NOW)))));
    assertEquals("signed", answer(signer, withdrawal(Documents.writeWithdrawal(ORG, "live", MESSAGE, 3, NOW))).get("status"));
    assertEquals("signed", answer(signer, withdrawal(notice)).get("status"));
  }

  @Test
  void withdrawalsHaveAnHourlyCeilingAndCanWaitForAPerson() throws Exception {
    String notice = Documents.writeWithdrawal(ORG, "live", MESSAGE, 4, NOW);
    Signer limited = signer(base().rules(Collections.<String, Object>singletonMap("limits", map("withdrawals_per_hour", 1L))));
    assertEquals("signed", answer(limited, withdrawal(notice)).get("status"));
    Map<String, @Nullable Object> second = withdrawal(Documents.writeWithdrawal(ORG, "live", MESSAGE, 3, NOW));
    second.put("id", "sgr_01JE0000000000000000000062");
    assertEquals(Collections.singletonList("rate_limited"), codes(answer(limited, second)));
    // Settings are still signed: the ceiling counts withdrawals only
    assertEquals("signed", answer(limited, request("settings", Collections.singletonList(settings()))).get("status"));
    int[] asked = {0};
    Signer waits =
        signer(
            base()
                .rules(map("mode", "approval", "approval", map("withdrawals", true)))
                .approve(
                    view -> {
                      asked[0]++;
                      return ApprovalAnswer.pending();
                    }));
    assertEquals("held", answer(waits, withdrawal(notice)).get("status"));
    assertEquals(1, asked[0]);
    // Without what it takes away it is refused and nobody is asked
    assertEquals(Collections.singletonList("withdrawal_not_proven"), codes(waits, "withdraw", notice));
    assertEquals(1, asked[0]);
  }

  @Test
  void settingsThatAllowEveryDomainAreRefusedWhenTheRulesListDomains() {
    Signer signer = signer(base().rules(map("mode", "rules", "web", map("domains", list("payease.com")))));
    assertEquals(Collections.singletonList("domain_not_allowed"), codes(signer, "settings", settings()));
    assertEquals("signed", answer(signer, request("settings", Collections.singletonList(settings(map(), map("web_domains", list("payease.com")))))).get("status"));
    assertEquals("signed", answer(signer, request("settings", Collections.singletonList(settings(map(), map("web_domains", list()))))).get("status"));
  }

  @Test
  void aWithdrawalIsSignedWhoeverAskedAndRefusedOnlyForWhatItIs() throws Exception {
    Signer signer = signer(base().rules(Collections.<String, Object>singletonMap("publishers", map("email_domains", list("payease.com"), "roles", list("admin")))));
    String notice = Documents.writeWithdrawal(ORG, "live", MESSAGE, 4, NOW);
    // The same account may not publish a message or settings
    assertEquals(Collections.singletonList("publisher_not_allowed"), codes(signer, "settings", settings()));
    assertEquals("signed", answer(signer, withdrawal(notice)).get("status"));
    assertEquals(Collections.singletonList("invalid_request"), codes(signer, "withdraw", notice, notice));
    assertEquals(Collections.singletonList("organization_mismatch"), codes(signer, "withdraw", Documents.writeWithdrawal("org_other", "live", MESSAGE, 4, NOW)));
    assertEquals(Collections.singletonList("mode_mismatch"), codes(signer, "withdraw", Documents.writeWithdrawal(ORG, "test", MESSAGE, 4, NOW)));
    assertEquals(Collections.singletonList("unsupported_document"), codes(signer, "withdraw", message(4)));
    Map<String, @Nullable Object> late = request("withdraw", Collections.singletonList(notice));
    late.put("created_at", NOW - 10);
    late.put("expires_at", NOW - 1);
    assertEquals(Collections.singletonList("request_expired"), codes(answer(signer, late)));
    assertThrows(IllegalArgumentException.class, () -> Documents.writeWithdrawal(ORG, "live", MESSAGE, Documents.MAX_SIGNED_VERSION + 1, NOW));
  }

  @Test
  void aDocumentOfOneKindIsNeverSignedAsAnother() {
    Signer signer = signer(base());
    String notice = Documents.writeWithdrawal(ORG, "live", MESSAGE, 4, NOW);
    List<String> unsupported = Collections.singletonList("unsupported_document");
    assertEquals(unsupported, codes(signer, "publish", settings()));
    assertEquals(unsupported, codes(signer, "publish", notice));
    assertEquals(unsupported, codes(signer, "settings", notice));
    assertEquals(unsupported, codes(signer, "settings", message(1)));
    assertEquals(unsupported, codes(signer, "withdraw", settings()));
    assertEquals(unsupported, codes(signer, "setup_check", settings()));
    // A purpose the signer doesn't know is a request it can't read
    assertEquals(Collections.singletonList("invalid_request"), codes(signer, "unpublish", notice));
    assertTrue(Documents.readSettings(settings()).isOk() && Documents.readWithdrawal(notice).isOk());
  }

  private static Map<String, @Nullable Object> entry(long version) throws Exception {
    Map<String, @Nullable Object> entry = signed(message(version), "inapp-message", "ed25519 live key 1");
    entry.put("id", MESSAGE);
    entry.put("version", version);
    entry.put("variant", null);
    return entry;
  }

  @Test
  void aWithdrawnVersionIsNeverShownAgainAndALaterOneIs() throws Exception {
    AppCheck.Trust app = app();
    AppCheck.State state = new AppCheck.State();
    assertTrue(AppCheck.verifyMessage(entry(4), app, state, NOW, false).isOk());
    Map<String, @Nullable Object> notice = signed(Documents.writeWithdrawal(ORG, "live", MESSAGE, 4, NOW), "withdrawal", "ed25519 live key 1");
    // Through a manifest: the withdrawal is taken in before the messages beside it
    List<String> failures = new ArrayList<>();
    for (AppCheck.Result result : AppCheck.verifyManifest(map("withdrawals", list(notice), "messages", list(entry(4), entry(3))), app, state, NOW)) failures.add(result.isOk() ? "ok" : result.getFailure());
    assertEquals(Arrays.asList("older_version", "older_version"), failures);
    // Withheld later, it still counts
    assertFalse(AppCheck.verifyMessage(entry(4), app, state, NOW, false).isOk());
    assertTrue(AppCheck.verifyMessage(entry(5), app, state, NOW, false).isOk());
    // A notice signed as a message, or by a key of the other mode, counts for nothing
    AppCheck.State fresh = new AppCheck.State();
    String text = (String) notice.get("signed");
    assertNull(AppCheck.acceptWithdrawal(signed(text, "inapp-message", "ed25519 live key 1"), app, fresh));
    assertNull(AppCheck.acceptWithdrawal(signed(text, "withdrawal", "ed25519 test key 1"), app, fresh));
    assertTrue(fresh.versions.isEmpty());
  }

  @Test
  void signedSettingsReplaceTheUnsignedOnesAndLeaveAFloorWhenTheyEnd() throws Exception {
    AppCheck.UnsignedSettings loose =
        new AppCheck.UnsignedSettings(map("per_day", 50L, "per_week", 200L, "overlays_per_session", 5L), Collections.<String>emptyList(), Collections.singletonList("promo"), null);
    AppCheck.Trust app = app();
    AppCheck.State state = new AppCheck.State();
    assertEquals("unsigned", AppCheck.settingsInForce(loose, app, state, NOW).getSource());
    assertTrue(AppCheck.settingsInForce(loose, app, state, NOW).isQuietDefaults());
    assertTrue(AppCheck.acceptSettings(signed(settings(map("not_after", NOW + 100), map()), "inapp-settings", "ed25519 live key 1"), app, state, NOW).isOk());
    assertEquals(Long.valueOf(7), state.versions.get(AppCheck.SETTINGS_NAME));
    assertEquals(1, AppCheck.settingsInForce(loose, app, state, NOW).getLimits().getPerDay());
    String older = settings(map("version", 6L), map("limits", map("per_day", 50L, "per_week", 200L, "overlays_per_session", 5L)));
    assertEquals("older_version", AppCheck.acceptSettings(signed(older, "inapp-settings", "ed25519 live key 1"), app, state, NOW).getFailure());
    assertEquals("signed", AppCheck.settingsInForce(loose, app, state, NOW).getSource());
    // Once they end, and nothing newer came, the unsigned settings don't come back
    AppCheck.SettingsInForce later = AppCheck.settingsInForce(loose, app, state, NOW + 100);
    assertEquals("floor", later.getSource());
    assertTrue(Vectors.same(AppCheck.floorLimits().toMap(), later.getLimits().toMap()));
    assertTrue(later.isQuietDefaults());
  }

  @Test
  void theReviewPageShowsSettingsAsWhatTheyAre() throws Exception {
    List<String> posts = new ArrayList<>();
    HttpFetch fetch =
        (method, url, headers, body, timeout) -> {
          posts.add(body == null ? "" : new String(body, StandardCharsets.UTF_8));
          return new HttpFetch.Response(200, Collections.<String, String>emptyMap(), utf8("ok"));
        };
    Signer signer =
        signer(
            base()
                .rules(SigningRules.parse("mode: approval\napproval:\n  links:\n    base_url: https://admin.payease.example/clikgate/approvals\n    slack_webhook_env: SLACK_HOOK\n"))
                .env(Collections.singletonMap("SLACK_HOOK", "https://hooks.slack.example/T1/B1/x"))
                .fetch(fetch));
    String text = settings(map(), map("quiet", map("defaults", true, "screens", list("<b>checkout</b>"), "words", list()), "web_domains", list("payease.com")));
    Map<String, @Nullable Object> asked = request("settings", Collections.singletonList(text));
    assertEquals("held", answer(signer, asked).get("status"));
    String chat = (String) Js.object(Json.parse(posts.get(0))).get("text");
    assertTrue(chat.startsWith("The delivery settings of your in-app messages (live) are waiting for your approval"), chat);
    Matcher link = Pattern.compile("https://admin\\.payease\\.example(/clikgate/approvals\\?token=\\S+)").matcher(chat);
    assertTrue(link.find());
    SigningApi api =
        new SigningApi() {
          @Override
          public String mode() {
            return "live";
          }

          @Override
          public LeaseAnswer lease(Map<String, @Nullable Object> body) {
            return new LeaseAnswer(Collections.<Leased>emptyList(), Collections.<String>emptyList());
          }

          @Override
          public String result(String requestId, String leaseId, SigningResponse response) {
            return "accepted";
          }

          @Override
          public @Nullable Object getRequest(String requestId) {
            return asked;
          }

          @Override
          public void submitApproval(String requestId, String token) {}

          @Override
          public void submitRevocation(Map<String, @Nullable Object> notice) {}
        };
    SigningRoute.Response shown = new ApprovalPage(signer, api, fetch).handle("GET", link.group(1), new byte[0]);
    assertEquals(200, shown.getStatus());
    for (String part : new String[] {"<th>Version</th><td>7</td>", "<th>Messages a day, at most</th><td>1</td>", "&lt;b&gt;checkout&lt;/b&gt;", "<code>payease.com</code>", "Approve and sign"}) {
      assertTrue(shown.getBody().contains(part), part);
    }
    assertFalse(shown.getBody().contains("<b>checkout</b>"));
  }
}
