package com.clikgate.signing;

import static com.clikgate.signing.Vectors.decode;
import static com.clikgate.signing.Vectors.hex;
import static com.clikgate.signing.Vectors.join;
import static com.clikgate.signing.Vectors.key;
import static com.clikgate.signing.Vectors.list;
import static com.clikgate.signing.Vectors.load;
import static com.clikgate.signing.Vectors.same;
import static com.clikgate.signing.Vectors.strings;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;

/**
 * Runs every vector file of {@code server/conformance/vectors/signing} against this port, the way every port does.
 * The same cases pass in every server SDK and in the standalone service.
 */
class SigningVectorsTest {
  private static final Map<String, Integer> COUNTS = new ConcurrentHashMap<>();

  /** Collects every mismatch of one file, so a failure lists them all. */
  private static final class Cases {
    final String file;
    final List<String> failures = new ArrayList<>();
    int count;

    Cases(String file) {
      this.file = file;
    }

    void check(boolean ok, String what) {
      count++;
      if (!ok) failures.add(what);
    }

    void equal(@Nullable Object expected, @Nullable Object actual, String what) {
      count++;
      if (!same(expected, actual)) failures.add(what + ": expected " + Json.stringify(expected) + " but got " + Json.stringify(actual));
    }

    void done() {
      COUNTS.put(file, count);
      assertTrue(failures.isEmpty(), file + ": " + failures.size() + " of " + count + " cases failed:\n" + String.join("\n", failures.subList(0, Math.min(40, failures.size()))));
    }
  }

  @AfterAll
  static void writeCounts() throws IOException {
    StringBuilder out = new StringBuilder();
    int total = 0;
    for (Map.Entry<String, Integer> e : new java.util.TreeMap<>(COUNTS).entrySet()) {
      out.append(e.getKey()).append(' ').append(e.getValue()).append('\n');
      total += e.getValue();
    }
    out.append("total ").append(total).append('\n');
    File target = new File("target");
    if (target.isDirectory()) Files.write(new File(target, "signing-vectors.txt").toPath(), out.toString().getBytes(StandardCharsets.UTF_8));
  }

  private static String codeOf(Runnable run) {
    try {
      run.run();
      return "accepted";
    } catch (CanonicalException e) {
      return e.getCode();
    } catch (KeyException e) {
      return e.getCode();
    } catch (RuntimeException e) {
      return "threw " + e;
    }
  }

  private static byte[] utf8(String text) {
    return text.getBytes(StandardCharsets.UTF_8);
  }

  @Test
  void dataTablesAreTheVectorFile() {
    assertArrayEquals(Vectors.fileBytes("data.json"), TextData.resource(), "the shipped data.json must equal the vector file");
  }

  @Test
  void canonical() {
    Cases t = new Cases("canonical.json");
    Map<String, @Nullable Object> file = load("canonical.json");
    for (Map<String, @Nullable Object> item : list(file, "valid")) {
      Object value = decode(item.get("value"));
      String text = (String) item.get("text");
      t.equal(text, CanonicalJson.write(value), "write " + item.get("name"));
      t.equal(value, CanonicalJson.read(text), "read " + item.get("name"));
      t.equal(value, CanonicalJson.read(utf8(text)), "read bytes " + item.get("name"));
    }
    for (Map<String, @Nullable Object> item : list(file, "invalid")) t.equal(item.get("error"), codeOf(() -> CanonicalJson.read((String) item.get("text"))), "invalid " + item.get("name"));
    for (Map<String, @Nullable Object> item : list(file, "invalid_bytes")) {
      byte[] bytes = Base64.getDecoder().decode((String) item.get("bytes_base64"));
      t.equal(item.get("error"), codeOf(() -> CanonicalJson.read(bytes)), "invalid bytes " + item.get("name"));
    }
    for (Map<String, @Nullable Object> item : list(file, "sizes")) {
      StringBuilder text = new StringBuilder("\"");
      String unit = (String) item.get("unit");
      long times = Js.whole(item.get("times"));
      for (long i = 0; i < times; i++) text.append(unit);
      text.append('"');
      t.equal(item.get("error") == null ? "accepted" : item.get("error"), codeOf(() -> CanonicalJson.read(text.toString())), "size " + item.get("name"));
    }
    for (Map<String, @Nullable Object> item : list(file, "numbers")) t.equal(item.get("canonical"), CanonicalJson.isCanonicalNumber((String) item.get("literal")), "number " + item.get("literal"));
    Map<String, Object> special = new LinkedHashMap<>();
    special.put("NaN", Double.NaN);
    special.put("Infinity", Double.POSITIVE_INFINITY);
    special.put("-0", -0.0);
    special.put("0.30000000000000004", 0.1 + 0.2);
    special.put("9007199254740992", 9007199254740992.0);
    for (Map<String, @Nullable Object> item : list(file, "writer_refuses")) {
      Object raw = item.get("value");
      Object value = raw instanceof String ? raw : special.get((String) Js.object(raw).get("$special"));
      Map<String, @Nullable Object> wrapper = new LinkedHashMap<>();
      wrapper.put("value", value);
      t.equal(item.get("error"), codeOf(() -> CanonicalJson.write(wrapper)), "writer refuses " + item.get("name"));
    }
    t.done();
  }

