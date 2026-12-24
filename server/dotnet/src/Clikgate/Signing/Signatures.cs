using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace Clikgate.Signing;

/// <summary>A signature as it travels: <c>{"kid": "&lt;key ID&gt;", "sig": "&lt;64 bytes in base64url&gt;"}</c>.</summary>
public sealed record DocumentSignature(string Kid, string Sig)
{
    /// <summary><c>{"kid", "sig"}</c>.</summary>
    public Dictionary<string, object?> ToMap() => new(StringComparer.Ordinal) { ["kid"] = Kid, ["sig"] = Sig };

    /// <summary>A signature from its JSON object, or null when it isn't one.</summary>
    public static DocumentSignature? From(object? value)
    {
        if (!Js.IsObject(value))
        {
            return null;
        }
        var map = Js.Obj(value);
        return map.TryGetValue("kid", out var kid) && kid is string k && map.TryGetValue("sig", out var sig) && sig is string s ? new DocumentSignature(k, s) : null;
    }
}

/// <summary>
/// Signatures: a key never signs a document directly. It signs a short signing input that names the purpose, the key
/// and the SHA-256 of the document (<c>clikgate-signature-v1 LF purpose LF key ID LF hex SHA-256 LF</c>). Purposes:
/// <c>inapp-message</c>, <c>revocation</c>, <c>approval</c>, <c>setup-check</c>, <c>inapp-settings</c>, <c>withdrawal</c>;
/// one never verifies for another.
/// </summary>
public static class Signatures
{
    /// <summary>The bytes a key signs for a document.</summary>
    public static byte[] SigningInput(string purpose, string keyId, byte[] document) =>
        SigningBytes.Utf8("clikgate-signature-v1\n" + purpose + "\n" + keyId + "\n" + SigningBytes.HexEncode(SigningBytes.Sha256(document)) + "\n");

    /// <summary>Signs a document for a purpose, and checks the signature with the key's public half before returning it.</summary>
    public static async Task<DocumentSignature> SignAsync(ISigningKey key, string purpose, byte[] document, CancellationToken cancellationToken = default)
    {
        var input = SigningInput(purpose, key.PublicKey.KeyId, document);
        var bytes = await key.SignAsync(input, cancellationToken).ConfigureAwait(false);
        if (bytes is null || bytes.Length != 64)
        {
            throw new InvalidOperationException("the key returned a signature that is not 64 bytes");
        }
        // A key (a vault, above all) that answers with something else must never reach a phone as "signed"
        if (!VerifyBytes(key.PublicKey, input, bytes))
        {
            throw new InvalidOperationException("the key returned a signature that does not verify with its own public key");
        }
        return new DocumentSignature(key.PublicKey.KeyId, SigningBytes.Base64UrlEncode(bytes));
    }

    internal static bool VerifyBytes(SigningPublicKey key, byte[] input, byte[] signature)
    {
        if (signature.Length != 64)
        {
            return false;
        }
        if (key.Algorithm == KeyAlgorithm.P256)
        {
            return SigningCrypto.P256Verify(key.Raw, input, signature);
        }
        var provider = SigningCrypto.Provider;
        return provider is not null && provider.Ed25519Verify(key.Raw, input, signature);
    }

    /// <summary>True only when the signature is this key's signature of the document for the purpose. Never throws.</summary>
    public static bool Verify(SigningPublicKey key, string purpose, byte[] document, DocumentSignature? signature)
    {
        if (signature is null || signature.Kid != key.KeyId)
        {
            return false;
        }
        var bytes = SigningBytes.Base64UrlDecode(signature.Sig);
        return bytes is not null && VerifyBytes(key, SigningInput(purpose, key.KeyId, document), bytes);
    }

    /// <summary>An ECDSA signature from R then S (32 bytes each) to DER: the inverse of <see cref="EcdsaDerToRaw"/>.</summary>
    public static byte[] EcdsaRawToDer(byte[] raw)
    {
        if (raw.Length != 64)
        {
            throw new ArgumentException("an ECDSA P-256 signature is 64 bytes", nameof(raw));
        }
        static byte[] Integer(byte[] bytes, int from)
        {
            var start = from;
            while (start < from + 31 && bytes[start] == 0)
            {
                start++;
            }
            var length = from + 32 - start;
            var pad = bytes[start] >= 0x80 ? 1 : 0;
            var output = new byte[2 + pad + length];
            output[0] = 0x02;
            output[1] = (byte)(pad + length);
            Buffer.BlockCopy(bytes, start, output, 2 + pad, length);
            return output;
        }
        var r = Integer(raw, 0);
        var s = Integer(raw, 32);
        var der = new byte[2 + r.Length + s.Length];
        der[0] = 0x30;
        der[1] = (byte)(r.Length + s.Length);
        Buffer.BlockCopy(r, 0, der, 2, r.Length);
        Buffer.BlockCopy(s, 0, der, 2 + r.Length, s.Length);
        return der;
    }

    /// <summary>An ECDSA signature from strict DER (as key vaults return it) to R then S, 32 bytes each; null for anything else.</summary>
    public static byte[]? EcdsaDerToRaw(byte[] der)
    {
        if (der.Length < 8 || der.Length > 72 || der[0] != 0x30 || der[1] != der.Length - 2)
        {
            return null;
        }
        var output = new byte[64];
        var at = 2;
        for (var part = 0; part < 2; part++)
        {
            if (at + 1 >= der.Length || der[at] != 0x02)
            {
                return null;
            }
            int length = der[at + 1];
            if (length < 1 || length > 33 || at + 2 + length > der.Length)
            {
                return null;
            }
            var from = at + 2;
            var size = length;
            if (der[from] >= 0x80)
            {
                return null;
            }
            if (der[from] == 0 && length > 1)
            {
                if (der[from + 1] < 0x80)
                {
                    return null;
                }
                from++;
                size--;
            }
            if (size > 32)
            {
                return null;
            }
            Buffer.BlockCopy(der, from, output, part * 32 + 32 - size, size);
            at += 2 + length;
        }
        return at == der.Length ? output : null;
    }
}
