using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Clikgate.Signing;

/// <summary>An HTTP answer for the signing core.</summary>
public sealed class HttpFetchResponse(int status, IReadOnlyDictionary<string, string> headers, byte[] body)
{
    /// <summary>The status.</summary>
    public int Status { get; } = status;

    /// <summary>The headers.</summary>
    public IReadOnlyDictionary<string, string> Headers { get; } = headers;

    /// <summary>The body.</summary>
    public byte[] Body { get; } = body;

    /// <summary>The body as UTF-8 text.</summary>
    public string Text() => Encoding.UTF8.GetString(Body);
}

/// <summary>
/// The one HTTP call the signing core makes (approval webhooks, key vaults, the outgoing connection): one request, no
/// redirects, a timeout for the whole call. The client passes its own <c>HttpClient</c>.
/// </summary>
public interface IHttpFetch
{
    /// <summary>Sends one request.</summary>
    Task<HttpFetchResponse> FetchAsync(string method, string url, IReadOnlyDictionary<string, string> headers, byte[]? body, TimeSpan timeout, CancellationToken cancellationToken);
}

/// <summary>The organisation's own answer for a request in approval mode.</summary>
public sealed class ApprovalAnswer
{
    private ApprovalAnswer(string decision, string? approver)
    {
        Decision = decision;
        Approver = approver is { Length: > 200 } ? approver.Substring(0, 200) : approver;
    }

    /// <summary><c>approved</c>, <c>refused</c> or <c>pending</c>.</summary>
    public string Decision { get; }

    /// <summary>Who decided, for your own records.</summary>
    public string? Approver { get; }

    /// <summary>A person approved it.</summary>
    public static ApprovalAnswer Approved(string? approver = null) => new("approved", approver);

    /// <summary>A person refused it.</summary>
    public static ApprovalAnswer Refused(string? approver = null) => new("refused", approver);

    /// <summary>Nobody has decided yet: the request is held and offered again.</summary>
    public static ApprovalAnswer Pending() => new("pending", null);

    internal static ApprovalAnswer Of(object? value)
    {
        switch (value)
        {
            case ApprovalAnswer answer:
                return answer;
            case "approved" or "refused" or "pending":
                return new ApprovalAnswer((string)value, null);
        }
        if (Js.IsObject(value) && Js.Obj(value).TryGetValue("decision", out var decision) && decision is "approved" or "refused" or "pending")
        {
            Js.Obj(value).TryGetValue("approver", out var approver);
            return new ApprovalAnswer((string)decision!, approver as string);
        }
        // Anything else is not a yes
        return Pending();
    }
}

/// <summary>What an approver is asked about: the request as Clikgate sent it, with the hash that names its documents.</summary>
public sealed class ApprovalView
{
    private readonly SigningRequest _request;

    internal ApprovalView(SigningRequest request, string documentsSha256)
    {
        _request = request;
        DocumentsSha256 = documentsSha256;
    }

    /// <summary>The request ID.</summary>
    public string Id => _request.Id;

    /// <summary><c>publish</c> or <c>preview</c>.</summary>
    public string Purpose => _request.Purpose;

    /// <summary><c>live</c> or <c>test</c>.</summary>
    public string Mode => _request.Mode;

    /// <summary>The organisation.</summary>
    public string OrganizationId => _request.OrganizationId;

    /// <summary>Who Clikgate says published it.</summary>
    public SigningPerson Publisher => _request.Publisher;

    /// <summary>Who approved it in Clikgate.</summary>
    public SigningPerson? Approver => _request.Approver;

    /// <summary>For people to read.</summary>
    public IReadOnlyDictionary<string, object?> Info => _request.Info;

    /// <summary>Exactly what would be signed.</summary>
    public IReadOnlyList<string> Documents => _request.Documents;

    /// <summary>One hash for these documents; an approval is for this hash only.</summary>
    public string DocumentsSha256 { get; }

