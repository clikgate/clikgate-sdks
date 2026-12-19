using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Internal;
using Clikgate.Signing;

namespace Clikgate.Messaging;

/// <summary>
/// Messages your own server sends for a flow: <c>client.Messages</c>. A flow's email and SMS steps ask this server to
/// send, and its push step can, when Clikgate holds no push keys; your values, addresses and phone numbers stay here. The API key needs the scope <c>messages:send</c>.
/// </summary>
/// <example><code>
/// clikgate.Messages.SetVariables(new MessageVariable("first_name", "The customer's first name"));
/// clikgate.Messages.OnValues(async (request, ct) => new Dictionary&lt;string, object?> { ["first_name"] = (await users.FindAsync(request.CustomerId, ct))?.FirstName });
/// clikgate.Messages.OnContact(async (request, ct) => (await users.FindAsync(request.CustomerId, ct))?.Email);
/// clikgate.Messages.OnSend(MessageChannel.Email, async (message, ct) =>
/// {
///     var answer = await mailer.SendAsync(message.ContactText!, message.Email.Subject, message.Email.Html, message.Email.Headers, ct);
///     return answer.IsSuccess ? SendOutcome.Accepted() : SendOutcome.Failed(OutcomeCodes.ProviderRejected);
/// });
/// clikgate.Messages.Connect();
/// </code></example>
public sealed class Messages
{
    private const int MaxVariables = 200;
    private const int MaxItems = 500;
    private const int MaxName = 41;
    private const int MaxDescription = 120;
    private const int MaxShown = 20;
    private const string SecretVariable = "CLIKGATE_WEBHOOK_SECRET";
    private static readonly Regex VariableName = new("^[A-Za-z][A-Za-z0-9_]{0,39}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex AttemptId = new("^[0-9a-f]{32}\\z", RegexOptions.CultureInvariant);

    private readonly Requester _requester;
    private readonly MessagesLog _log;
    private readonly MessagesOptions _options;
    private readonly Func<ContentRules?> _rules;
    private readonly RequestHandler _handler;
    private readonly string _workerId = RandomId();
    private readonly object _lock = new();
    private readonly object _busyLock = new();

    /// <summary>How many requests are being handled, whichever way they came in.</summary>
    private int _busy;
    private TaskCompletionSource<bool>? _idle;
    private volatile IReadOnlyList<MessageVariable> _variables = [];
    private MessagesConnection? _connection;
    private bool _closed;

    internal Messages(MessagesOptions? options, Requester requester, IClikgateLogger logger, bool livemode, Func<ContentRules?> rules)
    {
        _options = (options ?? new MessagesOptions()).Checked();
        _requester = requester;
        _log = new MessagesLog(logger);
        _rules = rules;
        // The answer's status is all that counts here, so a body nobody can read doesn't undo a start
        _handler = new RequestHandler(livemode, requester.Clock, _log, _options, rules, (id, leaseId, attemptId) => _requester.SendAsync(StartRequest(id, leaseId, attemptId), CancellationToken.None));
    }

    /// <summary>Clikgate waits 10 seconds for the webhook route: an answer that took longer than this is also sent through the API.</summary>
    internal TimeSpan LateAnswer { get; set; } = TimeSpan.FromSeconds(8);

    /// <summary>For tests: functions that were left behind and still run.</summary>
    internal int Hung => _handler.Calls.Hung;

    /// <summary>32 lower-case hex digits from the system's secure random source.</summary>
    internal static string RandomId()
    {
        var bytes = new byte[16];
        using (var generator = RandomNumberGenerator.Create())
        {
            generator.GetBytes(bytes);
        }
        return SigningBytes.HexEncode(bytes);
    }

    // YOUR FUNCTIONS

    /// <summary>
    /// The variables this server fills, so your team can use them in messages: names and what they are, never a value.
    /// <see cref="Connect"/> tells Clikgate; with the webhook route alone, call <see cref="DeclareAsync(RequestOptions, CancellationToken)"/> once per deployment.
    /// </summary>
    public void SetVariables(params MessageVariable[] variables) => SetVariables((IEnumerable<MessageVariable>)variables);

    /// <summary><see cref="SetVariables(MessageVariable[])"/></summary>
    public void SetVariables(IEnumerable<MessageVariable> variables)
    {
        var given = variables?.ToList();
        if (given is null || given.Count > MaxVariables)
        {
            throw Errors.Local("invalid_argument", "Give a list of at most 200 variables.", "variables");
        }
        if (given.Any(item => string.IsNullOrEmpty(item?.Name)))
        {
            throw Errors.Local("invalid_argument", "Each variable needs a name.", "variables");
        }
        _variables = given.Select(item => new MessageVariable(MessageText.Cut(item.Name, MaxName), string.IsNullOrEmpty(item.Description) ? null : MessageText.Cut(item.Description!, MaxDescription))).ToList();
        Changed();
    }

    /// <summary>
    /// Gives the values of the variables a message needs, by name: texts and whole numbers. It may take 2 seconds
    /// (<see cref="MessagesOptions.ValuesTimeout"/>; then its token is cancelled). A name that is missing takes the fallback
    /// your team wrote; without one, the message isn't sent. A second call replaces the first.
    /// </summary>
    /// <example><code>clikgate.Messages.OnValues(async (request, ct) => new Dictionary&lt;string, object?> { ["first_name"] = (await users.FindAsync(request.CustomerId, ct))?.FirstName });</code></example>
    public void OnValues(Func<ValuesRequest, CancellationToken, Task<IReadOnlyDictionary<string, object?>?>> function) => _handler.Values = Given(function);

    /// <summary>
    /// Finds where the message goes: what it returns is <see cref="Message.Contact"/> in your send function. Null or empty
    /// skips the message (<c>no_contact</c>); a <see cref="SendOutcome"/> ends it with that. Optional: your send function can
    /// look it up itself with <see cref="Message.CustomerId"/>. A second call replaces the first.
    /// </summary>
    /// <example><code>clikgate.Messages.OnContact(async (request, ct) => (await users.FindAsync(request.CustomerId, ct))?.Email);</code></example>
    public void OnContact<T>(Func<ContactRequest, CancellationToken, Task<T>> function)
    {
        Given(function);
        _handler.Contact = async (request, ct) => await function(request, ct).ConfigureAwait(false);
    }

    /// <summary>
    /// Your send function for a channel: it sends one message through your provider and returns a <see cref="SendOutcome"/>.
    /// Return <see cref="SendOutcome.Retry"/> only when it is certain that nothing was sent; an exception, or taking longer
    /// than <see cref="MessagesOptions.SendTimeout"/>, means <c>failed</c>. A second call for a channel replaces the first.
    /// </summary>
    /// <example><code>clikgate.Messages.OnSend(MessageChannel.Sms, async (message, ct) =>
    /// {
    ///     await sms.SendAsync(message.ContactText!, message.Sms.Text, ct);
    ///     return SendOutcome.Accepted();
    /// });</code></example>
    public void OnSend<TMessage>(MessageChannel<TMessage> channel, Func<TMessage, CancellationToken, Task<SendOutcome>> function)
        where TMessage : Message
    {
        Given(function);
        SetSender(channel, async (message, ct) => await function((TMessage)message, ct).ConfigureAwait(false));
    }

    /// <summary>
    /// <see cref="OnSend{TMessage}(MessageChannel{TMessage}, Func{TMessage, CancellationToken, Task{SendOutcome}})"/> with a
    /// function that says whether the provider took the message: true is <c>accepted</c>, false <c>failed</c> (<c>internal</c>).
    /// </summary>
    public void OnSend<TMessage>(MessageChannel<TMessage> channel, Func<TMessage, CancellationToken, Task<bool>> function)
        where TMessage : Message
    {
        Given(function);
        SetSender(channel, async (message, ct) => await function((TMessage)message, ct).ConfigureAwait(false) ? SendOutcome.Accepted() : RequestHandler.Refusal);
    }

    /// <summary>
    /// <see cref="OnSend{TMessage}(MessageChannel{TMessage}, Func{TMessage, CancellationToken, Task{SendOutcome}})"/> with a
    /// function that throws when the message wasn't sent: when it completes, the message is <c>accepted</c>.
    /// </summary>
    public void OnSend<TMessage>(MessageChannel<TMessage> channel, Func<TMessage, CancellationToken, Task> function)
        where TMessage : Message
    {
        Given(function);
        SetSender(channel, async (message, ct) =>
        {
            var work = function((TMessage)message, ct);
            await work.ConfigureAwait(false);
            // What it returned counts also when the compiler saw only a Task
            return work switch
            {
                Task<SendOutcome> outcome => outcome.Result,
                Task<bool> taken => taken.Result ? SendOutcome.Accepted() : RequestHandler.Refusal,
                _ => SendOutcome.Accepted(),
            };
        });
    }

    private void SetSender(MessageChannel channel, Func<Message, CancellationToken, Task<SendOutcome?>> function)
    {
        if (channel is null)
        {
            throw MessageChannel.Unknown();
        }
        var isNew = !_handler.Senders.ContainsKey(channel);
        _handler.Senders[channel] = function;
        if (isNew)
        {
            Changed();
        }
    }

    private static T Given<T>(T function)
        where T : class => function ?? throw Errors.Local("invalid_argument", "Give a function.", "fn");

    /// <summary>The next turn of the connection says which variables and channels there are now.</summary>
    private void Changed()
    {
        lock (_lock)
        {
            _connection?.Changed();
        }
    }

    // THE CONNECTION

    /// <summary>
    /// Opens the outgoing connection: this server asks Clikgate for messages to send. No route and no open port. Several
    /// servers can connect; each message goes to one of them. It runs on the thread pool and doesn't keep the process alive
    /// by itself. Calling it again does nothing. Closing the client ends it and waits for the messages in hand. With
    /// <c>Clikgate.AspNetCore</c>, <c>AddClikgateMessages()</c> calls it when the application starts.
    /// </summary>
    /// <exception cref="ConfigurationException">No send function is set (<c>messages_no_sender</c>).</exception>
    public void Connect()
    {
        lock (_lock)
        {
            if (_closed)
            {
                throw Errors.Local("client_closed", "This Clikgate client is closed.");
            }
            if (_connection is not null)
            {
                return;
            }
            if (_handler.Senders.IsEmpty)
            {
                throw new ConfigurationException("Nothing to send with: set a send function first, with clikgate.Messages.OnSend(MessageChannel.Email, …).", "messages_no_sender", "messages");
            }
            _connection = NewConnection();
            _connection.Start();
        }
    }

    /// <summary>
    /// Stops asking for messages, and waits until those in hand are answered, at most <paramref name="timeout"/> (default
    /// 10 s). Returns whether they are. <see cref="Connect"/> opens the connection again. Closing the client does this by itself.
    /// </summary>
    public Task<bool> DisconnectAsync(TimeSpan? timeout = null)
    {
        lock (_lock)
        {
            _connection?.Stop();
            _connection = null;
        }
        return DrainAsync(timeout ?? TimeSpan.FromSeconds(10));
    }

    private MessagesConnection NewConnection() => new(this, _requester, _log, _handler.Calls, _options.Concurrency);

    /// <summary>For tests: one turn of the connection, and the requests it brought handled.</summary>
    internal async Task<int> PollOnceAsync(CancellationToken cancellationToken = default)
    {
        MessagesConnection used;
        lock (_lock)
        {
            used = _connection ??= NewConnection();
        }
        var given = await used.TurnAsync(cancellationToken).ConfigureAwait(false);
        await DrainAsync(TimeSpan.FromMinutes(1)).ConfigureAwait(false);
        return given;
    }

    /// <summary>Handles a request the connection brought, and says what became of it. Never throws.</summary>
    internal async Task HandleLeasedAsync(string leaseId, object? request)
    {
        // One for this whole handling: the same in every retry of its start, and in its result
        var attemptId = RandomId();
        var handled = await _handler.HandleAsync(leaseId, request, attemptId).ConfigureAwait(false);
        if (handled.Outcome is { } outcome && SendRequest.IdOf(request) is { } id)
        {
            await SendResultAsync(id, leaseId, outcome, attemptId).ConfigureAwait(false);
        }
    }

    internal void Count(int change)
    {
        lock (_busyLock)
        {
            _busy += change;
            if (_busy == 0)
            {
                _idle?.TrySetResult(true);
                _idle = null;
            }
        }
    }

    /// <summary>Sends what became of a request. Never throws.</summary>
    private async Task SendResultAsync(string id, string leaseId, SendOutcome outcome, string attemptId)
    {
        try
        {
            await _requester.SendAsync(ResultRequest(id, leaseId, outcome, attemptId), CancellationToken.None).ConfigureAwait(false);
        }
        catch (Exception e)
        {
            var shown = MessageText.ShownId(id);
            var known = e as ClikgateException;
            var code = known is null ? "error" : MessageText.ShownCode(known.Code);
            if (known?.HttpStatus == 409)
            {
                _log.Debug("messages_result_not_needed", "the result of " + shown + " wasn't needed (" + code + ")");
            }
            else
            {
                _log.Error("messages_result_failed", "the result of " + shown + " (" + outcome.Status + ") could not be sent (" + code + ")");
            }
        }
    }

    internal List<string> Channels() => MessageChannel.All.Where(_handler.Senders.ContainsKey).Select(channel => channel.Value).ToList();

    /// <summary>
    /// Tells Clikgate which variables this server fills, how they are written and which channels it sends.
    /// <see cref="Connect"/> does this by itself.
    /// </summary>
    public Task<SendServer> DeclareAsync(RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        string id;
        lock (_lock)
        {
            id = _connection?.WorkerId ?? _workerId;
        }
        return DeclareAsync(id, requestOptions, cancellationToken);
    }

    internal async Task<SendServer> DeclareAsync(string workerId, RequestOptions? requestOptions, CancellationToken cancellationToken)
    {
        var body = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["protocol"] = 1,
            ["worker_id"] = workerId,
            ["sdk"] = new Dictionary<string, object?>(StringComparer.Ordinal) { ["name"] = "dotnet", ["version"] = SdkVersion.Value },
            ["variable_style"] = _options.VariableStyle,
            ["channels"] = Channels(),
            ["variables"] = _variables.Select(item =>
            {
                var one = new Dictionary<string, object?>(StringComparer.Ordinal) { ["name"] = item.Name };
                if (item.Description is not null)
                {
                    one["description"] = item.Description;
                }
                return one;
            }).ToList(),
        };
        if (_rules() is { } checks)
        {
            // With these, Clikgate says at publish that a link wouldn't be sent. Hosts only: nothing about a customer
            body["link_rules"] = new Dictionary<string, object?>(StringComparer.Ordinal) { ["domains"] = checks.Domains, ["link_domains"] = checks.LinkDomains };
        }
        var answer = new SendServer(await DataAsync(new ApiRequest("POST", "/v1/send-requests/server").WithBody(body), requestOptions, cancellationToken).ConfigureAwait(false));
        var refused = answer.RefusedVariables;
        if (refused.Count > 0)
        {
            // A name that isn't one can be anything, an address included
            var shown = refused.Take(MaxShown).Select(item => (item.Name is { } name && VariableName.IsMatch(name) ? name : "(not a name)") + ": " + MessageText.ShownCode(item.Code));
            _log.Warn("messages_variable_refused", refused.Count.ToString(System.Globalization.CultureInfo.InvariantCulture) + " of the variables weren't taken (" + string.Join(", ", shown) + ")");
        }
        return answer;
    }

