using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace Clikgate.Signing;

/// <summary><see cref="IHttpFetch"/> over an <see cref="HttpClient"/>: the client's own, so signing adds no second HTTP stack.</summary>
public sealed class HttpClientFetch(HttpClient http) : IHttpFetch
{
    private static readonly Lazy<HttpClientFetch> Shared = new(() => new HttpClientFetch(Internal.Requester.CreateDefault(null, false)));

    internal static IHttpFetch Default => Shared.Value;

    /// <inheritdoc/>
    public async Task<HttpFetchResponse> FetchAsync(string method, string url, IReadOnlyDictionary<string, string> headers, byte[]? body, TimeSpan timeout, CancellationToken cancellationToken)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        cts.CancelAfter(timeout);
        using var request = new HttpRequestMessage(new HttpMethod(method), url);
        if (body is not null)
        {
            request.Content = new ByteArrayContent(body);
        }
        foreach (var h in headers)
        {
            if (string.Equals(h.Key, "Content-Type", StringComparison.OrdinalIgnoreCase))
            {
                request.Content ??= new ByteArrayContent([]);
                request.Content.Headers.TryAddWithoutValidation("Content-Type", h.Value);
            }
            else
            {
                request.Headers.TryAddWithoutValidation(h.Key, h.Value);
            }
        }
        try
        {
            using var response = await http.SendAsync(request, HttpCompletionOption.ResponseContentRead, cts.Token).ConfigureAwait(false);
            var bytes = await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
            var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var h in response.Headers.Concat(response.Content.Headers))
            {
                map[h.Key] = string.Join(", ", h.Value);
            }
            return new HttpFetchResponse((int)response.StatusCode, map, bytes);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new TimeoutException("the request timed out");
        }
    }
}

/// <summary>Clikgate refused or failed a signing call.</summary>
public sealed class SigningApiException(int status, string code) : Exception("Clikgate answered " + status + " " + code)
{
    /// <summary>The HTTP status.</summary>
    public int Status { get; } = status;

    /// <summary>The error code.</summary>
    public string Code { get; } = code;
}

/// <summary>One leased request.</summary>
public sealed record LeasedRequest(string LeaseId, long LeaseSeconds, object? Request);

/// <summary>What a lease call brought.</summary>
public sealed record LeaseAnswer(IReadOnlyList<LeasedRequest> Requests, IReadOnlyList<string> RevokedKeyIds);

/// <summary>The signing calls of Clikgate's API over the outgoing connection. Nothing is opened for Clikgate to call in.</summary>
public interface ISigningApi
{
    /// <summary><c>live</c> or <c>test</c>, from the API key.</summary>
    string Mode { get; }

    /// <summary><c>POST /v1/signing/requests/lease</c>.</summary>
    Task<LeaseAnswer> LeaseAsync(Dictionary<string, object?> body, CancellationToken cancellationToken);

    /// <summary><c>POST /v1/signing/requests/{id}/result</c>: <c>accepted</c>, <c>lease_expired</c>, <c>already_completed</c>, <c>signature_rejected</c> or <c>key_revoked</c>.</summary>
    Task<string> ResultAsync(string requestId, string leaseId, SigningResponse response, CancellationToken cancellationToken);

    /// <summary><c>GET /v1/signing/requests/{id}</c>.</summary>
    Task<object?> GetRequestAsync(string requestId, CancellationToken cancellationToken);

    /// <summary><c>POST /v1/signing/requests/{id}/approval</c>.</summary>
    Task SubmitApprovalAsync(string requestId, string token, CancellationToken cancellationToken);

    /// <summary><c>POST /v1/signing/revocations</c>.</summary>
    Task SubmitRevocationAsync(Dictionary<string, object?> notice, CancellationToken cancellationToken);
}

/// <summary><see cref="ISigningApi"/> over HTTPS with the server API key.</summary>
public sealed class HttpSigningApi : ISigningApi
{
    private static readonly string[] ResultProblems = ["lease_expired", "already_completed", "signature_rejected", "key_revoked"];
    private static readonly Regex Local = new("^http://(localhost|127\\.0\\.0\\.1|\\[::1\\])(:[0-9]+)?\\z", RegexOptions.CultureInvariant);
    private readonly string _apiKey;
    private readonly string _base;
    private readonly IHttpFetch _fetch;
    private readonly string _userAgent;

