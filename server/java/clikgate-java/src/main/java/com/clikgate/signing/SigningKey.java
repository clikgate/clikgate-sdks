package com.clikgate.signing;

/**
 * Something that signs with one key: a secret key held in memory, or a key that stays inside a key vault.
 * {@link #sign} takes the signing input and returns the 64-byte signature: Ed25519 over the input, or ECDSA P-256
 * over its SHA-256 as R then S, with the smaller S.
 */
public interface SigningKey {
  SigningPublicKey publicKey();

  /** Where the key lives, for the start-up line: {@code secret key}, {@code gcp-kms}, {@code aws-kms}, {@code azure-kv}. */
  String source();

  /** Signs the signing input. Throws when the key can't sign (a key vault that is down). */
  byte[] sign(byte[] input) throws Exception;
}
