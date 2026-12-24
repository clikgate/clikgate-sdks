package com.clikgate.signing;

import org.jspecify.annotations.Nullable;

/**
 * Signatures: what exactly is signed, and how a signature is checked. A key never signs a document directly. It signs
 * a short signing input that names the purpose, the key and the SHA-256 of the document:
 *
 * <pre>clikgate-signature-v1 LF purpose LF key ID LF SHA-256 of the document (64 lowercase hex) LF</pre>
 *
 * <p>Purposes: {@code inapp-message}, {@code revocation}, {@code approval}, {@code setup-check},
 * {@code inapp-settings}, {@code withdrawal}. A signature made for
 * one purpose never verifies for another.
 */
public final class Signatures {
  private static final String HEADER = "clikgate-signature-v1";

  private Signatures() {}

  /** The bytes a key signs for a document. */
  public static byte[] signingInput(String purpose, String keyId, byte[] document) {
    return Bytes.utf8(HEADER + "\n" + purpose + "\n" + keyId + "\n" + Bytes.hexEncode(Bytes.sha256(document)) + "\n");
  }

  /**
   * Signs a document for a purpose, and checks the signature with the key's public half before returning it (a key
   * vault that answers with something else never reaches a phone as "signed").
   */
  public static DocumentSignature sign(SigningKey key, String purpose, byte[] document) throws Exception {
    byte[] input = signingInput(purpose, key.publicKey().getKeyId(), document);
    byte[] bytes = key.sign(input);
    if (bytes == null || bytes.length != 64) throw new IllegalStateException("the key returned a signature that is not 64 bytes");
    if (!verifyBytes(key.publicKey(), input, bytes)) throw new IllegalStateException("the key returned a signature that does not verify with its own public key");
    return new DocumentSignature(key.publicKey().getKeyId(), Bytes.base64UrlEncode(bytes));
  }

  static boolean verifyBytes(SigningPublicKey key, byte[] input, byte[] signature) {
    if (signature.length != 64) return false;
    if (key.getAlgorithm() == KeyAlgorithm.P256) return Crypto.p256Verify(key.bytes(), input, signature);
    Crypto.Ed25519 engine = Crypto.ed25519();
    return engine != null && engine.verify(key.bytes(), input, signature);
  }

  /**
   * True only when {@code signature} is this key's signature of {@code document} for {@code purpose}. The key ID in
   * the signature must be the key's own. Never throws.
   */
  public static boolean verify(SigningPublicKey key, String purpose, byte[] document, @Nullable DocumentSignature signature) {
    if (signature == null || !signature.getKid().equals(key.getKeyId())) return false;
    byte[] bytes = Bytes.base64UrlDecode(signature.getSig());
    if (bytes == null) return false;
    return verifyBytes(key, signingInput(purpose, key.getKeyId(), document), bytes);
  }

  /**
   * An ECDSA signature from its DER form (a SEQUENCE of two INTEGERs, as key vaults return it) to R then S, 32 bytes
   * each. Strict DER only; null for anything else.
   */
  public static byte @Nullable [] ecdsaDerToRaw(byte[] der) {
    if (der.length < 8 || der.length > 72 || (der[0] & 0xff) != 0x30 || (der[1] & 0xff) != der.length - 2) return null;
    byte[] out = new byte[64];
    int at = 2;
    for (int part = 0; part < 2; part++) {
      if (at >= der.length || (der[at] & 0xff) != 0x02) return null;
      if (at + 1 >= der.length) return null;
      int length = der[at + 1] & 0xff;
      if (length < 1 || length > 33 || at + 2 + length > der.length) return null;
      int from = at + 2;
      int first = der[from] & 0xff;
      if (first >= 0x80) return null;
      int size = length;
      if (first == 0 && length > 1) {
        if ((der[from + 1] & 0xff) < 0x80) return null;
        from += 1;
        size -= 1;
      }
      if (size > 32) return null;
      System.arraycopy(der, from, out, part * 32 + 32 - size, size);
      at += 2 + length;
    }
    return at == der.length ? out : null;
  }

  /** R then S (64 bytes) to the DER form the JDK verifies. */
  public static byte[] ecdsaRawToDer(byte[] raw) {
    if (raw.length != 64) throw new IllegalArgumentException("an ECDSA P-256 signature is 64 bytes");
    byte[] r = integer(Bytes.slice(raw, 0, 32));
    byte[] s = integer(Bytes.slice(raw, 32, 64));
    byte[] out = new byte[2 + r.length + s.length];
    out[0] = 0x30;
    out[1] = (byte) (r.length + s.length);
    System.arraycopy(r, 0, out, 2, r.length);
    System.arraycopy(s, 0, out, 2 + r.length, s.length);
    return out;
  }

  private static byte[] integer(byte[] bytes) {
    int start = 0;
    while (start < bytes.length - 1 && bytes[start] == 0) start++;
    int pad = (bytes[start] & 0xff) >= 0x80 ? 1 : 0;
    byte[] out = new byte[2 + pad + bytes.length - start];
    out[0] = 0x02;
    out[1] = (byte) (pad + bytes.length - start);
    System.arraycopy(bytes, start, out, 2 + pad, bytes.length - start);
    return out;
  }
}
