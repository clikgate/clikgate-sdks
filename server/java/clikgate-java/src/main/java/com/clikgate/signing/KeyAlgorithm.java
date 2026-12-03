package com.clikgate.signing;

/** {@code ED25519}: Ed25519 (RFC 8032). {@code P256}: ECDSA on NIST P-256 with SHA-256. */
public enum KeyAlgorithm {
  ED25519("ed25519", 1, 32, 32),
  P256("p256", 2, 32, 64);

  private final String wire;
  final int id;
  final int secretBytes;
  final int publicBytes;

  KeyAlgorithm(String wire, int id, int secretBytes, int publicBytes) {
    this.wire = wire;
    this.id = id;
    this.secretBytes = secretBytes;
    this.publicBytes = publicBytes;
  }

  /** {@code ed25519} or {@code p256}. */
  public String wire() {
    return wire;
  }

  static KeyAlgorithm byId(int id) {
    for (KeyAlgorithm algorithm : values()) {
      if (algorithm.id == id) return algorithm;
    }
    return null;
  }
}