    /// <summary>Creates the API for a server API key (<c>cg_live_…</c> or <c>cg_test_…</c>) and base URL (https, except localhost).</summary>
    public HttpSigningApi(string apiKey, string baseUrl, IHttpFetch fetch, string userAgent)
    {
        Mode = apiKey.StartsWith("cg_live_", StringComparison.Ordinal) ? "live"
            : apiKey.StartsWith("cg_test_", StringComparison.Ordinal) ? "test"
            : throw new ArgumentException("The signing connection needs a server API key (it starts with cg_live_ or cg_test_)", nameof(apiKey));
        var b = baseUrl.TrimEnd('/');
        if (!b.StartsWith("https://", StringComparison.Ordinal) && !Local.IsMatch(b))
        {
            throw new ArgumentException("The Clikgate API address must be https", nameof(baseUrl));
        }
        _apiKey = apiKey;
        _base = b;
        _fetch = fetch;
        _userAgent = userAgent;
    }

    /// <inheritdoc/>
    public string Mode { get; }

    /// <inheritdoc/>
    public override string ToString() => "HttpSigningApi(" + _base + ")";

    private async Task<(int Status, object? Json)> CallAsync(string method, string path, object? body, TimeSpan timeout, CancellationToken ct)
    {
        var headers = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["Authorization"] = "Bearer " + _apiKey,
            ["User-Agent"] = _userAgent,
            ["Accept"] = "application/json",
        };
        if (body is not null)
        {
            headers["Content-Type"] = "application/json";
        }
        var response = await _fetch.FetchAsync(method, _base + path, headers, body is null ? null : SigningJson.Bytes(body), timeout, ct).ConfigureAwait(false);
        object? json;
        try
        {
            var text = response.Text();
            json = text.Length == 0 ? null : SigningJson.Parse(text);
        }
        catch (SigningJsonException)
        {
            json = null;
        }
        return (response.Status, json);
    }

    private static string Code(object? json, int status) =>
        Js.IsObject(json) && Js.Obj(json).TryGetValue("error", out var error) && Js.IsObject(error) && Js.Obj(error).TryGetValue("code", out var code) && code is string c
            ? c
            : "http_" + status.ToString(System.Globalization.CultureInfo.InvariantCulture);

    private static object? Ok((int Status, object? Json) answer) =>
        answer.Status is >= 200 and < 300 ? answer.Json : throw new SigningApiException(answer.Status, Code(answer.Json, answer.Status));

    /// <inheritdoc/>
    public async Task<LeaseAnswer> LeaseAsync(Dictionary<string, object?> body, CancellationToken cancellationToken)
    {
        var wait = body.TryGetValue("wait_seconds", out var w) && Js.IsNumber(w) ? Js.Whole(w) : 25;
        // The call may wait as long as it asked to, and a little more for the network
        var json = Ok(await CallAsync("POST", "/v1/signing/requests/lease", body, TimeSpan.FromSeconds(wait + 10), cancellationToken).ConfigureAwait(false));
        var requests = new List<LeasedRequest>();
        var revoked = new List<string>();
        if (Js.IsObject(json))
        {
            var map = Js.Obj(json);
            if (map.TryGetValue("requests", out var list) && Js.IsArray(list))
            {
                foreach (var item in Js.Arr(list))
                {
                    if (Js.IsObject(item) && Js.Obj(item).TryGetValue("lease_id", out var lease) && lease is string leaseId)
                    {
                        var leased = Js.Obj(item);
                        var seconds = leased.TryGetValue("lease_seconds", out var s) && Js.IsNumber(s) ? Js.Whole(s) : 30;
                        leased.TryGetValue("request", out var request);
                        requests.Add(new LeasedRequest(leaseId, seconds, request));
                    }
                }
            }
            if (map.TryGetValue("revoked_key_ids", out var ids) && Js.IsArray(ids))
            {
                revoked.AddRange(Js.Arr(ids).OfType<string>());
            }
        }
        return new LeaseAnswer(requests, revoked);
    }

    /// <inheritdoc/>
    public async Task<string> ResultAsync(string requestId, string leaseId, SigningResponse response, CancellationToken cancellationToken)
    {
        var body = new Dictionary<string, object?>(StringComparer.Ordinal) { ["lease_id"] = leaseId, ["response"] = response.Body };
        var answer = await CallAsync("POST", "/v1/signing/requests/" + Uri.EscapeDataString(requestId) + "/result", body, TimeSpan.FromSeconds(10), cancellationToken).ConfigureAwait(false);
        if (answer.Status is >= 200 and < 300)
        {
            return "accepted";
        }
        var problem = Code(answer.Json, answer.Status);
        return ResultProblems.Contains(problem) ? problem : throw new SigningApiException(answer.Status, problem);
    }

    /// <inheritdoc/>
    public async Task<object?> GetRequestAsync(string requestId, CancellationToken cancellationToken) =>
        Ok(await CallAsync("GET", "/v1/signing/requests/" + Uri.EscapeDataString(requestId), null, TimeSpan.FromSeconds(10), cancellationToken).ConfigureAwait(false));

    /// <inheritdoc/>
    public async Task SubmitApprovalAsync(string requestId, string token, CancellationToken cancellationToken) =>
        Ok(await CallAsync("POST", "/v1/signing/requests/" + Uri.EscapeDataString(requestId) + "/approval", new Dictionary<string, object?>(StringComparer.Ordinal) { ["token"] = token }, TimeSpan.FromSeconds(10), cancellationToken).ConfigureAwait(false));

    /// <inheritdoc/>
    public async Task SubmitRevocationAsync(Dictionary<string, object?> notice, CancellationToken cancellationToken) =>
        Ok(await CallAsync("POST", "/v1/signing/revocations", notice, TimeSpan.FromSeconds(10), cancellationToken).ConfigureAwait(false));
}

