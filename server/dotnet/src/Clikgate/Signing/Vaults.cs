using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace Clikgate.Signing;

/// <summary>A key vault answered something that can't be used. The message never holds a credential.</summary>
public sealed class VaultException(string message) : Exception(message);

/// <summary>AWS credentials. <see cref="ToString"/> shows the access key ID only.</summary>
public sealed record AwsCredentials(string AccessKeyId, [property: System.Text.Json.Serialization.JsonIgnore] string SecretAccessKey, [property: System.Text.Json.Serialization.JsonIgnore] string? SessionToken = null)
{
    /// <inheritdoc/>
    public override string ToString() => "AwsCredentials(" + AccessKeyId + ")";
}

/// <summary>
/// Key vault signing: a reference in place of a key (<c>gcp-kms://</c>, <c>aws-kms://</c>, <c>azure-kv://</c>). The key
/// never leaves the vault; the signer sends it the signing input (Ed25519) or its SHA-256 (P-256), never message
/// content, and checks every answer with the key's public half. REST calls over the client's own HTTP.
/// </summary>
public static class Vaults
{
    private const string Part = "[A-Za-z0-9_-]+";
    private static readonly Regex Gcp = new("^gcp-kms://(projects/" + Part + "/locations/" + Part + "/keyRings/" + Part + "/cryptoKeys/" + Part + ")(?:/cryptoKeyVersions/([1-9][0-9]*))?\\z", RegexOptions.CultureInvariant);
    private static readonly Regex AwsArn = new("^aws-kms://(arn:(aws|aws-cn|aws-us-gov):kms:([a-z0-9-]+):[0-9]{12}:(?:key|alias)/[A-Za-z0-9/_-]+)\\z", RegexOptions.CultureInvariant);
    private static readonly Regex AwsShort = new("^aws-kms://([a-z]{2}(?:-[a-z]+)+-[0-9])/((?:alias/)?[A-Za-z0-9/_-]+)\\z", RegexOptions.CultureInvariant);
    private static readonly string[] AzureHosts = [".vault.azure.net", ".managedhsm.azure.net", ".vault.azure.cn", ".vault.usgovcloudapi.net", ".vault.microsoftazure.de"];
    private static readonly Regex AzureFull = new("^azure-kv://([a-z0-9-]+(?:\\.[a-z0-9-]+)+)/keys/([A-Za-z0-9-]{1,127})/([0-9a-f]{32})\\z", RegexOptions.CultureInvariant);
    private static readonly Regex AzureShort = new("^azure-kv://([a-z0-9-]{3,24})/([A-Za-z0-9-]{1,127})/([0-9a-f]{32})\\z", RegexOptions.CultureInvariant);

    /// <summary>Reads a reference into its parts; null when it isn't one.</summary>
    public static Dictionary<string, object?>? ReadReference(string text)
    {
        var gcp = Gcp.Match(text);
        if (gcp.Success)
        {
            return new(StringComparer.Ordinal) { ["vault"] = "gcp-kms", ["name"] = gcp.Groups[1].Value + "/cryptoKeyVersions/" + (gcp.Groups[2].Success ? gcp.Groups[2].Value : "1") };
        }
        var arn = AwsArn.Match(text);
        if (arn.Success)
        {
            return new(StringComparer.Ordinal) { ["vault"] = "aws-kms", ["region"] = arn.Groups[3].Value, ["keyId"] = arn.Groups[1].Value, ["partition"] = arn.Groups[2].Value };
        }
        var brief = AwsShort.Match(text);
        if (brief.Success)
        {
            var region = brief.Groups[1].Value;
            var partition = region.StartsWith("cn-", StringComparison.Ordinal) ? "aws-cn" : region.StartsWith("us-gov-", StringComparison.Ordinal) ? "aws-us-gov" : "aws";
            return new(StringComparer.Ordinal) { ["vault"] = "aws-kms", ["region"] = region, ["keyId"] = brief.Groups[2].Value, ["partition"] = partition };
        }
        var full = AzureFull.Match(text);
        if (full.Success)
        {
            var host = full.Groups[1].Value;
            if (!AzureHosts.Any(suffix => host.EndsWith(suffix, StringComparison.Ordinal)))
            {
                return null;
            }
            return new(StringComparer.Ordinal) { ["vault"] = "azure-kv", ["vaultUrl"] = "https://" + host, ["name"] = full.Groups[2].Value, ["version"] = full.Groups[3].Value, ["managedHsm"] = host.IndexOf(".managedhsm.", StringComparison.Ordinal) >= 0 };
        }
        var shortAzure = AzureShort.Match(text);
        if (shortAzure.Success)
        {
            return new(StringComparer.Ordinal) { ["vault"] = "azure-kv", ["vaultUrl"] = "https://" + shortAzure.Groups[1].Value + ".vault.azure.net", ["name"] = shortAzure.Groups[2].Value, ["version"] = shortAzure.Groups[3].Value, ["managedHsm"] = false };
        }
        return null;
    }

