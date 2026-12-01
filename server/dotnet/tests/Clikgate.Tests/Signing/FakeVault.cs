using System;
using System.Collections.Generic;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Signing;

namespace Clikgate.Tests.Signing;

/// <summary>A key vault that answers what one exchange of vaults.json says, for the real adapters to talk to.</summary>
internal sealed class FakeVault(Dictionary<string, object?> exchange) : IHttpFetch
{
    public string? SignUrl { get; private set; }

    public object? SignBody { get; private set; }

    private string AlgorithmName => (string)exchange["algorithm"]!;

    private SigningPublicKey PublicKey => Vectors.KeyNamed(AlgorithmName == "ed25519" ? "ed25519 live key 1" : "p256 live key 1").PublicKey;

    private byte[] Spki() => SigningBytes.Concat(
        SigningBytes.HexDecode(PublicKey.Algorithm == KeyAlgorithm.Ed25519 ? "302a300506032b6570032100" : "3059301306072a8648ce3d020106082a8648ce3d03010703420004")!,
        PublicKey.GetBytes());

    private static HttpFetchResponse Answer(object? body) => new(200, new Dictionary<string, string>(), SigningJson.Bytes(body));

    public Task<HttpFetchResponse> FetchAsync(string method, string url, IReadOnlyDictionary<string, string> headers, byte[]? body, TimeSpan timeout, CancellationToken cancellationToken)
    {
        headers.TryGetValue("x-amz-target", out var target);
        if (method == "POST" && (url.EndsWith(":asymmetricSign", StringComparison.Ordinal) || url.Contains("/sign?") || target == "TrentService.Sign"))
        {
            SignUrl = url;
            SignBody = SigningJson.Parse(Encoding.UTF8.GetString(body ?? []));
            return Task.FromResult(Answer(exchange["sign_response"]));
        }
        if (url.EndsWith("/publicKey", StringComparison.Ordinal))
        {
            return Task.FromResult(Answer(new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["algorithm"] = AlgorithmName == "ed25519" ? "EC_SIGN_ED25519" : "EC_SIGN_P256_SHA256",
                ["pem"] = "-----BEGIN PUBLIC KEY-----\n" + Convert.ToBase64String(Spki()) + "\n-----END PUBLIC KEY-----\n",
            }));
        }
        if (target == "TrentService.GetPublicKey")
        {
            if (!headers.TryGetValue("authorization", out var auth) || !auth.StartsWith("AWS4-HMAC-SHA256 Credential=AKIDTEST/", StringComparison.Ordinal))
            {
                throw new InvalidOperationException("unsigned");
            }
            return Task.FromResult(Answer(new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["KeySpec"] = AlgorithmName == "ed25519" ? "ECC_NIST_EDWARDS25519" : "ECC_NIST_P256",
                ["KeyUsage"] = "SIGN_VERIFY",
                ["PublicKey"] = Convert.ToBase64String(Spki()),
            }));
        }
        if (method == "GET" && url.Contains("/keys/"))
        {
            var xy = PublicKey.GetBytes();
            var key = new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["kty"] = "EC",
                ["crv"] = "P-256",
                ["x"] = SigningBytes.Base64UrlEncode(SigningBytes.Slice(xy, 0, 32)),
                ["y"] = SigningBytes.Base64UrlEncode(SigningBytes.Slice(xy, 32, 64)),
            };
            return Task.FromResult(Answer(new Dictionary<string, object?>(StringComparer.Ordinal) { ["key"] = key }));
        }
        return Task.FromResult(new HttpFetchResponse(404, new Dictionary<string, string>(), []));
    }

    public Task<ISigningKey> KeyAsync()
    {
        var seams = new Vaults.Seams(this, _ => null, () => 1796083260000L, _ => string.Empty);
        Func<Task<string>> token = () => Task.FromResult("test-token");
        switch ((string)exchange["vault"]!)
        {
            case "gcp-kms":
                return Vaults.GcpKmsKeyAsync((string)Vaults.ReadReference("gcp-kms://projects/payease/locations/europe-west1/keyRings/clikgate/cryptoKeys/live")!["name"]!, SigningKeyRole.Live, seams, token);
            case "aws-kms":
                return Vaults.AwsKmsKeyAsync(Vaults.ReadReference("aws-kms://eu-west-1/1234abcd-12ab-34cd-56ef-1234567890ab")!, SigningKeyRole.Live, seams, () => Task.FromResult(new AwsCredentials("AKIDTEST", "secret-for-tests")));
            default:
                return Vaults.AzureKeyVaultKeyAsync(Vaults.ReadReference("azure-kv://payease.vault.azure.net/keys/clikgate-live/0123456789abcdef0123456789abcdef")!, SigningKeyRole.Live, seams, token);
        }
    }
}
