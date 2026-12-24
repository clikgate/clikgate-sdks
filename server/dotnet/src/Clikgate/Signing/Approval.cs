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

/// <summary>
/// The organisation's own answer for a request in approval mode. Every decision names the exact documents it is for
/// (<see cref="DocumentsSha256"/>): an <c>approved</c> or <c>refused</c> without it, or for other documents, counts as
/// <c>pending</c>. In a callback, answer with <see cref="ApprovalView.Approve"/> or <see cref="ApprovalView.Refuse"/>.
/// </summary>
public sealed class ApprovalAnswer
{
    private ApprovalAnswer(string decision, string? documentsSha256, string? approver)
    {
        Decision = decision;
        DocumentsSha256 = documentsSha256;
        Approver = approver;
    }

    /// <summary><c>approved</c>, <c>refused</c> or <c>pending</c>.</summary>
    public string Decision { get; }

    /// <summary>The hash of the documents the decision is for.</summary>
    public string? DocumentsSha256 { get; }

    /// <summary>Who decided, for your own records.</summary>
    public string? Approver { get; }

    /// <summary>A person approved the documents with this hash (<see cref="ApprovalView.DocumentsSha256"/>).</summary>
    public static ApprovalAnswer Approved(string documentsSha256, string? approver = null) => new("approved", documentsSha256, approver);

    /// <summary>A person refused the documents with this hash (<see cref="ApprovalView.DocumentsSha256"/>).</summary>
    public static ApprovalAnswer Refused(string documentsSha256, string? approver = null) => new("refused", documentsSha256, approver);

    /// <summary>Nobody has decided yet: the request is held and offered again.</summary>
    public static ApprovalAnswer Pending() => new("pending", null, null);

    /// <summary>A decision that names no documents, as a careless callback might give it: it counts as pending.</summary>
    internal static ApprovalAnswer Bare(string decision) => new(decision, null, null);

    internal static ApprovalAnswer Make(string decision, string? documentsSha256, string? approver) => new(decision, documentsSha256, approver);

    /// <summary>A name as it is kept: control characters as spaces, and at most 200 code points.</summary>
    internal static string ApproverName(string value) =>
        SigningText.FirstCodePoints(new string(value.Select(c => c < 0x20 || c == 0x7f ? ' ' : c).ToArray()), 200);