/// <summary>
/// The outgoing connection: a long poll asks Clikgate for work, each request is decided and answered. Several servers
/// can run this at once; Clikgate gives each request to one of them, so each is signed once. The loop runs on the thread
/// pool and never keeps the process alive.
/// </summary>
public sealed class SigningWorker
{
    /// <summary>The shortest time between two polls that brought nothing.</summary>
    public const int MinPollIntervalMs = 1000;

    /// <summary>The longest wait after a failed poll.</summary>
    public const int MaxBackoffMs = 30_000;

    /// <summary>The wait after Clikgate refused the API key.</summary>
    public const int AuthBackoffMs = 60_000;

    private readonly Signer _signer;
    private readonly ISigningApi _api;
    private readonly ISigningLogger? _logger;
    private readonly string _sdk;
    private readonly int _waitSeconds;
    private readonly int _maxRequests;
    private readonly Func<int, CancellationToken, Task> _delay;
    private readonly Func<double> _random;
    private CancellationTokenSource? _stop;
    private Task? _loop;

    /// <summary>Creates the worker.</summary>
    public SigningWorker(Signer signer, ISigningApi api, ISigningLogger? logger, string sdk, int waitSeconds = 25, int maxRequests = 4, Func<int, CancellationToken, Task>? delay = null, Func<double>? random = null)
    {
        _signer = signer;
        _api = api;
        _logger = logger;
        _sdk = sdk;
        _waitSeconds = Math.Max(0, Math.Min(25, waitSeconds));
        _maxRequests = Math.Max(1, Math.Min(10, maxRequests));
        _delay = delay ?? ((ms, ct) => Task.Delay(ms, ct));
        var rng = new Random();
        _random = random ?? (() => rng.NextDouble());
        var id = new byte[16];
        using (var generator = RandomNumberGenerator.Create())
        {
            generator.GetBytes(id);
        }
        WorkerId = SigningBytes.HexEncode(id);
    }

    /// <summary>A random name for this process. Not a secret.</summary>
    public string WorkerId { get; }

    /// <summary>True while the loop runs.</summary>
    public bool Running => _loop is not null && !_loop.IsCompleted;

    /// <summary>Full jitter: a random wait up to 500 ms doubled per failure in a row, capped at 30 s.</summary>
    public static int BackoffMs(int failures, double random) => (int)Math.Floor(random * Math.Min(MaxBackoffMs, 500L * (1L << Math.Min(failures, 16))));