  @Test
  void keys() {
    Cases t = new Cases("keys.json");
    Map<String, @Nullable Object> file = load("keys.json");
    Pattern scanning = Pattern.compile((String) file.get("secret_scanning_pattern"));
    for (Map<String, @Nullable Object> item : list(file, "keys")) {
      String name = (String) item.get("name");
      SigningSecretKey secret = SigningKeys.makeSecretKey(Vectors.role((String) item.get("role")), Vectors.algorithm((String) item.get("algorithm")), hex((String) item.get("secret_hex")));
      String text = join(item.get("secret_parts"));
      t.check(scanning.matcher(text).matches(), "secret scanning pattern " + name);
      t.equal(text, SigningKeys.formatSecretKey(secret), "format " + name);
      t.check(SigningKeys.parseSecretKey(text).equals(secret), "parse secret " + name);
      SigningPublicKey publicKey = SigningKeys.publicKeyOf(secret);
      t.equal(item.get("public_hex"), Bytes.hexEncode(publicKey.getBytes()), "public bytes " + name);
      t.equal(item.get("public"), publicKey.getText(), "public text " + name);
      t.equal(item.get("key_id"), publicKey.getKeyId(), "key id " + name);
      t.check(
          SigningKeys.parsePublicKey((String) item.get("public")).equals(SigningKeys.makePublicKey(Vectors.role((String) item.get("role")), Vectors.algorithm((String) item.get("algorithm")), hex((String) item.get("public_hex")))),
          "parse public " + name);
    }
    for (Map<String, @Nullable Object> item : list(file, "invalid_secret")) t.equal(item.get("error"), codeOf(() -> SigningKeys.parseSecretKey(join(item.get("text_parts")))), "invalid secret " + item.get("name"));
    for (Map<String, @Nullable Object> item : list(file, "invalid_public")) t.equal(item.get("error"), codeOf(() -> SigningKeys.parsePublicKey(join(item.get("text_parts")))), "invalid public " + item.get("name"));
    t.done();
  }

  private static DocumentSignature signature(@Nullable Object value) {
    DocumentSignature out = DocumentSignature.from(value);
    if (out == null) throw new IllegalArgumentException("not a signature");
    return out;
  }

  @Test
  void signatures() throws Exception {
    Cases t = new Cases("signatures.json");
    Map<String, @Nullable Object> file = load("signatures.json");
    for (Map<String, @Nullable Object> item : list(file, "signing_inputs")) {
      t.equal(item.get("signing_input"), new String(Signatures.signingInput((String) item.get("purpose"), (String) item.get("key_id"), utf8((String) item.get("document"))), StandardCharsets.UTF_8), "signing input");
    }
    for (Map<String, @Nullable Object> item : list(file, "signed")) {
      Vectors.Key k = key((String) item.get("key"));
      String purpose = (String) item.get("purpose");
      byte[] document = utf8((String) item.get("document"));
      DocumentSignature made = Signatures.sign(k.signingKey, purpose, document);
      if (Boolean.TRUE.equals(item.get("deterministic"))) t.equal(item.get("signature"), made.toMap(), "deterministic signature " + k.name);
      t.check(Signatures.verify(k.publicKey(), purpose, document, made), "verify made " + k.name);
      t.check(Signatures.verify(k.publicKey(), purpose, document, signature(item.get("signature"))), "verify given " + k.name);
    }
    for (Map<String, @Nullable Object> item : list(file, "verify")) {
      boolean valid = Signatures.verify(SigningKeys.parsePublicKey((String) item.get("public_key")), (String) item.get("purpose"), utf8((String) item.get("document")), DocumentSignature.from(item.get("signature")));
      t.equal(item.get("valid"), valid, "verify " + item.get("name"));
    }
    for (Map<String, @Nullable Object> item : list(file, "ecdsa_der")) {
      byte[] raw = Signatures.ecdsaDerToRaw(hex((String) item.get("der_hex")));
      t.equal(item.get("raw_hex"), raw == null ? null : Bytes.hexEncode(raw), "der " + item.get("name"));
    }
    for (Map<String, @Nullable Object> item : list(file, "low_s")) t.equal(item.get("low_s_hex"), Bytes.hexEncode(SigningKeys.lowS(hex((String) item.get("signature_hex")))), "low s");
    // The known answers of the primitives: RFC 8032 (Ed25519) and RFC 6979 (P-256, verified)
    Map<String, @Nullable Object> ed = Js.object(file.get("raw_ed25519"));
    Crypto.Ed25519 engine = Crypto.ed25519();
    t.check(engine != null, "an Ed25519 provider");
    if (engine != null) {
      t.equal(ed.get("public_hex"), Bytes.hexEncode(engine.publicKey(hex((String) ed.get("seed_hex")))), "RFC 8032 public key");
      t.equal(ed.get("signature_hex"), Bytes.hexEncode(engine.sign(hex((String) ed.get("seed_hex")), hex((String) ed.get("message_hex")))), "RFC 8032 signature");
    }
    Map<String, @Nullable Object> p = Js.object(file.get("raw_p256"));
    t.equal(p.get("public_hex"), Bytes.hexEncode(Crypto.p256Public(hex((String) p.get("scalar_hex")))), "RFC 6979 public key");
    t.check(Crypto.p256Verify(hex((String) p.get("public_hex")), utf8((String) p.get("message")), hex((String) p.get("signature_hex"))), "RFC 6979 signature verifies");
    t.done();
  }

