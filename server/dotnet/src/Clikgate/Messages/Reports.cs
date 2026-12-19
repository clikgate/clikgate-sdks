using System;
using System.Collections.Generic;
using System.Text.Json.Nodes;

namespace Clikgate.Messaging;

/// <summary>One opt-out, or opt-in, of <see cref="Messages.ReportOptOutsAsync"/>.</summary>
/// <example><code>new OptOutItem { CustomerId = user.Id, Channel = MessageChannel.Email, At = user.UnsubscribedAt }</code></example>
public sealed class OptOutItem
{
    /// <summary>Your own ID of the customer.</summary>
    public string? CustomerId { get; init; }

    /// <summary>The channel.</summary>
    public MessageChannel? Channel { get; init; }

    /// <summary>False for an opt-in: the customer wants messages on the channel again (default true).</summary>
    public bool OptedOut { get; init; } = true;

    /// <summary>
    /// When the person chose: a <see cref="DateTimeOffset"/>, a <see cref="DateTime"/> of kind Utc or Local (sent in UTC)
    /// or an RFC 3339 string (sent as given). Unset, it is now.
    /// </summary>
    public object? At { get; init; }

    internal Dictionary<string, object?> Wire(long nowMs) => new(StringComparer.Ordinal)
    {
        ["customer_id"] = Internal.Requester.RequireId(CustomerId, "customer_id"),
        ["channel"] = (Channel ?? throw MessageChannel.Unknown()).Value,
        ["opted_out"] = OptedOut,
        ["at"] = Installations.TimeWire(At, nowMs, "at"),
    };

    /// <summary>Without the customer ID.</summary>
    public override string ToString() => "OptOutItem(" + Channel + ", " + (OptedOut ? "out" : "in") + ")";
}

/// <summary>The statuses of a <see cref="DeliveryReport"/>.</summary>
public static class DeliveryStatus
{
    /// <summary>The provider sent it.</summary>
    public const string Sent = "sent";

    /// <summary>It arrived.</summary>
    public const string Delivered = "delivered";

    /// <summary>The person opened it.</summary>
    public const string Opened = "opened";

    /// <summary>The person tapped a link in it.</summary>
    public const string Clicked = "clicked";

    /// <summary>The address or number doesn't take it.</summary>
    public const string Bounced = "bounced";

    /// <summary>It couldn't be delivered.</summary>
    public const string Failed = "failed";

    /// <summary>The person unsubscribed at the provider.</summary>
    public const string Unsubscribed = "unsubscribed";
}

/// <summary>What your provider said later about one message, for <see cref="Messages.ReportDeliveryAsync"/>.</summary>
/// <example><code>new DeliveryReport { Id = message.Id, Status = DeliveryStatus.Delivered, At = DateTimeOffset.UtcNow }</code></example>
public sealed class DeliveryReport
{
    /// <summary>The message's ID (<c>srq_…</c>, <see cref="Message.Id"/>).</summary>
    public string? Id { get; init; }

    /// <summary>One of <see cref="DeliveryStatus"/>.</summary>
    public string? Status { get; init; }

    /// <summary>When it happened (as <see cref="OptOutItem.At"/>). Unset, it is when Clikgate gets it.</summary>
    public object? At { get; init; }

    internal Dictionary<string, object?> Wire()
    {
        var output = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["id"] = Internal.Requester.RequireId(Id, "id"),
            ["status"] = Internal.Requester.RequireId(Status, "status"),
        };
        if (At is not null)
        {
            output["at"] = Installations.TimeWire(At, 0, "at");
        }
        return output;
    }

    /// <summary>The message's ID and the status.</summary>
    public override string ToString() => "DeliveryReport(" + MessageText.ShownId(Id ?? string.Empty) + ", " + Status + ")";
}

/// <summary>What Clikgate took of a list of opt-outs or delivery reports, and what it refused.</summary>
public sealed record MessageReportResult : WireRecord
{
    internal MessageReportResult(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>How many were taken.</summary>
    public long Accepted => Long("accepted") ?? 0;

    /// <summary>Those that were refused, by position.</summary>
    public IReadOnlyList<RejectedItem> Rejected => Objects("rejected", o => new RejectedItem(o));
}

/// <summary>An item that was refused.</summary>
public sealed record RejectedItem : WireRecord
{
    internal RejectedItem(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>Its place in the list you sent, from 0.</summary>
    public long Index => Long("index") ?? 0;

    /// <summary>Why. New values may be added.</summary>
    public string? Code => Str("code");
}

/// <summary>The opt-outs of one customer: true where the person opted out.</summary>
public sealed record MessageOptOutStatus : WireRecord
{
    internal MessageOptOutStatus(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>Opted out of email.</summary>
    public bool Email => Bool("email") == true;

    /// <summary>Opted out of SMS.</summary>
    public bool Sms => Bool("sms") == true;

    /// <summary>Opted out of push notifications.</summary>
    public bool Push => Bool("push") == true;
}

/// <summary>The answer of <see cref="Messages.StartAsync"/> and <see cref="Messages.ResultAsync"/>.</summary>
public sealed record SendRequestState : WireRecord
{
    internal SendRequestState(JsonObject? raw, string? attemptId = null)
        : base(raw)
    {
        if (attemptId is not null)
        {
            Raw["attempt_id"] = attemptId;
        }
    }

    /// <summary>The message's ID.</summary>
    public string? Id => Str("id");

    /// <summary>Its status. New values may be added.</summary>
    public string? Status => Str("status");

    /// <summary>Of a start: the attempt it was made with. Give it to <see cref="Messages.ResultAsync"/>.</summary>
    public string? AttemptId => Str("attempt_id");
}

/// <summary>The answer of <see cref="Messages.DeclareAsync(RequestOptions, System.Threading.CancellationToken)"/>.</summary>
public sealed record SendServer : WireRecord
{
    internal SendServer(JsonObject? raw)
        : base(raw)
    {
    }

    private Variables? Taken => Object("variables", o => new Variables(o));

    /// <summary>How variables are written in what your server gets.</summary>
    public string? VariableStyle => Str("variable_style");

    /// <summary>How many of the variables Clikgate took.</summary>
    public long AcceptedVariables => Taken?.Accepted ?? 0;

    /// <summary>The variables Clikgate didn't take, and why.</summary>
    public IReadOnlyList<RefusedVariable> RefusedVariables => Taken?.Refused ?? [];

    private sealed record Variables(JsonObject Given) : WireRecord(Given)
    {
        public long Accepted => Long("accepted") ?? 0;

        public IReadOnlyList<RefusedVariable> Refused => Objects("refused", o => new RefusedVariable(o));
    }
}

/// <summary>A variable that wasn't taken.</summary>
public sealed record RefusedVariable : WireRecord
{
    internal RefusedVariable(JsonObject? raw)
        : base(raw)
    {
    }

    /// <summary>The name you gave.</summary>
    public string? Name => Str("name");

    /// <summary><c>invalid_name</c>, <c>too_many</c>, … New values may be added.</summary>
    public string? Code => Str("code");
}
