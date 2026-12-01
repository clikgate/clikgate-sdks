package com.clikgate.signing;

import java.math.BigInteger;
import java.security.GeneralSecurityException;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Signing keys as text: {@code cgsk_<role>_…} for a secret key, {@code cgpk_<role>_…} for a public key, each with
 * its algorithm and a checksum inside, plus the key ID every signature names.
 */
public final class SigningKeys {
  private static final int CHECKSUM_BYTES = 4;
  private static final int KEY_ID_BYTES = 10;
  private static final Pattern TEXT = Pattern.compile("cg(sk|pk)_(live|backup|test)_([a-z2-7]+)");

  private SigningKeys() {}

  private static byte[] checksum(String prefix, int algorithm, byte[] key) {
    return Bytes.slice(Bytes.sha256(Bytes.utf8(prefix), new byte[] {(byte) algorithm}, key), 0, CHECKSUM_BYTES);
  }

  private static String format(String kind, SigningKeyRole role, KeyAlgorithm algorithm, byte[] key) {
    String prefix = "cg" + kind + "_" + role.wire() + "_";
    return prefix + Bytes.base32Encode(Bytes.concat(new byte[] {(byte) algorithm.id}, key, checksum(prefix, algorithm.id, key)));
  }

  private static final class Parsed {
    final SigningKeyRole role;
    final KeyAlgorithm algorithm;
    final byte[] bytes;

    Parsed(SigningKeyRole role, KeyAlgorithm algorithm, byte[] bytes) {
      this.role = role;
      this.algorithm = algorithm;
      this.bytes = bytes;
    }
  }

  private static Parsed parse(String text, String kind) {
    String what = kind.equals("sk") ? "secret" : "public";
    Matcher match = TEXT.matcher(text);
    if (!match.matches()) {
      throw new KeyException("not_a_key", "Not a Clikgate signing key: a " + what + " key starts with cg" + kind + "_live_, cg" + kind + "_backup_ or cg" + kind + "_test_.");
    }
    if (!match.group(1).equals(kind)) {
      if (kind.equals("sk")) throw new KeyException("secret_key_expected", "This is a public key (cgpk_). A secret key (cgsk_) is needed here.");
      throw new KeyException("public_key_expected", "This is a secret key (cgsk_). Use the public key (cgpk_) here, and keep the secret key out of it.");
    }
    SigningKeyRole role = SigningKeyRole.fromWire(match.group(2));
    byte[] body = Bytes.base32Decode(match.group(3));
    if (role == null || body == null || body.length < 1 + CHECKSUM_BYTES) {
      throw new KeyException("invalid_encoding", "The " + what + " key isn't complete or has a character changed.");
    }
    int id = body[0] & 0xff;
    byte[] key = Bytes.slice(body, 1, body.length - CHECKSUM_BYTES);
    byte[] expected = checksum("cg" + kind + "_" + role.wire() + "_", id, key);
    if (!Bytes.constantTimeEqual(expected, Bytes.slice(body, body.length - CHECKSUM_BYTES, body.length))) {
      throw new KeyException("invalid_checksum", "The " + what + " key has a typing or copying mistake in it (its checksum doesn't match).");
    }
    KeyAlgorithm algorithm = KeyAlgorithm.byId(id);
    if (algorithm == null) throw new KeyException("unknown_algorithm", "The " + what + " key uses an algorithm this version doesn't know. Update the Clikgate SDK.");
    if (key.length != (kind.equals("sk") ? algorithm.secretBytes : algorithm.publicBytes)) {
      throw new KeyException("invalid_length", "The " + what + " key has the wrong length for its algorithm.");
    }
    return new Parsed(role, algorithm, key);
  }

  /** The key ID of a public key: the first 10 bytes of SHA-256(algorithm byte, public key bytes), in base32. */
  public static String keyId(KeyAlgorithm algorithm, byte[] publicBytes) {
    return Bytes.base32Encode(Bytes.slice(Bytes.sha256(new byte[] {(byte) algorithm.id}, publicBytes), 0, KEY_ID_BYTES));
  }

  /** Builds a public key from its parts. Throws {@link KeyException} when the bytes can't be a key of that algorithm. */
  public static SigningPublicKey makePublicKey(SigningKeyRole role, KeyAlgorithm algorithm, byte[] bytes) {
    if (bytes.length != algorithm.publicBytes) throw new KeyException("invalid_length", "The public key has the wrong length for its algorithm.");
    if (algorithm == KeyAlgorithm.P256 && !Crypto.onCurve(bytes)) throw new KeyException("invalid_key", "The public key is not a valid key for its algorithm.");
    byte[] copy = bytes.clone();
    return new SigningPublicKey(role, algorithm, copy, keyId(algorithm, copy), format("pk", role, algorithm, copy));
  }