  @Test
  void ed25519ThroughBouncyCastle() throws Exception {
    // Java 8 to 14 sign Ed25519 through Bouncy Castle: the same vectors hold for it
    Cases t = new Cases("signatures.json (Bouncy Castle)");
    Crypto.Ed25519 bc = new BouncyCastleEd25519();
    Map<String, @Nullable Object> file = load("signatures.json");
    Map<String, @Nullable Object> ed = Js.object(file.get("raw_ed25519"));
    t.equal(ed.get("public_hex"), Bytes.hexEncode(bc.publicKey(hex((String) ed.get("seed_hex")))), "RFC 8032 public key");
    t.equal(ed.get("signature_hex"), Bytes.hexEncode(bc.sign(hex((String) ed.get("seed_hex")), hex((String) ed.get("message_hex")))), "RFC 8032 signature");
    for (Map<String, @Nullable Object> item : list(load("keys.json"), "keys")) {
      if (!"ed25519".equals(item.get("algorithm"))) continue;
      t.equal(item.get("public_hex"), Bytes.hexEncode(bc.publicKey(hex((String) item.get("secret_hex")))), "public " + item.get("name"));
    }
    for (Map<String, @Nullable Object> item : list(file, "signed")) {
      if (!"ed25519".equals(item.get("algorithm"))) continue;
      Vectors.Key k = key((String) item.get("key"));
      byte[] input = Signatures.signingInput((String) item.get("purpose"), k.publicKey().getKeyId(), utf8((String) item.get("document")));
      byte[] made = bc.sign(k.secret.secretBytes(), input);
      t.equal(Js.object(item.get("signature")).get("sig"), Bytes.base64UrlEncode(made), "signature " + k.name);
      t.check(bc.verify(k.publicKey().getBytes(), input, made), "verify " + k.name);
    }
    for (Map<String, @Nullable Object> item : list(file, "verify")) {
      SigningPublicKey publicKey = SigningKeys.parsePublicKey((String) item.get("public_key"));
      if (publicKey.getAlgorithm() != KeyAlgorithm.ED25519) continue;
      DocumentSignature s = DocumentSignature.from(item.get("signature"));
      byte[] sig = s == null ? null : Bytes.base64UrlDecode(s.getSig());
      boolean valid =
          s != null && s.getKid().equals(publicKey.getKeyId()) && sig != null && bc.verify(publicKey.getBytes(), Signatures.signingInput((String) item.get("purpose"), publicKey.getKeyId(), utf8((String) item.get("document"))), sig);
      t.equal(item.get("valid"), valid, "verify " + item.get("name"));
    }
    t.done();
  }

  private static @Nullable Object problem(Documents.Read<?> read) {
    return read.isOk() ? null : read.getProblem().toMap();
  }

  @Test
  void documents() {
    Cases t = new Cases("documents.json");
    Map<String, @Nullable Object> file = load("documents.json");
    for (Map<String, @Nullable Object> item : list(file, "messages")) {
      t.equal(item.get("text"), CanonicalJson.write(decode(item.get("document"))), "write " + item.get("name"));
      t.check(Documents.readMessage((String) item.get("text")).isOk(), "read " + item.get("name"));
    }
    for (Map<String, @Nullable Object> item : list(file, "invalid_messages")) t.equal(item.get("problem"), problem(Documents.readMessage((String) item.get("text"))), "invalid " + item.get("name"));
    for (Map<String, @Nullable Object> item : list(file, "revocations")) t.equal(item.get("problem"), problem(Documents.readRevocation((String) item.get("text"))), "revocation " + item.get("name"));
    for (Map<String, @Nullable Object> item : list(file, "setup_checks")) t.equal(item.get("problem"), problem(Documents.readSetupCheck((String) item.get("text"))), "setup check " + item.get("name"));
    for (Map<String, @Nullable Object> item : list(file, "digests")) t.equal(item.get("documents_sha256"), Documents.documentsDigest(strings(item.get("documents"))), "digest");
    t.done();
  }