    /// <summary>The modes this worker can sign for.</summary>
    public List<string> Modes()
    {
        var output = new List<string>();
        if (_api.Mode == "live" && _signer.SigningKeys("live").Count > 0)
        {
            output.Add("live");
        }
        if (_signer.SigningKeys("test").Count > 0)
        {
            output.Add("test");
        }
        return output;
    }

    internal Dictionary<string, object?> LeaseBody(List<string> modes)
    {
        var status = _signer.Status();
        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["protocol"] = 1L,
            ["worker_id"] = WorkerId,
            ["wait_seconds"] = (long)_waitSeconds,
            ["max_requests"] = (long)_maxRequests,
            ["modes"] = modes.Select(m => (object?)m).ToList(),
            ["keys"] = status.Keys.Where(k => !k.Revoked).Select(k => (object?)new Dictionary<string, object?>(StringComparer.Ordinal) { ["kid"] = k.KeyId, ["role"] = k.Role.Wire() }).ToList(),
            ["signer"] = new Dictionary<string, object?>(StringComparer.Ordinal) { ["core"] = Signer.CoreVersion, ["sdk"] = _sdk, ["mode"] = status.Mode, ["rules"] = status.RulesDigest },
        };
    }

    private async Task AnswerAsync(LeasedRequest leased, CancellationToken ct)
    {
        var response = await _signer.HandleAsync(leased.Request, ct).ConfigureAwait(false);
        var taken = await _api.ResultAsync(response.Id, leased.LeaseId, response, ct).ConfigureAwait(false);
        switch (taken)
        {
            case "signature_rejected":
                _logger?.Log("error", "signing_signature_rejected", "Clikgate signing: Clikgate didn't accept this server's signature. The public keys in Settings › Signing don't match the keys loaded here");
                break;
            case "key_revoked":
                _logger?.Log("error", "signing_key_revoked", "Clikgate signing: this server signed with a revoked key. Put the backup key in CLIKGATE_SIGNING_KEY (or signing.key) here");
                break;
            case "accepted":
                break;
            default:
                // Another server answered first, or this one was too slow: nothing to do
                _logger?.Log("debug", "signing_result_not_needed", "Clikgate signing: request " + response.Id + " was already answered (" + taken + ")");
                break;
        }
    }

    /// <summary>One poll: asks for requests, decides each and sends the answers. Returns how many it was given.</summary>
    public async Task<int> PollOnceAsync(CancellationToken cancellationToken = default)
    {
        var modes = Modes();
        if (modes.Count == 0)
        {
            return 0;
        }
        var lease = await _api.LeaseAsync(LeaseBody(modes), cancellationToken).ConfigureAwait(false);
        _signer.NoteRevoked(lease.RevokedKeyIds);
        foreach (var leased in lease.Requests)
        {
            try
            {
                await AnswerAsync(leased, cancellationToken).ConfigureAwait(false);
            }
            catch (Exception)
            {
                _logger?.Log("warn", "signing_result_failed", "Clikgate signing: an answer couldn't be sent; Clikgate will offer the request again");
            }
        }
        return lease.Requests.Count;
    }

    /// <summary>Starts polling in the background. Never throws.</summary>
    public void Start()
    {
        if (Running)
        {
            return;
        }
        _stop = new CancellationTokenSource();
        var token = _stop.Token;
        _loop = Task.Run(() => RunAsync(token));
    }

    private async Task RunAsync(CancellationToken ct)
    {
        var failures = 0;
        var authWarned = false;
        while (!ct.IsCancellationRequested)
        {
            try
            {
                var started = DateTime.UtcNow;
                var given = await PollOnceAsync(ct).ConfigureAwait(false);
                failures = 0;
                authWarned = false;
                if (Modes().Count == 0)
                {
                    await _delay(AuthBackoffMs, ct).ConfigureAwait(false);
                }
                else if (given == 0 && (DateTime.UtcNow - started).TotalMilliseconds < MinPollIntervalMs)
                {
                    // An empty answer that came back at once must not turn into a busy loop
                    await _delay(MinPollIntervalMs, ct).ConfigureAwait(false);
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                break;
            }
            catch (Exception e)
            {
                try
                {
                    if (e is SigningApiException { Status: 401 or 403 })
                    {
                        if (!authWarned)
                        {
                            _logger?.Log("error", "signing_connection_refused", "Clikgate signing: Clikgate refused the API key for the signing connection. Signing waits until the key works");
                            authWarned = true;
                        }
                        await _delay(AuthBackoffMs, ct).ConfigureAwait(false);
                    }
                    else
                    {
                        failures++;
                        if (failures == 3)
                        {
                            _logger?.Log("warn", "signing_connection_failed", "Clikgate signing: Clikgate can't be reached. Publishing waits; trying again");
                        }
                        await _delay(BackoffMs(failures, _random()), ct).ConfigureAwait(false);
                    }
                }
                catch (OperationCanceledException)
                {
                    break;
                }
            }
        }
    }

    /// <summary>Stops polling; a poll in flight is cancelled.</summary>
    public async Task StopAsync()
    {
        _stop?.Cancel();
        if (_loop is not null)
        {
            await Task.WhenAny(_loop, Task.Delay(1000)).ConfigureAwait(false);
        }
    }
}

