using System;
using System.Linq;
using System.Numerics;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace Clikgate.Signing;

/// <summary>What a signing key is for: <c>Live</c> and <c>Backup</c> sign Live messages, <c>Test</c> signs Test messages.</summary>
public enum SigningKeyRole
{
    /// <summary>The main key.</summary>
    Live,

    /// <summary>The backup key: signs Live messages and revocation notices.</summary>
    Backup,

    /// <summary>The test key: Test messages and previews.</summary>
    Test,
}

/// <summary><c>Ed25519</c> (RFC 8032) or <c>P256</c> (ECDSA on NIST P-256 with SHA-256).</summary>
public enum KeyAlgorithm
{
    /// <summary>Ed25519.</summary>
    Ed25519,

    /// <summary>ECDSA P-256.</summary>
    P256,
}

/// <summary>Wire names.</summary>
public static class SigningNames
{
    /// <summary><c>live</c>, <c>backup</c> or <c>test</c>.</summary>
    public static string Wire(this SigningKeyRole role) => role switch
    {
        SigningKeyRole.Live => "live",
        SigningKeyRole.Backup => "backup",
        _ => "test",
    };

    /// <summary><c>ed25519</c> or <c>p256</c>.</summary>
    public static string Wire(this KeyAlgorithm algorithm) => algorithm == KeyAlgorithm.Ed25519 ? "ed25519" : "p256";

    internal static SigningKeyRole? Role(string? text) => text switch
    {
        "live" => SigningKeyRole.Live,
        "backup" => SigningKeyRole.Backup,
        "test" => SigningKeyRole.Test,
        _ => null,
    };

    internal static int Id(this KeyAlgorithm algorithm) => algorithm == KeyAlgorithm.Ed25519 ? 1 : 2;

    internal static int SecretBytes(this KeyAlgorithm algorithm) => 32;

    internal static int PublicBytes(this KeyAlgorithm algorithm) => algorithm == KeyAlgorithm.Ed25519 ? 32 : 64;
}

/// <summary>
/// A signing key that can't be read. <see cref="Code"/> is one of <c>not_a_key</c>, <c>secret_key_expected</c>,
/// <c>public_key_expected</c>, <c>invalid_encoding</c>, <c>invalid_checksum</c>, <c>unknown_algorithm</c>,
/// <c>invalid_length</c>, <c>invalid_key</c>. The message never contains the key.
/// </summary>
public sealed class KeyException(string code, string message) : Exception(message)
{
    /// <summary>The code.</summary>
    public string Code { get; } = code;
}

/// <summary>A public signing key: role, algorithm, bytes, key ID and <c>cgpk_…</c> text. Not secret.</summary>
public sealed class SigningPublicKey
{
    private readonly byte[] _bytes;

    internal SigningPublicKey(SigningKeyRole role, KeyAlgorithm algorithm, byte[] bytes, string keyId, string text)
    {
        Role = role;
        Algorithm = algorithm;
        _bytes = (byte[])bytes.Clone();
        KeyId = keyId;
        Text = text;
    }

    /// <summary>The role.</summary>
    public SigningKeyRole Role { get; }

    /// <summary>The algorithm.</summary>
    public KeyAlgorithm Algorithm { get; }

    /// <summary>Ed25519: 32 bytes. P-256: X then Y, 32 bytes each. A copy.</summary>
    public byte[] GetBytes() => (byte[])_bytes.Clone();

    internal byte[] Raw => _bytes;

    /// <summary>The key ID: 16 characters, the same whatever the role.</summary>
    public string KeyId { get; }

    /// <summary><c>cgpk_&lt;role&gt;_…</c></summary>
    public string Text { get; }

    /// <inheritdoc/>
    public override bool Equals(object? obj) => obj is SigningPublicKey other && other.Role == Role && other.Algorithm == Algorithm && other._bytes.SequenceEqual(_bytes);

    /// <inheritdoc/>
    public override int GetHashCode() => KeyId.GetHashCode();

    /// <inheritdoc/>
    public override string ToString() => Text;
}

/// <summary>A secret signing key held in memory. <see cref="ToString"/> never shows it.</summary>
public sealed class SigningSecretKey
{
    private readonly byte[] _bytes;

    internal SigningSecretKey(SigningKeyRole role, KeyAlgorithm algorithm, byte[] bytes)
    {
        Role = role;
        Algorithm = algorithm;
        _bytes = (byte[])bytes.Clone();
    }