  @Test
  void browserKeygen() {
    // The browser module's own file; a server SDK reads and writes the same key text, so it runs the same cases
    Cases t = new Cases("browser-keygen.json");
    Map<String, @Nullable Object> file = load("browser-keygen.json");
    for (Map<String, @Nullable Object> item : list(file, "encode")) {
      SigningKeyRole role = Vectors.role((String) item.get("role"));
      KeyAlgorithm algorithm = Vectors.algorithm((String) item.get("algorithm"));
      SigningSecretKey secret = SigningKeys.makeSecretKey(role, algorithm, hex((String) item.get("secret_hex")));
      SigningPublicKey publicKey = SigningKeys.makePublicKey(role, algorithm, hex((String) item.get("public_hex")));
      t.equal(join(item.get("secret_parts")), SigningKeys.formatSecretKey(secret), "secret " + item.get("role"));
      t.equal(item.get("public"), publicKey.getText(), "public " + item.get("role"));
      t.equal(item.get("key_id"), publicKey.getKeyId(), "key id " + item.get("role"));
      t.equal(item.get("public"), SigningKeys.publicKeyOf(secret).getText(), "public of secret " + item.get("role"));
    }
    for (Map<String, @Nullable Object> item : list(file, "read_public_key")) {
      Object result;
      try {
        SigningPublicKey read = SigningKeys.parsePublicKey(join(item.get("text_parts")));
        Map<String, @Nullable Object> out = new LinkedHashMap<>();
        out.put("role", read.getRole().wire());
        out.put("algorithm", read.getAlgorithm().wire());
        out.put("key_id", read.getKeyId());
        result = out;
      } catch (KeyException e) {
        result = null;
      }
      t.equal(item.get("result"), result, "read public " + item.get("name"));
    }
    t.done();
  }

  private static List<Object> findings(List<TextRules.ContactFinding> found) {
    List<Object> out = new ArrayList<>();
    for (TextRules.ContactFinding f : found) {
      Map<String, @Nullable Object> one = new LinkedHashMap<>();
      one.put("kind", f.getKind());
      one.put("value", f.getValue());
      out.add(one);
    }
    return out;
  }

  @Test
  void text() {
    Cases t = new Cases("text.json");
    Map<String, @Nullable Object> file = load("text.json");
    for (Map<String, @Nullable Object> item : list(file, "fold")) t.equal(item.get("folded"), TextRules.fold((String) item.get("text")), "fold " + item.get("text"));
    TextRules.SecretRequestRules everything = TextRules.secretRequestRules(strings(load("data.json").get("request_languages")), Collections.<String>emptyList(), Collections.<String>emptyList());
    TextRules.WordList none = TextRules.wordList(Collections.<String>emptyList(), Collections.<String>emptyList());
    for (Map<String, @Nullable Object> item : list(file, "secret_requests")) t.equal(item.get("found"), new ArrayList<Object>(TextRules.secretRequests((String) item.get("text"), everything, none)), "secret request " + item.get("text"));
    for (Map<String, @Nullable Object> item : list(file, "secret_requests_tuned")) {
      TextRules.SecretRequestRules rules = TextRules.secretRequestRules(strings(item.get("languages")), strings(item.get("secret_words")), strings(item.get("request_words")));
      t.equal(item.get("found"), new ArrayList<Object>(TextRules.secretRequests((String) item.get("text"), rules, TextRules.wordList(Collections.<String>emptyList(), strings(item.get("allowed_phrases"))))), "tuned " + item.get("name"));
    }
    for (Map<String, @Nullable Object> item : list(file, "blocked_words")) {
      t.equal(item.get("found"), new ArrayList<Object>(TextRules.blockedWords((String) item.get("text"), TextRules.wordList(strings(item.get("blocked_words")), strings(item.get("allowed_phrases"))))), "blocked " + item.get("text"));
    }
    for (Map<String, @Nullable Object> item : list(file, "contact_details")) {
      t.equal(item.get("found"), findings(TextRules.contactDetails((String) item.get("text"), TextRules.contactAllowances(strings(item.get("allow")), strings(item.get("domains"))))), "contact " + item.get("text"));
    }
    for (Map<String, @Nullable Object> item : list(file, "placeholders")) t.equal(item.get("found"), new ArrayList<Object>(TextRules.placeholdersIn((String) item.get("text"))), "placeholders " + item.get("text"));
    t.done();
  }

  private static @Nullable Object read(Addresses.Read<?> read) {
    if (!read.ok()) return read.getProblem();
    Object value = read.value();
    if (value instanceof Addresses.WebAddress) return ((Addresses.WebAddress) value).toMap();
    return ((Addresses.AppPath) value).toMap();
  }

