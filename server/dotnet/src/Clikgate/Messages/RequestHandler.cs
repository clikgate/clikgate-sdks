using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Internal;

namespace Clikgate.Messaging;

/// <summary>The answer to a request: an outcome, or none.</summary>
internal sealed class Handled(SendOutcome? outcome)
{
    public static readonly Handled Nothing = new(null);
    public static readonly Handled StartRefused = new(null);

    /// <summary>Null when there is none to give.</summary>
    public SendOutcome? Outcome { get; } = outcome;

    public static implicit operator Handled(SendOutcome outcome) => new(outcome);
}

/// <summary>
/// What happens to one send request, whichever way it came in: the functions the application set, and the requests this
/// process has dealt with. Nothing here writes a customer ID, a contact, a value, content or an application's error
/// message anywhere: a line has the request's ID, its channel and a code.
/// </summary>
/// <param name="livemode">Whether the API key is a live one.</param>
/// <param name="clock">The client's clock.</param>
/// <param name="log">Where to log.</param>
/// <param name="options">Checked options.</param>
/// <param name="rules">The text rules of message signing; gives null when it is off or in automatic mode.</param>
/// <param name="start">Says that a message (its ID, the lease, the attempt) is about to be sent. Throws when Clikgate doesn't take it.</param>
internal sealed class RequestHandler(bool livemode, IClikgateClock clock, MessagesLog log, MessagesOptions options, Func<ContentRules?> rules, Func<string, string, string, Task> start)
{
    /// <summary>How long a contact function may take.</summary>
    private static readonly TimeSpan ContactTimeout = TimeSpan.FromSeconds(10);

    /// <summary>How many started requests a process remembers.</summary>
    private const int MaxStarted = 10_000;

    private readonly object _lock = new();
    private readonly HashSet<string> _inHand = new(StringComparer.Ordinal);

    /// <summary>The newest requests this process started; the queue has them oldest first.</summary>
    private readonly HashSet<string> _started = new(StringComparer.Ordinal);
    private readonly LinkedList<string> _order = new();

    public volatile Func<ValuesRequest, CancellationToken, Task<IReadOnlyDictionary<string, object?>?>>? Values;
    public volatile Func<ContactRequest, CancellationToken, Task<object?>>? Contact;

    public ConcurrentDictionary<MessageChannel, Func<Message, CancellationToken, Task<SendOutcome?>>> Senders { get; } = new();

    public Calls Calls { get; } = new();

    /// <summary>What a function returned, as it may go to Clikgate: a code that isn't one of its status is <c>failed</c>, <c>internal</c>.</summary>
    private SendOutcome Answered(SendOutcome outcome, SendRequest request)
    {
        if (outcome.IsKnown)
        {
            return outcome;
        }
        log.Warn("messages_invalid_outcome", "an outcome of " + MessageText.ShownId(request.Id) + " has a code that isn't one of its status; it is sent as failed, internal");
        return SendOutcome.FailedInternal;
    }

    /// <summary>Handles one request. Never throws.</summary>
    public async Task<Handled> HandleAsync(string leaseId, object? value, string attemptId)
    {
        if (SendRequest.IdOf(value) is not { } id)
        {
            return Handled.Nothing;
        }
        SendRequest? request;
        try
        {
            request = SendRequest.Read(value);
        }
        catch (Exception)
        {
            request = null;
        }
        if (request is null)
        {
            return SendOutcome.FailedInternal;
        }
        if (request.Livemode != livemode)
        {
            return SendOutcome.Failed(OutcomeCodes.NotConfigured);
        }
        if (IsExpired(request))
        {
            return Handled.Nothing;
        }
        lock (_lock)
        {
            if (_started.Contains(id) || !_inHand.Add(id))
            {
                return Handled.Nothing;
            }
        }
        try
        {
            return await SendAsync(leaseId, request, attemptId).ConfigureAwait(false);
        }
        catch (Exception)
        {
            // Nothing above throws; should it, it was before the send function (which is guarded by itself)
            log.Error("messages_send_failed", MessageText.ShownId(id) + " could not be handled");
            return SendOutcome.FailedInternal;
        }
        finally
        {
            lock (_lock)
            {
                _inHand.Remove(id);
            }
        }
    }

    private bool IsExpired(SendRequest request) => clock.NowMilliseconds() >= request.ExpiresMilliseconds;

