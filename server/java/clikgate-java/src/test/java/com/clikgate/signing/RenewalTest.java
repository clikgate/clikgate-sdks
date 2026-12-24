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
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;

/**
 * Renewing what was approved: in approval mode a renewal of what this signer signed, with nothing changed but its end,
 * is signed without a second approval. Anything else about it waits for a person like any request.
 */
class RenewalTest {
  private static final String ORG = "org_01JE0000000000000000000000";
  private static final long NOW = 1796083260L;
  private static final long DAY = 86400L;

  private static Map<String, @Nullable Object> map(Object... pairs) {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2) out.put((String) pairs[i], pairs[i + 1]);
    return out;
  }

  private static List<@Nullable Object> list(Object... items) {
    return new ArrayList<>(Arrays.asList(items));
  }

  private static String document(long notAfter) {
    return CanonicalJson.write(
        map("v", 1L, "type", "inapp_message", "org", ORG, "mode", "live", "apps", "all", "message_id", "iam_1", "version", 3L, "variant", null, "preview", false, "not_before", null, "not_after", notAfter,
            "message", map("schema_version", 1L)));
  }

  private static final String BEFORE = document(NOW + 10 * DAY);
  private static final String AFTER = document(NOW + 40 * DAY);

  private static Map<String, @Nullable Object> request(String id, @Nullable Object renews) {
    Map<String, @Nullable Object> out =
        map(
            "protocol", 1L, "id", id, "purpose", "publish", "organization_id", ORG, "mode", "live", "created_at", NOW, "expires_at", NOW + 20 * DAY,
            "publisher", map("type", "user", "email", "ada@payease.com", "role", "marketing"), "approver", null, "documents", list(AFTER));
    if (renews != null) out.put("renews", renews);
    return out;
  }

  private static Map<String, @Nullable Object> proof() throws Exception {
    DocumentSignature signature = Signatures.sign(key("ed25519 live key 1").signingKey, "inapp-message", BEFORE.getBytes(StandardCharsets.UTF_8));
    return map("documents", list(BEFORE), "signatures", list(list(map("kid", signature.getKid(), "sig", signature.getSig()))));
  }

  /** A logger that keeps what it was told. */
  private static final class Lines implements SigningLogger {
    final List<String[]> lines = new ArrayList<>();

    @Override
    public void info(String code, String message) {
      lines.add(new String[] {"info", code, message});
    }

    @Override
    public void warn(String code, String message) {
      lines.add(new String[] {"warn", code, message});
    }

    @Override
    public void error(String code, String message) {
      lines.add(new String[] {"error", code, message});
    }

    @Override
    public void debug(String code, String message) {
      lines.add(new String[] {"debug", code, message});
    }
  }

  private static Signer signer(Map<String, Object> rules, int[] asked, long[] clock, SigningLogger logger) {
    Signer signer =
        Signer.create(
            new SigningOptions()
                .key(key("ed25519 live key 1").signingKey)
                .env(Collections.<String, String>emptyMap())
                .now(() -> clock[0] * 1000)
                .logger(logger)
                .rules(rules)
                .approve(
                    view -> {
                      asked[0]++;
                      return ApprovalAnswer.pending();
                    }));
    assertNotNull(signer);
    return signer;
  }

  private static Map<String, Object> approvalMode(@Nullable Boolean renewUnchanged) {
    Map<String, Object> rules = new LinkedHashMap<>();
    rules.put("mode", "approval");
    if (renewUnchanged != null) rules.put("approval", map("renew_unchanged", renewUnchanged));
    return rules;
  }

  private static String status(Signer signer, Map<String, @Nullable Object> request) {
    return (String) Js.object(Json.parse(signer.handle(request).toJson())).get("status");
  }

  @Test
  void aRenewalOfUnchangedContentIsSignedWithoutTheApprover() throws Exception {
    int[] asked = {0};
    Lines logger = new Lines();
    Signer signer = signer(approvalMode(null), asked, new long[] {NOW}, logger);
    assertEquals("signed", status(signer, request("sgr_1", proof())));
    assertEquals(0, asked[0]);
    int told = 0;
    String keyId = key("ed25519 live key 1").publicKey().getKeyId();
    for (String[] line : logger.lines) {
      if (line[1].equals("signing_renewed_unchanged")) {
        told++;
        assertEquals("info", line[0]);
        assertTrue(line[2].contains("sgr_1"));
      }
      assertFalse(line[2].contains("inapp_message"));
      assertFalse(line[2].contains(key("ed25519 live key 1").secretText));
      assertFalse(line[2].contains(keyId));
    }
    assertEquals(1, told);
    // The same request without what it renews waits, and then the approver is asked
    assertEquals("held", status(signer, request("sgr_1", null)));
    assertEquals(1, asked[0]);
  }

  @Test
  void theSwitchInSettingsGivenInCode() throws Exception {
    for (Boolean given : Arrays.asList(Boolean.FALSE, Boolean.TRUE, null)) {
      boolean on = given == null || given;
      Signer signer = signer(approvalMode(given), new int[] {0}, new long[] {NOW}, SigningLogger.NONE);
      assertEquals(on ? "signed" : "held", status(signer, request("sgr_1", proof())), String.valueOf(given));
      assertEquals(on, signer.getRules().approvalRenewUnchanged);
    }
    Map<String, Object> wrong = new LinkedHashMap<>();
    wrong.put("mode", "approval");
    wrong.put("approval", map("renew_unchanged", "no"));
    assertThrows(SigningConfigurationException.class, () -> Signer.create(new SigningOptions().key(key("ed25519 live key 1").signingKey).env(Collections.<String, String>emptyMap()).logger(SigningLogger.NONE).rules(wrong)));
  }

  @Test
  void aSignatureThatRanOutASecondAgoRenewsNothing() throws Exception {
    long[] clock = {NOW + 10 * DAY - 1};
    Signer signer = signer(approvalMode(null), new int[] {0}, clock, SigningLogger.NONE);
    assertEquals("signed", status(signer, request("sgr_a", proof())));
    clock[0] = NOW + 10 * DAY;
    assertEquals("held", status(signer, request("sgr_b", proof())));
  }

  @Test
  void whatARenewalBringsIsReadStrictlyAndNeverRefusesTheRequest() {
    Map<String, @Nullable Object> signature = map("kid", "k", "sig", "s");
    SigningRequest.Renews good = SigningRequest.readRenews(map("documents", list("a"), "signatures", list(list(signature))), 1);
    assertNotNull(good);
    assertEquals(Collections.singletonList("a"), good.documents);
    assertEquals(new DocumentSignature("k", "s"), good.signatures.get(0).get(0));
    List<@Nullable Object> nine = new ArrayList<>();
    for (int i = 0; i < 9; i++) nine.add(signature);
    List<@Nullable Object> wrong =
        list(
            null,
            7L,
            "x",
            list(),
            map(),
            map("documents", list("a")),
            map("documents", "a", "signatures", list(list(signature))),
            map("documents", list("a"), "signatures", list(signature)),
            map("documents", list("a"), "signatures", list(list())),
            map("documents", list("a"), "signatures", list(list(map("kid", 1L, "sig", "s")))),
            map("documents", list("a", "b"), "signatures", list(list(signature), list(signature))),
            map("documents", list("a"), "signatures", list(nine)));
    for (int i = 0; i < wrong.size(); i++) assertNull(SigningRequest.readRenews(wrong.get(i), 1), "case " + i);
    SigningRequest.Read read = SigningRequest.read(request("sgr_1", map("documents", 7L)));
    assertTrue(read.isOk());
    assertNotNull(read.getRequest());
    assertNull(read.getRequest().renews);
  }

  @Test
  void theProofIsHeldToTheKeysAndTheClock() throws Exception {
    SigningRequest request = SigningRequest.read(request("sgr_1", proof())).getRequest();
    assertNotNull(request);
    List<SigningPublicKey> mine = Collections.singletonList(key("ed25519 live key 1").publicKey());
    assertTrue(Approval.renewsWhatWasSigned(request, mine, NOW));
    assertFalse(Approval.renewsWhatWasSigned(request, Collections.<SigningPublicKey>emptyList(), NOW));
    assertFalse(Approval.renewsWhatWasSigned(request, Collections.singletonList(key("ed25519 live key 2").publicKey()), NOW));
    assertFalse(Approval.renewsWhatWasSigned(request, mine, NOW + 10 * DAY));
    SigningRequest without = SigningRequest.read(request("sgr_1", null)).getRequest();
    assertNotNull(without);
    assertFalse(Approval.renewsWhatWasSigned(without, mine, NOW));
    for (String purpose : Arrays.asList("preview", "withdraw", "settings", "setup_check")) {
      Map<String, @Nullable Object> body = request("sgr_1", proof());
      body.put("purpose", purpose);
      SigningRequest other = SigningRequest.read(body).getRequest();
      assertNotNull(other);
      assertFalse(Approval.renewsWhatWasSigned(other, mine, NOW), purpose);
    }
  }
}