  @Test
  void addresses() {
    Cases t = new Cases("addresses.json");
    Map<String, @Nullable Object> file = load("addresses.json");
    for (Map<String, @Nullable Object> item : list(file, "web")) {
      t.equal(item.get("read") != null ? item.get("read") : item.get("problem"), read(Addresses.readWebAddress((String) item.get("address"))), "web " + item.get("address"));
    }
    for (Map<String, @Nullable Object> item : list(file, "app_paths")) {
      t.equal(item.get("read") != null ? item.get("read") : item.get("problem"), read(Addresses.readAppPath((String) item.get("path"))), "app path " + item.get("path"));
    }
    for (Map<String, @Nullable Object> item : list(file, "app_links")) {
      String link = (String) item.get("link");
      t.equal(item.get("scheme"), Addresses.schemeOf(link), "scheme " + link);
      t.equal(item.get("read") != null ? item.get("read") : item.get("problem"), read(Addresses.readAppLink(link)), "app link " + link);
    }
    List<Addresses.DomainPattern> domains = new ArrayList<>();
    for (String item : strings(file.get("domain_patterns"))) domains.add(Addresses.readDomainPattern(item));
    for (Map<String, @Nullable Object> item : list(file, "domains")) t.equal(item.get("allowed"), Addresses.domainAllowed((String) item.get("host"), domains), "domain " + item.get("host"));
    for (String item : strings(file.get("invalid_domain_patterns"))) t.check(Addresses.readDomainPattern(item) == null, "invalid domain pattern " + item);
    List<Addresses.PathPattern> patterns = new ArrayList<>();
    for (String item : strings(file.get("path_patterns"))) patterns.add(Addresses.readPathPattern(item));
    for (Map<String, @Nullable Object> item : list(file, "path_matches")) {
      Addresses.Read<Addresses.AppPath> path = Addresses.readAppPath((String) item.get("path"));
      t.check(path.ok(), "path reads " + item.get("path"));
      List<String> names = Addresses.pathParameters(path.value().segments, patterns);
      t.equal(item.get("parameters"), names == null ? null : new ArrayList<Object>(names), "path match " + item.get("path"));
    }
    for (String item : strings(file.get("invalid_path_patterns"))) t.check(Addresses.readPathPattern(item) == null, "invalid path pattern " + item);
    for (Map<String, @Nullable Object> item : list(file, "action_patterns")) {
      Addresses.ActionPattern pattern = Addresses.readActionPattern((String) item.get("pattern"));
      t.equal(item.get("read"), pattern == null ? null : pattern.toMap(), "action pattern " + item.get("pattern"));
    }
    t.done();
  }

  private static List<Object> reasons(List<Reason> found) {
    List<Object> out = new ArrayList<>();
    for (Reason reason : found) out.add(reason.toMap());
    return out;
  }

  @Test
  void rules() {
    Cases t = new Cases("rules.json");
    Map<String, @Nullable Object> file = load("rules.json");
    for (Map<String, @Nullable Object> item : list(file, "settings")) {
      try {
        SigningRules rules = SigningRules.parse((String) item.get("yaml"));
        t.equal(item.get("settings"), rules.summary(), "settings " + item.get("name"));
      } catch (RuntimeException e) {
        t.check(false, "settings " + item.get("name") + " threw " + e.getMessage());
      }
    }
    for (Map<String, @Nullable Object> item : list(file, "invalid_settings")) {
      String yaml = item.get("yaml") instanceof String ? (String) item.get("yaml") : join(item.get("yaml_parts"));
      Map<String, @Nullable Object> error = Js.object(item.get("error"));
      try {
        SigningRules.parse(yaml);
        t.check(false, "invalid settings " + item.get("name") + " were accepted");
      } catch (SigningRules.RulesException e) {
        Map<String, @Nullable Object> got = new LinkedHashMap<>();
        got.put("line", (long) e.getLine());
        got.put("message", e.getMessage());
        t.equal(error, got, "invalid settings " + item.get("name"));
      }
    }
    t.equal(file.get("defaults"), SigningRules.builtIn().summary(), "defaults");
    for (Map<String, @Nullable Object> item : list(file, "checks")) {
      Documents.Read<Documents.MessageDocument> read = Documents.readMessage((String) item.get("document"));
      t.check(read.isOk(), "check document reads " + item.get("name"));
      if (!read.isOk()) continue;
      SigningRules rules = item.get("settings") == null ? SigningRules.builtIn() : SigningRules.parse((String) item.get("settings"));
      t.equal(item.get("reasons"), reasons(MessageChecks.check(read.getDocument(), rules, 0, Boolean.TRUE.equals(item.get("enforce")))), "check " + item.get("name"));
    }
    t.done();
  }

