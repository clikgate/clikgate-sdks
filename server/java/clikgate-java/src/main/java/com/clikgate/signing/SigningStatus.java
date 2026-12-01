package com.clikgate.signing;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** Which keys the signer has loaded (by key ID), where they came from and which rules apply. Never a key. */
public final class SigningStatus {
  /** One loaded key. */
  public static final class Key {
    private final String keyId;
    private final SigningKeyRole role;
    private final String algorithm;
    private final String source;
    private final boolean revoked;

    Key(String keyId, SigningKeyRole role, String algorithm, String source, boolean revoked) {
      this.keyId = keyId;
      this.role = role;
      this.algorithm = algorithm;
      this.source = source;
      this.revoked = revoked;
    }

    public String getKeyId() {
      return keyId;
    }

    public SigningKeyRole getRole() {
      return role;
    }

    /** {@code ed25519} or {@code p256}. */
    public String getAlgorithm() {
      return algorithm;
    }

    /** {@code secret key}, {@code gcp-kms}, {@code aws-kms} or {@code azure-kv}. */
    public String getSource() {
      return source;
    }

    public boolean isRevoked() {
      return revoked;
    }
  }

  private final List<Key> keys;
  private final String keysFrom;
  private final String mode;
  private final String rules;
  private final String rulesDigest;
  private final String tables;

  SigningStatus(List<Key> keys, String keysFrom, String mode, String rules, String rulesDigest, String tables) {
    this.tables = tables;
    this.keys = Collections.unmodifiableList(new ArrayList<>(keys));
    this.keysFrom = keysFrom;
    this.mode = mode;
    this.rules = rules;
    this.rulesDigest = rulesDigest;
  }

  public List<Key> getKeys() {
    return keys;
  }

  /** {@code code}, {@code the settings file} or {@code the environment}. */
  public String getKeysFrom() {
    return keysFrom;
  }

  /** {@code rules}, {@code approval} or {@code automatic}. */
  public String getMode() {
    return mode;
  }

  /** {@code built-in}, the settings file's path, or {@code code}. */
  public String getRules() {
    return rules;
  }

  /** {@code built-in}, or {@code sha256:<hex>} of the settings. */
  public String getRulesDigest() {
    return rulesDigest;
  }

  /** The Unicode version and the version of the tables the text rules use, such as {@code 18.0.0-1}. */
  public String getTables() {
    return tables;
  }

  public Map<String, @Nullable Object> toMap() {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    List<Object> list = new ArrayList<>();
    for (Key key : keys) {
      Map<String, @Nullable Object> one = new LinkedHashMap<>();
      one.put("key_id", key.keyId);
      one.put("role", key.role.wire());
      one.put("algorithm", key.algorithm);
      one.put("source", key.source);
      one.put("revoked", key.revoked);
      list.add(one);
    }
    out.put("keys", list);
    out.put("keys_from", keysFrom);
    out.put("mode", mode);
    out.put("rules", rules);
    out.put("rules_digest", rulesDigest);
    out.put("tables", tables);
    return out;
  }
}
