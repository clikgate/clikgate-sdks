package com.clikgate.signing;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The conformance vectors of message signing, and the vector keys. */
final class Vectors {
  private Vectors() {}

  static final File DIR = new File("../../conformance/vectors/signing");

  static Map<String, @Nullable Object> load(String name) {
    try {
      return Js.object(Json.parse(Files.readAllBytes(new File(DIR, name).toPath())));
    } catch (IOException e) {
      throw new IllegalStateException("can't read the vector file " + name, e);
    }
  }

  static byte[] fileBytes(String name) {
    try {
      return Files.readAllBytes(new File(DIR, name).toPath());
    } catch (IOException e) {
      throw new IllegalStateException(e);
    }
  }

  static List<Map<String, @Nullable Object>> list(Map<String, @Nullable Object> file, String key) {
    List<Map<String, @Nullable Object>> out = new ArrayList<>();
    for (Object item : Js.array(file.get(key))) out.add(Js.object(item));
    return out;
  }

  static List<String> strings(@Nullable Object value) {
    List<String> out = new ArrayList<>();
    if (value != null) {
      for (Object item : Js.array(value)) out.add((String) item);
    }
    return out;
  }

  static String join(@Nullable Object parts) {
    return String.join("", strings(parts));
  }

  static byte[] hex(String text) {
    byte[] out = Bytes.hexDecode(text);
    if (out == null) throw new IllegalArgumentException("not hex");
    return out;
  }

  /** A vector key: its secret, its public key and a signing key. */
  static final class Key {
    final String name;
    final SigningSecretKey secret;
    final String secretText;
    final SigningKey signingKey;

    Key(String name, SigningSecretKey secret, String secretText, SigningKey signingKey) {
      this.name = name;
      this.secret = secret;
      this.secretText = secretText;
      this.signingKey = signingKey;
    }

    SigningPublicKey publicKey() {
      return signingKey.publicKey();
    }
  }

  private static @Nullable Map<String, Key> keys;

  static synchronized Map<String, Key> keys() {
    if (keys == null) {
      Map<String, Key> out = new LinkedHashMap<>();
      for (Map<String, @Nullable Object> item : list(load("keys.json"), "keys")) {
        SigningSecretKey secret = SigningKeys.makeSecretKey(role((String) item.get("role")), algorithm((String) item.get("algorithm")), hex((String) item.get("secret_hex")));
        String name = (String) item.get("name");
        out.put(name, new Key(name, secret, join(item.get("secret_parts")), SigningKeys.localSigningKey(secret)));
      }
      keys = out;
    }
    return keys;
  }

  static Key key(String name) {
    Key found = keys().get(name);
    if (found == null) throw new IllegalArgumentException("no vector key " + name);
    return found;
  }

  static List<SigningKey> pick(@Nullable Object names) {
    List<SigningKey> out = new ArrayList<>();
    for (String name : strings(names)) out.add(key(name).signingKey);
    return out;
  }

  static SigningKeyRole role(String wire) {
    SigningKeyRole role = SigningKeyRole.fromWire(wire);
    if (role == null) throw new IllegalArgumentException(wire);
    return role;
  }

  static KeyAlgorithm algorithm(String wire) {
    return wire.equals("ed25519") ? KeyAlgorithm.ED25519 : KeyAlgorithm.P256;
  }

  /** {"$decimal": "1.5"} back to the number it stands for. */
  static @Nullable Object decode(@Nullable Object value) {
    if (Js.isArray(value)) {
      List<@Nullable Object> out = new ArrayList<>();
      for (Object item : Js.array(value)) out.add(decode(item));
      return out;
    }
    if (Js.isObject(value)) {
      Map<String, @Nullable Object> map = Js.object(value);
      if (map.get("$decimal") instanceof String) return Double.parseDouble((String) map.get("$decimal"));
      Map<String, @Nullable Object> out = new LinkedHashMap<>();
      for (Map.Entry<String, @Nullable Object> e : map.entrySet()) out.put(e.getKey(), decode(e.getValue()));
      return out;
    }
    return value;
  }

  /** Deep equality of JSON values; numbers compare by value, object keys in any order. */
  static boolean same(@Nullable Object a, @Nullable Object b) {
    if (a == null || b == null) return a == b;
    if (a instanceof Number && b instanceof Number) return ((Number) a).doubleValue() == ((Number) b).doubleValue();
    if (a instanceof Map && b instanceof Map) {
      Map<?, ?> x = (Map<?, ?>) a;
      Map<?, ?> y = (Map<?, ?>) b;
      if (!x.keySet().equals(y.keySet())) return false;
      for (Object key : x.keySet()) {
        if (!same(x.get(key), y.get(key))) return false;
      }
      return true;
    }
    if (a instanceof List && b instanceof List) {
      List<?> x = (List<?>) a;
      List<?> y = (List<?>) b;
      if (x.size() != y.size()) return false;
      for (int i = 0; i < x.size(); i++) {
        if (!same(x.get(i), y.get(i))) return false;
      }
      return true;
    }
    return a.equals(b);
  }
}