  private static Signer signer(Map<String, @Nullable Object> spec, long now) {
    SigningOptions options =
        new SigningOptions()
            .key(Vectors.pick(spec.get("key")))
            .backupKey(Vectors.pick(spec.get("backup_key")))
            .testKey(Vectors.pick(spec.get("test_key")))
            .now(() -> now * 1000)
            .env(Collections.<String, String>emptyMap())
            .logger(SigningLogger.NONE)
            .sdk("vectors");
    if (spec.get("settings") != null) options.rules(SigningRules.parse((String) spec.get("settings")));
    if (spec.containsKey("approve") && spec.get("approve") != null) {
      Object answer = spec.get("approve");
      options.approve(view -> ApprovalAnswer.of(answer));
    }
    Signer signer = Signer.create(options);
    if (signer == null) throw new IllegalStateException("signing is off");
    return signer;
  }

  @Test
  void requests() {
    Cases t = new Cases("requests.json");
    Map<String, @Nullable Object> file = load("requests.json");
    for (Map<String, @Nullable Object> item : list(file, "cases")) {
      String name = (String) item.get("name");
      Map<String, @Nullable Object> spec = Js.object(item.get("signer"));
      Signer signer = signer(spec, Js.whole(spec.get("now")));
      signer.noteRevoked(strings(spec.get("revoked_key_ids")));
      for (long i = 0; i < Js.whole(spec.get("earlier_requests")); i++) signer.handle(item.get("request"));
      Map<String, @Nullable Object> response = Js.object(Json.parse(signer.handle(item.get("request")).toJson()));
      Map<String, @Nullable Object> expected = Js.object(item.get("response"));
      if (Boolean.TRUE.equals(item.get("deterministic"))) {
        t.equal(expected, response, "case " + name);
      } else {
        // ECDSA: the signatures differ every time; everything else is the same, and both sets verify
        Map<String, @Nullable Object> a = new LinkedHashMap<>(response);
        Map<String, @Nullable Object> b = new LinkedHashMap<>(expected);
        a.put("signatures", null);
        b.put("signatures", null);
        t.equal(b, a, "case " + name);
        List<String> documents = strings(Js.object(item.get("request")).get("documents"));
        for (Object signatures : new Object[] {response.get("signatures"), expected.get("signatures")}) {
          List<@Nullable Object> perDocument = Js.array(signatures);
          for (int index = 0; index < perDocument.size(); index++) {
            for (Object one : Js.array(perDocument.get(index))) {
              DocumentSignature s = signature(one);
              SigningPublicKey publicKey = null;
              for (SigningPublicKey candidate : signer.publicKeys()) {
                if (candidate.getKeyId().equals(s.getKid())) publicKey = candidate;
              }
              t.check(publicKey != null && Signatures.verify(publicKey, "inapp-message", utf8(documents.get(index)), s), "signature verifies " + name);
            }
          }
        }
      }
    }
    for (Map<String, @Nullable Object> item : list(file, "startup_lines")) {
      Signer signer = signer(Js.object(item.get("signer")), 0);
      t.equal(item.get("line"), signer.startupLine((String) item.get("transport")), "startup line");
    }
    for (Map<String, @Nullable Object> item : list(file, "route_signatures")) {
      t.equal(
          item.get("problem"),
          RouteChecks.checkRequestSignature(utf8((String) item.get("body")), (String) item.get("header"), (String) item.get("request_key"), Js.whole(item.get("now"))),
          "route signature " + item.get("name"));
    }
    long now = Js.whole(file.get("now"));
    String requestKey = (String) file.get("route_request_key");
    Map<String, SigningRoute> routes = new LinkedHashMap<>();
    routes.put("open", new SigningRoute(route(now, requestKey, null)));
    routes.put("address_list", new SigningRoute(route(now, requestKey, java.util.Arrays.asList("203.0.113.0/24", "2001:db8::/32"))));
    routes.put("no_request_key", new SigningRoute(route(now, null, null)));
    for (Map<String, @Nullable Object> item : list(file, "route")) {
      Map<String, @Nullable Object> request = Js.object(item.get("request"));
      Map<String, String> headers = new LinkedHashMap<>();
      if (Js.isObject(request.get("headers"))) {
        for (Map.Entry<String, @Nullable Object> h : Js.object(request.get("headers")).entrySet()) headers.put(h.getKey(), String.valueOf(h.getValue()));
      }
      SigningRoute.Response answer =
          routes.get((String) item.get("route")).handle(new SigningRoute.Request((String) request.get("method"), headers, utf8((String) request.get("body")), (String) request.get("remote_address")));
      Map<String, @Nullable Object> body = Js.object(Json.parse(answer.getBody()));
      Object code = Js.isObject(body.get("error")) ? Js.object(body.get("error")).get("code") : null;
      List<Object> got = java.util.Arrays.<Object>asList((long) answer.getStatus(), code, answer.getStatus() == 200 ? body.get("status") : null);
      List<Object> expected = java.util.Arrays.<Object>asList(item.get("status"), item.get("error"), item.get("response_status"));
      t.equal(expected, got, "route " + item.get("name"));
      t.equal("no-store", answer.getHeaders().get("Cache-Control"), "route no-store " + item.get("name"));
    }
    List<RouteChecks.AddressRange> ranges = new ArrayList<>();
    for (String item : strings(file.get("address_ranges"))) ranges.add(RouteChecks.readAddressRange(item));
    for (Map<String, @Nullable Object> item : list(file, "addresses")) t.equal(item.get("allowed"), RouteChecks.addressAllowed((String) item.get("address"), ranges), "address " + item.get("address"));
    for (String item : strings(file.get("invalid_address_ranges"))) t.check(RouteChecks.readAddressRange(item) == null, "invalid range " + item);
    for (Map<String, @Nullable Object> item : list(file, "client_addresses")) {
      t.equal(item.get("address"), RouteChecks.clientAddress((String) item.get("remote_address"), (String) item.get("forwarded_for"), (int) Js.whole(item.get("trusted_proxies"))), "client address");
    }
    t.done();
  }