    /// <summary>
    /// An answer as the approval step uses it. Anything that isn't a decision is <c>pending</c>, and so is a decision
    /// that doesn't name the documents in front of the signer (with a warning).
    /// </summary>
    internal static ApprovalAnswer Of(object? value, string digest, Action<string, string> warn)
    {
        string? decision;
        string? sha;
        object? approver;
        switch (value)
        {
            case ApprovalAnswer answer:
                decision = answer.Decision;
                sha = answer.DocumentsSha256;
                approver = answer.Approver;
                if (decision is "approved" or "refused" && sha is null)
                {
                    warn("approval_answer_not_tied", "an approval answer said \"" + decision + "\" without documents_sha256: it doesn't count. Answer with the hash of the documents it is for");
                    return Pending();
                }
                break;
            case "pending":
                return Pending();
            case "approved" or "refused":
                warn("approval_answer_not_tied", "an approval answer said \"" + (string)value + "\" without documents_sha256: it doesn't count. Answer with the hash of the documents it is for");
                return Pending();
            case Dictionary<string, object?> map:
                decision = map.TryGetValue("decision", out var d) ? d as string : null;
                map.TryGetValue("documents_sha256", out var given);
                sha = given as string;
                map.TryGetValue("approver", out approver);
                if (decision is not ("approved" or "refused"))
                {
                    return Pending();
                }
                if (given is not null && given is not string)
                {
                    warn("approval_answer_not_tied", "an approval answer said \"" + decision + "\" without documents_sha256: it doesn't count. Answer with the hash of the documents it is for");
                    return Pending();
                }
                if (sha is null)
                {
                    warn("approval_answer_not_tied", "an approval answer said \"" + decision + "\" without documents_sha256: it doesn't count. Answer with the hash of the documents it is for");
                    return Pending();
                }
                break;
            default:
                return Pending();
        }
        if (decision is not ("approved" or "refused"))
        {
            return Pending();
        }
        if (sha != digest)
        {
            warn("approval_answer_not_tied", "an approval answer said \"" + decision + "\" for other documents than the ones in this request: it doesn't count");
            return Pending();
        }
        var name = approver is string text && SigningBytes.IsWellFormed(text) ? ApproverName(text) : null;
        return new ApprovalAnswer(decision, digest, name);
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

    /// <summary>
    /// Approved, for the documents your tool approved: <paramref name="documentsSha256"/> is the hash your tool stored when
    /// the person decided. It counts only when it is the hash of the documents in front of the signer now
    /// (<see cref="DocumentsSha256"/>), so a decision can never move to other documents.
    /// </summary>
    public ApprovalAnswer Approve(string? documentsSha256, string? approver = null) => ApprovalAnswer.Make("approved", documentsSha256, approver);

    /// <summary>Refused, in the same way as <see cref="Approve"/>.</summary>
    public ApprovalAnswer Refuse(string? documentsSha256, string? approver = null) => ApprovalAnswer.Make("refused", documentsSha256, approver);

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

    public static Dictionary<string, object?>? ReadToken(string token, IReadOnlyList<SigningPublicKey> keys) => ReadSignedToken(token, keys)?.Payload;

    /// <summary>The payload of a token and the key that signed it, only when one of <paramref name="keys"/> did, for the purpose <c>approval</c>. Never throws.</summary>
    public static (Dictionary<string, object?> Payload, string KeyId)? ReadSignedToken(string token, IReadOnlyList<SigningPublicKey> keys)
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
            return Js.IsObject(value) && Js.Obj(value).TryGetValue("v", out var v) && Js.Same(v, 1L) ? (Js.Obj(value), key.KeyId) : null;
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

    /// <summary>What the signer remembers inside one process: which requests it already sent a link for, and when.</summary>
    public sealed class NotifiedMemory
    {
        private const int MaxNotified = 10_000;
        private readonly Dictionary<string, long> _sent = new(StringComparer.Ordinal);

        public bool Has(string key)
        {
            lock (_sent)
            {
                return _sent.ContainsKey(key);
            }
        }

        public void Add(string key, long nowSeconds)
        {
            lock (_sent)
            {
                Forget(_sent, nowSeconds);
                _sent[key] = nowSeconds;
            }
        }

        /// <summary>
        /// Makes room in a memory of what happened when: what is older than an hour goes first, then the oldest entries.
        /// What happened in the last hour is never forgotten for the sake of room, while there is any other.
        /// </summary>
        internal static void Forget(Dictionary<string, long> memory, long nowSeconds)
        {
            if (memory.Count < MaxNotified)
            {
                return;
            }
            foreach (var old in memory.Where(e => e.Value <= nowSeconds - 3600).Select(e => e.Key).ToList())
            {
                memory.Remove(old);
            }
            foreach (var oldest in memory.OrderBy(e => e.Value).Select(e => e.Key).ToList())
            {
                if (memory.Count < MaxNotified)
                {
                    break;
                }
                memory.Remove(oldest);
            }
        }

        /// <summary>How many links this process sent in the hour before <paramref name="nowSeconds"/>.</summary>
        public int SentInTheLastHour(long nowSeconds)
        {
            lock (_sent)
            {
                return _sent.Values.Count(sent => sent > nowSeconds - 3600);
            }
        }
    }

    public sealed record Context(SigningRequest Request, string Digest, IReadOnlyList<ISigningKey> Keys, long NowSeconds, SigningRules Rules, ApprovalCallback? Callback, Func<string, string?> Secret, IHttpFetch Fetch, Action<string, string> Warn, NotifiedMemory? Notified = null);

    /// <summary>The longest an approval tool may take to answer, and the most it may answer with.</summary>
    private static readonly TimeSpan WebhookTimeout = TimeSpan.FromSeconds(10);
    private const long WebhookMaxBytes = 65_536;

    public sealed record Outcome(string Kind, string? State = null, int RetryAfter = 0);

    private static readonly Dictionary<string, string> JsonHeaders = new(StringComparer.Ordinal) { ["Content-Type"] = "application/json" };

    private static async Task<ApprovalAnswer> AskWebhookAsync(Context context, CancellationToken ct)
    {
        var secretEnv = context.Rules.WebhookSecretEnv!;
        var secret = context.Secret(secretEnv);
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
            var response = await Fetches.BoundedAsync(context.Fetch, "POST", context.Rules.WebhookUrl!, headers, SigningBytes.Utf8(body), WebhookTimeout, WebhookMaxBytes, ct).ConfigureAwait(false);
            if (response.Status != 200)
            {
                context.Warn("approval_webhook_failed", "the approval webhook answered " + response.Status.ToString(CultureInfo.InvariantCulture));
                return ApprovalAnswer.Pending();
            }
            return ApprovalAnswer.Of(SigningJson.Parse(response.Text()), context.Digest, context.Warn);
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
            ["mode"] = request.Mode,
            ["documents_sha256"] = digest,
            ["expires_at"] = nowSeconds + LinkHours * 3600L,
        }, ct).ConfigureAwait(false);
        return baseUrl + (baseUrl.IndexOf('?') >= 0 ? "&" : "?") + "token=" + Uri.EscapeDataString(token);
    }

    /// <summary>
    /// Text from Clikgate for a chat message: no control characters, no backtick, and none of the three characters a chat
    /// tool reads as markup. It is then shown as code, not as a message.
    /// </summary>
    public static string ChatText(string value)
    {
        // No invisible character (the remove ranges of the folding table, which hold the marks that turn a line around)
        var visible = new StringBuilder();
        foreach (var c in SigningBytes.IsWellFormed(value) ? Js.Chars(value) : [])
        {
            var codePoint = Js.CodePoint(c);
            if (codePoint < 0x80 || !TextData.InRanges(codePoint, TextData.Instance.FoldRemove))
            {
                visible.Append(c);
            }
        }
        var clean = SigningText.FirstCodePoints(new string(visible.ToString().Select(c => c < 0x20 || c == 0x7f || c == '`' ? ' ' : c).ToArray()), 120);
        // Nothing but spaces is shown as a dash
        if (clean.Replace(" ", string.Empty).Length == 0)
        {
            return "`-`";
        }
        return "`" + clean.Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;") + "`";
    }

    private static async Task<bool> SendLinksAsync(Context context, CancellationToken ct)
    {
        var url = await ReviewUrlAsync(context.Request, context.Digest, context.Keys[0], context.NowSeconds, context.Rules.LinksBaseUrl!, ct).ConfigureAwait(false);
        var name = context.Request.Info.TryGetValue("message_name", out var raw) && raw is string n ? n : context.Request.Id;
        var who = context.Request.Publisher.Email ?? "API key " + (context.Request.Publisher.ApiKeyPrefix ?? string.Empty);
        try
        {
            var slackEnv = context.Rules.LinksSlackWebhookEnv;
            if (slackEnv is not null)
            {
                var hook = context.Secret(slackEnv);
                if (string.IsNullOrEmpty(hook))
                {
                    context.Warn("approval_notify_failed", slackEnv + " isn't set: the approval link can't be sent");
                    return false;
                }
                if (!Addresses.ReadServiceAddress(hook!).Ok)
                {
                    context.Warn("approval_notify_failed", slackEnv + " isn't an https address: the approval link can't be sent");
                    return false;
                }
                var text = context.Request.Purpose == "withdraw"
                    ? "Taking an in-app message away is waiting for your approval before it is signed: " + ChatText(name) + " (" + context.Request.Mode + "), ended in Clikgate by " + ChatText(who) + ". Review it: " + url
                    : context.Request.Purpose == "settings"
                    ? "The delivery settings of your in-app messages (" + context.Request.Mode + ") are waiting for your approval before they are signed. They were changed in Clikgate by " + ChatText(who) + ". Review them: " + url
                    : "An in-app message is waiting for your approval before it is signed: " + ChatText(name) + " (" + context.Request.Mode + "), published in Clikgate by " + ChatText(who) + ". Review it: " + url;
                var response = await Fetches.BoundedAsync(context.Fetch, "POST", hook!, JsonHeaders, SigningJson.Bytes(new Dictionary<string, object?>(StringComparer.Ordinal) { ["text"] = text }), WebhookTimeout, WebhookMaxBytes, ct).ConfigureAwait(false);
                if (response.Status < 200 || response.Status >= 300)
                {
                    throw new InvalidOperationException(response.Status.ToString(CultureInfo.InvariantCulture));
                }
            }
            var notify = context.Rules.LinksNotifyWebhook;
            if (notify is not null)
            {
                var secretEnv = context.Rules.LinksNotifySecretEnv;
                var secret = secretEnv is null ? null : context.Secret(secretEnv);
                if (string.IsNullOrEmpty(secret))
                {
                    context.Warn("approval_notify_failed", "the notify webhook's secret (" + (secretEnv ?? string.Empty) + ") isn't set: the approval link can't be sent");
                    return false;
                }
                var payload = new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["type"] = "clikgate.signing.approval_requested",
                    ["request"] = new ApprovalView(context.Request, context.Digest).ToMap(false),
                    ["review_url"] = url,
                };
                var body = SigningJson.Stringify(payload);
                var headers = new Dictionary<string, string>(StringComparer.Ordinal)
                {
                    ["Content-Type"] = "application/json",
                    ["Clikgate-Signing-Signature"] = WebhookSignature(body, secret!, context.NowSeconds),
                };
                var response = await Fetches.BoundedAsync(context.Fetch, "POST", notify, headers, SigningBytes.Utf8(body), WebhookTimeout, WebhookMaxBytes, ct).ConfigureAwait(false);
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

    /// <summary>A token counts only for this request, this mode and these exact documents.</summary>
    private static bool Mine(Dictionary<string, object?>? token, string type, SigningRequest request, string digest) =>
        token is not null && Equals(Get(token, "type"), type) && Equals(Get(token, "request_id"), request.Id) && Equals(Get(token, "mode"), request.Mode) && Equals(Get(token, "documents_sha256"), digest);

    /// <summary>
    /// True when a request is a renewal of what this signer signed: for every document, <c>renews</c> holds a signed
    /// document that is the same but for its end, which hasn't passed, and a signature of it by one of
    /// <paramref name="keys"/>, the keys this request would be signed with. Only <c>publish</c> and <c>settings</c>
    /// requests renew. Never throws; anything that doesn't hold is false, and the request then waits like any other.
    /// </summary>
    internal static bool RenewsWhatWasSigned(SigningRequest request, IReadOnlyList<SigningPublicKey> keys, long nowSeconds)
    {
        var renews = request.Renews;
        if (renews is null || request.Purpose is not ("publish" or "settings"))
        {
            return false;
        }
        var count = request.Documents.Count;
        if (renews.Documents.Count != count || renews.Signatures.Count != count)
        {
            return false;
        }
        var settings = request.Purpose == "settings";
        var purpose = settings ? "inapp-settings" : "inapp-message";
        for (var index = 0; index < count; index++)
        {
            var text = request.Documents[index];
            var previous = renews.Documents[index];
            // Both read as documents of the kind this request signs, so both are canonical; a preview has no end to renew
            long? end;
            long? endBefore;
            if (settings)
            {
                var now = Documents.ReadSettings(text);
                var before = Documents.ReadSettings(previous);
                if (!now.Ok || !before.Ok)
                {
                    return false;
                }
                end = now.Document!.NotAfter;
                endBefore = before.Document!.NotAfter;
            }
            else
            {
                var now = Documents.ReadMessage(text, true);
                var before = Documents.ReadMessage(previous, false);
                if (!now.Ok || !before.Ok || now.Document!.Preview || before.Document!.Preview)
                {
                    return false;
                }
                end = now.Document.NotAfter;
                endBefore = before.Document.NotAfter;
            }
            // A signature that has run out renews nothing, and a renewal ends later than what it renews
            if (end is null || endBefore is null || endBefore <= nowSeconds || end <= endBefore)
            {
                return false;
            }
            // The same bytes but for the end: nothing added, nothing left out, nothing changed
            string same;
            try
            {
                var value = CanonicalJson.Read(previous);
                if (!Js.IsObject(value))
                {
                    return false;
                }
                same = CanonicalJson.Write(new Dictionary<string, object?>(Js.Obj(value), StringComparer.Ordinal) { ["not_after"] = end.Value });
            }
            catch (Exception e) when (e is CanonicalException or ArgumentException or InvalidOperationException)
            {
                return false;
            }
            if (!string.Equals(same, text, StringComparison.Ordinal))
            {
                return false;
            }
            // Signed by a key this request would be signed with, for the purpose it would be signed for
            var bytes = SigningBytes.Utf8(previous);
            var signed = false;
            foreach (var signature in renews.Signatures[index])
            {
                foreach (var key in keys)
                {
                    if (string.Equals(key.KeyId, signature.Kid, StringComparison.Ordinal) && Signatures.Verify(key, purpose, bytes, signature))
                    {
                        signed = true;
                    }
                }
            }
            if (!signed)
            {
                return false;
            }
        }
        return true;
    }

    /// <summary>
    /// True when a withdrawal brings what shows that this signer signed the message it takes away: one signed message
    /// document that is not a preview, for the notice's organisation, mode and message, of a version not below the one
    /// the notice names, with a signature of it by one of <paramref name="keys"/>, the keys this request would be signed
    /// with. Its end plays no part: a message that ended long ago can still be taken away. Never throws.
    /// </summary>
    internal static bool WithdrawsWhatWasSigned(SigningRequest request, WithdrawalNotice notice, IReadOnlyList<SigningPublicKey> keys)
    {
        var withdraws = request.Withdraws;
        if (request.Purpose != "withdraw" || withdraws is null || withdraws.Documents.Count != 1 || withdraws.Signatures.Count != 1)
        {
            return false;
        }
        var text = withdraws.Documents[0];
        var read = Documents.ReadMessage(text, false);
        if (!read.Ok)
        {
            return false;
        }
        var d = read.Document!;
        if (d.Preview || d.Org != notice.Org || d.Mode != notice.Mode || d.MessageId != notice.MessageId)
        {
            return false;
        }
        // Only versions this signer signed: a notice never reaches past them, so a later version can always be published
        if (notice.ThroughVersion > d.Version)
        {
            return false;
        }
        var bytes = SigningBytes.Utf8(text);
        foreach (var signature in withdraws.Signatures[0])
        {
            foreach (var key in keys)
            {
                if (string.Equals(key.KeyId, signature.Kid, StringComparison.Ordinal) && Signatures.Verify(key, "inapp-message", bytes, signature))
                {
                    return true;
                }
            }
        }
        return false;
    }

    /// <summary>True when a state token of this signer says this request, with these documents, is already on hold.</summary>
    public static bool IsHeldAlready(SigningRequest request, string digest, IReadOnlyList<ISigningKey> keys) =>
        request.SignerState is not null && Mine(ReadToken(request.SignerState, keys.Select(k => k.PublicKey).ToList()), "approval_state", request, digest);

    private static object? Get(Dictionary<string, object?> map, string key) => map.TryGetValue(key, out var v) ? v : null;

    public static async Task<Outcome> StepAsync(Context context, CancellationToken ct)
    {
        var publicKeys = context.Keys.Select(k => k.PublicKey).ToList();
        var heldSince = context.NowSeconds;
        var notified = false;
        var earlier = context.Request.SignerState is null ? null : ReadToken(context.Request.SignerState, publicKeys);
        if (Mine(earlier, "approval_state", context.Request, context.Digest) && Js.IsNumber(Get(earlier!, "held_since")) && Js.Number(earlier!["held_since"]) <= context.NowSeconds)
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
            if (!Mine(token, "approval", context.Request, context.Digest) || !Js.IsNumber(Get(token!, "expires_at")) || Js.Number(token!["expires_at"]) < context.NowSeconds)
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
                answer = ApprovalAnswer.Of(await context.Callback(new ApprovalView(context.Request, context.Digest)).ConfigureAwait(false), context.Digest, context.Warn);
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
            // One link per request and content from this process, however often Clikgate offers the request
            var key = context.Request.Id + ":" + context.Digest;
            if (!notified && context.Notified?.Has(key) == true)
            {
                notified = true;
            }
            if (!notified)
            {
                // Whoever controls Clikgate can make up requests without end. The approvers' channel gets only so many
                // links an hour; a request over that waits, and gets its link when there is room
                if (context.Notified is not null && context.Notified.SentInTheLastHour(context.NowSeconds) >= context.Rules.LinksMaxPerHour)
                {
                    context.Warn("approval_links_limit", "more than " + context.Rules.LinksMaxPerHour.ToString(CultureInfo.InvariantCulture) + " approval links in an hour: this request waits for its link (approval.links.max_per_hour)");
                }
                else
                {
                    notified = await SendLinksAsync(context, ct).ConfigureAwait(false);
                    if (notified)
                    {
                        context.Notified?.Add(key, context.NowSeconds);
                    }
                }
            }
            // Clikgate offers the request again as soon as a decision is handed in; this is only the fallback
            retryAfter = notified ? 300 : 60;
        }
        var state = await MakeTokenAsync(context.Keys[0], new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["v"] = 1L,
            ["type"] = "approval_state",
            ["request_id"] = context.Request.Id,
            ["mode"] = context.Request.Mode,
            ["documents_sha256"] = context.Digest,
            ["held_since"] = heldSince,
            ["notified"] = notified,
        }, ct).ConfigureAwait(false);
        return new Outcome("held", state, retryAfter);
    }

    public static Task<string> DecisionTokenAsync(ISigningKey key, string requestId, string mode, string digest, string decision, string approver, long nowSeconds, CancellationToken ct)
    {
        return MakeTokenAsync(key, new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["v"] = 1L,
            ["type"] = "approval",
            ["request_id"] = requestId,
            ["mode"] = mode,
            ["documents_sha256"] = digest,
            ["decision"] = decision,
            // A name typed into a form: control characters have no place in it
            ["approver"] = ApprovalAnswer.ApproverName(SigningBytes.IsWellFormed(approver) ? approver : string.Empty),
            ["decided_at"] = nowSeconds,
            ["expires_at"] = nowSeconds + 24 * 3600L,
        }, ct);
    }
}

/// <summary>Your own answer for a request in approval mode (anything thrown counts as pending).</summary>
public delegate Task<ApprovalAnswer> ApprovalCallback(ApprovalView request);
