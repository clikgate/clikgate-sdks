package com.clikgate.signing;

import java.security.GeneralSecurityException;
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters;
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters;
import org.bouncycastle.crypto.signers.Ed25519Signer;

/**
 * Ed25519 from Bouncy Castle, for Java 8 to 14 (the JDK has Ed25519 from Java 15). Loaded only when the JDK has none
 * and Bouncy Castle is on the classpath; the SDK never requires it.
 */
final class BouncyCastleEd25519 implements Crypto.Ed25519 {
  @Override
  public String name() {
    return "bouncy-castle";
  }

  @Override
  public byte[] publicKey(byte[] seed) throws GeneralSecurityException {
    try {
      return new Ed25519PrivateKeyParameters(seed, 0).generatePublicKey().getEncoded();
    } catch (RuntimeException e) {
      throw new GeneralSecurityException("the Ed25519 public key could not be derived", e);
    }
  }

  @Override
  public byte[] sign(byte[] seed, byte[] message) throws GeneralSecurityException {
    try {
      Ed25519Signer signer = new Ed25519Signer();
      signer.init(true, new Ed25519PrivateKeyParameters(seed, 0));
      signer.update(message, 0, message.length);
      return signer.generateSignature();
    } catch (RuntimeException e) {
      throw new GeneralSecurityException("Ed25519 signing failed", e);
    }
  }

  @Override
  public boolean verify(byte[] publicKey, byte[] message, byte[] signature) {
    try {
      if (publicKey.length != 32 || signature.length != 64) return false;
      Ed25519Signer verifier = new Ed25519Signer();
      verifier.init(false, new Ed25519PublicKeyParameters(publicKey, 0));
      verifier.update(message, 0, message.length);
      return verifier.verifySignature(signature);
    } catch (RuntimeException e) {
      return false;
    }
  }
}