    /// <summary>The role.</summary>
    public SigningKeyRole Role { get; }

    /// <summary>The algorithm.</summary>
    public KeyAlgorithm Algorithm { get; }

    /// <summary>Ed25519: the seed. P-256: the scalar, big-endian. A copy.</summary>
    public byte[] GetBytes() => (byte[])_bytes.Clone();

    internal byte[] Raw => _bytes;

    /// <inheritdoc/>
    public override bool Equals(object? obj) => obj is SigningSecretKey other && other.Role == Role && other.Algorithm == Algorithm && other._bytes.SequenceEqual(_bytes);

    /// <inheritdoc/>
    public override int GetHashCode() => (int)Role;

    /// <inheritdoc/>
    public override string ToString() => "SigningSecretKey(" + Role.Wire() + ", " + Algorithm.Wire() + ")";
}

/// <summary>
/// Something that signs with one key: a secret key held in memory, or a key that stays inside a key vault. <see cref="SignAsync"/>
/// takes the signing input and returns the 64-byte signature (Ed25519 over the input, or ECDSA P-256 over its SHA-256 as R
/// then S with the smaller S).
/// </summary>
public interface ISigningKey
{
    /// <summary>The public half.</summary>
    SigningPublicKey PublicKey { get; }

    /// <summary><c>secret key</c>, <c>gcp-kms</c>, <c>aws-kms</c> or <c>azure-kv</c>. Never the key.</summary>
    string Source { get; }

    /// <summary>Signs the signing input. Throws when the key can't sign (a key vault that is down).</summary>
    Task<byte[]> SignAsync(byte[] input, CancellationToken cancellationToken = default);
}

/// <summary>
/// Ed25519 for the signing core: .NET has no Ed25519 in its base library, so it comes from the <c>Clikgate.Signing</c>
/// package (Bouncy Castle). ECDSA P-256 always comes from <see cref="ECDsa"/>.
/// </summary>
public interface ISigningCryptoProvider
{
    /// <summary>The provider's name.</summary>
    string Name { get; }

    /// <summary>The Ed25519 public key of a 32-byte seed.</summary>
    byte[] Ed25519PublicKey(byte[] seed);

    /// <summary>Pure Ed25519 over the message.</summary>
    byte[] Ed25519Sign(byte[] seed, byte[] message);

    /// <summary>True only for a valid signature. Never throws.</summary>
    bool Ed25519Verify(byte[] publicKey, byte[] message, byte[] signature);

    /// <summary>The P-256 public key (X then Y) of a scalar, for platforms whose <see cref="ECDsa"/> can't derive it; null to decline.</summary>
    byte[]? P256PublicKey(byte[] scalar);
}

/// <summary>Where the signing core gets its primitives.</summary>
public static class SigningCrypto
{
    private static readonly object ProviderGate = new();
    private static ISigningCryptoProvider? _provider;
    private static bool _looked;

    internal const string Ed25519Missing = "Ed25519 signing keys need the Clikgate.Signing package (dotnet add package Clikgate.Signing)";

    /// <summary>
    /// The provider of Ed25519. Found by itself when the <c>Clikgate.Signing</c> package is installed; set it yourself
    /// only to use another one.
    /// </summary>
    public static ISigningCryptoProvider? Provider
    {
        get
        {
            // Calls that arrive while the first one is still looking wait for what it finds
            lock (ProviderGate)
            {
                if (_provider is null && !_looked)
                {
                    _provider = Discover();
                    _looked = true;
                }
                return _provider;
            }
        }
        set
        {
            lock (ProviderGate)
            {
                _provider = value;
                _looked = true;
            }
        }
    }

#if !NETSTANDARD2_0
    [System.Diagnostics.CodeAnalysis.DynamicDependency(System.Diagnostics.CodeAnalysis.DynamicallyAccessedMemberTypes.PublicParameterlessConstructor, "Clikgate.Signing.BouncyCastleCrypto", "Clikgate.Signing")]
#endif
    private static ISigningCryptoProvider? Discover()
    {
        try
        {
            var type = Type.GetType("Clikgate.Signing.BouncyCastleCrypto, Clikgate.Signing", throwOnError: false);
            return type is null ? null : Activator.CreateInstance(type) as ISigningCryptoProvider;
        }
        catch (Exception)
        {
            return null;
        }
    }

