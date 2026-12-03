package com.clikgate.signing;

import java.math.BigInteger;
import java.security.AlgorithmParameters;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPrivateKeySpec;
import java.security.spec.ECPublicKeySpec;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import javax.crypto.KeyAgreement;
import org.jspecify.annotations.Nullable;

/**
 * The signing primitives, from the platform's own audited providers: ECDSA P-256 and SHA-256 from the JDK (Java 8+),
 * Ed25519 from the JDK on Java 15 and later, and on Java 8 to 14 from Bouncy Castle when it is on the classpath. Nothing
 * here is a hand-written signer; the only arithmetic done here is on public values (the curve equation, to check a
 * public key and to recover Y from the X that the JDK's own ECDH returns).
 */
final class Crypto {
  private Crypto() {}

  /** The order of the P-256 group. */
  static final BigInteger P256_ORDER = new BigInteger("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551", 16);

  private static final BigInteger P256_P = new BigInteger("ffffffff00000001000000000000000000000000ffffffffffffffffffffffff", 16);
  private static final BigInteger P256_B = new BigInteger("5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b", 16);
  private static final byte[] ED25519_SPKI = Bytes.hexDecode("302a300506032b6570032100");
  private static final byte[] ED25519_PKCS8 = Bytes.hexDecode("302e020100300506032b657004220420");
  static final byte[] P256_SPKI = Bytes.hexDecode("3059301306072a8648ce3d020106082a8648ce3d03010703420004");

  /** Ed25519, from one provider. */
  interface Ed25519 {
    String name();

    byte[] publicKey(byte[] seed) throws GeneralSecurityException;

    byte[] sign(byte[] seed, byte[] message) throws GeneralSecurityException;

    boolean verify(byte[] publicKey, byte[] message, byte[] signature);
  }

  private static volatile @Nullable Ed25519 ed25519;

  /** The Ed25519 provider of this JVM: the JDK's (Java 15+), else Bouncy Castle's. Null when there is neither. */
  static @Nullable Ed25519 ed25519() {
    Ed25519 found = ed25519;
    if (found != null) return found;
    if (JdkEd25519.available()) found = new JdkEd25519();
    else if (bouncyCastleAvailable()) found = new BouncyCastleEd25519();
    ed25519 = found;
    return found;
  }

  static boolean bouncyCastleAvailable() {
    try {
      Class.forName("org.bouncycastle.crypto.signers.Ed25519Signer", false, Crypto.class.getClassLoader());
      return true;
    } catch (ClassNotFoundException | LinkageError e) {
      return false;
    }
  }

  /** What to install when Ed25519 isn't available. */
  static final String ED25519_MISSING =
      "Ed25519 signing keys need Java 15 or later, or Bouncy Castle (org.bouncycastle:bcprov-jdk18on) on the classpath";

  /** Ed25519 of the JDK, Java 15 and later. */
  static final class JdkEd25519 implements Ed25519 {
    static boolean available() {
      try {
        KeyFactory.getInstance("Ed25519");
        Signature.getInstance("Ed25519");
        return true;
      } catch (GeneralSecurityException e) {
        return false;
      }
    }

    @Override
    public String name() {
      return "jdk";
    }

    @Override
    public byte[] publicKey(byte[] seed) throws GeneralSecurityException {
      // The JDK makes the key pair of a seed only through its generator: given these exact 32 bytes as its randomness,
      // it derives the public key of this seed (RFC 8032, 5.1.5). The result is checked below by signing and verifying
      KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
      generator.initialize(255, new FixedRandom(seed));
      KeyPair pair = generator.generateKeyPair();
      byte[] encoded = pair.getPublic().getEncoded();
      byte[] out = Bytes.slice(encoded, encoded.length - 32, encoded.length);
      byte[] probe = Bytes.utf8("clikgate key check");
      if (!verify(out, probe, sign(seed, probe))) throw new GeneralSecurityException("the Ed25519 public key could not be derived");
      return out;
    }

    private static PrivateKey privateKey(byte[] seed) throws GeneralSecurityException {
      return KeyFactory.getInstance("Ed25519").generatePrivate(new PKCS8EncodedKeySpec(Bytes.concat(ED25519_PKCS8, seed)));
    }

    @Override
    public byte[] sign(byte[] seed, byte[] message) throws GeneralSecurityException {
      Signature signer = Signature.getInstance("Ed25519");
      signer.initSign(privateKey(seed));
      signer.update(message);
      return signer.sign();
    }

    @Override
    public boolean verify(byte[] publicKey, byte[] message, byte[] signature) {
      try {
        PublicKey key = KeyFactory.getInstance("Ed25519").generatePublic(new X509EncodedKeySpec(Bytes.concat(ED25519_SPKI, publicKey)));
        Signature verifier = Signature.getInstance("Ed25519");
        verifier.initVerify(key);
        verifier.update(message);
        return verifier.verify(signature);
      } catch (GeneralSecurityException | RuntimeException e) {
        return false;
      }
    }
  }

  /** A source of "randomness" that hands out one fixed seed: only for deriving an Ed25519 public key. */
  private static final class FixedRandom extends SecureRandom {
    private static final long serialVersionUID = 1L;
    private final byte[] seed;

    FixedRandom(byte[] seed) {
      this.seed = seed.clone();
    }