    internal sealed record Seams(IHttpFetch Fetch, Func<string, string?> Env, Func<long> Now, Func<string, string> ReadFile);

    internal static async Task<Dictionary<string, object?>> JsonAsync(Task<HttpFetchResponse> call, string what)
    {
        var response = await call.ConfigureAwait(false);
        var text = response.Text();
        if (response.Status < 200 || response.Status >= 300)
        {
            var reason = string.Empty;
            try
            {
                var body = SigningJson.Parse(text);
                if (Js.IsObject(body))
                {
                    var b = Js.Obj(body);
                    object? found = null;
                    if (b.TryGetValue("error", out var error) && Js.IsObject(error))
                    {
                        Js.Obj(error).TryGetValue("status", out found);
                        if (found is null)
                        {
                            Js.Obj(error).TryGetValue("code", out found);
                        }
                    }
                    if (found is null)
                    {
                        b.TryGetValue("__type", out found);
                    }
                    if (found is string s)
                    {
                        reason = " (" + (s.Length > 80 ? s.Substring(0, 80) : s) + ")";
                    }
                }
            }
            catch (SigningJsonException)
            {
                reason = string.Empty;
            }
            throw new VaultException(what + " answered " + response.Status.ToString(CultureInfo.InvariantCulture) + reason);
        }
        try
        {
            var value = SigningJson.Parse(text);
            if (Js.IsObject(value))
            {
                return Js.Obj(value);
            }
        }
        catch (SigningJsonException)
        {
            // falls through
        }
        throw new VaultException(what + " didn't answer JSON");
    }

    private static byte[] FromBase64(object? text)
    {
        try
        {
            return text is string s ? Convert.FromBase64String(Regex.Replace(s, "\\s", string.Empty)) : [];
        }
        catch (FormatException)
        {
            return [];
        }
    }

    private static byte[] FromBase64Url(object? text)
    {
        if (text is not string s)
        {
            return [];
        }
        var padded = s.TrimEnd('=').Replace('-', '+').Replace('_', '/');
        padded += new string('=', (4 - padded.Length % 4) % 4);
        try
        {
            return Convert.FromBase64String(padded);
        }
        catch (FormatException)
        {
            return [];
        }
    }

    /// <summary>A token or credentials, asked for again shortly before they expire.</summary>
    internal sealed class Cached<T>(Func<Task<(T Value, long ExpiresAt)>> load, Func<long> now, long marginMs)
        where T : class
    {
        private readonly SemaphoreSlim _gate = new(1, 1);
        private (T Value, long ExpiresAt)? _held;

        public async Task<T> GetAsync()
        {
            await _gate.WaitAsync().ConfigureAwait(false);
            try
            {
                if (_held is { } held && now() < held.ExpiresAt - marginMs)
                {
                    return held.Value;
                }
                var loaded = await load().ConfigureAwait(false);
                _held = loaded;
                return loaded.Value;
            }
            finally
            {
                _gate.Release();
            }
        }
    }

    private sealed class VaultKey(string source, SigningPublicKey publicKey, Func<byte[], Task<byte[]>> signRaw, bool der) : ISigningKey
    {
        public SigningPublicKey PublicKey { get; } = publicKey;

        public string Source { get; } = source;

        public async Task<byte[]> SignAsync(byte[] input, CancellationToken cancellationToken = default)
        {
            var answer = await signRaw(PublicKey.Algorithm == KeyAlgorithm.Ed25519 ? input : SigningBytes.Sha256(input)).ConfigureAwait(false);
            if (PublicKey.Algorithm == KeyAlgorithm.Ed25519)
            {
                return answer;
            }
            var raw = der ? Signatures.EcdsaDerToRaw(answer) : answer;
            if (raw is null || raw.Length != 64)
            {
                throw new VaultException(Source + " returned a signature that can't be read");
            }
            return SigningKeys.LowS(raw);
        }

        public override string ToString() => "SigningKey(" + PublicKey.KeyId + ", " + Source + ")";
    }

    private static readonly byte[] Ed25519Spki = SigningBytes.Hex("302a300506032b6570032100");
    private static readonly byte[] P256Spki = SigningBytes.Hex("3059301306072a8648ce3d020106082a8648ce3d03010703420004");