    internal static readonly BigInteger P256Order = Unsigned(SigningBytes.Hex("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551"));
    private static readonly BigInteger P256P = Unsigned(SigningBytes.Hex("ffffffff00000001000000000000000000000000ffffffffffffffffffffffff"));
    private static readonly BigInteger P256B = Unsigned(SigningBytes.Hex("5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b"));

    /// <summary>A big-endian unsigned integer.</summary>
    internal static BigInteger Unsigned(byte[] bigEndian)
    {
        var little = new byte[bigEndian.Length + 1];
        for (var i = 0; i < bigEndian.Length; i++)
        {
            little[i] = bigEndian[bigEndian.Length - 1 - i];
        }
        return new BigInteger(little);
    }

    /// <summary>32 bytes, big-endian.</summary>
    internal static byte[] Fixed(BigInteger value)
    {
        var little = value.ToByteArray();
        var output = new byte[32];
        for (var i = 0; i < 32 && i < little.Length; i++)
        {
            output[31 - i] = little[i];
        }
        return output;
    }

    /// <summary>True when X, Y is a point on P-256 (public values only).</summary>
    internal static bool OnCurve(byte[] xy)
    {
        if (xy.Length != 64)
        {
            return false;
        }
        var x = Unsigned(SigningBytes.Slice(xy, 0, 32));
        var y = Unsigned(SigningBytes.Slice(xy, 32, 64));
        if (x >= P256P || y >= P256P)
        {
            return false;
        }
        var right = ((BigInteger.ModPow(x, 3, P256P) - 3 * x + P256B) % P256P + P256P) % P256P;
        return BigInteger.ModPow(y, 2, P256P) == right;
    }

    private static ECParameters Parameters(byte[]? scalar, byte[]? xy)
    {
        var p = new ECParameters { Curve = ECCurve.NamedCurves.nistP256 };
        if (scalar is not null)
        {
            p.D = scalar;
        }
        if (xy is not null)
        {
            p.Q = new ECPoint { X = SigningBytes.Slice(xy, 0, 32), Y = SigningBytes.Slice(xy, 32, 64) };
        }
        return p;
    }

    /// <summary>The P-256 public key of a scalar: from the platform's own ECDsa, else the provider.</summary>
    internal static byte[] P256Public(byte[] scalar)
    {
        try
        {
            using var ec = ECDsa.Create(Parameters(scalar, null));
            var q = ec.ExportParameters(false).Q;
            if (q.X is not null && q.Y is not null)
            {
                var xy = SigningBytes.Concat(q.X, q.Y);
                if (OnCurve(xy))
                {
                    return xy;
                }
            }
        }
        catch (CryptographicException)
        {
            // falls through to the provider
        }
        catch (PlatformNotSupportedException)
        {
            // falls through to the provider
        }
        return Provider?.P256PublicKey(scalar) ?? throw new InvalidOperationException("this platform can't derive a P-256 public key from a secret key; install the Clikgate.Signing package");
    }

    /// <summary>ECDSA P-256 over SHA-256 of the message, R then S with the smaller S.</summary>
    internal static byte[] P256Sign(byte[] scalar, byte[] xy, byte[] message)
    {
        using var ec = ECDsa.Create(Parameters(scalar, xy));
        var signature = ec.SignData(message, HashAlgorithmName.SHA256);
        if (signature.Length != 64)
        {
            throw new CryptographicException("ECDsa returned a signature that is not 64 bytes");
        }
        return SigningKeys.LowS(signature);
    }

    /// <summary>Verifies R then S (either S) over SHA-256 of the message. Never throws.</summary>
    internal static bool P256Verify(byte[] xy, byte[] message, byte[] signature)
    {
        try
        {
            if (signature.Length != 64 || !OnCurve(xy))
            {
                return false;
            }
            using var ec = ECDsa.Create(Parameters(null, xy));
            return ec.VerifyData(message, signature, HashAlgorithmName.SHA256);
        }
        catch (Exception)
        {
            return false;
        }
    }

    internal static bool P256Available()
    {
        try
        {
            using var ec = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            return true;
        }
        catch (Exception)
        {
            return false;
        }
    }
}

/// <summary>Signing keys as text: <c>cgsk_&lt;role&gt;_…</c> (secret) and <c>cgpk_&lt;role&gt;_…</c> (public), with the key ID.</summary>
public static class SigningKeys
{
    private const int ChecksumBytes = 4;
    private const int KeyIdBytes = 10;
    private static readonly Regex TextPattern = new("^cg(sk|pk)_(live|backup|test)_([a-z2-7]+)\\z", RegexOptions.CultureInvariant);

