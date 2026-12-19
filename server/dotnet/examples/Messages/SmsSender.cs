using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.AspNetCore;
using Clikgate.Messaging;
using Microsoft.Extensions.Configuration;

/// <summary>Your own send function, for any provider: here an SMS gateway that takes a form.</summary>
internal sealed class SmsSender(HttpClient http, IConfiguration configuration) : IMessageSender<SmsMessage>
{
    public async Task<SendOutcome> SendAsync(SmsMessage message, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, configuration["SMS_URL"])
        {
            Content = new FormUrlEncodedContent(new Dictionary<string, string> { ["to"] = message.ContactText!, ["text"] = message.Sms.Text }),
        };
        request.Headers.Authorization = new("Bearer", configuration["SMS_KEY"]);
        request.Headers.Add("Idempotency-Key", message.Id); // the same for every try of one message: a provider that takes such a key sends it once
        try
        {
            using var answer = await http.SendAsync(request, cancellationToken);
            return answer.StatusCode == HttpStatusCode.TooManyRequests ? SendOutcome.Retry(OutcomeCodes.RateLimited, TimeSpan.FromMinutes(2))
                : answer.IsSuccessStatusCode ? SendOutcome.Accepted()
                : SendOutcome.Failed(OutcomeCodes.ProviderRejected);
        }
        catch (HttpRequestException e) when (e.HttpRequestError is HttpRequestError.ConnectionError or HttpRequestError.NameResolutionError or HttpRequestError.SecureConnectionError)
        {
            // Certain that nothing was sent: the connection was never made. Anything else is thrown: "failed", never sent twice
            return SendOutcome.Retry(OutcomeCodes.ProviderUnavailable);
        }
    }
}