    private async Task<JsonObject?> DataAsync(ApiRequest request, RequestOptions? requestOptions, CancellationToken cancellationToken)
    {
        var (_, data, _) = await _requester.RequestAsync(request.With(requestOptions), cancellationToken).ConfigureAwait(false);
        return data as JsonObject;
    }

    // THE WEBHOOK ROUTE

    /// <summary>
    /// The webhook route, for backends that can't keep a connection open (serverless). Add a webhook endpoint for
    /// <c>send_request.created</c> with its address. Map it with <c>app.MapClikgateMessages()</c> from
    /// <c>Clikgate.AspNetCore</c>. Clikgate waits 10 seconds for the answer.
    /// </summary>
    /// <param name="secrets">The endpoint's secret (<c>whsec_…</c>), or several during a rotation. None: <c>CLIKGATE_WEBHOOK_SECRET</c> from the environment.</param>
    public MessagesRoute Handler(params string[] secrets)
    {
        var given = (secrets ?? []).ToArray();
        return new MessagesRoute(
            () => (given.Length > 0 ? given : [Environment.GetEnvironmentVariable(SecretVariable)!]).Where(secret => !string.IsNullOrEmpty(secret)).ToList(),
            _requester.Clock,
            HandleEventAsync);
    }

    /// <summary>
    /// Handles a <c>send_request.created</c> event your own webhook route has <b>already verified</b>
    /// (<see cref="Webhooks.Verify(byte[], string?, string, long, long?)"/>), and returns what to answer Clikgate with. Never give it an event you didn't verify.
    /// </summary>
    /// <example><code>
    /// var ev = Webhooks.Verify(body, signature, secret);
    /// if (ev.Type == "send_request.created") { var answer = await clikgate.Messages.HandleEventAsync(ev); }   // answer.Status, answer.Headers, answer.Body
    /// </code></example>
    public async Task<MessagesRoute.Response> HandleEventAsync(WebhookEvent webhookEvent)
    {
        if (webhookEvent is null)
        {
            throw new ArgumentNullException(nameof(webhookEvent));
        }
        object? given;
        try
        {
            given = Exact(webhookEvent.Raw);
        }
        catch (Exception e) when (e is ArgumentException or InvalidOperationException or JsonException or SigningJsonException)
        {
            return MessagesRoute.Refuse(400, "invalid_payload", "The body is not an event"); // a key that comes twice
        }
        return await HandleEventAsync((Dictionary<string, object?>)given!).ConfigureAwait(false);
    }