    internal Dictionary<string, object?> ToMap(bool withDocuments)
    {
        var output = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["id"] = _request.Id,
            ["purpose"] = _request.Purpose,
            ["mode"] = _request.Mode,
            ["organization_id"] = _request.OrganizationId,
            ["publisher"] = _request.Publisher.ToMap(),
            ["approver"] = _request.Approver?.ToMap(),
            ["info"] = _request.Info,
        };
        if (withDocuments)
        {
            output["documents"] = _request.Documents.Select(d => (object?)d).ToList();
        }
        output["documents_sha256"] = DocumentsSha256;
        return output;
    }
}

/// <summary>
/// Approval: a request waits until a person in the organisation's own system says yes. The signer keeps nothing between
/// requests: what it must remember travels in tokens it signs with its own key.
/// </summary>
internal static class Approval
{
    private const int LinkHours = 168;

    public static async Task<string> MakeTokenAsync(ISigningKey key, Dictionary<string, object?> payload, CancellationToken ct)
    {
        var text = CanonicalJson.Bytes(payload);
        var signature = await Signatures.SignAsync(key, "approval", text, ct).ConfigureAwait(false);
        return SigningBytes.Base64UrlEncode(text) + "." + signature.Kid + "." + signature.Sig;
    }

    public static Dictionary<string, object?>? ReadToken(string token, IReadOnlyList<SigningPublicKey> keys)
    {
        var parts = token.Split('.');
        if (parts.Length != 3)
        {
            return null;
        }
        var bytes = SigningBytes.Base64UrlDecode(parts[0]);
        var key = keys.FirstOrDefault(k => k.KeyId == parts[1]);
        if (bytes is null || key is null || !Signatures.Verify(key, "approval", bytes, new DocumentSignature(parts[1], parts[2])))
        {
            return null;
        }
        try
        {
            var value = CanonicalJson.Read(SigningBytes.Utf8Decode(bytes) ?? string.Empty);
            return Js.IsObject(value) && Js.Obj(value).TryGetValue("v", out var v) && Js.Same(v, 1L) ? Js.Obj(value) : null;
        }
        catch (CanonicalException)
        {
            return null;
        }
    }

    public static string WebhookSignature(string body, string secret, long timestamp)
    {
        var t = timestamp.ToString(CultureInfo.InvariantCulture);
        return "t=" + t + ",v1=" + SigningBytes.HexEncode(SigningBytes.HmacSha256(SigningBytes.Utf8(secret), SigningBytes.Utf8(t + "." + body)));
    }

    public sealed record Context(SigningRequest Request, string Digest, IReadOnlyList<ISigningKey> Keys, long NowSeconds, SigningRules Rules, ApprovalCallback? Callback, Func<string, string?> Env, IHttpFetch Fetch, Action<string, string> Warn);

    public sealed record Outcome(string Kind, string? State = null, int RetryAfter = 0);

    private static readonly Dictionary<string, string> JsonHeaders = new(StringComparer.Ordinal) { ["Content-Type"] = "application/json" };