    private static byte[] Checksum(string prefix, int algorithm, byte[] key) =>
        SigningBytes.Slice(SigningBytes.Sha256(SigningBytes.Utf8(prefix), [(byte)algorithm], key), 0, ChecksumBytes);

    private static string Format(string kind, SigningKeyRole role, KeyAlgorithm algorithm, byte[] key)
    {
        var prefix = "cg" + kind + "_" + role.Wire() + "_";
        return prefix + SigningBytes.Base32Encode(SigningBytes.Concat([(byte)algorithm.Id()], key, Checksum(prefix, algorithm.Id(), key)));
    }

    private static (SigningKeyRole Role, KeyAlgorithm Algorithm, byte[] Bytes) Parse(string text, string kind)
    {
        var what = kind == "sk" ? "secret" : "public";
        var match = TextPattern.Match(text);
        if (!match.Success)
        {
            throw new KeyException("not_a_key", "Not a Clikgate signing key: a " + what + " key starts with \"cg" + kind + "\" and then \"_live_\", \"_backup_\" or \"_test_\".");
        }
        if (match.Groups[1].Value != kind)
        {
            if (kind == "sk")
            {
                throw new KeyException("secret_key_expected", "This is a public key (cgpk_). A secret key (cgsk_) is needed here.");
            }
            throw new KeyException("public_key_expected", "This is a secret key (cgsk_). Use the public key (cgpk_) here, and keep the secret key out of it.");
        }
        var role = SigningNames.Role(match.Groups[2].Value)!.Value;
        var body = SigningBytes.Base32Decode(match.Groups[3].Value);
        if (body is null || body.Length < 1 + ChecksumBytes)
        {
            throw new KeyException("invalid_encoding", "The " + what + " key isn't complete or has a character changed.");
        }
        int id = body[0];
        var key = SigningBytes.Slice(body, 1, body.Length - ChecksumBytes);
        var expected = Checksum("cg" + kind + "_" + role.Wire() + "_", id, key);
        if (!SigningBytes.ConstantTimeEqual(expected, SigningBytes.Slice(body, body.Length - ChecksumBytes, body.Length)))
        {
            throw new KeyException("invalid_checksum", "The " + what + " key has a typing or copying mistake in it (its checksum doesn't match).");
        }
        KeyAlgorithm algorithm;
        if (id == 1)
        {
            algorithm = KeyAlgorithm.Ed25519;
        }
        else if (id == 2)
        {
            algorithm = KeyAlgorithm.P256;
        }
        else
        {
            throw new KeyException("unknown_algorithm", "The " + what + " key uses an algorithm this version doesn't know. Update the Clikgate SDK.");
        }
        if (key.Length != (kind == "sk" ? algorithm.SecretBytes() : algorithm.PublicBytes()))
        {
            throw new KeyException("invalid_length", "The " + what + " key has the wrong length for its algorithm.");
        }
        return (role, algorithm, key);
    }

    /// <summary>The key ID: the first 10 bytes of SHA-256(algorithm byte, public key bytes), in base32.</summary>
    public static string KeyId(KeyAlgorithm algorithm, byte[] publicBytes) =>
        SigningBytes.Base32Encode(SigningBytes.Slice(SigningBytes.Sha256([(byte)algorithm.Id()], publicBytes), 0, KeyIdBytes));

    /// <summary>Builds a public key from its parts. Throws <see cref="KeyException"/>.</summary>
    public static SigningPublicKey MakePublicKey(SigningKeyRole role, KeyAlgorithm algorithm, byte[] bytes)
    {
        if (bytes.Length != algorithm.PublicBytes())
        {
            throw new KeyException("invalid_length", "The public key has the wrong length for its algorithm.");
        }
        if (algorithm == KeyAlgorithm.P256 && !SigningCrypto.OnCurve(bytes))
        {
            throw new KeyException("invalid_key", "The public key is not a valid key for its algorithm.");
        }
        return new SigningPublicKey(role, algorithm, bytes, KeyId(algorithm, bytes), Format("pk", role, algorithm, bytes));
    }

    /// <summary>Reads <c>cgpk_&lt;role&gt;_…</c>. Throws <see cref="KeyException"/>.</summary>
    public static SigningPublicKey ParsePublicKey(string text)
    {
        var (role, algorithm, bytes) = Parse(text, "pk");
        return MakePublicKey(role, algorithm, bytes);
    }