    /// <summary>A JSON value with its numbers as they were written. A text with half of a surrogate pair stays one that isn't Unicode.</summary>
    private static object? Exact(JsonNode? node)
    {
        switch (node)
        {
            case null:
                return null;
            case JsonObject map:
                var output = new Dictionary<string, object?>(StringComparer.Ordinal);
                foreach (var item in map)
                {
                    output[item.Key] = Exact(item.Value);
                }
                return output;
            case JsonArray list:
                return list.Select(Exact).ToList();
            default:
                var value = (JsonValue)node;
                if (!value.TryGetValue(out JsonElement element))
                {
                    return value.TryGetValue(out string? text) ? text : SigningJson.Parse(value.ToJsonString(), true);
                }
                if (element.ValueKind != JsonValueKind.String)
                {
                    return SigningJson.Parse(element.GetRawText(), true);
                }
                try
                {
                    return element.GetString();
                }
                catch (InvalidOperationException)
                {
                    return "\ud800";
                }
        }
    }

    private async Task<MessagesRoute.Response> HandleEventAsync(Dictionary<string, object?> given)
    {
        object? Get(object? map, string key) => map is Dictionary<string, object?> found && found.TryGetValue(key, out var value) ? value : null;
        var type = Get(given, "type") as string;
        if (type is not null and not "send_request.created")
        {
            _log.Warn("messages_other_event", "the messages route got an event of another type, and did nothing with it. Give the endpoint send_request.created only, or verify the event yourself and call HandleEventAsync for that type");
            return MessagesRoute.Empty(200);
        }
        var request = Get(Get(given, "data"), "object");
        if (type is null || Get(request, "lease_id") is not string { Length: > 0 } leaseId)
        {
            return MessagesRoute.Refuse(400, "invalid_payload", "The body is not a send request");
        }
        Count(1);
        try
        {
            var clock = Stopwatch.StartNew();
            var attemptId = RandomId();
            var handled = await _handler.HandleAsync(leaseId, request, attemptId).ConfigureAwait(false);
            if (ReferenceEquals(handled, Handled.StartRefused))
            {
                return MessagesRoute.Refuse(503, "start_refused", "The message could not be started");
            }
            if (handled.Outcome is not { } outcome || SendRequest.IdOf(request) is not { } id)
            {
                return MessagesRoute.Empty(202);
            }
            if (clock.Elapsed > LateAnswer)
            {
                // Clikgate may have stopped waiting: a message that was sent is recorded all the same
                await SendResultAsync(id, leaseId, outcome, attemptId).ConfigureAwait(false);
            }
            return MessagesRoute.Answer(200, outcome.Wire(attemptId));
        }
        finally
        {
            Count(-1);
        }
    }

