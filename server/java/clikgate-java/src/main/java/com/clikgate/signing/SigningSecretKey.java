package com.clikgate.signing;

import java.util.Arrays;
import org.jspecify.annotations.Nullable;

/** A secret signing key held in memory. {@link #toString()} never shows it, and it has no bean property that holds it. */
public final class SigningSecretKey {
  private final SigningKeyRole role;
  private final KeyAlgorithm algorithm;
  private final byte[] bytes;

  SigningSecretKey(SigningKeyRole role, KeyAlgorithm algorithm, byte[] bytes) {
    this.role = role;
    this.algorithm = algorithm;
    this.bytes = bytes.clone();
  }

  public SigningKeyRole getRole() {
    return role;
  }

  public KeyAlgorithm getAlgorithm() {
    return algorithm;
  }

  /**
   * Ed25519: the 32-byte seed. P-256: the private scalar, 32 bytes, big-endian. A copy. Not named as a bean property, so
   * a serialiser (Jackson, Gson) or a debugger's property view never writes the key out.
   */
  public byte[] secretBytes() {
    return bytes.clone();
  }

  byte[] bytes() {
    return bytes;
  }

  @Override
  public boolean equals(@Nullable Object other) {
    if (!(other instanceof SigningSecretKey)) return false;
    SigningSecretKey that = (SigningSecretKey) other;
    return role == that.role && algorithm == that.algorithm && Arrays.equals(bytes, that.bytes);
  }

  @Override
  public int hashCode() {
    return Arrays.hashCode(bytes);
  }

  @Override
  public String toString() {
    return "SigningSecretKey(" + role.wire() + ", " + algorithm.wire() + ")";
  }
}