    private static void CheckSecret(KeyAlgorithm algorithm, byte[] bytes)
    {
        if (bytes.Length != algorithm.SecretBytes())
        {
            throw new KeyException("invalid_length", "The secret key has the wrong length for its algorithm.");
        }
        if (algorithm == KeyAlgorithm.P256)
        {
            var scalar = SigningCrypto.Unsigned(bytes);
            if (scalar.IsZero || scalar >= SigningCrypto.P256Order)
            {
                throw new KeyException("invalid_key", "The secret key is not a valid key for its algorithm.");
            }
        }
    }

    /// <summary>Builds a secret key from its parts. Throws <see cref="KeyException"/>.</summary>
    public static SigningSecretKey MakeSecretKey(SigningKeyRole role, KeyAlgorithm algorithm, byte[] bytes)
    {
        CheckSecret(algorithm, bytes);
        return new SigningSecretKey(role, algorithm, bytes);
    }

    /// <summary>Reads <c>cgsk_&lt;role&gt;_…</c>. Throws <see cref="KeyException"/>; the message never contains the key.</summary>
    public static SigningSecretKey ParseSecretKey(string text)
    {
        var (role, algorithm, bytes) = Parse(text, "sk");
        return MakeSecretKey(role, algorithm, bytes);
    }

    /// <summary><c>cgsk_&lt;role&gt;_…</c> for a secret key.</summary>
    public static string FormatSecretKey(SigningSecretKey key)
    {
        CheckSecret(key.Algorithm, key.Raw);
        return Format("sk", key.Role, key.Algorithm, key.Raw);
    }

    /// <summary>The public key of a secret key, with the same role. Throws <see cref="InvalidOperationException"/> when no provider can.</summary>
    public static SigningPublicKey PublicKeyOf(SigningSecretKey key)
    {
        CheckSecret(key.Algorithm, key.Raw);
        if (key.Algorithm == KeyAlgorithm.P256)
        {
            return MakePublicKey(key.Role, KeyAlgorithm.P256, SigningCrypto.P256Public(key.Raw));
        }
        var provider = SigningCrypto.Provider ?? throw new InvalidOperationException(SigningCrypto.Ed25519Missing);
        return MakePublicKey(key.Role, KeyAlgorithm.Ed25519, provider.Ed25519PublicKey(key.Raw));
    }

    /// <summary>ECDSA signatures have two valid forms; signers write the one with the smaller S.</summary>
    public static byte[] LowS(byte[] signature)
    {
        if (signature.Length != 64)
        {
            throw new KeyException("invalid_length", "An ECDSA P-256 signature is 64 bytes.");
        }
        var s = SigningCrypto.Unsigned(SigningBytes.Slice(signature, 32, 64));
        var output = (byte[])signature.Clone();
        if (s <= SigningCrypto.P256Order >> 1)
        {
            return output;
        }
        Buffer.BlockCopy(SigningCrypto.Fixed(SigningCrypto.P256Order - s), 0, output, 32, 32);
        return output;
    }

    /// <summary>True when this process can sign with keys of the algorithm.</summary>
    public static bool Available(KeyAlgorithm algorithm) => algorithm == KeyAlgorithm.P256 ? SigningCrypto.P256Available() : SigningCrypto.Provider is not null;

    /// <summary>An <see cref="ISigningKey"/> for a secret key held in memory. Throws <see cref="InvalidOperationException"/> when no provider can.</summary>
    public static ISigningKey LocalSigningKey(SigningSecretKey key) => new LocalKey(key, PublicKeyOf(key));

    private sealed class LocalKey(SigningSecretKey key, SigningPublicKey publicKey) : ISigningKey
    {
        private readonly byte[] _secret = key.GetBytes();
        private readonly KeyAlgorithm _algorithm = key.Algorithm;

        public SigningPublicKey PublicKey { get; } = publicKey;

        public string Source => "secret key";

        public Task<byte[]> SignAsync(byte[] input, CancellationToken cancellationToken = default)
        {
            if (_algorithm == KeyAlgorithm.P256)
            {
                return Task.FromResult(SigningCrypto.P256Sign(_secret, PublicKey.Raw, input));
            }
            var provider = SigningCrypto.Provider ?? throw new InvalidOperationException(SigningCrypto.Ed25519Missing);
            return Task.FromResult(provider.Ed25519Sign(_secret, input));
        }

        public override string ToString() => "SigningKey(" + PublicKey.KeyId + ", secret key)";
    }
}
