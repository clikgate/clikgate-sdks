using System;
using System.Collections.Generic;

namespace Clikgate.Messaging;

/// <summary>The codes of a <see cref="SendOutcome"/>.</summary>
public static class OutcomeCodes
{
    /// <summary><c>skipped</c>: there is no such customer here.</summary>
    public const string CustomerNotFound = "customer_not_found";

    /// <summary><c>skipped</c>: the customer has no address, number or device for this channel.</summary>
    public const string NoContact = "no_contact";

    /// <summary><c>skipped</c>: the customer opted out. Clikgate records the opt-out too.</summary>
    public const string OptedOut = "opted_out";

    /// <summary><c>skipped</c>: a variable has no value and no fallback.</summary>
    public const string MissingVariable = "missing_variable";

    /// <summary><c>failed</c>: the content isn't one you send.</summary>
    public const string ContentRefused = "content_refused";

    /// <summary><c>failed</c>: the content has a link to a host you don't allow.</summary>
    public const string LinkNotAllowed = "link_not_allowed";

    /// <summary><c>failed</c>: the provider refused the message for good.</summary>
    public const string ProviderRejected = "provider_rejected";

    /// <summary><c>failed</c>: this server isn't set up to send it.</summary>
    public const string NotConfigured = "not_configured";

    /// <summary><c>failed</c> or <c>retry</c>: anything else.</summary>
    public const string Internal = "internal";

    /// <summary><c>retry</c>: the provider has had enough for now.</summary>
    public const string RateLimited = "rate_limited";

    /// <summary><c>retry</c>: the provider can't be reached, or says that it can't take messages now.</summary>
    public const string ProviderUnavailable = "provider_unavailable";

    /// <summary><c>retry</c>: the values couldn't be read now.</summary>
    public const string ValuesUnavailable = "values_unavailable";
}

/// <summary>
/// What became of one message: a fixed word and a fixed code. Nothing else ever goes to Clikgate. A send function (or an
/// <see cref="Messages.OnContact{T}"/> function) returns it.
/// </summary>
/// <example><code>
/// if (answer.StatusCode == HttpStatusCode.TooManyRequests) return SendOutcome.Retry(OutcomeCodes.RateLimited, TimeSpan.FromMinutes(2));
/// return answer.IsSuccessStatusCode ? SendOutcome.Accepted() : SendOutcome.Failed(OutcomeCodes.ProviderRejected);
/// </code></example>
public sealed record SendOutcome
{
    private const long MinRetryAfter = 30;
    private const long MaxRetryAfter = 21_600;

    private static readonly Dictionary<string, string[]> Codes = new(StringComparer.Ordinal)
    {
        ["skipped"] = [OutcomeCodes.CustomerNotFound, OutcomeCodes.NoContact, OutcomeCodes.OptedOut, OutcomeCodes.MissingVariable],
        ["failed"] = [OutcomeCodes.ContentRefused, OutcomeCodes.LinkNotAllowed, OutcomeCodes.ProviderRejected, OutcomeCodes.NotConfigured, OutcomeCodes.Internal],
        ["retry"] = [OutcomeCodes.RateLimited, OutcomeCodes.ProviderUnavailable, OutcomeCodes.ValuesUnavailable, OutcomeCodes.Internal],
    };

    internal static readonly SendOutcome FailedInternal = Failed(OutcomeCodes.Internal);
    internal static readonly SendOutcome RetryInternal = Retry(OutcomeCodes.Internal);
    private static readonly SendOutcome Taken = new("accepted", null, null);

    private SendOutcome(string status, string? code, long? retryAfterSeconds)
    {
        Status = status;
        Code = code;
        RetryAfterSeconds = retryAfterSeconds;
    }

    /// <summary><c>accepted</c>, <c>skipped</c>, <c>failed</c> or <c>retry</c>.</summary>
    public string Status { get; }

    /// <summary>Why, from <see cref="OutcomeCodes"/>; null for <c>accepted</c>.</summary>
    public string? Code { get; }

    /// <summary>When to try again; null when nothing was said.</summary>
    public long? RetryAfterSeconds { get; }

    /// <summary>The provider took the message.</summary>
    public static SendOutcome Accepted() => Taken;

    /// <summary>This customer doesn't get the message.</summary>
    /// <param name="code"><see cref="OutcomeCodes.CustomerNotFound"/>, <see cref="OutcomeCodes.NoContact"/>, <see cref="OutcomeCodes.OptedOut"/> or <see cref="OutcomeCodes.MissingVariable"/>.</param>
    public static SendOutcome Skipped(string code) => new("skipped", code ?? string.Empty, null);

    /// <summary>It can't be sent, and another try won't help.</summary>
    /// <param name="code"><see cref="OutcomeCodes.ContentRefused"/>, <see cref="OutcomeCodes.LinkNotAllowed"/>, <see cref="OutcomeCodes.ProviderRejected"/>, <see cref="OutcomeCodes.NotConfigured"/> or <see cref="OutcomeCodes.Internal"/>.</param>
    public static SendOutcome Failed(string code) => new("failed", code ?? string.Empty, null);

    /// <summary><b>Nothing was sent, for certain:</b> Clikgate offers the message again later.</summary>
    /// <param name="code"><see cref="OutcomeCodes.RateLimited"/>, <see cref="OutcomeCodes.ProviderUnavailable"/>, <see cref="OutcomeCodes.ValuesUnavailable"/> or <see cref="OutcomeCodes.Internal"/>.</param>
    /// <param name="retryAfter">Not before this time is over: whole seconds, rounded up, held between 30 and 21,600.</param>
    public static SendOutcome Retry(string code, TimeSpan? retryAfter = null) =>
        new("retry", code ?? string.Empty, retryAfter is { } after ? (long)Math.Min(MaxRetryAfter, Math.Max(MinRetryAfter, Math.Ceiling(after.TotalSeconds))) : null);

    /// <summary>True when the code is one of its status.</summary>
    internal bool IsKnown => Code is null ? Status == "accepted" : Array.IndexOf(Codes[Status], Code) >= 0;

    internal bool IsRetry => Status == "retry";

    /// <summary>What goes to Clikgate.</summary>
    internal Dictionary<string, object?> Wire(string? attemptId)
    {
        var output = new Dictionary<string, object?>(StringComparer.Ordinal);
        if (attemptId is not null)
        {
            output["attempt_id"] = attemptId;
        }
        output["status"] = Status;
        if (Code is not null)
        {
            output["code"] = Code;
        }
        if (RetryAfterSeconds is { } seconds)
        {
            output["retry_after_seconds"] = seconds;
        }
        return output;
    }

    /// <summary>The status and its code. A code that isn't one of the fixed words is left out: it could be anything.</summary>
    public override string ToString() => Code is null ? Status : Status + " (" + (IsKnown ? Code : "unknown code") + ")";
}