    // FILL

    /// <summary>
    /// Fills the variables of a content: a pure function, the same one messages are filled with.
    /// <paramref name="format"/> says where the content goes: <see cref="FillFormat.Html"/> escapes every value, the others
    /// don't, so never put their result into HTML.
    /// </summary>
    /// <exception cref="MissingVariablesException">Names every variable that has neither a usable value nor a fallback.</exception>
    /// <example><code>clikgate.Messages.Fill("Hi {{first_name}}", new Dictionary&lt;string, object?> { ["first_name"] = "Ada" }, FillFormat.Text);   // "Hi Ada"</code></example>
    public string Fill(string content, IReadOnlyDictionary<string, object?>? values, FillFormat format, FillOptions? options = null)
    {
        if (content is null)
        {
            throw Errors.Local("invalid_argument", "The content must be a string.", "content");
        }
        if (format is not (FillFormat.Html or FillFormat.Text or FillFormat.Line))
        {
            throw Errors.Local("invalid_argument", "Say where the content goes: FillFormat.Html, Text or Line.", "format");
        }
        var pattern = VariableStyles.Find(options?.Style ?? _options.VariableStyle) ?? throw Errors.Local("invalid_argument", "The style must be '{{ }}', '{ }', '*| |*' or '% %'.", "style");
        IEnumerable<FillVariable> used = options?.Variables ?? [.. _variables.Select(item => new FillVariable(item.Name)), new FillVariable("unsubscribe_url") { IsLink = true }];
        if (used.Any(item => item is null))
        {
            throw Errors.Local("invalid_argument", "Each variable needs a name.", "variables");
        }
        var filler = new Filler(used, values, pattern);
        var output = filler.Fill(content, format);
        return filler.Missing.Count == 0 ? output : throw new MissingVariablesException(filler.Missing);
    }

