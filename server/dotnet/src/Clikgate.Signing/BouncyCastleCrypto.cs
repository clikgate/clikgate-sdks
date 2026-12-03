using System;
using Org.BouncyCastle.Asn1.Nist;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;
using Org.BouncyCastle.Math;

namespace Clikgate.Signing;

/// <summary>
/// Ed25519 (and, where the platform's ECDsa can't derive it, the P-256 public key of a secret key) from Bouncy Castle.
/// The Clikgate client finds this class by itself when the package is installed; nothing to write.
/// </summary>
public sealed class BouncyCastleCrypto : ISigningCryptoProvider
{
    /// <inheritdoc/>
    public string Name => "bouncy-castle";

    /// <inheritdoc/>
    public byte[] Ed25519PublicKey(byte[] seed) => new Ed25519PrivateKeyParameters(seed, 0).GeneratePublicKey().GetEncoded();

    /// <inheritdoc/>
    public byte[] Ed25519Sign(byte[] seed, byte[] message)
    {
        var signer = new Ed25519Signer();
        signer.Init(true, new Ed25519PrivateKeyParameters(seed, 0));
        signer.BlockUpdate(message, 0, message.Length);
        return signer.GenerateSignature();
    }

    /// <inheritdoc/>
    public bool Ed25519Verify(byte[] publicKey, byte[] message, byte[] signature)
    {
        try
        {
            if (publicKey.Length != 32 || signature.Length != 64)
            {
                return false;
            }
            var verifier = new Ed25519Signer();
            verifier.Init(false, new Ed25519PublicKeyParameters(publicKey, 0));
            verifier.BlockUpdate(message, 0, message.Length);
            return verifier.VerifySignature(signature);
        }
        catch (Exception)
        {
            return false;
        }
    }

    /// <inheritdoc/>
    public byte[]? P256PublicKey(byte[] scalar)
    {
        var curve = NistNamedCurves.GetByName("P-256");
        var point = curve.G.Multiply(new BigInteger(1, scalar)).Normalize();
        var x = point.AffineXCoord.GetEncoded();
        var y = point.AffineYCoord.GetEncoded();
        var output = new byte[64];
        Buffer.BlockCopy(x, 0, output, 32 - x.Length, x.Length);
        Buffer.BlockCopy(y, 0, output, 64 - y.Length, y.Length);
        return output;
    }
}
