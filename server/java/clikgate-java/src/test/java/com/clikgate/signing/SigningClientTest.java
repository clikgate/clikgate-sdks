package com.clikgate.signing;

import static com.clikgate.signing.Vectors.key;
import static com.clikgate.signing.Vectors.list;
import static com.clikgate.signing.Vectors.load;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.clikgate.Clikgate;
import com.clikgate.ClikgateLogger;
import com.clikgate.http.Clock;
import com.clikgate.http.SocketTransport;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * The seven options through the Clikgate client, against a stand-in for Clikgate over real HTTP: on by itself from
 * the environment, keys in code winning, key vault references, the rules file, the signing route, revocation, the
 * start-up line; and each request signed exactly once with several servers connected.
 */
class SigningClientTest {
  private static final long NOW = 1796083260L;
  private static final String ORG = "org_01JE0000000000000000000000";
  private static final String SETTINGS = "web:\n  domains: [payease.example]\napp:\n  paths:\n    - /wallet/fund?amount=\n";

  /** A logger that keeps every line. */
  static final class Lines implements ClikgateLogger {
    final List<String[]> lines = Collections.synchronizedList(new ArrayList<String[]>());

    @Override
    public void warn(String code, String message) {
      lines.add(new String[] {"warn", code, message});
    }

    @Override
    public void error(String code, String message) {
      lines.add(new String[] {"error", code, message});
    }

    @Override
    public void info(String code, String message) {
      lines.add(new String[] {"info", code, message});
    }

    @Override
    public void debug(String code, String message) {
      lines.add(new String[] {"debug", code, message});
    }

    List<String[]> with(String code) {
      List<String[]> out = new ArrayList<>();
      synchronized (lines) {
        for (String[] line : lines) {
          if (line[1].equals(code)) out.add(line);
        }
      }
      return out;
    }

    String all() {
      StringBuilder out = new StringBuilder();
      synchronized (lines) {
        for (String[] line : lines) out.append(line[0]).append(' ').append(line[1]).append(' ').append(line[2]).append('\n');
      }
      return out.toString();
    }
  }

  private static final Clock FIXED =
      new Clock() {
        @Override
        public long nowMillis() {
          return NOW * 1000;
        }

        @Override
        public void sleep(Duration duration) {}
      };

  private static Map<String, String> env(String... pairs) {
    Map<String, String> out = new LinkedHashMap<>();
    for (int i = 0; i + 1 < pairs.length; i += 2) out.put(pairs[i], pairs[i + 1]);
    return out;
  }

  private static String secret(String name) {
    return key(name).secretText;
  }

  private static Clikgate client(FakeLeaseServer server, Lines lines, Consumer<SigningOptions> signing) {
    return Clikgate.builder().apiKey(FakeLeaseServer.API_KEY).baseUrl(server.baseUrl()).clock(FIXED).logger(lines).shutdownHooks(false).signing(signing).build();
  }

  /** The worked example of the vectors, as a fresh request with its own ID. */
  private static Map<String, @Nullable Object> request(String id) {
    for (Map<String, @Nullable Object> item : list(load("requests.json"), "cases")) {
      if ("signed.the_worked_example".equals(item.get("name"))) {
        Map<String, @Nullable Object> request = new LinkedHashMap<>(Js.object(item.get("request")));
        request.put("id", id);
        return request;
      }
    }
    throw new IllegalStateException("no worked example");
  }

  private static void register(FakeLeaseServer server, String... names) {
    for (String name : names) server.registered.add(key(name).publicKey());
  }

  /** The start-up line is logged once per process: each test here starts as a fresh process would. */
  @BeforeEach
  void freshProcess() {
    ClikgateSigning.forgetAnnouncement();
  }