    // OPT-OUTS AND REPORTS

    /// <summary>
    /// The customer opted out of a channel (your unsubscribe page, a "STOP" text): flows stop sending to them there. Throws
    /// when Clikgate refuses it, so an opt-out is never lost without a word.
    /// </summary>
    /// <param name="customerId">Your own ID of the customer.</param>
    /// <param name="channel">The channel.</param>
    /// <param name="at">When the person chose. Default: now.</param>
    /// <param name="requestOptions">Per-call options.</param>
    /// <param name="cancellationToken">Ends the call.</param>
    /// <example><code>await clikgate.Messages.OptOutAsync(user.Id, MessageChannel.Email);</code></example>
    public Task OptOutAsync(string customerId, MessageChannel channel, DateTimeOffset? at = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        OneAsync(new OptOutItem { CustomerId = customerId, Channel = channel, At = at }, requestOptions, cancellationToken);

    /// <summary>The customer wants messages on a channel again: the counterpart of <see cref="OptOutAsync"/>.</summary>
    public Task OptInAsync(string customerId, MessageChannel channel, DateTimeOffset? at = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default) =>
        OneAsync(new OptOutItem { CustomerId = customerId, Channel = channel, OptedOut = false, At = at }, requestOptions, cancellationToken);

    private async Task OneAsync(OptOutItem item, RequestOptions? requestOptions, CancellationToken cancellationToken)
    {
        // The time is taken once, before the first try: a slow retry must not pass for a later choice
        var result = await PostOptOutsAsync([item.Wire(_requester.Clock.NowMilliseconds())], requestOptions, cancellationToken).ConfigureAwait(false);
        if (result.Rejected.Count > 0)
        {
            var code = MessageText.ShownCode(result.Rejected[0].Code);
            throw Errors.Local(code, "Clikgate refused the " + (item.OptedOut ? "opt-out" : "opt-in") + " (" + code + ").");
        }
    }

    /// <summary>Reports up to 500 opt-outs and opt-ins at a time, e.g. those you had before. The answer says which were refused, by position.</summary>
    /// <example><code>await clikgate.Messages.ReportOptOutsAsync([new OptOutItem { CustomerId = user.Id, Channel = MessageChannel.Sms, At = stoppedAt }]);</code></example>
    public async Task<MessageReportResult> ReportOptOutsAsync(IEnumerable<OptOutItem> optOuts, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var now = _requester.Clock.NowMilliseconds();
        return await PostOptOutsAsync(Wires(optOuts, "opt_outs", item => item.Wire(now)), requestOptions, cancellationToken).ConfigureAwait(false);
    }

    private async Task<MessageReportResult> PostOptOutsAsync(List<Dictionary<string, object?>> items, RequestOptions? requestOptions, CancellationToken cancellationToken) =>
        new(await DataAsync(new ApiRequest("POST", "/v1/message-opt-outs").WithBody(new Dictionary<string, object?>(StringComparer.Ordinal) { ["opt_outs"] = items }), requestOptions, cancellationToken).ConfigureAwait(false));

    private static List<Dictionary<string, object?>> Wires<T>(IEnumerable<T>? items, string param, Func<T, Dictionary<string, object?>> wire)
        where T : class
    {
        var given = items?.ToList() ?? [];
        if (given.Count == 0)
        {
            throw Errors.Local("batch_empty", "Send at least one item.", param);
        }
        if (given.Count > MaxItems)
        {
            throw Errors.Local("batch_too_large", "Send at most 500 items at a time.", param);
        }
        return given.Select((item, index) => Installations.AtIndex(index, () => wire(item ?? throw Errors.Local("invalid_argument", "Each item must be set.", param)))).ToList();
    }

    /// <summary>Which channels a customer opted out of.</summary>
    public async Task<MessageOptOutStatus> GetOptOutsAsync(string customerId, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var body = new Dictionary<string, object?>(StringComparer.Ordinal) { ["customer_id"] = Requester.RequireId(customerId, "customer_id") };
        return new MessageOptOutStatus(await DataAsync(new ApiRequest("POST", "/v1/message-opt-outs/lookup").WithBody(body), requestOptions, cancellationToken).ConfigureAwait(false));
    }

    /// <summary>Reports what your provider said later (delivered, opened, bounced…), by the message's ID. At most 500 at a time.</summary>
    /// <example><code>await clikgate.Messages.ReportDeliveryAsync([new DeliveryReport { Id = messageId, Status = DeliveryStatus.Delivered }]);</code></example>
    public async Task<MessageReportResult> ReportDeliveryAsync(IEnumerable<DeliveryReport> reports, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var body = new Dictionary<string, object?>(StringComparer.Ordinal) { ["reports"] = Wires(reports, "reports", item => item.Wire()) };
        return new MessageReportResult(await DataAsync(new ApiRequest("POST", "/v1/send-requests/reports").WithBody(body), requestOptions, cancellationToken).ConfigureAwait(false));
    }

    // BY HAND

    private static ApiRequest StartRequest(string id, string leaseId, string attemptId) =>
        new ApiRequest("POST", "/v1/send-requests/" + Requester.EncodePathSegment(id) + "/start").WithBody(new Dictionary<string, object?>(StringComparer.Ordinal) { ["lease_id"] = leaseId, ["attempt_id"] = attemptId });

    private static ApiRequest ResultRequest(string id, string leaseId, SendOutcome outcome, string? attemptId)
    {
        var body = outcome.Wire(attemptId);
        body["lease_id"] = leaseId;
        return new ApiRequest("POST", "/v1/send-requests/" + Requester.EncodePathSegment(id) + "/result").WithBody(body);
    }

    private static string? CheckedAttempt(string? attemptId) =>
        attemptId is null || AttemptId.IsMatch(attemptId) ? attemptId : throw Errors.Local("invalid_argument", "attemptId must be 32 lower-case hex digits.", "attempt_id");

    /// <summary>
    /// Says that a message is about to be sent. Only for an application that takes send requests in without this SDK's
    /// connection or route: send nothing when this throws. A <see cref="ConflictException"/> means someone else has it.
    /// </summary>
    /// <param name="id">The message's ID.</param>
    /// <param name="leaseId">The lease it came with.</param>
    /// <param name="attemptId">
    /// 32 lower-case hex digits, made at random for each handling of a message: a lease is started by one attempt only
    /// (<c>already_started</c>). Give the same one only when you repeat a call whose answer never came. None: a fresh one,
    /// which the answer has (<see cref="SendRequestState.AttemptId"/>).
    /// </param>
    /// <param name="requestOptions">Per-call options.</param>
    /// <param name="cancellationToken">Ends the call.</param>
    public async Task<SendRequestState> StartAsync(string id, string leaseId, string? attemptId = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        var attempt = CheckedAttempt(attemptId) ?? RandomId();
        var request = StartRequest(Requester.RequireId(id, "id"), Requester.RequireId(leaseId, "lease_id"), attempt);
        return new SendRequestState(await DataAsync(request, requestOptions, cancellationToken).ConfigureAwait(false), attempt);
    }

    /// <summary>Says what became of a message; the counterpart of <see cref="StartAsync"/>.</summary>
    /// <param name="id">The message's ID.</param>
    /// <param name="leaseId">The lease it came with.</param>
    /// <param name="outcome">What became of it.</param>
    /// <param name="attemptId">The one of the <see cref="StartAsync"/> (<see cref="SendRequestState.AttemptId"/>). Without it, Clikgate refuses a <c>retry</c> of a started message.</param>
    /// <param name="requestOptions">Per-call options.</param>
    /// <param name="cancellationToken">Ends the call.</param>
    public async Task<SendRequestState> ResultAsync(string id, string leaseId, SendOutcome outcome, string? attemptId = null, RequestOptions? requestOptions = null, CancellationToken cancellationToken = default)
    {
        Requester.RequireId(id, "id");
        Requester.RequireId(leaseId, "lease_id");
        if (outcome is not { IsKnown: true })
        {
            throw Errors.Local("invalid_code", "The outcome's code isn't one Clikgate knows for its status. Use the constants of OutcomeCodes.", "code");
        }
        return new SendRequestState(await DataAsync(ResultRequest(id, leaseId, outcome, CheckedAttempt(attemptId)), requestOptions, cancellationToken).ConfigureAwait(false));
    }

    // CLOSING

    /// <summary>True while messages are in hand.</summary>
    internal bool IsBusy
    {
        get
        {
            lock (_busyLock)
            {
                return _busy > 0;
            }
        }
    }

    internal bool IsConnected
    {
        get
        {
            lock (_lock)
            {
                return _connection is not null;
            }
        }
    }

    /// <summary>Stops asking for messages, for good. Those in hand go on.</summary>
    internal void Stop()
    {
        lock (_lock)
        {
            _closed = true;
            _connection?.Stop();
            _connection = null;
        }
    }

    /// <summary>Waits until the messages in hand are answered, at most <paramref name="timeout"/>. True when they are.</summary>
    internal async Task<bool> DrainAsync(TimeSpan timeout)
    {
        Task idle;
        lock (_busyLock)
        {
            if (_busy == 0)
            {
                return true;
            }
            _idle ??= new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            idle = _idle.Task;
        }
        // No timer takes more than 24 days
        var limit = timeout < TimeSpan.Zero ? (timeout == Timeout.InfiniteTimeSpan ? timeout : TimeSpan.Zero) : timeout > TimeSpan.FromDays(24) ? TimeSpan.FromDays(24) : timeout;
        using var timer = new CancellationTokenSource();
        await Task.WhenAny(idle, Task.Delay(limit, timer.Token)).ConfigureAwait(false);
        timer.Cancel();
        return idle.IsCompleted;
    }

    /// <summary>Whether it is connected, the channels and the variables' names.</summary>
    public override string ToString() =>
        "Messages(connected: " + (IsConnected ? "yes" : "no") + ", channels: " + string.Join(", ", Channels()) + ", variables: " + string.Join(", ", _variables.Select(item => VariableName.IsMatch(item.Name) ? item.Name : "(not a name)")) + ")";
}