  private static Signer route(long now, @Nullable String requestKey, @Nullable List<String> allowed) {
    SigningOptions options =
        new SigningOptions().key(key("ed25519 live key 1").signingKey).now(() -> now * 1000).env(Collections.<String, String>emptyMap()).logger(SigningLogger.NONE).sdk("vectors");
    if (requestKey != null) options.requestKey(requestKey);
    if (allowed != null) options.allowedIps(allowed).trustedProxies(1);
    Signer signer = Signer.create(options);
    if (signer == null) throw new IllegalStateException();
    return signer;
  }

  private static AppCheck.State state(Map<String, @Nullable Object> spec) {
    AppCheck.State state = new AppCheck.State();
    state.revoked.addAll(strings(spec.get("revoked_key_ids")));
    for (Map.Entry<String, @Nullable Object> e : Js.object(spec.get("versions")).entrySet()) state.versions.put(e.getKey(), Js.whole(e.getValue()));
    return state;
  }

  private static Map<String, @Nullable Object> stateAs(AppCheck.State state) {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("revoked_key_ids", new ArrayList<Object>(state.revoked));
    out.put("versions", new LinkedHashMap<String, @Nullable Object>(state.versions));
    return out;
  }

  private static Map<String, @Nullable Object> resultAs(AppCheck.Result result) {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("ok", result.isOk());
    if (result.isOk()) out.put("key_id", result.getKeyId());
    else out.put("failure", result.getFailure());
    return out;
  }

  @Test
  void verificationAndRevocations() {
    Cases t = new Cases("verification.json");
    Map<String, @Nullable Object> file = load("verification.json");
    for (Map<String, @Nullable Object> item : list(file, "cases")) {
      AppCheck.State state = state(Js.object(item.get("state")));
      Map<String, @Nullable Object> app = Js.object(item.get("app"));
      AppCheck.Trust trust = new AppCheck.Trust(AppCheck.trustedKeys(strings(app.get("signing_keys"))), (String) app.get("mode"), (String) app.get("platform"), (String) app.get("identifier"));
      AppCheck.Result result = AppCheck.verifyMessage(item.get("entry"), trust, state, Js.whole(item.get("now")), Boolean.TRUE.equals(item.get("paired")));
      t.equal(item.get("result"), resultAs(result), "case " + item.get("name"));
      t.equal(item.get("state_after"), stateAs(state), "state after " + item.get("name"));
    }
    List<String> texts = new ArrayList<>();
    for (String name : new String[] {"ed25519 live key 1", "ed25519 backup key 1", "ed25519 test key 1"}) texts.add(key(name).publicKey().getText());
    AppCheck.Trust trust = new AppCheck.Trust(AppCheck.trustedKeys(texts), "live", "android", "com.payease.app");
    AppCheck.State state = new AppCheck.State();
    for (Map<String, @Nullable Object> item : list(file, "manifests")) {
      List<Object> results = new ArrayList<>();
      for (AppCheck.Result result : AppCheck.verifyManifest(Js.object(item.get("manifest")), trust, state, Js.whole(item.get("now")))) results.add(resultAs(result));
      t.equal(item.get("results"), results, "manifest " + item.get("name"));
      t.equal(item.get("state_after"), stateAs(state), "manifest state " + item.get("name"));
    }
    for (Map<String, @Nullable Object> item : list(file, "placeholder_values")) {
      t.equal(item.get("accepted"), AppCheck.acceptPlaceholderValue((String) item.get("name"), (String) item.get("value")), "placeholder " + item.get("name") + ": " + item.get("value"));
    }
    t.done();
    Cases r = new Cases("revocations.json");
    for (Map<String, @Nullable Object> item : list(load("revocations.json"), "notices")) {
      AppCheck.State fresh = new AppCheck.State();
      AppCheck.Trust keys = new AppCheck.Trust(AppCheck.trustedKeys(strings(item.get("signing_keys"))), "live", "android", "com.payease.app");
      r.equal(item.get("revoked_key_id"), AppCheck.acceptRevocation(item.get("notice"), keys, fresh), "notice " + item.get("name"));
      r.equal(item.get("revoked_key_id") == null ? Collections.emptyList() : Collections.singletonList(item.get("revoked_key_id")), new ArrayList<Object>(fresh.revoked), "revoked set " + item.get("name"));
    }
    r.done();
  }