  @Test
  void onByItselfFromTheEnvironment() throws Exception {
    try (FakeLeaseServer server = new FakeLeaseServer()) {
      register(server, "ed25519 live key 1", "ed25519 backup key 1", "ed25519 test key 1");
      Lines lines = new Lines();
      Map<String, String> vars =
          env("CLIKGATE_SIGNING_KEY", secret("ed25519 live key 1"), "CLIKGATE_SIGNING_BACKUP_KEY", secret("ed25519 backup key 1"), "CLIKGATE_SIGNING_TEST_KEY", secret("ed25519 test key 1"));
      File rules = File.createTempFile("clikgate-signing", ".yaml");
      rules.deleteOnExit();
      Files.write(rules.toPath(), SETTINGS.getBytes(StandardCharsets.UTF_8));
      vars.put("CLIKGATE_SIGNING_RULES", rules.getPath());
      try (Clikgate clikgate = client(server, lines, s -> s.env(vars))) {
        assertTrue(clikgate.signing().isOn());
        SigningStatus status = clikgate.signing().status();
        assertNotNull(status);
        assertEquals("the environment", status.getKeysFrom());
        // A long path without spaces is shortened, as every configuration text is, in case it held a key
        assertEquals(SigningRules.redact(rules.getPath()), status.getRules());
        server.add(request("sgr_env_1"));
        assertTrue(server.awaitResults(1, 10_000), lines.all());
        assertEquals("signed", server.results.get("sgr_env_1").get("status"));
        assertEquals(0, server.rejected.get());
      }
      // One start-up line, at info level, with key IDs and never a key
      List<String[]> on = lines.with("signing_on");
      assertEquals(1, on.size(), lines.all());
      assertEquals("info", on.get(0)[0]);
      assertEquals(
          "Clikgate signing is on: live key njqwrd5z7c3fhqdz (secret key), backup key j4ifijqjvixs2b3h (secret key), test key 2hiyfhg5v3ttnvud (secret key); keys from the environment; rules "
              + SigningRules.redact(rules.getPath())
              + "; mode rules; outgoing connection",
          on.get(0)[2]);
      String everything = lines.all();
      assertFalse(everything.contains("cgsk_"), everything);
      for (String name : new String[] {"ed25519 live key 1", "ed25519 backup key 1", "ed25519 test key 1"}) assertFalse(everything.contains(secret(name).substring(10, 30)));
      // The lease named this server's keys and modes, never a secret
      Map<String, @Nullable Object> lease = server.leaseBodies.get(0);
      assertEquals(Vectors.strings(Json.parse("[\"live\",\"test\"]")), Vectors.strings(lease.get("modes")));
      assertFalse(Json.stringify(lease).contains("cgsk_"));
    }
  }

  @Test
  void keysInCodeWinOverTheEnvironment() throws Exception {
    try (FakeLeaseServer server = new FakeLeaseServer()) {
      Lines lines = new Lines();
      Map<String, String> vars = env("CLIKGATE_SIGNING_KEY", secret("ed25519 live key 1"), "CLIKGATE_SIGNING_TEST_KEY", secret("ed25519 test key 1"));
      try (Clikgate clikgate = client(server, lines, s -> s.env(vars).key(secret("ed25519 live key 2")).rules(SETTINGS_MAP()))) {
        SigningStatus status = clikgate.signing().status();
        assertNotNull(status);
        assertEquals("code", status.getKeysFrom());
        assertEquals(1, status.getKeys().size(), "no environment variable is read once a key is given in code");
        assertEquals(key("ed25519 live key 2").publicKey().getKeyId(), status.getKeys().get(0).getKeyId());
        assertEquals("code", status.getRules());
      }
    }
  }

  private static Map<String, Object> SETTINGS_MAP() {
    Map<String, Object> web = new LinkedHashMap<>();
    web.put("domains", Collections.singletonList("payease.example"));
    Map<String, Object> settings = new LinkedHashMap<>();
    settings.put("web", web);
    return settings;
  }

  @Test
  void offWithoutKeysAndWhenDisabled() throws Exception {
    try (FakeLeaseServer server = new FakeLeaseServer()) {
      Lines lines = new Lines();
      try (Clikgate clikgate = client(server, lines, s -> s.env(Collections.<String, String>emptyMap()))) {
        assertFalse(clikgate.signing().isOn());
        assertNull(clikgate.signing().status());
        // The route can be mounted all the same: it answers every POST 503 signing_off
        SigningRoute route = clikgate.signing().handler();
        assertFalse(route.isOn());
        SigningRoute.Response off = route.handle(new SigningRoute.Request("POST", Collections.<String, String>emptyMap(), new byte[0], "203.0.113.9"));
        assertEquals(503, off.getStatus());
        assertTrue(off.getBody().contains("signing_off"), off.getBody());
      }
      try (Clikgate clikgate = client(server, lines, s -> s.env(env("CLIKGATE_SIGNING_KEY", secret("ed25519 live key 1"))).enabled(false))) {
        assertFalse(clikgate.signing().isOn());
      }
      Thread.sleep(200);
      assertEquals(0, server.leaseCalls.get(), "no connection without keys");
      assertTrue(lines.with("signing_on").isEmpty());
      for (String[] line : lines.lines) assertEquals("debug", line[0], "nothing above debug level when signing is off");
    }
  }

