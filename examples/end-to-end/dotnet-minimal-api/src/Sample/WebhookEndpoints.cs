using Clikgate;

namespace Sample;

/// <summary>Receives Clikgate webhooks. No sign-in here: the signature check is what protects the route.</summary>
public static class WebhookEndpoints
{
    /// <summary>A Clikgate event is a few kilobytes. Nothing larger is read.</summary>
    private const int MaxWebhookBytes = 1024 * 1024;

    public static void MapWebhookEndpoints(this WebApplication app) => app.MapPost("/webhooks/clikgate", Receive);

    // #region webhook
    private static async Task<IResult> Receive(HttpRequest request, SampleConfig config, ProcessedEvents processedEvents, RewardStore rewards)
    {
        // The raw bytes: the signature covers exactly what Clikgate sent. At most 1 MiB is read, as anyone can post here.
        using var body = new MemoryStream();
        var buffer = new byte[16_384];
        for (int read; (read = await request.Body.ReadAsync(buffer)) > 0;)
        {
            if (body.Length + read > MaxWebhookBytes) return Results.Json(new { error = "body_too_large" }, statusCode: 413);
            body.Write(buffer, 0, read);
        }
        WebhookEvent webhookEvent;
        try
        {
            webhookEvent = Webhooks.Verify(body.ToArray(), request.Headers["Clikgate-Signature"].ToString(), config.WebhookSecret);
        }
        catch (SignatureVerificationException e)
        {
            return Results.BadRequest(new { error = e.Code });
        }
        if (!processedEvents.MarkNew(webhookEvent.Id ?? "")) return Results.Ok(); // a repeat delivery: do nothing
        if (webhookEvent.Type?.StartsWith("referral.", StringComparison.Ordinal) == true)
            HandleReferralEvent(webhookEvent, rewards);
        return Results.Ok(); // answer quickly; Clikgate waits up to 10 seconds
    }
    // #endregion

    // #region referral-event
    /// <summary>
    /// Pays referral rewards. <c>AsReferral()</c> gives the referral: its <c>Id</c>, and the <c>Referrer</c> and
    /// <c>Referee</c> with <c>CustomerId</c> (your own user IDs; the referee's is null until the app identified them).
    /// </summary>
    public static void HandleReferralEvent(WebhookEvent webhookEvent, RewardStore rewards)
    {
        var referral = webhookEvent.AsReferral(); // null for an event that isn't referral.*
        var referrerUserId = referral?.Referrer?.CustomerId;
        if (referral?.Id is not { } referralId || referrerUserId is null) return; // not a referral we can pay
        var refereeUserId = referral.Referee?.CustomerId;

        if (webhookEvent.Type == EventType.REFERRAL_QUALIFIED)
            rewards.PayOnce(referralId, referrerUserId, refereeUserId); // final: pay once (in production, queue a job)
        else if (webhookEvent.Type == EventType.REFERRAL_DISQUALIFIED)
            rewards.MarkDisqualified(referralId, referrerUserId, refereeUserId); // pay nothing
    }
    // #endregion
}
