package com.clikgate.signing;

import java.util.Arrays;
import org.jspecify.annotations.Nullable;

/** A public signing key: its role, algorithm, bytes, key ID and {@code cgpk_…} text. Not secret. */
public final class SigningPublicKey {
  private final SigningKeyRole role;
  private final KeyAlgorithm algorithm;
  private final byte[] bytes;
  private final String keyId;
  private final String text;

  SigningPublicKey(SigningKeyRole role, KeyAlgorithm algorithm, byte[] bytes, String keyId, String text) {
    this.role = role;
    this.algorithm = algorithm;
    this.bytes = bytes.clone();
    this.keyId = keyId;
    this.text = text;
  }

  public SigningKeyRole getRole() {
    return role;
  }

  public KeyAlgorithm getAlgorithm() {
    return algorithm;
  }

  /** Ed25519: the 32-byte public key. P-256: X then Y, 32 bytes each, big-endian. */
  public byte[] getBytes() {
    return bytes.clone();
  }

  byte[] bytes() {
    return bytes;
  }

  /** The key ID: 16 characters, the same for this key whatever its role. */
  public String getKeyId() {
    return keyId;
  }

  /** {@code cgpk_<role>_…} */
  public String getText() {
    return text;
  }

  @Override
  public boolean equals(@Nullable Object other) {
    if (!(other instanceof SigningPublicKey)) return false;
    SigningPublicKey that = (SigningPublicKey) other;
    return role == that.role && algorithm == that.algorithm && Arrays.equals(bytes, that.bytes);
  }

  @Override
  public int hashCode() {
    return Arrays.hashCode(bytes) * 31 + role.hashCode();
  }

  @Override
  public String toString() {
    return text;
  }
}