    @Override
    public void nextBytes(byte[] bytes) {
      if (bytes.length != seed.length) throw new IllegalStateException("unexpected request for " + bytes.length + " bytes");
      System.arraycopy(seed, 0, bytes, 0, seed.length);
    }
  }

  // P-256

  private static volatile @Nullable ECParameterSpec p256;

  static ECParameterSpec p256() throws GeneralSecurityException {
    ECParameterSpec found = p256;
    if (found == null) {
      AlgorithmParameters parameters = AlgorithmParameters.getInstance("EC");
      parameters.init(new ECGenParameterSpec("secp256r1"));
      found = parameters.getParameterSpec(ECParameterSpec.class);
      p256 = found;
    }
    return found;
  }

  static boolean p256Available() {
    try {
      p256();
      KeyFactory.getInstance("EC");
      Signature.getInstance("SHA256withECDSA");
      return true;
    } catch (GeneralSecurityException e) {
      return false;
    }
  }

  /** True when X, Y (32 bytes each) is a point on P-256. */
  static boolean onCurve(byte[] xy) {
    if (xy.length != 64) return false;
    BigInteger x = new BigInteger(1, Bytes.slice(xy, 0, 32));
    BigInteger y = new BigInteger(1, Bytes.slice(xy, 32, 64));
    if (x.compareTo(P256_P) >= 0 || y.compareTo(P256_P) >= 0) return false;
    return y.multiply(y).mod(P256_P).equals(rightSide(x));
  }

  private static BigInteger rightSide(BigInteger x) {
    return x.pow(3).subtract(x.multiply(BigInteger.valueOf(3))).add(P256_B).mod(P256_P);
  }

  static PrivateKey p256PrivateKey(byte[] scalar) throws GeneralSecurityException {
    return KeyFactory.getInstance("EC").generatePrivate(new ECPrivateKeySpec(new BigInteger(1, scalar), p256()));
  }

  static PublicKey p256PublicKey(byte[] xy) throws GeneralSecurityException {
    ECPoint point = new ECPoint(new BigInteger(1, Bytes.slice(xy, 0, 32)), new BigInteger(1, Bytes.slice(xy, 32, 64)));
    return KeyFactory.getInstance("EC").generatePublic(new ECPublicKeySpec(point, p256()));
  }

  /**
   * The public key of a P-256 scalar. The JDK computes d·G as an ECDH agreement with the generator, which gives X;
   * Y is one of the two roots of the curve equation, and the right one is the one that verifies a signature made with
   * the scalar.
   */
  static byte[] p256Public(byte[] scalar) throws GeneralSecurityException {
    ECParameterSpec spec = p256();
    KeyAgreement agreement = KeyAgreement.getInstance("ECDH");
    agreement.init(p256PrivateKey(scalar));
    PublicKey generator = KeyFactory.getInstance("EC").generatePublic(new ECPublicKeySpec(spec.getGenerator(), spec));
    agreement.doPhase(generator, true);
    byte[] secret = agreement.generateSecret();
    BigInteger x = new BigInteger(1, secret);
    BigInteger y = rightSide(x).modPow(P256_P.add(BigInteger.ONE).shiftRight(2), P256_P);
    byte[] probe = Bytes.utf8("clikgate key check");
    byte[] signature = p256Sign(scalar, probe);
    for (BigInteger candidate : new BigInteger[] {y, P256_P.subtract(y)}) {
      byte[] xy = Bytes.concat(fixed(x), fixed(candidate));
      if (onCurve(xy) && p256Verify(xy, probe, signature)) return xy;
    }
    throw new GeneralSecurityException("the P-256 public key could not be derived");
  }

  static byte[] fixed(BigInteger value) {
    byte[] raw = value.toByteArray();
    byte[] out = new byte[32];
    int from = Math.max(0, raw.length - 32);
    System.arraycopy(raw, from, out, 32 - (raw.length - from), raw.length - from);
    return out;
  }

  /** ECDSA P-256 over SHA-256 of the message, as R then S with the smaller S. */
  static byte[] p256Sign(byte[] scalar, byte[] message) throws GeneralSecurityException {
    Signature signer = Signature.getInstance("SHA256withECDSA");
    signer.initSign(p256PrivateKey(scalar));
    signer.update(message);
    byte[] raw = Signatures.ecdsaDerToRaw(signer.sign());
    if (raw == null) throw new GeneralSecurityException("the JDK returned an ECDSA signature that isn't strict DER");
    return SigningKeys.lowS(raw);
  }

  /** Verifies R then S (either S) over SHA-256 of the message. */
  static boolean p256Verify(byte[] xy, byte[] message, byte[] signature) {
    try {
      if (signature.length != 64) return false;
      Signature verifier = Signature.getInstance("SHA256withECDSA");
      verifier.initVerify(p256PublicKey(xy));
      verifier.update(message);
      return verifier.verify(Signatures.ecdsaRawToDer(signature));
    } catch (GeneralSecurityException | RuntimeException e) {
      return false;
    }
  }

  /** Reads an EC public key the JDK made back to X, Y. */
  static byte[] p256Bytes(ECPublicKey key) {
    return Bytes.concat(fixed(key.getW().getAffineX()), fixed(key.getW().getAffineY()));
  }
}
