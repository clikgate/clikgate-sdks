package com.clikgate.signing;

import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.security.KeyFactory;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.spec.PKCS8EncodedKeySpec;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import java.util.function.LongSupplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * Key vault signing: a reference in place of a key ({@code gcp-kms://…}, {@code aws-kms://…}, {@code azure-kv://…}).
 * The key never leaves the vault; the signer asks the vault for each signature (it sends the signing input for Ed25519
 * and its SHA-256 for P-256, never message content) and checks every answer with the key's public half before using
 * it. The adapters call the vaults' REST APIs over the SDK's own transport and sign in with what the process runs as.
 */
public final class Vaults {
  private Vaults() {}

  /** A vault answered something that can't be used. The message says what, never a credential. */
  public static final class VaultException extends Exception {
    private static final long serialVersionUID = 1L;

    VaultException(String message) {
      super(message);
    }
  }

  // REFERENCES

  private static final String PART = "[A-Za-z0-9_-]+";
  private static final Pattern GCP =
      Pattern.compile("gcp-kms://(projects/" + PART + "/locations/" + PART + "/keyRings/" + PART + "/cryptoKeys/" + PART + ")(?:/cryptoKeyVersions/([1-9][0-9]*))?");
  private static final Pattern AWS_ARN = Pattern.compile("aws-kms://(arn:(aws|aws-cn|aws-us-gov):kms:([a-z0-9-]+):[0-9]{12}:(?:key|alias)/[A-Za-z0-9/_-]+)");
  private static final Pattern AWS_SHORT = Pattern.compile("aws-kms://([a-z]{2}(?:-[a-z]+)+-[0-9])/((?:alias/)?[A-Za-z0-9/_-]+)");
  private static final List<String> AZURE_HOSTS = java.util.Arrays.asList(".vault.azure.net", ".managedhsm.azure.net", ".vault.azure.cn", ".vault.usgovcloudapi.net", ".vault.microsoftazure.de");
  private static final Pattern AZURE_FULL = Pattern.compile("azure-kv://([a-z0-9-]+(?:\\.[a-z0-9-]+)+)/keys/([A-Za-z0-9-]{1,127})/([0-9a-f]{32})");
  private static final Pattern AZURE_SHORT = Pattern.compile("azure-kv://([a-z0-9-]{3,24})/([A-Za-z0-9-]{1,127})/([0-9a-f]{32})");

  /** True for anything that starts like a key vault reference. */
  public static boolean isReference(String text) {
    return text.startsWith("gcp-kms://") || text.startsWith("aws-kms://") || text.startsWith("azure-kv://");
  }

  /**
   * Reads a key vault reference into its parts ({@code vault}, then {@code name}; or {@code region}, {@code keyId},
   * {@code partition}; or {@code vaultUrl}, {@code name}, {@code version}, {@code managedHsm}). Null when it isn't one.
   */
  public static @Nullable Map<String, @Nullable Object> readReference(String text) {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    Matcher gcp = GCP.matcher(text);
    if (gcp.matches()) {
      out.put("vault", "gcp-kms");
      out.put("name", gcp.group(1) + "/cryptoKeyVersions/" + (gcp.group(2) == null ? "1" : gcp.group(2)));
      return out;
    }
    Matcher arn = AWS_ARN.matcher(text);
    if (arn.matches()) {
      out.put("vault", "aws-kms");
      out.put("region", arn.group(3));
      out.put("keyId", arn.group(1));
      out.put("partition", arn.group(2));
      return out;
    }
    Matcher brief = AWS_SHORT.matcher(text);
    if (brief.matches()) {
      String region = brief.group(1);
      out.put("vault", "aws-kms");
      out.put("region", region);
      out.put("keyId", brief.group(2));
      out.put("partition", region.startsWith("cn-") ? "aws-cn" : region.startsWith("us-gov-") ? "aws-us-gov" : "aws");
      return out;
    }
    Matcher full = AZURE_FULL.matcher(text);
    if (full.matches()) {
      String host = full.group(1);
      boolean known = false;
      for (String suffix : AZURE_HOSTS) known |= host.endsWith(suffix);
      if (!known) return null;
      out.put("vault", "azure-kv");
      out.put("vaultUrl", "https://" + host);
      out.put("name", full.group(2));
      out.put("version", full.group(3));
      out.put("managedHsm", host.contains(".managedhsm."));
      return out;
    }
    Matcher shortAzure = AZURE_SHORT.matcher(text);
    if (shortAzure.matches()) {
      out.put("vault", "azure-kv");
      out.put("vaultUrl", "https://" + shortAzure.group(1) + ".vault.azure.net");
      out.put("name", shortAzure.group(2));
      out.put("version", shortAzure.group(3));
      out.put("managedHsm", false);
      return out;
    }
    return null;
  }

  // SHARED

  /** What the adapters are given: the network, the environment, the clock and files. */
  static final class Seams {
    final HttpFetch fetch;
    final Function<String, @Nullable String> env;
    final LongSupplier now;
    final Function<String, String> readFile;

    Seams(HttpFetch fetch, Function<String, @Nullable String> env, @Nullable LongSupplier now, @Nullable Function<String, String> readFile) {
      this.fetch = fetch;
      this.env = env;
      this.now = now != null ? now : System::currentTimeMillis;
      this.readFile =
          readFile != null
              ? readFile
              : path -> {
                try {
                  return new String(Files.readAllBytes(Paths.get(path)), StandardCharsets.UTF_8);
                } catch (IOException e) {
                  throw new IllegalStateException("can't read " + path);
                }
              };
    }
  }

  static Map<String, @Nullable Object> json(HttpFetch.Response response, String what) throws VaultException {
    String text = response.text();
    if (response.getStatus() < 200 || response.getStatus() >= 300) {
      String reason = "";
      try {
        Object body = Json.parse(text);
        if (Js.isObject(body)) {
          Map<String, @Nullable Object> b = Js.object(body);
          Object error = b.get("error");
          Object found = null;
          if (Js.isObject(error)) {
            found = Js.object(error).get("status");
            if (found == null) found = Js.object(error).get("code");
          }
          if (found == null) found = b.get("__type");
          if (found instanceof String) reason = " (" + (((String) found).length() > 80 ? ((String) found).substring(0, 80) : found) + ")";
        }
      } catch (RuntimeException e) {
        reason = "";
      }
      throw new VaultException(what + " answered " + response.getStatus() + reason);
    }
    try {
      Object value = Json.parse(text);
      if (Js.isObject(value)) return Js.object(value);
    } catch (RuntimeException e) {
      // falls through
    }
    throw new VaultException(what + " didn't answer JSON");
  }

  static String base64(byte[] bytes) {
    return Base64.getEncoder().encodeToString(bytes);
  }

  static byte[] fromBase64(@Nullable Object text) {
    if (!(text instanceof String)) return new byte[0];
    try {
      return Base64.getMimeDecoder().decode((String) text);
    } catch (IllegalArgumentException e) {
      return new byte[0];
    }
  }

  static byte[] fromBase64Url(@Nullable Object text) {
    if (!(text instanceof String)) return new byte[0];
    try {
      return Base64.getUrlDecoder().decode(((String) text).replace("=", ""));
    } catch (IllegalArgumentException e) {
      return new byte[0];
    }
  }

  /** A token or credentials, asked for again shortly before they expire. */
  interface Loader<T> {
    Expiring<T> load() throws Exception;
  }

  static final class Expiring<T> {
    final T value;
    final long expiresAt;

    Expiring(T value, long expiresAt) {
      this.value = value;
      this.expiresAt = expiresAt;
    }
  }

  static final class Cached<T> {
    private final Loader<T> loader;
    private final LongSupplier now;
    private final long marginMs;
    private @Nullable Expiring<T> held;

    Cached(Loader<T> loader, LongSupplier now, long marginMs) {
      this.loader = loader;
      this.now = now;
      this.marginMs = marginMs;
    }

    synchronized T get() throws Exception {
      Expiring<T> current = held;
      if (current != null && now.getAsLong() < current.expiresAt - marginMs) return current.value;
      Expiring<T> loaded = loader.load();
      held = loaded;
      return loaded.value;
    }
  }

  /** Something that signs inside a vault: given what the vault signs, its answer (64 raw bytes, or DER). */
  interface RawSigner {
    byte[] sign(byte[] message) throws Exception;
  }

  static SigningKey vaultKey(final String source, SigningKeyRole role, final KeyAlgorithm algorithm, byte[] publicBytes, final RawSigner signRaw, final boolean der) {
    final SigningPublicKey publicKey = SigningKeys.makePublicKey(role, algorithm, publicBytes);
    return new SigningKey() {
      @Override
      public SigningPublicKey publicKey() {
        return publicKey;
      }

      @Override
      public String source() {
        return source;
      }

      @Override
      public byte[] sign(byte[] input) throws Exception {
        byte[] answer = signRaw.sign(algorithm == KeyAlgorithm.ED25519 ? input : Bytes.sha256(input));
        if (algorithm == KeyAlgorithm.ED25519) return answer;
        byte[] raw = der ? Signatures.ecdsaDerToRaw(answer) : answer;
        if (raw == null || raw.length != 64) throw new VaultException(source + " returned a signature that can't be read");
        return SigningKeys.lowS(raw);
      }

      @Override
      public String toString() {
        return "SigningKey(" + publicKey.getKeyId() + ", " + source + ")";
      }
    };
  }

  private static final byte[] ED25519_SPKI = Bytes.hexDecode("302a300506032b6570032100");

  /** An Ed25519 or P-256 public key from DER or PEM SubjectPublicKeyInfo, as {algorithm, bytes}. */
  static Object[] readSpki(byte[] der) throws VaultException {
    if (der.length == 44 && startsWith(der, ED25519_SPKI)) return new Object[] {KeyAlgorithm.ED25519, Bytes.slice(der, 12, 44)};
    if (der.length == 91 && startsWith(der, Crypto.P256_SPKI)) return new Object[] {KeyAlgorithm.P256, Bytes.slice(der, 27, 91)};
    throw new VaultException("the key vault key is not an Ed25519 or P-256 signing key");
  }

  static Object[] readSpki(String pem) throws VaultException {
    String body = pem.replaceAll("-----(BEGIN|END) PUBLIC KEY-----", "").replaceAll("\\s", "");
    return readSpki(fromBase64(body));
  }

  private static boolean startsWith(byte[] bytes, byte[] prefix) {
    if (bytes.length < prefix.length) return false;
    for (int i = 0; i < prefix.length; i++) {
      if (bytes[i] != prefix[i]) return false;
    }
    return true;
  }

  /** The domain of AWS's services for a region: the China regions have their own. */
  private static String awsDomain(String region) {
    return region.startsWith("cn-") ? "amazonaws.com.cn" : "amazonaws.com";
  }

  private static final java.util.regex.Pattern LOCAL_ENDPOINT = java.util.regex.Pattern.compile("^http://(localhost|127\\.0\\.0\\.1|\\[::1\\])(:[0-9]+)?(/|$)");

  private static Map<String, String> headers(String... pairs) {
    Map<String, String> out = new LinkedHashMap<>();
    for (int i = 0; i + 1 < pairs.length; i += 2) out.put(pairs[i], pairs[i + 1]);
    return out;
  }

  static String encodeComponent(String text) {
    return Approval.encodeComponent(text);
  }

  // GOOGLE CLOUD KMS

  private static final String GCP_SCOPE = "https://www.googleapis.com/auth/cloudkms";
  private static final String GCP_METADATA = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";

  /** An access token for Cloud KMS: a service account file named by {@code GOOGLE_APPLICATION_CREDENTIALS}, or the metadata server. */
  static Cached<String> gcpAccessToken(final Seams seams) {
    return new Cached<>(
        () -> {
          String file = seams.env.apply("GOOGLE_APPLICATION_CREDENTIALS");
          if (file != null && !file.isEmpty()) {
            Map<String, @Nullable Object> account;
            try {
              account = Js.object(Json.parse(seams.readFile.apply(file)));
            } catch (RuntimeException e) {
              throw new VaultException("the Google credentials file can't be read");
            }
            if (!"service_account".equals(account.get("type")) || !(account.get("client_email") instanceof String) || !(account.get("private_key") instanceof String)) {
              throw new VaultException("the Google credentials file is not a service account key; pass your own access token instead");
            }
            long issued = Math.floorDiv(seams.now.getAsLong(), 1000L);
            String audience = account.get("token_uri") instanceof String ? (String) account.get("token_uri") : "https://oauth2.googleapis.com/token";
            Map<String, @Nullable Object> header = new LinkedHashMap<>();
            header.put("alg", "RS256");
            header.put("typ", "JWT");
            Map<String, @Nullable Object> claims = new LinkedHashMap<>();
            claims.put("iss", account.get("client_email"));
            claims.put("scope", GCP_SCOPE);
            claims.put("aud", audience);
            claims.put("iat", issued);
            claims.put("exp", issued + 3600);
            String unsigned = Bytes.base64UrlEncode(Json.bytes(header)) + "." + Bytes.base64UrlEncode(Json.bytes(claims));
            String pem = (String) account.get("private_key");
            byte[] pkcs8 = fromBase64(pem.replaceAll("-----(BEGIN|END) PRIVATE KEY-----", "").replaceAll("\\s", ""));
            PrivateKey key = KeyFactory.getInstance("RSA").generatePrivate(new PKCS8EncodedKeySpec(pkcs8));
            Signature rsa = Signature.getInstance("SHA256withRSA");
            rsa.initSign(key);
            rsa.update(unsigned.getBytes(StandardCharsets.UTF_8));
            String assertion = unsigned + "." + Bytes.base64UrlEncode(rsa.sign());
            String body = "grant_type=" + encodeComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + assertion;
            Map<String, @Nullable Object> answer =
                json(seams.fetch.fetch("POST", audience, headers("Content-Type", "application/x-www-form-urlencoded"), body.getBytes(StandardCharsets.UTF_8), Duration.ofSeconds(10)), "Google sign-in");
            if (!(answer.get("access_token") instanceof String)) throw new VaultException("Google sign-in returned no access token");
            return new Expiring<>((String) answer.get("access_token"), seams.now.getAsLong() + seconds(answer.get("expires_in"), 3600) * 1000);
          }
          Map<String, @Nullable Object> answer = json(seams.fetch.fetch("GET", GCP_METADATA, headers("Metadata-Flavor", "Google"), null, Duration.ofSeconds(5)), "the Google metadata server");
          if (!(answer.get("access_token") instanceof String)) throw new VaultException("the Google metadata server returned no access token");
          return new Expiring<>((String) answer.get("access_token"), seams.now.getAsLong() + seconds(answer.get("expires_in"), 3600) * 1000);
        },
        seams.now,
        120_000);
  }

  private static long seconds(@Nullable Object value, long fallback) {
    if (value instanceof Number) return (long) ((Number) value).doubleValue();
    if (value instanceof String) {
      try {
        return (long) Double.parseDouble((String) value);
      } catch (NumberFormatException e) {
        return fallback;
      }
    }
    return fallback;
  }

  static SigningKey gcpKmsKey(String name, SigningKeyRole role, final Seams seams, final Cached<String> accessToken) throws Exception {
    final String base = "https://cloudkms.googleapis.com/v1/" + name;
    Map<String, @Nullable Object> info = json(seams.fetch.fetch("GET", base + "/publicKey", headers("Authorization", "Bearer " + accessToken.get(), "Content-Type", "application/json"), null, Duration.ofSeconds(10)), "Google Cloud KMS");
    Object kind = info.get("algorithm");
    final KeyAlgorithm algorithm = "EC_SIGN_ED25519".equals(kind) ? KeyAlgorithm.ED25519 : "EC_SIGN_P256_SHA256".equals(kind) ? KeyAlgorithm.P256 : null;
    if (algorithm == null || !(info.get("pem") instanceof String)) {
      throw new VaultException("the Google Cloud KMS key must be an asymmetric signing key: EC_SIGN_ED25519 or EC_SIGN_P256_SHA256");
    }
    Object[] key = readSpki((String) info.get("pem"));
    if (key[0] != algorithm) throw new VaultException("the Google Cloud KMS key's public key doesn't match its algorithm");
    return vaultKey(
        "gcp-kms",
        role,
        algorithm,
        (byte[]) key[1],
        message -> {
          Map<String, @Nullable Object> body = new LinkedHashMap<>();
          if (algorithm == KeyAlgorithm.ED25519) {
            body.put("data", base64(message));
          } else {
            Map<String, @Nullable Object> digest = new LinkedHashMap<>();
            digest.put("sha256", base64(message));
            body.put("digest", digest);
          }
          Map<String, @Nullable Object> answer =
              json(seams.fetch.fetch("POST", base + ":asymmetricSign", headers("Authorization", "Bearer " + accessToken.get(), "Content-Type", "application/json"), Json.bytes(body), Duration.ofSeconds(10)), "Google Cloud KMS");
          return fromBase64(answer.get("signature"));
        },
        algorithm == KeyAlgorithm.P256);
  }

  // AWS KMS

  /** AWS credentials: an access key ID, a secret access key and, for temporary credentials, a session token. */
  public static final class AwsCredentials {
    final String accessKeyId;
    final String secretAccessKey;
    final @Nullable String sessionToken;

    public AwsCredentials(String accessKeyId, String secretAccessKey, @Nullable String sessionToken) {
      this.accessKeyId = accessKeyId;
      this.secretAccessKey = secretAccessKey;
      this.sessionToken = sessionToken;
    }

    @Override
    public String toString() {
      return "AwsCredentials(" + accessKeyId + ")";
    }
  }

  private static final DateTimeFormatter AMZ_DATE = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC);

  /**
   * AWS Signature Version 4 for one request. Returns the headers to send: the given ones plus {@code x-amz-date},
   * {@code x-amz-security-token} (with a session token) and {@code authorization}. The host header is signed but left
   * for the HTTP client to send.
   */
  public static Map<String, String> signAwsRequest(String method, String url, Map<String, String> given, String body, String region, String service, AwsCredentials credentials, long nowMillis) {
    URI uri = URI.create(url);
    String stamp = AMZ_DATE.format(Instant.ofEpochMilli(nowMillis));
    String day = stamp.substring(0, 8);
    Map<String, String> headers = new LinkedHashMap<>(given);
    headers.put("x-amz-date", stamp);
    if (credentials.sessionToken != null) headers.put("x-amz-security-token", credentials.sessionToken);
    TreeMap<String, String> signed = new TreeMap<>();
    signed.put("host", uri.getPort() > 0 ? uri.getHost() + ":" + uri.getPort() : uri.getHost());
    for (Map.Entry<String, String> h : headers.entrySet()) signed.put(h.getKey().toLowerCase(java.util.Locale.ROOT), h.getValue().trim().replaceAll("\\s+", " "));
    List<String> names = new ArrayList<>(signed.keySet());
    List<String> query = new ArrayList<>();
    if (uri.getRawQuery() != null && !uri.getRawQuery().isEmpty()) {
      for (String pair : uri.getRawQuery().split("&", -1)) {
        if (pair.isEmpty()) continue;
        int eq = pair.indexOf('=');
        String name = decodeQuery(eq < 0 ? pair : pair.substring(0, eq));
        String value = eq < 0 ? "" : decodeQuery(pair.substring(eq + 1));
        query.add(encodeComponent(name) + "=" + encodeComponent(value));
      }
    }
    Collections.sort(query);
    StringBuilder canonical = new StringBuilder();
    canonical.append(method).append('\n').append(uri.getRawPath() == null || uri.getRawPath().isEmpty() ? "/" : uri.getRawPath()).append('\n').append(String.join("&", query)).append('\n');
    for (String name : names) canonical.append(name).append(':').append(signed.get(name)).append('\n');
    canonical.append('\n').append(String.join(";", names)).append('\n').append(Bytes.hexEncode(Bytes.sha256(Bytes.utf8(body))));
    String scope = day + "/" + region + "/" + service + "/aws4_request";
    String toSign = "AWS4-HMAC-SHA256\n" + stamp + "\n" + scope + "\n" + Bytes.hexEncode(Bytes.sha256(Bytes.utf8(canonical.toString())));
    byte[] key = Bytes.hmacSha256(Bytes.utf8("AWS4" + credentials.secretAccessKey), Bytes.utf8(day));
    for (String part : new String[] {region, service, "aws4_request"}) key = Bytes.hmacSha256(key, Bytes.utf8(part));
    String signature = Bytes.hexEncode(Bytes.hmacSha256(key, Bytes.utf8(toSign)));
    headers.put("authorization", "AWS4-HMAC-SHA256 Credential=" + credentials.accessKeyId + "/" + scope + ", SignedHeaders=" + String.join(";", names) + ", Signature=" + signature);
    return headers;
  }

  private static String decodeQuery(String text) {
    try {
      return java.net.URLDecoder.decode(text, "UTF-8");
    } catch (java.io.UnsupportedEncodingException | IllegalArgumentException e) {
      return text;
    }
  }

  private static Expiring<AwsCredentials> readAws(@Nullable Object value, long fallback) throws VaultException {
    Map<String, @Nullable Object> item = Js.isObject(value) ? Js.object(value) : new LinkedHashMap<String, @Nullable Object>();
    Object id = item.get("AccessKeyId");
    Object secret = item.get("SecretAccessKey");
    Object token = item.get("Token") != null ? item.get("Token") : item.get("SessionToken");
    if (!(id instanceof String) || !(secret instanceof String)) throw new VaultException("AWS returned no credentials");
    Object expiration = item.get("Expiration");
    long expires = fallback;
    if (expiration instanceof String) {
      try {
        expires = Instant.parse((String) expiration).toEpochMilli();
      } catch (RuntimeException e) {
        expires = fallback;
      }
    } else if (expiration instanceof Number) {
      expires = (long) (((Number) expiration).doubleValue() * 1000);
    }
    return new Expiring<>(new AwsCredentials((String) id, (String) secret, token instanceof String ? (String) token : null), expires);
  }

  /** AWS credentials from where the process runs: the environment, a web identity token, the container, then the instance. */
  static Cached<AwsCredentials> awsCredentials(final Seams seams, final String region) {
    return new Cached<>(
        () -> {
          long hour = seams.now.getAsLong() + 3_600_000L;
          String id = seams.env.apply("AWS_ACCESS_KEY_ID");
          String secret = seams.env.apply("AWS_SECRET_ACCESS_KEY");
          if (id != null && secret != null && !id.isEmpty()) {
            String token = seams.env.apply("AWS_SESSION_TOKEN");
            return new Expiring<>(new AwsCredentials(id, secret, token == null || token.isEmpty() ? null : token), hour);
          }
          String tokenFile = seams.env.apply("AWS_WEB_IDENTITY_TOKEN_FILE");
          String roleArn = seams.env.apply("AWS_ROLE_ARN");
          if (tokenFile != null && roleArn != null) {
            String token = TextRules.jsTrim(seams.readFile.apply(tokenFile));
            // The token goes in the body of a POST, as AWS's own clients send it: an address is what proxies and logs keep
            String form = "Action=AssumeRoleWithWebIdentity&Version=2011-06-15&RoleSessionName=clikgate-signing&RoleArn=" + encodeComponent(roleArn) + "&WebIdentityToken=" + encodeComponent(token);
            String url = "https://sts." + region + "." + awsDomain(region) + "/";
            Map<String, @Nullable Object> answer =
                json(seams.fetch.fetch("POST", url, headers("Accept", "application/json", "Content-Type", "application/x-www-form-urlencoded"), Bytes.utf8(form), Duration.ofSeconds(10)), "AWS sign-in");
            Object response = answer.get("AssumeRoleWithWebIdentityResponse");
            Object result = Js.isObject(response) ? Js.object(response).get("AssumeRoleWithWebIdentityResult") : null;
            Object credentials = Js.isObject(result) ? Js.object(result).get("Credentials") : null;
            return readAws(credentials, hour);
          }
          String full = seams.env.apply("AWS_CONTAINER_CREDENTIALS_FULL_URI");
          String relative = seams.env.apply("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI");
          if (full != null || relative != null) {
            Map<String, String> h = new LinkedHashMap<>();
            String file = seams.env.apply("AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE");
            String token = file != null ? TextRules.jsTrim(seams.readFile.apply(file)) : seams.env.apply("AWS_CONTAINER_AUTHORIZATION_TOKEN");
            if (token != null && !token.isEmpty()) h.put("Authorization", token);
            String url = full != null ? full : "http://169.254.170.2" + relative;
            return readAws(json(seams.fetch.fetch("GET", url, h, null, Duration.ofSeconds(5)), "the AWS container credentials address"), hour);
          }
          String metadata = "http://169.254.169.254/latest";
          HttpFetch.Response session = seams.fetch.fetch("PUT", metadata + "/api/token", headers("X-aws-ec2-metadata-token-ttl-seconds", "21600"), null, Duration.ofSeconds(3));
          if (session.getStatus() != 200) throw new VaultException("no AWS credentials were found for the key vault");
          Map<String, String> header = headers("X-aws-ec2-metadata-token", TextRules.jsTrim(session.text()));
          HttpFetch.Response role = seams.fetch.fetch("GET", metadata + "/meta-data/iam/security-credentials/", header, null, Duration.ofSeconds(3));
          if (role.getStatus() != 200) throw new VaultException("no AWS credentials were found for the key vault");
          String name = TextRules.jsTrim(role.text().split("\n", -1)[0]);
          return readAws(json(seams.fetch.fetch("GET", metadata + "/meta-data/iam/security-credentials/" + encodeComponent(name), header, null, Duration.ofSeconds(3)), "the AWS instance metadata service"), hour);
        },
        seams.now,
        300_000);
  }

  /** Something that hands out AWS credentials. */
  @FunctionalInterface
  public interface AwsCredentialsProvider {
    AwsCredentials get() throws Exception;
  }

  static SigningKey awsKmsKey(Map<String, @Nullable Object> reference, SigningKeyRole role, final Seams seams, final AwsCredentialsProvider credentials) throws Exception {
    final String region = (String) reference.get("region");
    final String keyId = (String) reference.get("keyId");
    String endpoint = seams.env.apply("AWS_ENDPOINT_URL_KMS");
    // An endpoint of one's own (a VPC endpoint) is https; plain http only for a stand-in on this machine
    if (endpoint != null && !endpoint.isEmpty() && !endpoint.startsWith("https://") && !LOCAL_ENDPOINT.matcher(endpoint).find()) {
      throw new VaultException("AWS_ENDPOINT_URL_KMS must be an https address");
    }
    final String url = endpoint != null && !endpoint.isEmpty() ? endpoint : "https://kms." + region + "." + ("aws-cn".equals(reference.get("partition")) ? "amazonaws.com.cn" : "amazonaws.com") + "/";
    Call call =
        (target, body) -> {
          String text = Json.stringify(body);
          Map<String, String> h = signAwsRequest("POST", url, headers("content-type", "application/x-amz-json-1.1", "x-amz-target", "TrentService." + target), text, region, "kms", credentials.get(), seams.now.getAsLong());
          return json(seams.fetch.fetch("POST", url, h, Bytes.utf8(text), Duration.ofSeconds(10)), "AWS KMS");
        };
    Map<String, @Nullable Object> request = new LinkedHashMap<>();
    request.put("KeyId", keyId);
    Map<String, @Nullable Object> info = call.call("GetPublicKey", request);
    Object spec = info.get("KeySpec");
    final KeyAlgorithm algorithm = "ECC_NIST_EDWARDS25519".equals(spec) ? KeyAlgorithm.ED25519 : "ECC_NIST_P256".equals(spec) ? KeyAlgorithm.P256 : null;
    if (algorithm == null || !"SIGN_VERIFY".equals(info.get("KeyUsage"))) throw new VaultException("the AWS KMS key must be a signing key: ECC_NIST_EDWARDS25519 or ECC_NIST_P256 with the usage SIGN_VERIFY");
    Object[] key = readSpki(fromBase64(info.get("PublicKey")));
    if (key[0] != algorithm) throw new VaultException("the AWS KMS key's public key doesn't match its key spec");
    return vaultKey(
        "aws-kms",
        role,
        algorithm,
        (byte[]) key[1],
        message -> {
          Map<String, @Nullable Object> body = new LinkedHashMap<>();
          body.put("KeyId", keyId);
          body.put("Message", base64(message));
          body.put("MessageType", algorithm == KeyAlgorithm.ED25519 ? "RAW" : "DIGEST");
          body.put("SigningAlgorithm", algorithm == KeyAlgorithm.ED25519 ? "ED25519_SHA_512" : "ECDSA_SHA_256");
          return fromBase64(call.call("Sign", body).get("Signature"));
        },
        algorithm == KeyAlgorithm.P256);
  }

  private interface Call {
    Map<String, @Nullable Object> call(String target, Map<String, @Nullable Object> body) throws Exception;
  }

  // AZURE KEY VAULT

  private static final String AZURE_API = "api-version=7.4";

  /** An access token for Key Vault: the managed identity of Functions and App Service, a workload identity, a client secret, then the VM's identity. */
  static Cached<String> azureAccessToken(final Seams seams, final String resource) {
    return new Cached<>(
        () -> {
          String client = seams.env.apply("AZURE_CLIENT_ID");
          String endpoint = seams.env.apply("IDENTITY_ENDPOINT");
          String identityHeader = seams.env.apply("IDENTITY_HEADER");
          if (endpoint != null && identityHeader != null) {
            String url = endpoint + "?api-version=2019-08-01&resource=" + encodeComponent(resource) + (client == null ? "" : "&client_id=" + encodeComponent(client));
            return azureToken(json(seams.fetch.fetch("GET", url, headers("X-IDENTITY-HEADER", identityHeader), null, Duration.ofSeconds(5)), "the Azure managed identity"), seams);
          }
          String tenant = seams.env.apply("AZURE_TENANT_ID");
          String federated = seams.env.apply("AZURE_FEDERATED_TOKEN_FILE");
          String clientSecret = seams.env.apply("AZURE_CLIENT_SECRET");
          if (tenant != null && client != null && (federated != null || clientSecret != null)) {
            StringBuilder form = new StringBuilder();
            form.append("grant_type=client_credentials&client_id=").append(formEncode(client)).append("&scope=").append(formEncode(resource + "/.default"));
            if (federated != null) {
              form.append("&client_assertion_type=").append(formEncode("urn:ietf:params:oauth:client-assertion-type:jwt-bearer"));
              form.append("&client_assertion=").append(formEncode(TextRules.jsTrim(seams.readFile.apply(federated))));
            } else {
              form.append("&client_secret=").append(formEncode(clientSecret));
            }
            String authority = seams.env.apply("AZURE_AUTHORITY_HOST");
            String url = (authority != null ? authority : "https://login.microsoftonline.com") + "/" + encodeComponent(tenant) + "/oauth2/v2.0/token";
            return azureToken(json(seams.fetch.fetch("POST", url, headers("Content-Type", "application/x-www-form-urlencoded"), Bytes.utf8(form.toString()), Duration.ofSeconds(10)), "Azure sign-in"), seams);
          }
          String url = "http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=" + encodeComponent(resource) + (client == null ? "" : "&client_id=" + encodeComponent(client));
          return azureToken(json(seams.fetch.fetch("GET", url, headers("Metadata", "true"), null, Duration.ofSeconds(5)), "the Azure managed identity"), seams);
        },
        seams.now,
        120_000);
  }

  private static String formEncode(String text) {
    try {
      return java.net.URLEncoder.encode(text, "UTF-8");
    } catch (java.io.UnsupportedEncodingException e) {
      throw new IllegalStateException(e);
    }
  }

  private static Expiring<String> azureToken(Map<String, @Nullable Object> answer, Seams seams) throws VaultException {
    if (!(answer.get("access_token") instanceof String)) throw new VaultException("Azure sign-in returned no access token");
    long on = seconds(answer.get("expires_on"), 0);
    long within = seconds(answer.get("expires_in"), 0);
    long expires = on > 0 ? on * 1000 : seams.now.getAsLong() + (within > 0 ? within : 3600) * 1000;
    return new Expiring<>((String) answer.get("access_token"), expires);
  }

  private static byte[] coordinate(@Nullable Object text) throws VaultException {
    byte[] bytes = fromBase64Url(text);
    if (bytes.length > 32) throw new VaultException("the Azure key's public key can't be read");
    byte[] out = new byte[32];
    System.arraycopy(bytes, 0, out, 32 - bytes.length, bytes.length);
    return out;
  }

  static SigningKey azureKeyVaultKey(Map<String, @Nullable Object> reference, SigningKeyRole role, final Seams seams, final Cached<String> accessToken) throws Exception {
    final String base = reference.get("vaultUrl") + "/keys/" + reference.get("name") + "/" + reference.get("version");
    Map<String, @Nullable Object> info = json(seams.fetch.fetch("GET", base + "?" + AZURE_API, headers("Authorization", "Bearer " + accessToken.get(), "Content-Type", "application/json"), null, Duration.ofSeconds(10)), "Azure Key Vault");
    Map<String, @Nullable Object> key = Js.isObject(info.get("key")) ? Js.object(info.get("key")) : new LinkedHashMap<String, @Nullable Object>();
    if ((!"EC".equals(key.get("kty")) && !"EC-HSM".equals(key.get("kty"))) || !"P-256".equals(key.get("crv"))) throw new VaultException("the Azure Key Vault key must be an EC key on the curve P-256");
    byte[] publicBytes = Bytes.concat(coordinate(key.get("x")), coordinate(key.get("y")));
    return vaultKey(
        "azure-kv",
        role,
        KeyAlgorithm.P256,
        publicBytes,
        digest -> {
          Map<String, @Nullable Object> body = new LinkedHashMap<>();
          body.put("alg", "ES256");
          body.put("value", Bytes.base64UrlEncode(digest));
          Map<String, @Nullable Object> answer =
              json(seams.fetch.fetch("POST", base + "/sign?" + AZURE_API, headers("Authorization", "Bearer " + accessToken.get(), "Content-Type", "application/json"), Json.bytes(body), Duration.ofSeconds(10)), "Azure Key Vault");
          return fromBase64Url(answer.get("value"));
        },
        false);
  }

  // THE RESOLVER

  /**
   * Turns references into keys that sign inside the vault, signing in with what the process runs as. One sign-in per
   * vault (and per AWS region, per Azure resource), shared by every key of this resolver.
   */
  public static VaultResolver resolver(HttpFetch fetch, Function<String, @Nullable String> env, @Nullable LongSupplier now, @Nullable Function<String, String> readFile) {
    final Seams seams = new Seams(fetch, env, now, readFile);
    final Map<String, Object> signIns = new ConcurrentHashMap<>();
    return (text, role) -> {
      Map<String, @Nullable Object> reference = readReference(text);
      if (reference == null) {
        throw new VaultException("the key vault reference is not written correctly (gcp-kms://projects/…/cryptoKeys/…, aws-kms://<key ARN>, azure-kv://<vault>/keys/<name>/<version>)");
      }
      String vault = (String) reference.get("vault");
      if (vault.equals("gcp-kms")) {
        @SuppressWarnings("unchecked")
        Cached<String> token = (Cached<String>) signIns.computeIfAbsent("gcp", k -> gcpAccessToken(seams));
        return gcpKmsKey((String) reference.get("name"), role, seams, token);
      }
      if (vault.equals("aws-kms")) {
        @SuppressWarnings("unchecked")
        Cached<AwsCredentials> credentials = (Cached<AwsCredentials>) signIns.computeIfAbsent("aws:" + reference.get("region"), k -> awsCredentials(seams, (String) reference.get("region")));
        return awsKmsKey(reference, role, seams, credentials::get);
      }
      String resource = Boolean.TRUE.equals(reference.get("managedHsm")) ? "https://managedhsm.azure.net" : "https://vault.azure.net";
      @SuppressWarnings("unchecked")
      Cached<String> token = (Cached<String>) signIns.computeIfAbsent("azure:" + resource, k -> azureAccessToken(seams, resource));
      return azureKeyVaultKey(reference, role, seams, token);
    };
  }
}