  /** Reads {@code cgpk_<role>_…}. Throws {@link KeyException}. */
  public static SigningPublicKey parsePublicKey(String text) {
    Parsed parsed = parse(text, "pk");
    return makePublicKey(parsed.role, parsed.algorithm, parsed.bytes);
  }

  private static void checkSecret(KeyAlgorithm algorithm, byte[] bytes) {
    if (bytes.length != algorithm.secretBytes) throw new KeyException("invalid_length", "The secret key has the wrong length for its algorithm.");
    if (algorithm == KeyAlgorithm.P256) {
      BigInteger scalar = new BigInteger(1, bytes);
      if (scalar.signum() == 0 || scalar.compareTo(Crypto.P256_ORDER) >= 0) throw new KeyException("invalid_key", "The secret key is not a valid key for its algorithm.");
    }
  }

  /** Builds a secret key from its parts. Throws {@link KeyException}. */
  public static SigningSecretKey makeSecretKey(SigningKeyRole role, KeyAlgorithm algorithm, byte[] bytes) {
    checkSecret(algorithm, bytes);
    return new SigningSecretKey(role, algorithm, bytes);
  }

  /** Reads {@code cgsk_<role>_…}. Throws {@link KeyException}; the message never contains the key. */
  public static SigningSecretKey parseSecretKey(String text) {
    Parsed parsed = parse(text, "sk");
    return makeSecretKey(parsed.role, parsed.algorithm, parsed.bytes);
  }

  /** {@code cgsk_<role>_…} for a secret key. */
  public static String formatSecretKey(SigningSecretKey key) {
    checkSecret(key.getAlgorithm(), key.bytes());
    return format("sk", key.getRole(), key.getAlgorithm(), key.bytes());
  }

  /**
   * The public key of a secret key, with the same role. Throws {@link IllegalStateException} when this JVM has no
   * provider for the key's algorithm.
   */
  public static SigningPublicKey publicKeyOf(SigningSecretKey key) {
    checkSecret(key.getAlgorithm(), key.bytes());
    try {
      if (key.getAlgorithm() == KeyAlgorithm.P256) return makePublicKey(key.getRole(), KeyAlgorithm.P256, Crypto.p256Public(key.bytes()));
      Crypto.Ed25519 engine = Crypto.ed25519();
      if (engine == null) throw new IllegalStateException(Crypto.ED25519_MISSING);
      return makePublicKey(key.getRole(), KeyAlgorithm.ED25519, engine.publicKey(key.bytes()));
    } catch (GeneralSecurityException e) {
      throw new IllegalStateException("The signing key can't be used on this JVM: " + e.getMessage(), e);
    }
  }

  /** ECDSA signatures have two valid forms; signers write the one with the smaller S. */
  public static byte[] lowS(byte[] signature) {
    if (signature.length != 64) throw new KeyException("invalid_length", "An ECDSA P-256 signature is 64 bytes.");
    BigInteger s = new BigInteger(1, Bytes.slice(signature, 32, 64));
    if (s.compareTo(Crypto.P256_ORDER.shiftRight(1)) <= 0) return signature.clone();
    byte[] out = signature.clone();
    System.arraycopy(Crypto.fixed(Crypto.P256_ORDER.subtract(s)), 0, out, 32, 32);
    return out;
  }

  /**
   * A {@link SigningKey} for a secret key held in memory. Throws {@link IllegalStateException} when this JVM has no
   * provider for the key's algorithm (Ed25519 before Java 15 without Bouncy Castle).
   */
  public static SigningKey localSigningKey(SigningSecretKey key) {
    final SigningPublicKey publicKey = publicKeyOf(key);
    final byte[] secret = key.bytes().clone();
    final KeyAlgorithm algorithm = key.getAlgorithm();
    final Crypto.Ed25519 engine = algorithm == KeyAlgorithm.ED25519 ? Crypto.ed25519() : null;
    return new SigningKey() {
      @Override
      public SigningPublicKey publicKey() {
        return publicKey;
      }

      @Override
      public String source() {
        return "secret key";
      }

      @Override
      public byte[] sign(byte[] input) throws GeneralSecurityException {
        if (algorithm == KeyAlgorithm.ED25519) {
          if (engine == null) throw new GeneralSecurityException(Crypto.ED25519_MISSING);
          return engine.sign(secret, input);
        }
        return Crypto.p256Sign(secret, input);
      }

      @Override
      public String toString() {
        return "SigningKey(" + publicKey.getKeyId() + ", secret key)";
      }
    };
  }

  /** True when this JVM can sign with keys of the algorithm. */
  public static boolean available(KeyAlgorithm algorithm) {
    return algorithm == KeyAlgorithm.P256 ? Crypto.p256Available() : Crypto.ed25519() != null;
  }
}