/// <summary>
/// The signing route, for backends that can't keep an outgoing connection: answers only requests carrying the
/// organisation's request key signature (and, when a list is set, from an allowed address). Framework-neutral.
/// </summary>
public sealed class SigningRoute(Signer signer)
{
    /// <summary>An answer: status, headers and JSON body.</summary>
    public sealed record Response(int Status, IReadOnlyDictionary<string, string> Headers, string Body);

    private static Dictionary<string, string> BaseHeaders() => new(StringComparer.Ordinal) { ["Content-Type"] = "application/json; charset=utf-8", ["Cache-Control"] = "no-store" };

    internal static Response Refuse(int status, string code, string message, string? extraName = null, string? extraValue = null)
    {
        var headers = BaseHeaders();
        if (extraName is not null && extraValue is not null)
        {
            headers[extraName] = extraValue;
        }
        var body = new Dictionary<string, object?>(StringComparer.Ordinal) { ["error"] = new Dictionary<string, object?>(StringComparer.Ordinal) { ["code"] = code, ["message"] = message } };
        return new Response(status, headers, SigningJson.Stringify(body));
    }

    /// <summary>A body larger than the limit: 413.</summary>
    public static Response TooLarge() => Refuse(413, "request_too_large", "The request is too large");

    /// <summary>
    /// In order: only POST; a request key must be set; at most 4 MiB; the address on the list; the request key's
    /// signature made within 5 minutes; JSON. Then 200 with the signer's answer. The body is never echoed or logged.
    /// </summary>
    public async Task<Response> HandleAsync(string method, Func<string, string?> header, byte[] body, string? remoteAddress, CancellationToken cancellationToken = default)
    {
        if (!string.Equals(method, "POST", StringComparison.OrdinalIgnoreCase))
        {
            return Refuse(405, "method_not_allowed", "Use POST", "Allow", "POST");
        }
        var key = signer.RequestKey;
        if (key is null)
        {
            // Without a request key nobody can prove they are Clikgate, so nobody is answered
            return Refuse(401, "request_key_not_set", "This signing route has no request key set");
        }
        if (body.Length > SigningRequest.MaxRequestBytes)
        {
            return TooLarge();
        }
        if (signer.AllowedRanges is not null && !RouteChecks.AddressAllowed(RouteChecks.ClientAddress(remoteAddress, header("x-forwarded-for"), signer.TrustedProxies), signer.AllowedRanges))
        {
            return Refuse(403, "address_not_allowed", "Requests from this address are not accepted");
        }
        var problem = RouteChecks.CheckRequestSignature(body, header("clikgate-signature"), key, signer.NowSeconds());
        if (problem is not null)
        {
            return Refuse(401, problem, "The request is not signed with this organisation’s request key");
        }
        object? value;
        try
        {
            value = SigningJson.Parse(body);
        }
        catch (SigningJsonException)
        {
            return Refuse(400, "invalid_json", "The request body is not JSON");
        }
        try
        {
            var response = await signer.HandleAsync(value, cancellationToken).ConfigureAwait(false);
            return new Response(200, BaseHeaders(), response.ToJson());
        }
        catch (Exception)
        {
            // The key couldn't sign (a key vault is down): say so, and Clikgate tries again
            return Refuse(503, "signing_unavailable", "The signing service cannot sign right now", "Retry-After", "30");
        }
    }
}
