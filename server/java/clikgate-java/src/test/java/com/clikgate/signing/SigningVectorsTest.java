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
  void dataTablesAreTheVectorFiles() {
    assertArrayEquals(Vectors.fileBytes("data.json"), TextData.resource("data.json"), "the shipped data.json must equal the vector file");
    assertArrayEquals(Vectors.fileBytes("fold.json"), TextData.resource("fold.json"), "the shipped fold.json must equal the vector file");
  }

  private static String fromHexCodePoints(String text) {
    StringBuilder out = new StringBuilder();
    for (String h : text.split(" ", -1)) out.appendCodePoint(Integer.parseInt(h, 16));
    return out.toString();
  }

  @Test
  void dataAndFold() {
    // The tables this port uses are these files, shipped as they are. Here what is made from them is held to them
    Cases t = new Cases("data.json");
    Cases f = new Cases("fold.json");
    Map<String, @Nullable Object> data = load("data.json");
    Map<String, @Nullable Object> fold = load("fold.json");
    TextData tables = TextData.get();
    t.equal(data.get("unicode_version"), tables.unicodeVersion, "unicode version");
    t.equal(data.get("table_version"), tables.tableVersion, "table version");
    t.equal(data.get("unicode_version") + "-" + Js.whole(data.get("table_version")), Signer.tables(), "tables");
    f.equal(data.get("unicode_version"), fold.get("unicode_version"), "fold unicode version");
    f.equal(data.get("table_version"), fold.get("table_version"), "fold table version");
    f.equal((long) Js.array(fold.get("remove")).size(), (long) tables.foldRemove.length, "remove");
    Map<String, @Nullable Object> map = Js.object(fold.get("map"));
    f.equal((long) map.size(), (long) tables.foldMap.size(), "map size");
    for (Map.Entry<String, @Nullable Object> e : map.entrySet()) {
      String expected = fromHexCodePoints((String) e.getValue());
      int[] mapped = tables.foldMap.get(Integer.parseInt(e.getKey(), 16));
      f.equal(expected, mapped == null ? null : new String(mapped, 0, mapped.length), "map " + e.getKey());
      // Folding a folded text changes nothing
      f.equal(expected, TextRules.fold(expected), "fold of folded " + e.getKey());
    }
    for (Map<String, @Nullable Object> item : list(fold, "samples")) f.equal(item.get("folded"), TextRules.fold((String) item.get("text")), "sample " + item.get("text"));
    t.equal(data.get("value_secret_words"), new ArrayList<Object>(TextRules.valueSecretWords()), "value secret words");
    t.equal(data.get("value_request_words"), new ArrayList<Object>(TextRules.valueRequestWords()), "value request words");
    t.equal(data.get("value_contact_words"), new ArrayList<Object>(TextRules.valueContactWords()), "value contact words");
    // What a phone reads each letter of a value as
    for (Map<String, @Nullable Object> script : list(data, "value_letters")) {
      for (Object rangeValue : Js.array(script.get("ranges"))) {
        Map<String, @Nullable Object> range = Js.object(rangeValue);
        int low = (int) Js.whole(range.get("from"));
        int high = (int) Js.whole(range.get("to"));
        List<@Nullable Object> bases = range.get("bases") instanceof List ? Js.array(range.get("bases")) : null;
        for (int point = low; point <= high; point++) {
          t.equal(bases == null ? "." : bases.get(point - low), AppCheck.valueLetterBase(point), "value letter U+" + Integer.toHexString(point));
        }
      }
    }
    t.done();
    f.done();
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
    for (Map<String, @Nullable Object> item : list(file, "byte_sizes")) {
      byte[] bytes = new byte[(int) Js.whole(item.get("times"))];
      java.util.Arrays.fill(bytes, (byte) Js.whole(item.get("byte")));
      t.equal(item.get("error"), codeOf(() -> CanonicalJson.read(bytes)), "byte size " + item.get("name"));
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
      if (raw != null) t.equal(item.get("der_hex"), Bytes.hexEncode(Signatures.ecdsaRawToDer(raw)), "raw to der " + item.get("name"));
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
    for (Map<String, @Nullable Object> item : list(file, "request_messages")) t.equal(item.get("problem"), problem(Documents.readMessage((String) item.get("text"), true)), "request message " + item.get("name"));
    for (Map<String, @Nullable Object> item : list(file, "signed_previews")) {
      t.equal(item.get("signed"), Documents.previewWithEnd((String) item.get("text"), Js.whole(item.get("not_after"))), "signed preview");
    }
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
    for (Map<String, @Nullable Object> item : list(file, "set_apart")) {
      t.equal(item.get("apart"), TextRules.capitalsApart((String) item.get("text")), "apart " + item.get("text"));
      t.equal(item.get("folded"), TextRules.fold((String) item.get("apart"), true), "folded apart " + item.get("text"));
    }
    for (Map<String, @Nullable Object> item : list(file, "directions")) t.equal(item.get("direction"), TextRules.textDirection((String) item.get("text")), "direction " + Json.stringify(item.get("text")));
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
    for (Map<String, @Nullable Object> item : list(file, "display_orders")) {
      TextRules.DisplayOrders orders = TextRules.displayOrders((String) item.get("text"));
      Map<String, @Nullable Object> got = new LinkedHashMap<>();
      got.put("from_left", new ArrayList<Object>(orders.fromLeft));
      got.put("from_right", new ArrayList<Object>(orders.fromRight));
      Map<String, @Nullable Object> want = new LinkedHashMap<>();
      want.put("from_left", item.get("from_left"));
      want.put("from_right", item.get("from_right"));
      t.equal(want, got, "display orders " + Json.stringify(item.get("text")));
    }
    for (Map<String, @Nullable Object> item : list(file, "joined_placeholders")) {
      t.equal(item.get("joined"), new ArrayList<Object>(TextRules.joinedPlaceholders(TextRules.fold((String) item.get("text")))), "joined placeholders " + item.get("text"));
    }
    for (Map<String, @Nullable Object> item : list(file, "filled_in")) {
      Map<String, String> fallbacks = new LinkedHashMap<>();
      for (Map.Entry<String, @Nullable Object> e : Js.object(item.get("fallbacks")).entrySet()) fallbacks.put(e.getKey(), (String) e.getValue());
      t.equal(item.get("shown"), TextRules.withFallbacks((String) item.get("text"), fallbacks), "filled in " + item.get("text"));
    }
    for (Map<String, @Nullable Object> item : list(file, "placeholders")) t.equal(item.get("found"), new ArrayList<Object>(TextRules.placeholdersIn((String) item.get("text"))), "placeholders " + item.get("text"));
    t.done();
  }

  @Test
  void corpus() {
    Cases t = new Cases("corpus.json");
    Map<String, @Nullable Object> file = load("corpus.json");
    Map<String, @Nullable Object> settings = Js.object(file.get("settings"));
    TextRules.SecretRequestRules requests = TextRules.secretRequestRules(strings(settings.get("languages")), strings(settings.get("secret_words")), strings(settings.get("request_words")));
    TextRules.WordList lists = TextRules.wordList(strings(settings.get("blocked_words")), strings(settings.get("allowed_phrases")));
    TextRules.ContactAllowances allow = TextRules.contactAllowances(strings(settings.get("contact_details")), strings(settings.get("domains")));
    for (Map<String, @Nullable Object> item : list(file, "texts")) {
      String text = (String) item.get("text");
      String direction = TextRules.textDirection(text);
      t.equal(item.get("direction"), direction, "direction " + Json.stringify(text));
      t.equal(item.get("joined_placeholders"), new ArrayList<Object>(TextRules.joinedPlaceholders(TextRules.fold(text))), "joined " + Json.stringify(text));
      if (direction.equals("refused")) continue;
      t.equal(item.get("secret_requests"), new ArrayList<Object>(TextRules.secretRequests(text, requests, lists)), "requests " + Json.stringify(text));
      t.equal(item.get("blocked_words"), new ArrayList<Object>(TextRules.blockedWords(text, lists)), "blocked " + Json.stringify(text));
      t.equal(item.get("contact_details"), findings(TextRules.contactDetails(text, allow)), "contacts " + Json.stringify(text));
    }
    for (Map<String, @Nullable Object> item : list(file, "values")) {
      t.equal(item.get("accepted"), AppCheck.acceptPlaceholderValue((String) item.get("name"), (String) item.get("value")), "value " + item.get("name") + " " + Json.stringify(item.get("value")));
    }
    TextRules.SecretRequestRules everything = TextRules.secretRequestRules(strings(load("data.json").get("request_languages")), Collections.<String>emptyList(), Collections.<String>emptyList());
    TextRules.WordList none = TextRules.wordList(Collections.<String>emptyList(), Collections.<String>emptyList());
    TextRules.ContactAllowances nothing = TextRules.contactAllowances(Collections.<String>emptyList(), Collections.<String>emptyList());
    for (Map<String, @Nullable Object> item : list(file, "edges")) {
      String rule = (String) item.get("rule");
      String text = (String) item.get("text");
      Object found;
      if (rule.equals("secret_requests")) found = new ArrayList<Object>(TextRules.secretRequests(text, everything, none));
      else if (rule.equals("blocked_words")) found = new ArrayList<Object>(TextRules.blockedWords(text, TextRules.wordList(strings(item.get("blocked_words")), Collections.<String>emptyList())));
      else if (rule.equals("contact_details")) found = findings(TextRules.contactDetails(text, nothing));
      else found = "an edge of an unknown rule: " + rule;
      t.equal(item.get("found"), found, "edge " + item.get("name"));
    }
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
    for (Map<String, @Nullable Object> item : list(file, "service_addresses")) {
      Addresses.Read<Addresses.ServiceAddress> read = Addresses.readServiceAddress((String) item.get("address"));
      Map<String, @Nullable Object> shown = null;
      if (read.ok()) {
        shown = new LinkedHashMap<>();
        shown.put("host", read.value().host);
        shown.put("port", read.value().port == null ? null : (long) read.value().port);
        shown.put("path", read.value().path);
      }
      t.equal(item.get("read"), shown, "service address " + item.get("address"));
    }
    for (Map<String, @Nullable Object> item : list(file, "shared_suffixes")) t.equal(item.get("shared"), Addresses.isSharedSuffix((String) item.get("host")), "shared suffix " + item.get("host"));
    for (Map<String, @Nullable Object> item : list(file, "clikgate_link_hosts")) {
      t.equal(item.get("clikgate_link_host"), Addresses.isClikgateLinkHost((String) item.get("host")), "clikgate link host " + item.get("host"));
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
    t.equal(file.get("defaults"), SigningRules.builtIn().summary(), "defaults");
    for (Map<String, @Nullable Object> item : list(file, "invalid_settings_bytes")) {
      Long line = null;
      try {
        SigningRules.parse(Base64.getDecoder().decode((String) item.get("bytes_base64")));
      } catch (SigningRules.RulesException e) {
        line = (long) e.getLine();
      } catch (RuntimeException e) {
        line = -1L;
      }
      t.equal(item.get("error_line"), line, "settings bytes " + item.get("name"));
    }
    for (Map<String, @Nullable Object> item : list(file, "settings_in_code")) {
      try {
        SigningRules read = SigningRules.fromMap(Js.object(item.get("settings")));
        t.equal(item.get("digest"), read.getSource(), "settings in code digest " + item.get("name"));
        t.equal(item.get("read"), read.summary(), "settings in code " + item.get("name"));
      } catch (RuntimeException e) {
        t.check(false, "settings in code " + item.get("name") + " threw " + e.getMessage());
      }
    }
    for (Map<String, @Nullable Object> item : list(file, "invalid_settings_in_code")) {
      Map<String, @Nullable Object> given = Js.object(item.get("settings"));
      if (Js.isObject(given.get("keys")) && Js.object(given.get("keys")).containsKey("live_parts")) {
        Map<String, @Nullable Object> keys = new LinkedHashMap<>();
        keys.put("live", join(Js.object(given.get("keys")).get("live_parts")));
        given = new LinkedHashMap<>();
        given.put("keys", keys);
      }
      String message = null;
      try {
        SigningRules.fromMap(given);
      } catch (SigningRules.RulesException e) {
        message = e.getMessage();
      }
      t.equal(item.get("error"), message, "invalid settings in code " + item.get("name"));
    }
    for (Map<String, @Nullable Object> item : list(file, "redacted_messages")) t.equal(item.get("redacted"), SigningRules.redact(join(item.get("message_parts"))), "redacted");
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
    for (Map<String, @Nullable Object> item : list(file, "delivery_settings")) {
      for (SigningRules read : new SigningRules[] {SigningRules.parse((String) item.get("yaml")), item.get("settings_in_code") == null ? SigningRules.builtIn() : SigningRules.fromMap(Js.object(item.get("settings_in_code")))}) {
        Map<String, @Nullable Object> delivery = new LinkedHashMap<>();
        delivery.put("max_per_day", (long) read.getMaxPerDay());
        delivery.put("max_per_week", (long) read.getMaxPerWeek());
        delivery.put("max_overlays_per_session", (long) read.getMaxOverlaysPerSession());
        delivery.put("allow_quiet_defaults_off", read.isAllowQuietDefaultsOff());
        t.equal(item.get("delivery"), delivery, "delivery " + item.get("name"));
      }
    }
    for (Map<String, @Nullable Object> item : list(file, "checks")) {
      Documents.Read<Documents.MessageDocument> read = Documents.readMessage((String) item.get("document"));
      t.check(read.isOk(), "check document reads " + item.get("name"));
      if (!read.isOk()) continue;
      SigningRules rules = item.get("settings") == null ? SigningRules.builtIn() : SigningRules.parse((String) item.get("settings"));
      List<String> linkDomains = new ArrayList<>();
      if (item.get("link_domains") instanceof List) {
        for (Object d : Js.array(item.get("link_domains"))) {
          if (d instanceof String) linkDomains.add((String) d);
        }
      }
      t.equal(item.get("reasons"), reasons(MessageChecks.check(read.getDocument(), rules, 0, Boolean.TRUE.equals(item.get("enforce")), linkDomains)), "check " + item.get("name"));
    }
    t.done();
  }

  /** What the approval callback of a case answers: see the description of requests.json. */
  private static ApprovalAnswer answerFor(String answer, ApprovalView view) {
    switch (answer) {
      case "approved":
        return view.approve(view.getDocumentsSha256(), "ngozi@payease.com");
      case "refused":
        return view.refuse(view.getDocumentsSha256(), "ngozi@payease.com");
      case "approved_earlier_for_other_documents":
        return view.approve(new String(new char[64]).replace('\0', '0'), "ngozi@payease.com");
      case "approved_with_no_hash":
        return view.approve(null, "ngozi@payease.com");
      case "approved_without_the_documents":
        return ApprovalAnswer.bare("approved");
      case "approved_for_other_documents":
        return ApprovalAnswer.approved(new String(new char[64]).replace('\0', '0'), null);
      case "pending":
        return ApprovalAnswer.pending();
      default:
        return ApprovalAnswer.bare(answer);
    }
  }

  private static byte[] bodyOf(Map<String, @Nullable Object> request) {
    if (Js.isObject(request.get("body_filler"))) {
      Map<String, @Nullable Object> filler = Js.object(request.get("body_filler"));
      byte[] bytes = new byte[(int) Js.whole(filler.get("times"))];
      java.util.Arrays.fill(bytes, (byte) Js.whole(filler.get("byte")));
      return bytes;
    }
    if (request.get("body_base64") instanceof String) return Base64.getDecoder().decode((String) request.get("body_base64"));
    return utf8((String) request.get("body"));
  }

  private static Signer signer(Map<String, @Nullable Object> spec, long now) {
    // The clock of the case: now, and from the moment the approver is asked now_at_signing, where a case has one
    long[] clock = {now};
    SigningOptions options =
        new SigningOptions()
            .key(Vectors.pick(spec.get("key")))
            .backupKey(Vectors.pick(spec.get("backup_key")))
            .testKey(Vectors.pick(spec.get("test_key")))
            .now(() -> clock[0] * 1000)
            .env(Collections.<String, String>emptyMap())
            .logger(SigningLogger.NONE)
            .sdk("vectors");
    if (spec.get("settings") != null) options.rules(SigningRules.parse((String) spec.get("settings")));
    if (spec.get("approve") instanceof String) {
      String answer = (String) spec.get("approve");
      options.approve(
          view -> {
            if (spec.get("now_at_signing") != null) clock[0] = Js.whole(spec.get("now_at_signing"));
            return answerFor(answer, view);
          });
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
      List<String> modes = spec.get("modes") instanceof List ? strings(spec.get("modes")) : null;
      for (String id : strings(spec.get("earlier_request_ids"))) {
        Map<String, @Nullable Object> copy = new LinkedHashMap<>(Js.object(item.get("request")));
        copy.put("id", id);
        signer.handle(copy, modes);
      }
      for (Object documents : spec.get("earlier_documents") instanceof List ? Js.array(spec.get("earlier_documents")) : Collections.emptyList()) {
        Map<String, @Nullable Object> copy = new LinkedHashMap<>(Js.object(item.get("request")));
        copy.put("documents", documents);
        signer.handle(copy, modes);
      }
      Map<String, @Nullable Object> response = Js.object(Json.parse(signer.handle(item.get("request"), modes).toJson()));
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
        // For a preview the signatures are for the text the answer carries: the document with its end written in
        List<String> documents = strings(response.get("signed_documents") != null ? response.get("signed_documents") : Js.object(item.get("request")).get("documents"));
        for (Object signatures : new Object[] {response.get("signatures"), expected.get("signatures")}) {
          List<@Nullable Object> perDocument = Js.array(signatures);
          for (int index = 0; index < perDocument.size(); index++) {
            for (Object one : Js.array(perDocument.get(index))) {
              DocumentSignature s = signature(one);
              SigningPublicKey publicKey = null;
              for (SigningPublicKey candidate : signer.publicKeys()) {
                if (candidate.getKeyId().equals(s.getKid())) publicKey = candidate;
              }
              Object asked = Js.object(item.get("request")).get("purpose");
              String purpose = "setup_check".equals(asked) ? "setup-check" : "settings".equals(asked) ? "inapp-settings" : "withdraw".equals(asked) ? "withdrawal" : "inapp-message";
              t.check(publicKey != null && Signatures.verify(publicKey, purpose, utf8(documents.get(index)), s), "signature verifies " + name);
            }
          }
        }
      }
    }
    for (Map<String, @Nullable Object> item : list(file, "startup_lines")) {
      Map<String, @Nullable Object> spec = Js.object(item.get("signer"));
      // Settings read from a file are named by the file's path; settings given as text here stand for settings in code
      Signer signer;
      if (spec.get("settings_path") instanceof String) {
        String settings = (String) spec.get("settings");
        SigningOptions options =
            new SigningOptions()
                .key(Vectors.pick(spec.get("key")))
                .backupKey(Vectors.pick(spec.get("backup_key")))
                .testKey(Vectors.pick(spec.get("test_key")))
                .rules((String) spec.get("settings_path"))
                .readFile(path -> settings)
                .env(Collections.<String, String>emptyMap())
                .logger(SigningLogger.NONE);
        signer = Signer.create(options);
        if (signer == null) throw new IllegalStateException("signing is off");
      } else {
        signer = signer(spec, 0);
      }
      t.equal(item.get("line"), signer.startupLine((String) item.get("transport")), "startup line");
    }
    t.check(Pattern.compile((String) file.get("request_key_pattern")).matcher((String) file.get("route_request_key")).matches(), "request key pattern");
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
    routes.put("off", new SigningRoute(null));
    // Signing is off: no keys anywhere
    t.check(Signer.create(new SigningOptions().env(Collections.<String, String>emptyMap())) == null, "no keys, no signer");
    for (Map<String, @Nullable Object> item : list(file, "route")) {
      Map<String, @Nullable Object> request = Js.object(item.get("request"));
      Map<String, String> headers = new LinkedHashMap<>();
      if (Js.isObject(request.get("headers"))) {
        for (Map.Entry<String, @Nullable Object> h : Js.object(request.get("headers")).entrySet()) headers.put(h.getKey(), String.valueOf(h.getValue()));
      }
      SigningRoute.Response answer =
          routes.get((String) item.get("route")).handle(new SigningRoute.Request((String) request.get("method"), headers, bodyOf(request), (String) request.get("remote_address")));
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
    for (Map<String, @Nullable Object> item : list(file, "key_lists")) t.equal(item.get("items"), new ArrayList<Object>(Signer.splitKeyList((String) item.get("value"))), "key list " + Json.stringify(item.get("value")));
    for (Map<String, @Nullable Object> item : list(file, "emails")) t.equal(item.get("accepted"), SigningRequest.isEmail((String) item.get("email")), "email " + Json.stringify(item.get("email")));
    for (Map<String, @Nullable Object> item : list(file, "chat_texts")) t.equal(item.get("chat"), Approval.chatText((String) item.get("text")), "chat text " + Json.stringify(item.get("text")));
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
    if (Js.isObject(spec.get("held"))) state.settings = Js.object(spec.get("held"));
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
      boolean paired = Boolean.TRUE.equals(item.get("paired"));
      long now = Js.whole(item.get("now"));
      AppCheck.Result result = AppCheck.verifyMessage(item.get("entry"), trust, state, now, paired, (String) item.get("preview_id"));
      t.equal(item.get("result"), resultAs(result), "case " + item.get("name"));
      t.equal(item.get("may_show"), result.isOk() && AppCheck.mayShowNow(result.getDocument(), trust, now, paired), "may show " + item.get("name"));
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
      // From the first manifest that carried signed settings, the state names the ones the app holds
      Map<String, @Nullable Object> after = stateAs(state);
      if (state.versions.containsKey(AppCheck.SETTINGS_NAME)) after.put("signed_settings", state.settings);
      t.equal(item.get("state_after"), after, "manifest state " + item.get("name"));
    }
    for (Map<String, @Nullable Object> item : list(file, "deep_links")) {
      String[] target = AppCheck.deepLinkTarget(item.get("path"), strings(item.get("app_schemes")));
      Map<String, @Nullable Object> open = null;
      if (target != null) {
        open = new LinkedHashMap<>();
        open.put("kind", target[0]);
        open.put(target[0].equals("page") ? "path" : "address", target[1]);
      }
      t.equal(item.get("open"), open, "deep link " + item.get("path"));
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

  private static AppCheck.Trust appOf(@Nullable Object spec) {
    Map<String, @Nullable Object> app = Js.object(spec);
    return new AppCheck.Trust(AppCheck.trustedKeys(strings(app.get("signing_keys"))), (String) app.get("mode"), "android", "com.payease.app");
  }

  private static Map<String, @Nullable Object> settingsStateAs(AppCheck.State state) {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("versions", new LinkedHashMap<String, @Nullable Object>(state.versions));
    out.put("held", state.settings);
    return out;
  }

  private static Map<String, @Nullable Object> manifestOf(String key, @Nullable Object value) {
    Map<String, @Nullable Object> manifest = new LinkedHashMap<>();
    manifest.put(key, value);
    manifest.put("messages", new ArrayList<Object>());
    return manifest;
  }

  @Test
  void settings() {
    Cases t = new Cases("settings.json");
    Map<String, @Nullable Object> file = load("settings.json");
    for (Map<String, @Nullable Object> item : list(file, "documents")) {
      String text = (String) item.get("text");
      t.check(Documents.readSettings(text).isOk(), "reads " + item.get("name"));
      t.equal(item.get("sha256"), Bytes.hexEncode(Bytes.sha256(utf8(text))), "sha256 " + item.get("name"));
    }
    for (Map<String, @Nullable Object> item : list(file, "invalid_documents")) {
      Documents.Read<Documents.SettingsDocument> read = Documents.readSettings((String) item.get("text"));
      t.equal(item.get("problem"), read.isOk() ? "accepted" : read.getProblem().toMap(), "invalid " + item.get("name"));
    }
    Map<String, @Nullable Object> input = Js.object(file.get("signing_input"));
    t.equal(input.get("input"), new String(Signatures.signingInput((String) input.get("purpose"), (String) input.get("key_id"), utf8((String) input.get("text"))), StandardCharsets.UTF_8), "signing input");
    for (Map<String, @Nullable Object> item : list(file, "cases")) {
      String name = (String) item.get("name");
      AppCheck.Trust app = appOf(item.get("app"));
      long now = Js.whole(item.get("now"));
      Map<String, @Nullable Object> given = Js.object(item.get("unsigned"));
      AppCheck.UnsignedSettings unsigned =
          new AppCheck.UnsignedSettings(
              given.get("limits") == null ? null : Js.object(given.get("limits")),
              strings(given.get("quiet_screens")),
              strings(given.get("quiet_words")),
              given.get("web_domains") == null ? null : strings(given.get("web_domains")));
      AppCheck.State state = state(Js.object(item.get("state")));
      Map<String, @Nullable Object> shown = null;
      if (item.get("signed_settings") != null) {
        AppCheck.SettingsResult result = AppCheck.acceptSettings(item.get("signed_settings"), app, state, now);
        shown = new LinkedHashMap<>();
        shown.put("ok", result.isOk());
        if (result.isOk()) {
          shown.put("key_id", result.getKeyId());
          shown.put("version", result.getDocument().getVersion());
        } else shown.put("failure", result.getFailure());
      }
      t.equal(item.get("result"), shown, "result " + name);
      t.equal(item.get("in_force"), AppCheck.settingsInForce(unsigned, app, state, now).toMap(), "in force " + name);
      t.equal(item.get("state_after"), settingsStateAs(state), "state " + name);
      // The same through a manifest
      AppCheck.State again = state(Js.object(item.get("state")));
      AppCheck.verifyManifest(manifestOf("signed_settings", item.get("signed_settings")), app, again, now);
      t.equal(item.get("state_after"), settingsStateAs(again), "state through a manifest " + name);
    }
    for (Map<String, @Nullable Object> item : list(file, "message_limits")) {
      t.equal(item.get("limit"), AppCheck.messageLimit(item.get("own"), Js.whole(item.get("organisation"))), "message limit " + Json.stringify(item.get("own")));
    }
    t.done();
  }

  @Test
  void withdrawals() {
    Cases t = new Cases("withdrawals.json");
    Map<String, @Nullable Object> file = load("withdrawals.json");
    long now = Js.whole(file.get("now"));
    for (Map<String, @Nullable Object> item : list(file, "notices")) t.equal(item.get("problem"), problem(Documents.readWithdrawal((String) item.get("text"))), "notice " + item.get("name"));
    Map<String, @Nullable Object> input = Js.object(file.get("signing_input"));
    t.equal(input.get("input"), new String(Signatures.signingInput((String) input.get("purpose"), (String) input.get("key_id"), utf8((String) input.get("text"))), StandardCharsets.UTF_8), "signing input");
    for (Map<String, @Nullable Object> item : list(file, "accept")) {
      String name = (String) item.get("name");
      AppCheck.Trust app = appOf(item.get("app"));
      AppCheck.State state = state(Js.object(item.get("state")));
      Documents.WithdrawalNotice taken = AppCheck.acceptWithdrawal(item.get("notice"), app, state);
      Map<String, @Nullable Object> withdrawn = null;
      if (taken != null) {
        withdrawn = new LinkedHashMap<>();
        withdrawn.put("message_id", taken.getMessageId());
        withdrawn.put("through_version", taken.getThroughVersion());
      }
      t.equal(item.get("withdrawn"), withdrawn, "accept " + name);
      t.equal(item.get("versions_after"), new LinkedHashMap<String, @Nullable Object>(state.versions), "versions " + name);
      // The same through a manifest
      AppCheck.State again = state(Js.object(item.get("state")));
      AppCheck.verifyManifest(manifestOf("withdrawals", new ArrayList<Object>(Collections.singletonList(item.get("notice")))), app, again, now);
      t.equal(item.get("versions_after"), new LinkedHashMap<String, @Nullable Object>(again.versions), "versions through a manifest " + name);
    }
    List<String> texts = new ArrayList<>();
    for (String name : new String[] {"ed25519 live key 1", "ed25519 backup key 1", "ed25519 test key 1"}) texts.add(key(name).publicKey().getText());
    AppCheck.Trust app = new AppCheck.Trust(AppCheck.trustedKeys(texts), "live", "android", "com.payease.app");
    for (Map<String, @Nullable Object> item : list(file, "after")) {
      AppCheck.State state = new AppCheck.State();
      t.check(AppCheck.acceptWithdrawal(file.get("example"), app, state) != null, "the example is accepted");
      t.equal(item.get("result"), resultAs(AppCheck.verifyMessage(item.get("entry"), app, state, now, false, (String) item.get("preview_id"))), "after " + item.get("name"));
    }
    t.done();
  }

  @Test
  void transport() throws Exception {
    Cases t = new Cases("transport.json");
    Map<String, @Nullable Object> file = load("transport.json");
    for (Map<String, @Nullable Object> item : list(file, "backoff")) {
      t.equal(item.get("wait_ms"), SigningWorker.backoffMs((int) Js.whole(item.get("failures_in_a_row")), Js.number(item.get("random"))), "backoff " + item.get("failures_in_a_row"));
    }
    for (Map<String, @Nullable Object> item : list(file, "lease_answers")) {
      t.equal(item.get("read"), leaseAnswerAs(HttpSigningApi.readLeaseAnswer((String) item.get("body"), (int) Js.whole(item.get("max_requests")))), "lease answer " + item.get("name"));
    }
    Signer signer = transportSigner(0);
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
    Signer clocked = transportSigner(Js.whole(load("requests.json").get("now")));
    for (Map<String, @Nullable Object> item : list(file, "polls")) {
      List<Object> answers = new ArrayList<>();
      SigningApi api = new OfferingApi((String) item.get("api_key_mode"), Js.array(item.get("offered")), answers);
      SigningWorker worker = new SigningWorker(clocked, api, SigningLogger.NONE, "vectors", 0, (int) Js.whole(item.get("max_requests")), null, null);
      worker.pollOnce();
      t.equal(item.get("answers"), answers, "poll " + item.get("name"));
    }
    t.done();
  }

  private static Signer transportSigner(long now) {
    Signer signer =
        Signer.create(
            new SigningOptions()
                .key(key("ed25519 live key 1").signingKey)
                .backupKey(key("ed25519 backup key 1").signingKey)
                .testKey(key("ed25519 test key 1").signingKey)
                .now(() -> now * 1000)
                .env(Collections.<String, String>emptyMap())
                .logger(SigningLogger.NONE)
                .sdk("vectors"));
    if (signer == null) throw new IllegalStateException();
    return signer;
  }

  private static @Nullable Map<String, @Nullable Object> leaseAnswerAs(SigningApi.@Nullable LeaseAnswer read) {
    if (read == null) return null;
    List<Object> requests = new ArrayList<>();
    for (SigningApi.Leased r : read.getRequests()) {
      Map<String, @Nullable Object> map = new LinkedHashMap<>();
      map.put("lease_id", r.getLeaseId());
      map.put("lease_seconds", r.getLeaseSeconds());
      if (r.hasRequest()) map.put("request", r.getRequest());
      requests.add(map);
    }
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("requests", requests);
    out.put("revoked_key_ids", new ArrayList<Object>(read.getRevokedKeyIds()));
    return out;
  }

  /** A stand-in for Clikgate that hands out the requests it was given and keeps the answers. */
  static final class OfferingApi implements SigningApi {
    private final String mode;
    private final List<@Nullable Object> offered;
    private final List<Object> answers;

    OfferingApi(String mode, List<@Nullable Object> offered, List<Object> answers) {
      this.mode = mode;
      this.offered = offered;
      this.answers = answers;
    }

    @Override
    public String mode() {
      return mode;
    }

    @Override
    public LeaseAnswer lease(Map<String, @Nullable Object> body) {
      List<Leased> requests = new ArrayList<>();
      for (int i = 0; i < offered.size(); i++) requests.add(new Leased("lse_" + i, 30, offered.get(i)));
      return new LeaseAnswer(requests, Collections.<String>emptyList());
    }

    @Override
    public String result(String requestId, String leaseId, SigningResponse response) {
      Map<String, @Nullable Object> body = response.toMap();
      Object reason = null;
      if (response.getStatus().equals("refused") && !Js.array(body.get("reasons")).isEmpty()) reason = Js.object(Js.array(body.get("reasons")).get(0)).get("code");
      Map<String, @Nullable Object> answer = new LinkedHashMap<>();
      answer.put("id", requestId);
      answer.put("status", response.getStatus());
      answer.put("reason", reason);
      answers.add(answer);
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