  @Test
  void eachRequestIsSignedOnceWithThreeServers() throws Exception {
    try (FakeLeaseServer server = new FakeLeaseServer()) {
      register(server, "ed25519 live key 1", "ed25519 backup key 1");
      AtomicInteger decisions = new AtomicInteger();
      List<Clikgate> clients = new ArrayList<>();
      try {
        for (int i = 0; i < 3; i++) {
          clients.add(
              client(
                  server,
                  new Lines(),
                  s ->
                      s.env(Collections.<String, String>emptyMap())
                          .key(secret("ed25519 live key 1"))
                          .backupKey(secret("ed25519 backup key 1"))
                          .rules(SigningRules.parse(SETTINGS))
                          .onDecision(d -> decisions.incrementAndGet())));
        }
        for (int i = 0; i < 30; i++) server.add(request("sgr_once_" + i));
        assertTrue(server.awaitResults(30, 20_000), "all 30 answered");
      } finally {
        for (Clikgate c : clients) c.close();
      }
      assertEquals(3, server.workerIds.size(), "three servers polled");
      assertEquals(30, server.results.size());
      for (Map.Entry<String, Integer> e : server.timesLeased.entrySet()) assertEquals(1, (int) e.getValue(), e.getKey() + " leased once");
      assertEquals(30, decisions.get(), "each request decided once across the three servers");
      assertEquals(0, server.alreadyCompleted.get());
      for (Map<String, @Nullable Object> result : server.results.values()) {
        assertEquals("signed", result.get("status"));
        assertEquals(2, Js.array(Js.array(result.get("signatures")).get(0)).size(), "main and backup key");
      }
    }
  }

  @Test
  void keyVaultReferences() throws Exception {
    try (FakeLeaseServer server = new FakeLeaseServer()) {
      register(server, "ed25519 live key 1");
      Lines lines = new Lines();
      SocketTransport transport = SocketTransport.noProxy();
      // A key vault that holds "ed25519 live key 1" and signs with it, reached over the SDK's own HTTP call
      HttpFetch vaults =
          (method, url, headers, body, timeout) -> {
            if (url.startsWith(server.baseUrl())) return new TransportFetch(transport).fetch(method, url, headers, body, timeout);
            Map<String, @Nullable Object> out = new LinkedHashMap<>();
            if (url.contains("metadata.google.internal")) {
              out.put("access_token", "token-for-tests");
              out.put("expires_in", 3600L);
            } else if (url.endsWith("/publicKey")) {
              assertEquals("Bearer token-for-tests", headers.get("Authorization"));
              out.put("algorithm", "EC_SIGN_ED25519");
              byte[] spki = Bytes.concat(Bytes.hexDecode("302a300506032b6570032100"), key("ed25519 live key 1").publicKey().getBytes());
              out.put("pem", "-----BEGIN PUBLIC KEY-----\n" + java.util.Base64.getEncoder().encodeToString(spki) + "\n-----END PUBLIC KEY-----");
            } else if (url.endsWith(":asymmetricSign")) {
              byte[] input = java.util.Base64.getDecoder().decode((String) Js.object(Json.parse(new String(body, StandardCharsets.UTF_8))).get("data"));
              try {
                out.put("signature", java.util.Base64.getEncoder().encodeToString(key("ed25519 live key 1").signingKey.sign(input)));
              } catch (Exception e) {
                throw new java.io.IOException(e);
              }
            } else {
              return new HttpFetch.Response(404, Collections.<String, String>emptyMap(), new byte[0]);
            }
            return new HttpFetch.Response(200, Collections.<String, String>emptyMap(), Json.bytes(out));
          };
      String reference = "gcp-kms://projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live";
      try (Clikgate clikgate = client(server, lines, s -> s.env(env("CLIKGATE_SIGNING_KEY", reference)).fetch(vaults).rules(SigningRules.parse(SETTINGS)))) {
        SigningStatus status = clikgate.signing().status();
        assertNotNull(status);
        assertEquals("gcp-kms", status.getKeys().get(0).getSource());
        server.add(request("sgr_vault_1"));
        assertTrue(server.awaitResults(1, 10_000), lines.all());
        assertEquals("signed", server.results.get("sgr_vault_1").get("status"));
      }
      assertTrue(lines.with("signing_on").get(0)[2].contains("live key njqwrd5z7c3fhqdz (gcp-kms)"));
      assertFalse(lines.all().contains("token-for-tests"), "a vault credential is never logged");
    }
  }