    private static async Task<ApprovalAnswer> AskWebhookAsync(Context context, CancellationToken ct)
    {
        var secretEnv = context.Rules.WebhookSecretEnv!;
        var secret = context.Env(secretEnv);
        if (string.IsNullOrEmpty(secret))
        {
            context.Warn("approval_webhook_secret_missing", "the approval webhook's secret (" + secretEnv + ") isn't set: nothing can be approved");
            return ApprovalAnswer.Pending();
        }
        var body = SigningJson.Stringify(new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["type"] = "clikgate.signing.approval_request",
            ["request"] = new ApprovalView(context.Request, context.Digest).ToMap(true),
        });
        try
        {
            var headers = new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["Content-Type"] = "application/json",
                ["Clikgate-Signing-Signature"] = WebhookSignature(body, secret!, context.NowSeconds),
            };
            var response = await context.Fetch.FetchAsync("POST", context.Rules.WebhookUrl!, headers, SigningBytes.Utf8(body), TimeSpan.FromSeconds(10), ct).ConfigureAwait(false);
            if (response.Status != 200)
            {
                context.Warn("approval_webhook_failed", "the approval webhook answered " + response.Status.ToString(CultureInfo.InvariantCulture));
                return ApprovalAnswer.Pending();
            }
            return ApprovalAnswer.Of(SigningJson.Parse(response.Text()));
        }
        catch (Exception)
        {
            context.Warn("approval_webhook_failed", "the approval webhook couldn't be reached or didn't answer JSON");
            return ApprovalAnswer.Pending();
        }
    }

    public static async Task<string> ReviewUrlAsync(SigningRequest request, string digest, ISigningKey key, long nowSeconds, string baseUrl, CancellationToken ct)
    {
        var token = await MakeTokenAsync(key, new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["v"] = 1L,
            ["type"] = "approval_link",
            ["request_id"] = request.Id,
            ["documents_sha256"] = digest,
            ["expires_at"] = nowSeconds + LinkHours * 3600L,
        }, ct).ConfigureAwait(false);
        return baseUrl + (baseUrl.IndexOf('?') >= 0 ? "&" : "?") + "token=" + Uri.EscapeDataString(token);
    }

    private static async Task<bool> SendLinksAsync(Context context, CancellationToken ct)
    {
        var url = await ReviewUrlAsync(context.Request, context.Digest, context.Keys[0], context.NowSeconds, context.Rules.LinksBaseUrl!, ct).ConfigureAwait(false);
        var name = context.Request.Info.TryGetValue("message_name", out var raw) && raw is string n ? (n.Length > 120 ? n.Substring(0, 120) : n) : context.Request.Id;
        var who = context.Request.Publisher.Email ?? "API key " + (context.Request.Publisher.ApiKeyPrefix ?? string.Empty);
        try
        {
            var slackEnv = context.Rules.LinksSlackWebhookEnv;
            if (slackEnv is not null)
            {
                var hook = context.Env(slackEnv);
                if (string.IsNullOrEmpty(hook))
                {
                    context.Warn("approval_notify_failed", slackEnv + " isn't set: the approval link can't be sent");
                    return false;
                }
                var text = "An in-app message is waiting for your approval before it is signed: \"" + name + "\" (" + context.Request.Mode + "), published in Clikgate by " + who + ". Review it: " + url;
                var response = await context.Fetch.FetchAsync("POST", hook!, JsonHeaders, SigningJson.Bytes(new Dictionary<string, object?>(StringComparer.Ordinal) { ["text"] = text }), TimeSpan.FromSeconds(10), ct).ConfigureAwait(false);
                if (response.Status < 200 || response.Status >= 300)
                {
                    throw new InvalidOperationException(response.Status.ToString(CultureInfo.InvariantCulture));
                }
            }
            var notify = context.Rules.LinksNotifyWebhook;
            if (notify is not null)
            {
                var payload = new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["type"] = "clikgate.signing.approval_requested",
                    ["request"] = new ApprovalView(context.Request, context.Digest).ToMap(false),
                    ["review_url"] = url,
                };
                var response = await context.Fetch.FetchAsync("POST", notify, JsonHeaders, SigningJson.Bytes(payload), TimeSpan.FromSeconds(10), ct).ConfigureAwait(false);
                if (response.Status < 200 || response.Status >= 300)
                {
                    throw new InvalidOperationException(response.Status.ToString(CultureInfo.InvariantCulture));
                }
            }
            return true;
        }
        catch (Exception)
        {
            context.Warn("approval_notify_failed", "the approval link couldn't be sent; it will be tried again");
            return false;
        }
    }

    private static bool Mine(Dictionary<string, object?>? token, string type, Context context) =>
        token is not null && Equals(Get(token, "type"), type) && Equals(Get(token, "request_id"), context.Request.Id) && Equals(Get(token, "documents_sha256"), context.Digest);

    private static object? Get(Dictionary<string, object?> map, string key) => map.TryGetValue(key, out var v) ? v : null;

    public static async Task<Outcome> StepAsync(Context context, CancellationToken ct)
    {
        var publicKeys = context.Keys.Select(k => k.PublicKey).ToList();
        var heldSince = context.NowSeconds;
        var notified = false;
        var earlier = context.Request.SignerState is null ? null : ReadToken(context.Request.SignerState, publicKeys);
        if (Mine(earlier, "approval_state", context) && Js.IsNumber(Get(earlier!, "held_since")) && Js.Number(earlier!["held_since"]) <= context.NowSeconds)
        {
            heldSince = Js.Whole(earlier!["held_since"]);
            notified = Get(earlier!, "notified") is true;
        }
        if (context.NowSeconds - heldSince > context.Rules.ApprovalTimeoutHours * 3600L)
        {
            return new Outcome("timed_out");
        }
        // A decision made on the organisation's own review page, carried here by Clikgate
        foreach (var handed in context.Request.Approvals)
        {
            var token = ReadToken(handed, publicKeys);
            if (!Mine(token, "approval", context) || !Js.IsNumber(Get(token!, "expires_at")) || Js.Number(token!["expires_at"]) < context.NowSeconds)
            {
                continue;
            }
            if (Equals(Get(token!, "decision"), "approved"))
            {
                return new Outcome("approved");
            }
            if (Equals(Get(token!, "decision"), "refused"))
            {
                return new Outcome("refused");
            }
        }
        var retryAfter = 30;
        if (context.Callback is not null)
        {
            ApprovalAnswer answer;
            try
            {
                answer = ApprovalAnswer.Of(await context.Callback(new ApprovalView(context.Request, context.Digest)).ConfigureAwait(false));
            }
            catch (Exception)
            {
                context.Warn("approval_callback_failed", "the approval callback threw: the request stays on hold");
                answer = ApprovalAnswer.Pending();
            }
            if (answer.Decision != "pending")
            {
                return new Outcome(answer.Decision);
            }
        }
        else if (context.Rules.WebhookUrl is not null)
        {
            var answer = await AskWebhookAsync(context, ct).ConfigureAwait(false);
            if (answer.Decision != "pending")
            {
                return new Outcome(answer.Decision);
            }
        }
        else if (context.Rules.LinksBaseUrl is not null)
        {
            if (!notified)
            {
                notified = await SendLinksAsync(context, ct).ConfigureAwait(false);
            }
            // Clikgate offers the request again as soon as a decision is handed in; this is only the fallback
            retryAfter = notified ? 300 : 60;
        }
        var state = await MakeTokenAsync(context.Keys[0], new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["v"] = 1L,
            ["type"] = "approval_state",
            ["request_id"] = context.Request.Id,
            ["documents_sha256"] = context.Digest,
            ["held_since"] = heldSince,
            ["notified"] = notified,
        }, ct).ConfigureAwait(false);
        return new Outcome("held", state, retryAfter);
    }

    public static Task<string> DecisionTokenAsync(ISigningKey key, string requestId, string digest, string decision, string approver, long nowSeconds, CancellationToken ct)
    {
        var clean = new string(approver.Select(c => c < 0x20 ? ' ' : c).ToArray());
        return MakeTokenAsync(key, new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["v"] = 1L,
            ["type"] = "approval",
            ["request_id"] = requestId,
            ["documents_sha256"] = digest,
            ["decision"] = decision,
            ["approver"] = clean.Length > 200 ? clean.Substring(0, 200) : clean,
            ["decided_at"] = nowSeconds,
            ["expires_at"] = nowSeconds + 24 * 3600L,
        }, ct);
    }
}

/// <summary>Your own answer for a request in approval mode (anything thrown counts as pending).</summary>
public delegate Task<ApprovalAnswer> ApprovalCallback(ApprovalView request);
