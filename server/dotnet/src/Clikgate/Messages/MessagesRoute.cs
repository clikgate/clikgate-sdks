using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Clikgate.Signing;

namespace Clikgate.Messaging;

/// <summary>
/// The webhook route, for backends that can't keep a connection open: Clikgate posts the event
/// <c>send_request.created</c>, signed with the endpoint's secret, and the answer's body is what became of the message.
/// Framework-neutral: <c>app.MapClikgateMessages()</c> from <c>Clikgate.AspNetCore</c> calls it. In another framework,
/// call <see cref="BeforeBody"/> before you read the body, then <see cref="HandleAsync"/>.
/// </summary>
public sealed class MessagesRoute
{
    /// <summary>The most bytes a body may have.</summary>
    public const int MaxBodyBytes = 4_194_304;

    private const string NotSigned = "The request is not signed by Clikgate";
    private readonly Func<IReadOnlyList<string>> _secrets;
    private readonly IClikgateClock _clock;
    private readonly Func<Dictionary<string, object?>, Task<Response>> _events;

    internal MessagesRoute(Func<IReadOnlyList<string>> secrets, IClikgateClock clock, Func<Dictionary<string, object?>, Task<Response>> events)
    {
        _secrets = secrets;
        _clock = clock;
        _events = events;
    }

    /// <summary>An answer: status, headers and a body, which can be empty.</summary>
    public sealed record Response(int Status, IReadOnlyDictionary<string, string> Headers, string Body);

    internal static Response Answer(int status, Dictionary<string, object?> body) =>
        new(status, new Dictionary<string, string>(StringComparer.Ordinal) { ["Content-Type"] = "application/json; charset=utf-8", ["Cache-Control"] = "no-store" }, SigningJson.Stringify(body));

    internal static Response Empty(int status) => new(status, new Dictionary<string, string>(StringComparer.Ordinal) { ["Cache-Control"] = "no-store" }, string.Empty);

    internal static Response Refuse(int status, string code, string message) =>
        Answer(status, new(StringComparer.Ordinal) { ["error"] = new Dictionary<string, object?>(StringComparer.Ordinal) { ["code"] = code, ["message"] = message } });

    /// <summary>The answer to a body that is larger than <see cref="MaxBodyBytes"/>: 413.</summary>
    public static Response TooLarge() => Refuse(413, "request_too_large", "The request is too large");

    /// <summary>The answer when something has read the body before the route could: 400.</summary>
    public static Response RawBodyRequired() => Refuse(400, "raw_body_required", "The messages route needs the raw request body: nothing may read or parse it before the route does");

    private static Response Broken() => Refuse(500, "internal_error", "The messages route could not answer");

    /// <summary>
    /// Everything that can be said without the body: the method, that a secret is set, that a signature was sent at all,
    /// and the length the request says it has. Null to go on.
    /// </summary>
    /// <param name="method">The HTTP method.</param>
    /// <param name="header">Gives a header by its name, in any case of its letters.</param>
    /// <param name="declaredLength">The <c>Content-Length</c>, or null.</param>
    public Response? BeforeBody(string method, Func<string, string?> header, long? declaredLength)
    {
        try
        {
            if (SigningText.AsciiLower(method) != "post")
            {
                var refused = Refuse(405, "method_not_allowed", "Use POST");
                return refused with { Headers = new Dictionary<string, string>(refused.Headers.ToDictionary(h => h.Key, h => h.Value), StringComparer.Ordinal) { ["Allow"] = "POST" } };
            }
            if (_secrets().Count == 0)
            {
                return Refuse(503, "secret_not_set", "No webhook secret is set on this server");
            }
            if (string.IsNullOrWhiteSpace(header("clikgate-signature")))
            {
                return Refuse(401, "missing_signature", NotSigned);
            }
            return declaredLength > MaxBodyBytes ? TooLarge() : null;
        }
        catch (Exception)
        {
            return Broken();
        }
    }

    /// <summary>
    /// Checks the signature, handles the request and answers. Never throws. It completes when the message was sent or not:
    /// that can take as long as your send function does, and goes on when the caller hangs up.
    /// </summary>
    /// <param name="method">The HTTP method.</param>
    /// <param name="header">Gives a header by its name, in any case of its letters.</param>
    /// <param name="body">The exact bytes of the body.</param>
    public async Task<Response> HandleAsync(string method, Func<string, string?> header, byte[] body)
    {
        if (BeforeBody(method, header, body.Length) is { } early)
        {
            return early;
        }
        try
        {
            try
            {
                Webhooks.CheckSignature(body, header("clikgate-signature"), _secrets(), Webhooks.DefaultTolerance, _clock.NowMilliseconds() / 1000);
            }
            catch (SignatureVerificationException e)
            {
                return Refuse(401, e.Code, NotSigned);
            }
            object? value;
            try
            {
                value = SigningJson.Parse(SigningBytes.Utf8Decode(body) ?? throw new SigningJsonException("not UTF-8"), true);
            }
            catch (SigningJsonException)
            {
                value = null;
            }
            return value is Dictionary<string, object?> given ? await _events(given).ConfigureAwait(false) : Refuse(400, "invalid_payload", "The body is not an event");
        }
        catch (Exception)
        {
            return Broken();
        }
    }
}