  @Test
  void theSigningRoute() throws Exception {
    try (FakeLeaseServer server = new FakeLeaseServer()) {
      String requestKey = (String) load("requests.json").get("route_request_key");
      try (Clikgate clikgate = client(server, new Lines(), s -> s.env(Collections.<String, String>emptyMap()).key(secret("ed25519 live key 1")).rules(SigningRules.parse(SETTINGS)).requestKey(requestKey))) {
        SigningRoute route = clikgate.signing().handler();
        byte[] body = Json.bytes(request("sgr_route_1"));
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("Clikgate-Signature", RouteChecks.requestSignature(body, requestKey, NOW));
        SigningRoute.Response ok = route.handle(new SigningRoute.Request("POST", headers, body, "203.0.113.9"));
        assertEquals(200, ok.getStatus());
        assertEquals("signed", Js.object(Json.parse(ok.getBody())).get("status"));
        SigningRoute.Response stranger = route.handle(new SigningRoute.Request("POST", Collections.<String, String>emptyMap(), body, "203.0.113.9"));
        assertEquals(401, stranger.getStatus());
        assertEquals("no-store", stranger.getHeaders().get("Cache-Control"));
        assertFalse(stranger.getBody().contains("sgr_route_1"), "the body is never echoed");
      }
      SigningConfigurationException bad =
          assertThrows(SigningConfigurationException.class, () -> client(server, new Lines(), s -> s.env(Collections.<String, String>emptyMap()).key(secret("ed25519 live key 1")).requestKey("not-a-request-key")));
      assertEquals("signing_request_key_invalid", bad.getCode());
    }
  }

  @Test
  void revokeTheMainKey() throws Exception {
    try (FakeLeaseServer server = new FakeLeaseServer()) {
      register(server, "ed25519 live key 1", "ed25519 backup key 1");
      Lines lines = new Lines();
      try (Clikgate clikgate = client(server, lines, s -> s.env(Collections.<String, String>emptyMap()).key(secret("ed25519 live key 1")).backupKey(secret("ed25519 backup key 1")).rules(SigningRules.parse(SETTINGS)))) {
        Signer.Revocation notice = clikgate.signing().revoke(SigningKeyRole.LIVE);
        assertTrue(notice.isSent());
        assertEquals(key("ed25519 live key 1").publicKey().getKeyId(), notice.getRevokedKid());
        assertEquals(1, server.revocations.size());
        // An app that trusts the keys takes the notice in
        AppCheck.Trust trust =
            new AppCheck.Trust(Vectors.pick(Json.parse("[\"ed25519 live key 1\",\"ed25519 backup key 1\"]")).stream().map(SigningKey::publicKey).collect(java.util.stream.Collectors.toList()), "live", "android", "com.payease.app");
        AppCheck.State state = new AppCheck.State();
        assertEquals(notice.getRevokedKid(), AppCheck.acceptRevocation(server.revocations.get(0), trust, state));
        assertTrue(Documents.readRevocation(notice.getSigned()).getDocument().getOrg().equals(ORG), "the organisation comes from the server SDK config");
        // From now on this process signs with the backup key only
        server.add(request("sgr_after_revoke"));
        assertTrue(server.awaitResults(1, 10_000), lines.all());
        List<@Nullable Object> signatures = Js.array(Js.array(server.results.get("sgr_after_revoke").get("signatures")).get(0));
        assertEquals(1, signatures.size());
        assertEquals(key("ed25519 backup key 1").publicKey().getKeyId(), Js.object(signatures.get(0)).get("kid"));
      }
    }
  }