    internal static (KeyAlgorithm Algorithm, byte[] Bytes) ReadSpki(byte[] der)
    {
        if (der.Length == 44 && der.Take(12).SequenceEqual(Ed25519Spki))
        {
            return (KeyAlgorithm.Ed25519, SigningBytes.Slice(der, 12, 44));
        }
        if (der.Length == 91 && der.Take(27).SequenceEqual(P256Spki))
        {
            return (KeyAlgorithm.P256, SigningBytes.Slice(der, 27, 91));
        }
        throw new VaultException("the key vault key is not an Ed25519 or P-256 signing key");
    }

    internal static (KeyAlgorithm Algorithm, byte[] Bytes) ReadSpki(string pem) =>
        ReadSpki(FromBase64(Regex.Replace(pem, "-----(BEGIN|END) PUBLIC KEY-----", string.Empty)));

    private static Dictionary<string, string> Headers(params string[] pairs)
    {
        var output = new Dictionary<string, string>(StringComparer.Ordinal);
        for (var i = 0; i + 1 < pairs.Length; i += 2)
        {
            output[pairs[i]] = pairs[i + 1];
        }
        return output;
    }

    private static long Seconds(object? value, long fallback) => value switch
    {
        _ when Js.IsNumber(value) => (long)Js.Number(value),
        string s when double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) => (long)d,
        _ => fallback,
    };

    // GOOGLE CLOUD KMS

    private const string GcpScope = "https://www.googleapis.com/auth/cloudkms";
    private const string GcpMetadata = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";

    internal static Cached<string> GcpAccessToken(Seams seams) => new(
        async () =>
        {
            var file = seams.Env("GOOGLE_APPLICATION_CREDENTIALS");
            if (!string.IsNullOrEmpty(file))
            {
                Dictionary<string, object?> account;
                try
                {
                    account = Js.Obj(SigningJson.Parse(seams.ReadFile(file!)));
                }
                catch (Exception)
                {
                    throw new VaultException("the Google credentials file can't be read");
                }
                if (!Equals(account.TryGetValue("type", out var t) ? t : null, "service_account") || account.TryGetValue("client_email", out var email) && email is not string || account.TryGetValue("private_key", out var pk) && pk is not string || !account.ContainsKey("client_email") || !account.ContainsKey("private_key"))
                {
                    throw new VaultException("the Google credentials file is not a service account key; pass your own access token instead");
                }
                var issued = (long)Math.Floor(seams.Now() / 1000.0);
                var audience = account.TryGetValue("token_uri", out var uri) && uri is string u ? u : "https://oauth2.googleapis.com/token";
                var header = new Dictionary<string, object?>(StringComparer.Ordinal) { ["alg"] = "RS256", ["typ"] = "JWT" };
                var claims = new Dictionary<string, object?>(StringComparer.Ordinal) { ["iss"] = account["client_email"], ["scope"] = GcpScope, ["aud"] = audience, ["iat"] = issued, ["exp"] = issued + 3600 };
                var unsigned = SigningBytes.Base64UrlEncode(SigningJson.Bytes(header)) + "." + SigningBytes.Base64UrlEncode(SigningJson.Bytes(claims));
#if NETSTANDARD2_0
                throw new VaultException("on .NET Framework, sign in to Google Cloud KMS with your own access token");
#else
                using var rsa = RSA.Create();
                rsa.ImportFromPem((string)account["private_key"]!);
                var assertion = unsigned + "." + SigningBytes.Base64UrlEncode(rsa.SignData(Encoding.UTF8.GetBytes(unsigned), HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1));
                var body = "grant_type=" + Uri.EscapeDataString("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + assertion;
                var answer = await JsonAsync(seams.Fetch.FetchAsync("POST", audience, Headers("Content-Type", "application/x-www-form-urlencoded"), Encoding.UTF8.GetBytes(body), TimeSpan.FromSeconds(10), CancellationToken.None), "Google sign-in").ConfigureAwait(false);
                if (!answer.TryGetValue("access_token", out var token) || token is not string tokenText)
                {
                    throw new VaultException("Google sign-in returned no access token");
                }
                return (tokenText, seams.Now() + Seconds(answer.TryGetValue("expires_in", out var e) ? e : null, 3600) * 1000);
#endif
            }
            var meta = await JsonAsync(seams.Fetch.FetchAsync("GET", GcpMetadata, Headers("Metadata-Flavor", "Google"), null, TimeSpan.FromSeconds(5), CancellationToken.None), "the Google metadata server").ConfigureAwait(false);
            if (!meta.TryGetValue("access_token", out var access) || access is not string accessText)
            {
                throw new VaultException("the Google metadata server returned no access token");
            }
            return (accessText, seams.Now() + Seconds(meta.TryGetValue("expires_in", out var expires) ? expires : null, 3600) * 1000);
        },
        seams.Now,
        120_000);

    internal static async Task<ISigningKey> GcpKmsKeyAsync(string name, SigningKeyRole role, Seams seams, Func<Task<string>> accessToken)
    {
        var baseUrl = "https://cloudkms.googleapis.com/v1/" + name;
        var info = await JsonAsync(seams.Fetch.FetchAsync("GET", baseUrl + "/publicKey", Headers("Authorization", "Bearer " + await accessToken().ConfigureAwait(false), "Content-Type", "application/json"), null, TimeSpan.FromSeconds(10), CancellationToken.None), "Google Cloud KMS").ConfigureAwait(false);
        info.TryGetValue("algorithm", out var kind);
        KeyAlgorithm? algorithm = kind is "EC_SIGN_ED25519" ? KeyAlgorithm.Ed25519 : kind is "EC_SIGN_P256_SHA256" ? KeyAlgorithm.P256 : null;
        if (algorithm is null || !info.TryGetValue("pem", out var pem) || pem is not string pemText)
        {
            throw new VaultException("the Google Cloud KMS key must be an asymmetric signing key: EC_SIGN_ED25519 or EC_SIGN_P256_SHA256");
        }
        var key = ReadSpki(pemText);
        if (key.Algorithm != algorithm)
        {
            throw new VaultException("the Google Cloud KMS key's public key doesn't match its algorithm");
        }
        return new VaultKey("gcp-kms", SigningKeys.MakePublicKey(role, key.Algorithm, key.Bytes), async message =>
        {
            object? body = algorithm == KeyAlgorithm.Ed25519
                ? new Dictionary<string, object?>(StringComparer.Ordinal) { ["data"] = Convert.ToBase64String(message) }
                : new Dictionary<string, object?>(StringComparer.Ordinal) { ["digest"] = new Dictionary<string, object?>(StringComparer.Ordinal) { ["sha256"] = Convert.ToBase64String(message) } };
            var answer = await JsonAsync(seams.Fetch.FetchAsync("POST", baseUrl + ":asymmetricSign", Headers("Authorization", "Bearer " + await accessToken().ConfigureAwait(false), "Content-Type", "application/json"), SigningJson.Bytes(body), TimeSpan.FromSeconds(10), CancellationToken.None), "Google Cloud KMS").ConfigureAwait(false);
            return FromBase64(answer.TryGetValue("signature", out var s) ? s : null);
        }, algorithm == KeyAlgorithm.P256);
    }

    // AWS KMS

    private static string Encode(string text) => Uri.EscapeDataString(text).Replace("!", "%21").Replace("'", "%27").Replace("(", "%28").Replace(")", "%29").Replace("*", "%2A");

    /// <summary>AWS Signature Version 4 for one request: the given headers plus <c>x-amz-date</c>, <c>x-amz-security-token</c> and <c>authorization</c>.</summary>
    public static Dictionary<string, string> SignAwsRequest(string method, string url, IReadOnlyDictionary<string, string> given, string body, string region, string service, AwsCredentials credentials, long nowMillis)
    {
        var uri = new Uri(url);
        var stamp = DateTimeOffset.FromUnixTimeMilliseconds(nowMillis).UtcDateTime.ToString("yyyyMMdd'T'HHmmss'Z'", CultureInfo.InvariantCulture);
        var day = stamp.Substring(0, 8);
        var headers = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var h in given)
        {
            headers[h.Key] = h.Value;
        }
        headers["x-amz-date"] = stamp;
        if (credentials.SessionToken is not null)
        {
            headers["x-amz-security-token"] = credentials.SessionToken;
        }
        var signed = new SortedDictionary<string, string>(StringComparer.Ordinal) { ["host"] = uri.IsDefaultPort ? uri.Host : uri.Host + ":" + uri.Port.ToString(CultureInfo.InvariantCulture) };
        foreach (var h in headers)
        {
            // Header names in lowercase and values with their spaces drawn together: ASCII only
            signed[SigningText.AsciiLower(h.Key)] = Regex.Replace(SigningText.TrimSpaces(h.Value), "[ \\t]+", " ");
        }
        var query = new List<string>();
        var raw = uri.Query.TrimStart('?');
        if (raw.Length > 0)
        {
            foreach (var pair in raw.Split('&').Where(p => p.Length > 0))
            {
                var eq = pair.IndexOf('=');
                var name = Uri.UnescapeDataString((eq < 0 ? pair : pair.Substring(0, eq)).Replace('+', ' '));
                var value = eq < 0 ? string.Empty : Uri.UnescapeDataString(pair.Substring(eq + 1).Replace('+', ' '));
                query.Add(Encode(name) + "=" + Encode(value));
            }
        }
        query.Sort(string.CompareOrdinal);
        var canonical = new StringBuilder();
        canonical.Append(method).Append('\n').Append(uri.AbsolutePath.Length == 0 ? "/" : uri.AbsolutePath).Append('\n').Append(string.Join("&", query)).Append('\n');
        foreach (var name in signed.Keys)
        {
            canonical.Append(name).Append(':').Append(signed[name]).Append('\n');
        }
        canonical.Append('\n').Append(string.Join(";", signed.Keys)).Append('\n').Append(SigningBytes.HexEncode(SigningBytes.Sha256(SigningBytes.Utf8(body))));
        var scope = day + "/" + region + "/" + service + "/aws4_request";
        var toSign = "AWS4-HMAC-SHA256\n" + stamp + "\n" + scope + "\n" + SigningBytes.HexEncode(SigningBytes.Sha256(SigningBytes.Utf8(canonical.ToString())));
        var key = SigningBytes.HmacSha256(SigningBytes.Utf8("AWS4" + credentials.SecretAccessKey), SigningBytes.Utf8(day));
        foreach (var part in new[] { region, service, "aws4_request" })
        {
            key = SigningBytes.HmacSha256(key, SigningBytes.Utf8(part));
        }
        headers["authorization"] = "AWS4-HMAC-SHA256 Credential=" + credentials.AccessKeyId + "/" + scope + ", SignedHeaders=" + string.Join(";", signed.Keys) + ", Signature=" + SigningBytes.HexEncode(SigningBytes.HmacSha256(key, SigningBytes.Utf8(toSign)));
        return headers;
    }

    private static (AwsCredentials Value, long ExpiresAt) ReadAws(object? value, long fallback)
    {
        var item = Js.IsObject(value) ? Js.Obj(value) : new Dictionary<string, object?>();
        item.TryGetValue("AccessKeyId", out var id);
        item.TryGetValue("SecretAccessKey", out var secret);
        var token = item.TryGetValue("Token", out var t) && t is not null ? t : item.TryGetValue("SessionToken", out var st) ? st : null;
        if (id is not string idText || secret is not string secretText)
        {
            throw new VaultException("AWS returned no credentials");
        }
        var expires = fallback;
        if (item.TryGetValue("Expiration", out var expiration))
        {
            if (expiration is string s && DateTimeOffset.TryParse(s, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var at))
            {
                expires = at.ToUnixTimeMilliseconds();
            }
            else if (Js.IsNumber(expiration))
            {
                expires = (long)(Js.Number(expiration) * 1000);
            }
        }
        return (new AwsCredentials(idText, secretText, token as string), expires);
    }

    /// <summary>The domain of AWS's services for a region: the China regions have their own.</summary>
    private static string AwsDomain(string region) => region.StartsWith("cn-", StringComparison.Ordinal) ? "amazonaws.com.cn" : "amazonaws.com";

    private static readonly Regex LocalEndpoint = new("^http://(localhost|127\\.0\\.0\\.1|\\[::1\\])(:[0-9]+)?(/|\\z)", RegexOptions.CultureInvariant);

    internal static Cached<AwsCredentials> AwsCredentialsFor(Seams seams, string region) => new(
        async () =>
        {
            var hour = seams.Now() + 3_600_000L;
            var env = seams.Env;
            if (!string.IsNullOrEmpty(env("AWS_ACCESS_KEY_ID")) && env("AWS_SECRET_ACCESS_KEY") is string secret)
            {
                var session = env("AWS_SESSION_TOKEN");
                return (new AwsCredentials(env("AWS_ACCESS_KEY_ID")!, secret, string.IsNullOrEmpty(session) ? null : session), hour);
            }
            if (env("AWS_WEB_IDENTITY_TOKEN_FILE") is string tokenFile && env("AWS_ROLE_ARN") is string roleArn)
            {
                var token = Js.Trim(seams.ReadFile(tokenFile));
                // The token goes in the body of a POST, as AWS's own clients send it: an address is what proxies and logs keep
                var form = "Action=AssumeRoleWithWebIdentity&Version=2011-06-15&RoleSessionName=clikgate-signing&RoleArn=" + Uri.EscapeDataString(roleArn) + "&WebIdentityToken=" + Uri.EscapeDataString(token);
                var url = "https://sts." + region + "." + AwsDomain(region) + "/";
                var answer = await JsonAsync(seams.Fetch.FetchAsync("POST", url, Headers("Accept", "application/json", "Content-Type", "application/x-www-form-urlencoded"), Encoding.UTF8.GetBytes(form), TimeSpan.FromSeconds(10), CancellationToken.None), "AWS sign-in").ConfigureAwait(false);
                answer.TryGetValue("AssumeRoleWithWebIdentityResponse", out var response);
                var result = Js.IsObject(response) && Js.Obj(response).TryGetValue("AssumeRoleWithWebIdentityResult", out var r) ? r : null;
                return ReadAws(Js.IsObject(result) && Js.Obj(result).TryGetValue("Credentials", out var c) ? c : null, hour);
            }
            var full = env("AWS_CONTAINER_CREDENTIALS_FULL_URI");
            var relative = env("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI");
            if (full is not null || relative is not null)
            {
                var headers = new Dictionary<string, string>(StringComparer.Ordinal);
                var file = env("AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE");
                var authorization = file is not null ? Js.Trim(seams.ReadFile(file)) : env("AWS_CONTAINER_AUTHORIZATION_TOKEN");
                if (!string.IsNullOrEmpty(authorization))
                {
                    headers["Authorization"] = authorization!;
                }
                return ReadAws(await JsonAsync(seams.Fetch.FetchAsync("GET", full ?? "http://169.254.170.2" + relative, headers, null, TimeSpan.FromSeconds(5), CancellationToken.None), "the AWS container credentials address").ConfigureAwait(false), hour);
            }
            const string metadata = "http://169.254.169.254/latest";
            var tokenResponse = await seams.Fetch.FetchAsync("PUT", metadata + "/api/token", Headers("X-aws-ec2-metadata-token-ttl-seconds", "21600"), null, TimeSpan.FromSeconds(3), CancellationToken.None).ConfigureAwait(false);
            if (tokenResponse.Status != 200)
            {
                throw new VaultException("no AWS credentials were found for the key vault");
            }
            var header = Headers("X-aws-ec2-metadata-token", Js.Trim(tokenResponse.Text()));
            var roleResponse = await seams.Fetch.FetchAsync("GET", metadata + "/meta-data/iam/security-credentials/", header, null, TimeSpan.FromSeconds(3), CancellationToken.None).ConfigureAwait(false);
            if (roleResponse.Status != 200)
            {
                throw new VaultException("no AWS credentials were found for the key vault");
            }
            var name = Js.Trim(roleResponse.Text().Split('\n')[0]);
            return ReadAws(await JsonAsync(seams.Fetch.FetchAsync("GET", metadata + "/meta-data/iam/security-credentials/" + Uri.EscapeDataString(name), header, null, TimeSpan.FromSeconds(3), CancellationToken.None), "the AWS instance metadata service").ConfigureAwait(false), hour);
        },
        seams.Now,
        300_000);

    internal static async Task<ISigningKey> AwsKmsKeyAsync(Dictionary<string, object?> reference, SigningKeyRole role, Seams seams, Func<Task<AwsCredentials>> credentials)
    {
        var region = (string)reference["region"]!;
        var keyId = (string)reference["keyId"]!;
        var custom = seams.Env("AWS_ENDPOINT_URL_KMS");
        // An endpoint of one's own (a VPC endpoint) is https; plain http only for a stand-in on this machine
        if (!string.IsNullOrEmpty(custom) && !custom!.StartsWith("https://", StringComparison.Ordinal) && !LocalEndpoint.IsMatch(custom))
        {
            throw new VaultException("AWS_ENDPOINT_URL_KMS must be an https address");
        }
        var url = !string.IsNullOrEmpty(custom) ? custom! : "https://kms." + region + "." + (Equals(reference["partition"], "aws-cn") ? "amazonaws.com.cn" : "amazonaws.com") + "/";
        async Task<Dictionary<string, object?>> Call(string target, Dictionary<string, object?> body)
        {
            var text = SigningJson.Stringify(body);
            var headers = SignAwsRequest("POST", url, Headers("content-type", "application/x-amz-json-1.1", "x-amz-target", "TrentService." + target), text, region, "kms", await credentials().ConfigureAwait(false), seams.Now());
            return await JsonAsync(seams.Fetch.FetchAsync("POST", url, headers, SigningBytes.Utf8(text), TimeSpan.FromSeconds(10), CancellationToken.None), "AWS KMS").ConfigureAwait(false);
        }
        var info = await Call("GetPublicKey", new Dictionary<string, object?>(StringComparer.Ordinal) { ["KeyId"] = keyId }).ConfigureAwait(false);
        info.TryGetValue("KeySpec", out var spec);
        KeyAlgorithm? algorithm = spec is "ECC_NIST_EDWARDS25519" ? KeyAlgorithm.Ed25519 : spec is "ECC_NIST_P256" ? KeyAlgorithm.P256 : null;
        if (algorithm is null || !Equals(info.TryGetValue("KeyUsage", out var usage) ? usage : null, "SIGN_VERIFY"))
        {
            throw new VaultException("the AWS KMS key must be a signing key: ECC_NIST_EDWARDS25519 or ECC_NIST_P256 with the usage SIGN_VERIFY");
        }
        var key = ReadSpki(FromBase64(info.TryGetValue("PublicKey", out var pk) ? pk : null));
        if (key.Algorithm != algorithm)
        {
            throw new VaultException("the AWS KMS key's public key doesn't match its key spec");
        }
        return new VaultKey("aws-kms", SigningKeys.MakePublicKey(role, key.Algorithm, key.Bytes), async message =>
        {
            var answer = await Call("Sign", new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["KeyId"] = keyId,
                ["Message"] = Convert.ToBase64String(message),
                ["MessageType"] = algorithm == KeyAlgorithm.Ed25519 ? "RAW" : "DIGEST",
                ["SigningAlgorithm"] = algorithm == KeyAlgorithm.Ed25519 ? "ED25519_SHA_512" : "ECDSA_SHA_256",
            }).ConfigureAwait(false);
            return FromBase64(answer.TryGetValue("Signature", out var s) ? s : null);
        }, algorithm == KeyAlgorithm.P256);
    }

    // AZURE KEY VAULT

    private const string AzureApi = "api-version=7.4";

    private static (string Value, long ExpiresAt) AzureToken(Dictionary<string, object?> answer, Seams seams)
    {
        if (!answer.TryGetValue("access_token", out var token) || token is not string text)
        {
            throw new VaultException("Azure sign-in returned no access token");
        }
        var on = Seconds(answer.TryGetValue("expires_on", out var o) ? o : null, 0);
        var within = Seconds(answer.TryGetValue("expires_in", out var w) ? w : null, 0);
        return (text, on > 0 ? on * 1000 : seams.Now() + (within > 0 ? within : 3600) * 1000);
    }

    internal static Cached<string> AzureAccessToken(Seams seams, string resource) => new(
        async () =>
        {
            var env = seams.Env;
            var client = env("AZURE_CLIENT_ID");
            if (env("IDENTITY_ENDPOINT") is string endpoint && env("IDENTITY_HEADER") is string identityHeader)
            {
                var url = endpoint + "?api-version=2019-08-01&resource=" + Uri.EscapeDataString(resource) + (client is null ? string.Empty : "&client_id=" + Uri.EscapeDataString(client));
                return AzureToken(await JsonAsync(seams.Fetch.FetchAsync("GET", url, Headers("X-IDENTITY-HEADER", identityHeader), null, TimeSpan.FromSeconds(5), CancellationToken.None), "the Azure managed identity").ConfigureAwait(false), seams);
            }
            var tenant = env("AZURE_TENANT_ID");
            var federated = env("AZURE_FEDERATED_TOKEN_FILE");
            var clientSecret = env("AZURE_CLIENT_SECRET");
            if (tenant is not null && client is not null && (federated is not null || clientSecret is not null))
            {
                var form = "grant_type=client_credentials&client_id=" + Uri.EscapeDataString(client) + "&scope=" + Uri.EscapeDataString(resource + "/.default")
                    + (federated is not null
                        ? "&client_assertion_type=" + Uri.EscapeDataString("urn:ietf:params:oauth:client-assertion-type:jwt-bearer") + "&client_assertion=" + Uri.EscapeDataString(Js.Trim(seams.ReadFile(federated)))
                        : "&client_secret=" + Uri.EscapeDataString(clientSecret!));
                var url = (env("AZURE_AUTHORITY_HOST") ?? "https://login.microsoftonline.com") + "/" + Uri.EscapeDataString(tenant) + "/oauth2/v2.0/token";
                return AzureToken(await JsonAsync(seams.Fetch.FetchAsync("POST", url, Headers("Content-Type", "application/x-www-form-urlencoded"), Encoding.UTF8.GetBytes(form), TimeSpan.FromSeconds(10), CancellationToken.None), "Azure sign-in").ConfigureAwait(false), seams);
            }
            var metadata = "http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=" + Uri.EscapeDataString(resource) + (client is null ? string.Empty : "&client_id=" + Uri.EscapeDataString(client));
            return AzureToken(await JsonAsync(seams.Fetch.FetchAsync("GET", metadata, Headers("Metadata", "true"), null, TimeSpan.FromSeconds(5), CancellationToken.None), "the Azure managed identity").ConfigureAwait(false), seams);
        },
        seams.Now,
        120_000);

    private static byte[] Coordinate(object? text)
    {
        var bytes = FromBase64Url(text);
        if (bytes.Length > 32)
        {
            throw new VaultException("the Azure key's public key can't be read");
        }
        var output = new byte[32];
        Buffer.BlockCopy(bytes, 0, output, 32 - bytes.Length, bytes.Length);
        return output;
    }

    internal static async Task<ISigningKey> AzureKeyVaultKeyAsync(Dictionary<string, object?> reference, SigningKeyRole role, Seams seams, Func<Task<string>> accessToken)
    {
        var baseUrl = (string)reference["vaultUrl"]! + "/keys/" + (string)reference["name"]! + "/" + (string)reference["version"]!;
        var info = await JsonAsync(seams.Fetch.FetchAsync("GET", baseUrl + "?" + AzureApi, Headers("Authorization", "Bearer " + await accessToken().ConfigureAwait(false), "Content-Type", "application/json"), null, TimeSpan.FromSeconds(10), CancellationToken.None), "Azure Key Vault").ConfigureAwait(false);
        var key = info.TryGetValue("key", out var k) && Js.IsObject(k) ? Js.Obj(k) : new Dictionary<string, object?>();
        key.TryGetValue("kty", out var kty);
        key.TryGetValue("crv", out var crv);
        if (kty is not ("EC" or "EC-HSM") || !Equals(crv, "P-256"))
        {
            throw new VaultException("the Azure Key Vault key must be an EC key on the curve P-256");
        }
        var publicBytes = SigningBytes.Concat(Coordinate(key.TryGetValue("x", out var x) ? x : null), Coordinate(key.TryGetValue("y", out var y) ? y : null));
        return new VaultKey("azure-kv", SigningKeys.MakePublicKey(role, KeyAlgorithm.P256, publicBytes), async digest =>
        {
            var body = new Dictionary<string, object?>(StringComparer.Ordinal) { ["alg"] = "ES256", ["value"] = SigningBytes.Base64UrlEncode(digest) };
            var answer = await JsonAsync(seams.Fetch.FetchAsync("POST", baseUrl + "/sign?" + AzureApi, Headers("Authorization", "Bearer " + await accessToken().ConfigureAwait(false), "Content-Type", "application/json"), SigningJson.Bytes(body), TimeSpan.FromSeconds(10), CancellationToken.None), "Azure Key Vault").ConfigureAwait(false);
            return FromBase64Url(answer.TryGetValue("value", out var v) ? v : null);
        }, false);
    }

    /// <summary>
    /// Turns references into keys that sign inside the vault, signing in with what the process runs as: one sign-in per
    /// vault (and per AWS region, per Azure resource), shared by every key of this resolver.
    /// </summary>
    public static VaultResolver Resolver(IHttpFetch fetch, Func<string, string?> env, Func<long>? now = null, Func<string, string>? readFile = null)
    {
        var seams = new Seams(fetch, env, now ?? (() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()), readFile ?? File.ReadAllText);
        var signIns = new ConcurrentDictionary<string, object>(StringComparer.Ordinal);
        return async (text, role, ct) =>
        {
            var reference = ReadReference(text)
                ?? throw new VaultException("the key vault reference is not written correctly (gcp-kms://projects/…/cryptoKeys/…, aws-kms://<key ARN>, azure-kv://<vault>/keys/<name>/<version>)");
            switch ((string)reference["vault"]!)
            {
                case "gcp-kms":
                    var gcp = (Cached<string>)signIns.GetOrAdd("gcp", _ => GcpAccessToken(seams));
                    return await GcpKmsKeyAsync((string)reference["name"]!, role, seams, gcp.GetAsync).ConfigureAwait(false);
                case "aws-kms":
                    var aws = (Cached<AwsCredentials>)signIns.GetOrAdd("aws:" + (string)reference["region"]!, _ => AwsCredentialsFor(seams, (string)reference["region"]!));
                    return await AwsKmsKeyAsync(reference, role, seams, aws.GetAsync).ConfigureAwait(false);
                default:
                    var resource = Equals(reference["managedHsm"], true) ? "https://managedhsm.azure.net" : "https://vault.azure.net";
                    var azure = (Cached<string>)signIns.GetOrAdd("azure:" + resource, _ => AzureAccessToken(seams, resource));
                    return await AzureKeyVaultKeyAsync(reference, role, seams, azure.GetAsync).ConfigureAwait(false);
            }
        };
    }
}