  @Test
  void transport() throws Exception {
    Cases t = new Cases("transport.json");
    Map<String, @Nullable Object> file = load("transport.json");
    for (Map<String, @Nullable Object> item : list(file, "backoff")) {
      t.equal(item.get("wait_ms"), SigningWorker.backoffMs((int) Js.whole(item.get("failures_in_a_row")), Js.number(item.get("random"))), "backoff " + item.get("failures_in_a_row"));
    }
    Signer signer =
        Signer.create(
            new SigningOptions()
                .key(key("ed25519 live key 1").signingKey)
                .backupKey(key("ed25519 backup key 1").signingKey)
                .testKey(key("ed25519 test key 1").signingKey)
                .env(Collections.<String, String>emptyMap())
                .logger(SigningLogger.NONE)
                .sdk("vectors"));
    if (signer == null) throw new IllegalStateException();
    for (Map<String, @Nullable Object> item : list(file, "lease_bodies")) {
      List<Map<String, @Nullable Object>> sent = new ArrayList<>();
      SigningApi api = new FakeApi((String) item.get("api_key_mode"), sent);
      SigningWorker worker = new SigningWorker(signer, api, SigningLogger.NONE, "vectors");
      worker.pollOnce();
      Map<String, @Nullable Object> body = sent.get(0);
      t.check(Pattern.compile("[0-9a-f]{32}").matcher((String) body.get("worker_id")).matches(), "worker id");
      Map<String, @Nullable Object> copy = new LinkedHashMap<>(body);
      copy.put("worker_id", Js.object(item.get("body")).get("worker_id"));
      t.equal(item.get("body"), Json.parse(Json.stringify(copy)), "lease body " + item.get("api_key_mode"));
    }
    t.done();
  }

  /** A stand-in for Clikgate's signing calls that keeps what it was sent and has no work. */
  static final class FakeApi implements SigningApi {
    private final String mode;
    private final List<Map<String, @Nullable Object>> sent;

    FakeApi(String mode, List<Map<String, @Nullable Object>> sent) {
      this.mode = mode;
      this.sent = sent;
    }

    @Override
    public String mode() {
      return mode;
    }

    @Override
    public LeaseAnswer lease(Map<String, @Nullable Object> body) {
      sent.add(body);
      return new LeaseAnswer(Collections.<Leased>emptyList(), Collections.<String>emptyList());
    }

    @Override
    public String result(String requestId, String leaseId, SigningResponse response) {
      return "accepted";
    }

    @Override
    public @Nullable Object getRequest(String requestId) {
      return null;
    }

    @Override
    public void submitApproval(String requestId, String token) {}

    @Override
    public void submitRevocation(Map<String, @Nullable Object> notice) {}
  }

  @Test
  void vaults() throws Exception {
    Cases t = new Cases("vaults.json");
    Map<String, @Nullable Object> file = load("vaults.json");
    for (Map<String, @Nullable Object> item : list(file, "references")) t.equal(item.get("read"), Vaults.readReference((String) item.get("reference")), "reference " + item.get("reference"));
    Map<String, @Nullable Object> sigv4 = Js.object(file.get("sigv4"));
    Map<String, @Nullable Object> request = Js.object(sigv4.get("request"));
    Map<String, String> signed =
        Vaults.signAwsRequest(
            (String) request.get("method"),
            (String) request.get("url"),
            new LinkedHashMap<String, String>(),
            "",
            (String) request.get("region"),
            (String) request.get("service"),
            new Vaults.AwsCredentials((String) request.get("access_key_id"), join(request.get("secret_access_key_parts")), null),
            Instant.parse((String) request.get("time")).toEpochMilli());
    t.equal(sigv4.get("authorization"), signed.get("authorization"), "sigv4 authorization");
    t.equal(sigv4.get("x_amz_date"), signed.get("x-amz-date"), "sigv4 date");
    // Each exchange through the real adapter, against a vault that answers what the vector says
    for (Map<String, @Nullable Object> item : list(file, "exchanges")) {
      FakeVault vault = new FakeVault(item);
      SigningKey k = vault.key();
      byte[] input = utf8((String) item.get("signing_input"));
      byte[] made = k.sign(input);
      t.equal(item.get("signature_hex"), Bytes.hexEncode(made), "exchange " + item.get("name"));
      t.equal(Js.object(item.get("sign_request")).get("url"), vault.signUrl, "exchange url " + item.get("name"));
      t.equal(Js.object(item.get("sign_request")).get("body"), vault.signBody, "exchange body " + item.get("name"));
      t.check(Signatures.verifyBytes(k.publicKey(), input, made), "exchange verifies " + item.get("name"));
    }
    t.done();
  }
}