  @Test
  void configurationErrorsNeverShowAKey() throws Exception {
    try (FakeLeaseServer server = new FakeLeaseServer()) {
      String test = secret("ed25519 test key 1");
      SigningConfigurationException slot = assertThrows(SigningConfigurationException.class, () -> client(server, new Lines(), s -> s.env(Collections.<String, String>emptyMap()).key(test)));
      assertEquals("signing_key_wrong_slot", slot.getCode());
      assertFalse(slot.getMessage().contains(test.substring(10)));
      String broken = test.substring(0, test.length() - 1) + (test.endsWith("a") ? "b" : "a");
      SigningConfigurationException invalid = assertThrows(SigningConfigurationException.class, () -> client(server, new Lines(), s -> s.env(Collections.<String, String>emptyMap()).testKey(broken)));
      assertEquals("signing_key_invalid", invalid.getCode());
      assertFalse(invalid.getMessage().contains(broken.substring(10)));
      SigningConfigurationException rules =
          assertThrows(SigningConfigurationException.class, () -> client(server, new Lines(), s -> s.env(Collections.<String, String>emptyMap()).key(secret("ed25519 live key 1")).rules(Collections.singletonMap("mode", "yes"))));
      assertEquals("signing_rules_invalid", rules.getCode());
      SigningConfigurationException approval =
          assertThrows(SigningConfigurationException.class, () -> client(server, new Lines(), s -> s.env(Collections.<String, String>emptyMap()).key(secret("ed25519 live key 1")).rules(Collections.singletonMap("mode", "approval"))));
      assertEquals("signing_approval_not_set_up", approval.getCode());
      SigningConfigurationException ips =
          assertThrows(SigningConfigurationException.class, () -> client(server, new Lines(), s -> s.env(Collections.<String, String>emptyMap()).key(secret("ed25519 live key 1")).allowedIps("203.0.113.0/33")));
      assertEquals("signing_allowed_ips_invalid", ips.getCode());
      SigningConfigurationException listed =
          assertThrows(
              SigningConfigurationException.class,
              () -> client(server, new Lines(), s -> s.env(Collections.<String, String>emptyMap()).key(secret("ed25519 live key 1")).rules(Collections.singletonMap("public_keys", Collections.singletonList(key("ed25519 live key 2").publicKey().getText())))));
      assertEquals("signing_key_not_listed", listed.getCode());
      SigningConfigurationException vault =
          assertThrows(
              SigningConfigurationException.class,
              () -> client(server, new Lines(), s -> s.env(Collections.<String, String>emptyMap()).key("aws-kms://eu-west-1/alias/live").vault((reference, role) -> { throw new IllegalStateException("AWS KMS answered 403 (AccessDeniedException)"); })));
      assertEquals("signing_vault_unavailable", vault.getCode());
    }
  }

  @Test
  void noKeyThroughToStringOrSerialisation() throws Exception {
    Vectors.Key k = key("ed25519 live key 1");
    String hex = Bytes.hexEncode(k.secret.secretBytes());
    com.fasterxml.jackson.databind.ObjectMapper mapper = new com.fasterxml.jackson.databind.ObjectMapper();
    String json = mapper.writeValueAsString(k.secret);
    assertFalse(json.contains(hex.substring(0, 16)), json);
    assertFalse(json.toLowerCase(java.util.Locale.ROOT).contains("bytes"), json);
    assertFalse(k.secret.toString().contains(hex.substring(0, 16)));
    assertFalse(k.signingKey.toString().contains("cgsk_"));
    SigningOptions options = new SigningOptions().key(secret("ed25519 live key 1")).requestKey("cgrk_" + hex);
    assertFalse(options.toString().contains("cgsk_") || options.toString().contains(hex));
    // The signer keeps no options object and no request key text: it shows key IDs only, and checks the route's
    // signature through a closure
    String requestKey = "cgrk_" + Bytes.base32Encode(Bytes.sha256(Bytes.utf8("a request key for this test"))).substring(0, 52);
    Signer signer = Signer.create(new SigningOptions().env(Collections.<String, String>emptyMap()).key(secret("ed25519 live key 1")).requestKey(requestKey).logger(SigningLogger.NONE));
    assertNotNull(signer);
    assertTrue(signer.hasRequestKey());
    String shown = signer.toString() + mapper.writeValueAsString(signer.status().toMap());
    assertFalse(shown.contains("cgsk_") || shown.contains("cgrk_") || shown.contains(hex.substring(0, 16)), shown);
    assertTrue(shown.contains(k.publicKey().getKeyId()), shown);
    for (java.lang.reflect.Field field : Signer.class.getDeclaredFields()) {
      assertFalse(field.getType() == SigningOptions.class, "the signer keeps no options object: " + field.getName());
      if (field.getType() == String.class && !java.lang.reflect.Modifier.isStatic(field.getModifiers())) {
        field.setAccessible(true);
        String value = (String) field.get(signer);
        assertFalse(value != null && (value.contains("cgsk_") || value.contains("cgrk_")), field.getName());
      }
    }
    // A key put into the wrong setting is never repeated in the error
    SigningConfigurationException wrong =
        assertThrows(SigningConfigurationException.class, () -> Signer.create(new SigningOptions().env(Collections.<String, String>emptyMap()).key(secret("ed25519 live key 1")).rules(secret("ed25519 backup key 1"))));
    assertFalse(wrong.getMessage().contains(secret("ed25519 backup key 1").substring(10, 30)), wrong.getMessage());
    assertFalse(wrong.getMessage().matches("(?s).*cgsk_[a-z2-7].*"), wrong.getMessage());
  }