    private async Task<Handled> SendAsync(string leaseId, SendRequest request, string attemptId)
    {
        if (!Senders.TryGetValue(request.Channel, out var send))
        {
            return SendOutcome.Failed(OutcomeCodes.NotConfigured);
        }
        var shown = MessageText.ShownId(request.Id);
        ContentRules? checks;
        try
        {
            checks = rules();
        }
        catch (Exception)
        {
            return SendOutcome.RetryInternal;
        }
        if (checks?.Refused(request) is { } refused)
        {
            return SendOutcome.Failed(refused);
        }

        var needed = request.Needed();
        IReadOnlyDictionary<string, object?>? given = null;
        var noValues = false;
        if (needed.Count > 0 && Values is { } onValues)
        {
            var asked = new ValuesRequest(request.CustomerId, needed, request.Channel);
            // Read while the function's time runs: a dictionary can be slow or lazy
            var called = await Calls.CallAsync(async ct => Picked(await onValues(asked, ct).ConfigureAwait(false), needed), options.ValuesTimeout).ConfigureAwait(false);
            given = called.Value;
            if (!called.Ok)
            {
                noValues = true;
                log.Warn("messages_values_failed", "the values function " + called.Why + " for " + shown + "; fallbacks are used");
            }
        }
        var filler = new Filler(request.Variables, given, request.Pattern);
        var content = request.Fill(filler);
        if (filler.Missing.Count > 0)
        {
            return noValues && filler.Missing.Any(needed.Contains) ? SendOutcome.Retry(OutcomeCodes.ValuesUnavailable) : SendOutcome.Skipped(OutcomeCodes.MissingVariable);
        }

        object? contact = null;
        if (Contact is { } onContact)
        {
            var asked = new ContactRequest(request.CustomerId, request.Channel);
            var called = await Calls.CallAsync(async ct => await onContact(asked, ct).ConfigureAwait(false) is { } found && !IsEmpty(found) ? found : null, ContactTimeout).ConfigureAwait(false);
            if (!called.Ok)
            {
                log.Warn("messages_contact_failed", "the contact function " + called.Why + " for " + shown);
                return SendOutcome.RetryInternal;
            }
            contact = called.Value;
            if (contact is null)
            {
                return SendOutcome.Skipped(OutcomeCodes.NoContact);
            }
            if (contact is SendOutcome ended)
            {
                return Answered(ended, request);
            }
        }

        if (IsExpired(request))
        {
            return Handled.Nothing;
        }
        try
        {
            await start(request.Id, leaseId, attemptId).ConfigureAwait(false);
        }
        catch (Exception e)
        {
            var known = e as ClikgateException;
            if (known?.HttpStatus == 409)
            {
                return Handled.Nothing;
            }
            // Whether Clikgate took it isn't known: nothing is sent, and it is offered again
            if (known?.HttpStatus is null or 429 or >= 500)
            {
                return SendOutcome.RetryInternal;
            }
            log.Error("messages_start_failed", "Clikgate refused the start of " + shown + " (" + MessageText.ShownCode(known.Code) + "); it was not sent");
            return Handled.StartRefused;
        }
        Remember(request.Id);

        var message = request.Message(contact, content);
        var sent = await Calls.CallAsync(ct => send(message, ct), options.SendTimeout).ConfigureAwait(false);
        if (!sent.Ok)
        {
            log.Error("messages_send_failed", "the " + request.Channel + " send function " + sent.Why + " for " + shown);
            if (sent.Ran)
            {
                return SendOutcome.FailedInternal; // the provider may have taken it: never a second try
            }
            Forget(request.Id);
            return SendOutcome.RetryInternal;
        }
        if (ReferenceEquals(sent.Value, Refusal))
        {
            log.Error("messages_send_failed", "the " + request.Channel + " send function returned false for " + shown);
            return SendOutcome.FailedInternal;
        }
        var outcome = sent.Value is null ? SendOutcome.Accepted() : Answered(sent.Value, request);
        if (outcome.IsRetry)
        {
            Forget(request.Id);
        }
        return outcome;
    }

    /// <summary>What a send function that returned <c>false</c> stands for.</summary>
    internal static readonly SendOutcome Refusal = SendOutcome.Failed(OutcomeCodes.Internal);

    /// <summary>The texts and whole numbers that were asked for.</summary>
    private static Dictionary<string, object?> Picked(IReadOnlyDictionary<string, object?>? values, IReadOnlyList<string> needed)
    {
        var output = new Dictionary<string, object?>(StringComparer.Ordinal);
        if (values is null)
        {
            return output;
        }
        foreach (var name in needed)
        {
            if (values.TryGetValue(name, out var value) && Filler.Plain(value) is { } text)
            {
                output[name] = text;
            }
        }
        return output;
    }

    private static bool IsEmpty(object contact) => contact switch
    {
        string text => text.Length == 0,
        ICollection collection => collection.Count == 0,
        IReadOnlyCollection<object> items => items.Count == 0,
        _ => false,
    };

    private void Remember(string id)
    {
        lock (_lock)
        {
            if (!_started.Add(id))
            {
                return;
            }
            _order.AddLast(id);
            if (_order.Count > MaxStarted)
            {
                _started.Remove(_order.First!.Value);
                _order.RemoveFirst();
            }
        }
    }

    private void Forget(string id)
    {
        lock (_lock)
        {
            if (_started.Remove(id))
            {
                // Nearly always among the newest
                _order.Remove(_order.FindLast(id)!);
            }
        }
    }
}
