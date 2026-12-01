package com.clikgate.signing;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** A key vault that answers what one exchange of vaults.json says, for the real adapters to talk to. */
final class FakeVault {
  private final Map<String, @Nullable Object> exchange;
  @Nullable String signUrl;
  @Nullable Object signBody;

  FakeVault(Map<String, @Nullable Object> exchange) {
    this.exchange = exchange;
  }

  private byte[] spki(SigningPublicKey key) {
    byte[] prefix = key.getAlgorithm() == KeyAlgorithm.ED25519 ? Bytes.hexDecode("302a300506032b6570032100") : Crypto.P256_SPKI;
    return Bytes.concat(prefix, key.getBytes());
  }

  private HttpFetch.Response answer(Object body) {
    return new HttpFetch.Response(200, Collections.<String, String>emptyMap(), Json.bytes(body));
  }

  SigningKey key() throws Exception {
    final String algorithm = (String) exchange.get("algorithm");
    final SigningPublicKey publicKey = Vectors.key(algorithm.equals("ed25519") ? "ed25519 live key 1" : "p256 live key 1").publicKey();
    final Object signResponse = exchange.get("sign_response");
    String vault = (String) exchange.get("vault");
    HttpFetch fetch =
        (method, url, headers, body, timeout) -> {
          if (method.equals("POST") && (url.endsWith(":asymmetricSign") || url.contains("/sign?") || "TrentService.Sign".equals(headers.get("x-amz-target")))) {
            signUrl = url;
            Map<String, @Nullable Object> parsed = Js.object(Json.parse(new String(body == null ? new byte[0] : body, StandardCharsets.UTF_8)));
            signBody = parsed;
            return answer(signResponse);
          }
          if (url.endsWith("/publicKey")) {
            Map<String, @Nullable Object> out = new LinkedHashMap<>();
            out.put("algorithm", algorithm.equals("ed25519") ? "EC_SIGN_ED25519" : "EC_SIGN_P256_SHA256");
            out.put("pem", "-----BEGIN PUBLIC KEY-----\n" + Base64.getEncoder().encodeToString(spki(publicKey)) + "\n-----END PUBLIC KEY-----\n");
            return answer(out);
          }
          if ("TrentService.GetPublicKey".equals(headers.get("x-amz-target"))) {
            if (!headers.containsKey("authorization") || !headers.get("authorization").startsWith("AWS4-HMAC-SHA256 Credential=AKIDTEST/")) throw new IllegalStateException("unsigned");
            Map<String, @Nullable Object> out = new LinkedHashMap<>();
            out.put("KeySpec", algorithm.equals("ed25519") ? "ECC_NIST_EDWARDS25519" : "ECC_NIST_P256");
            out.put("KeyUsage", "SIGN_VERIFY");
            out.put("PublicKey", Base64.getEncoder().encodeToString(spki(publicKey)));
            return answer(out);
          }
          if (method.equals("GET") && url.contains("/keys/")) {
            Map<String, @Nullable Object> key = new LinkedHashMap<>();
            key.put("kty", "EC");
            key.put("crv", "P-256");
            byte[] xy = publicKey.getBytes();
            key.put("x", Bytes.base64UrlEncode(Bytes.slice(xy, 0, 32)));
            key.put("y", Bytes.base64UrlEncode(Bytes.slice(xy, 32, 64)));
            Map<String, @Nullable Object> out = new LinkedHashMap<>();
            out.put("key", key);
            return answer(out);
          }
          return new HttpFetch.Response(404, Collections.<String, String>emptyMap(), new byte[0]);
        };
    Vaults.Seams seams = new Vaults.Seams(fetch, name -> null, () -> 1796083260000L, null);
    Vaults.Cached<String> token = new Vaults.Cached<>(() -> new Vaults.Expiring<>("test-token", Long.MAX_VALUE), () -> 0L, 0);
    if (vault.equals("gcp-kms")) {
      Map<String, @Nullable Object> reference = Vaults.readReference("gcp-kms://projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live");
      return Vaults.gcpKmsKey((String) reference.get("name"), SigningKeyRole.LIVE, seams, token);
    }
    if (vault.equals("aws-kms")) {
      Map<String, @Nullable Object> reference = Vaults.readReference("aws-kms://eu-west-1/1234abcd-12ab-34cd-56ef-1234567890ab");
      return Vaults.awsKmsKey(reference, SigningKeyRole.LIVE, seams, () -> new Vaults.AwsCredentials("AKIDTEST", "secret-for-tests", null));
    }
    Map<String, @Nullable Object> reference = Vaults.readReference("azure-kv://payease.vault.azure.net/keys/clikgate-live/0123456789abcdef0123456789abcdef");
    return Vaults.azureKeyVaultKey(reference, SigningKeyRole.LIVE, seams, token);
  }
}