  @Test
  void automaticModeWarns() throws Exception {
    try (FakeLeaseServer server = new FakeLeaseServer()) {
      Lines lines = new Lines();
      try (Clikgate clikgate = client(server, lines, s -> s.env(Collections.<String, String>emptyMap()).key(secret("ed25519 live key 1")).rules(Collections.singletonMap("mode", "automatic")))) {
        assertTrue(clikgate.signing().isOn());
      }
      List<String[]> warning = lines.with("signing_automatic_mode");
      assertEquals(1, warning.size());
      assertEquals("warn", warning.get(0)[0]);
      assertEquals(Signer.AUTOMATIC_WARNING, warning.get(0)[2]);
    }
  }

  @Test
  void approvalThroughTheReviewPage() throws Exception {
    try (FakeLeaseServer server = new FakeLeaseServer()) {
      register(server, "ed25519 live key 1");
      Lines lines = new Lines();
      List<String> notified = Collections.synchronizedList(new ArrayList<String>());
      SocketTransport transport = SocketTransport.noProxy();
      HttpFetch fetch =
          (method, url, headers, body, timeout) -> {
            if (url.startsWith(server.baseUrl())) return new TransportFetch(transport).fetch(method, url, headers, body, timeout);
            notified.add(new String(body, StandardCharsets.UTF_8));
            return new HttpFetch.Response(200, Collections.<String, String>emptyMap(), new byte[0]);
          };
      String settings =
          SETTINGS
              + "mode: approval\napproval:\n  links:\n    base_url: https://admin.payease.example/clikgate/approvals\n    notify_webhook: https://admin.payease.example/hooks/clikgate\n    notify_secret_env: PAYEASE_NOTIFY_SECRET\n";
      try (Clikgate clikgate = client(server, lines, s -> s.env(env("PAYEASE_NOTIFY_SECRET", "a notify secret")).key(secret("ed25519 live key 1")).rules(SigningRules.parse(settings)).fetch(fetch))) {
        server.add(request("sgr_approve_1"));
        // Held: the link goes to the organisation's own channel, and nothing is signed yet
        long until = System.currentTimeMillis() + 10_000;
        while (notified.isEmpty() && System.currentTimeMillis() < until) Thread.sleep(50);
        assertEquals(1, notified.size(), lines.all());
        String reviewUrl = (String) Js.object(Json.parse(notified.get(0))).get("review_url");
        assertTrue(reviewUrl.startsWith("https://admin.payease.example/clikgate/approvals?token="));
        String path = reviewUrl.substring("https://admin.payease.example".length());
        ApprovalPage page = clikgate.signing().approvalsHandler();
        SigningRoute.Response shown = page.handle("GET", path, new byte[0]);
        assertEquals(200, shown.getStatus());
        // The message has an image Clikgate gave no address for: what would be signed can't all be shown, so the page
        // offers no approval, says why, and refuses an approval posted anyway. A refusal still counts
        assertFalse(shown.getBody().contains("Approve and sign"), shown.getBody());
        assertTrue(shown.getBody().contains("Not shown: Clikgate gave no address for this picture."));
        assertTrue(shown.getBody().contains("The exact text that would be signed"));
        assertEquals(0, server.done());
        String token = path.substring(path.indexOf("token=") + 6);
        SigningRoute.Response approved = page.handle("POST", "/clikgate/approvals", ("token=" + token + "&approver=Ngozi&decision=approved").getBytes(StandardCharsets.UTF_8));
        assertEquals(409, approved.getStatus(), approved.getBody());
        SigningRoute.Response refused = page.handle("POST", "/clikgate/approvals", ("token=" + token + "&decision=refused").getBytes(StandardCharsets.UTF_8), "ngozi@payease.example");
        assertEquals(200, refused.getStatus(), refused.getBody());
        assertTrue(server.awaitResults(1, 10_000), lines.all());
        assertEquals("refused", server.results.get("sgr_approve_1").get("status"));
      }
    }
  }
}
