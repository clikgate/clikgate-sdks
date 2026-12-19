using System;
using System.Net;
using System.Net.Mail;
using System.Net.Mime;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.AspNetCore;
using Clikgate.Messaging;
using Microsoft.Extensions.Configuration;

/// <summary>
/// Emails over SMTP (STARTTLS, port 587), with nothing but .NET's own client. It checks the server's certificate, and sends
/// neither the password nor the email to a server without STARTTLS.
/// </summary>
internal sealed class SmtpSender(IConfiguration configuration) : IMessageSender<EmailMessage>
{
    public async Task<SendOutcome> SendAsync(EmailMessage message, CancellationToken cancellationToken)
    {
        using var mail = Mail(message);
        using var smtp = new SmtpClient(configuration["SMTP_HOST"], 587) { EnableSsl = true, Credentials = new NetworkCredential(configuration["SMTP_USER"], configuration["SMTP_PASSWORD"]) };
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        limit.CancelAfter(TimeSpan.FromSeconds(30)); // shorter than SendTimeout; the client's own Timeout isn't for async calls
        try
        {
            await smtp.SendMailAsync(mail, limit.Token);
            return SendOutcome.Accepted();
        }
        catch (SmtpException e) when (Refusal(e) is { } outcome)
        {
            return outcome;
        }
        // Anything else is thrown (a timeout, a connection that was lost): the email may have been taken, so it is "failed", never sent twice
    }

    /// <summary>The outcome when it is certain that the email wasn't taken; null when it isn't.</summary>
    internal static SendOutcome? Refusal(SmtpException error) => (int)error.StatusCode switch
    {
        530 or 534 or 535 or 538 => SendOutcome.Failed(OutcomeCodes.NotConfigured), // the sign-in
        >= 400 and < 500 => SendOutcome.Retry(OutcomeCodes.ProviderUnavailable),
        >= 500 and < 600 => SendOutcome.Failed(OutcomeCodes.ProviderRejected),
        // There was never a connection
        _ when error.InnerException is SocketException { SocketErrorCode: SocketError.ConnectionRefused or SocketError.HostNotFound or SocketError.TryAgain } => SendOutcome.Retry(OutcomeCodes.ProviderUnavailable),
        _ => null,
    };

    private static MailMessage Mail(EmailMessage message)
    {
        var email = message.Email;
        var mail = new MailMessage(new MailAddress("hello@shop.example", email.FromName ?? "Shop", Encoding.UTF8), new MailAddress(message.ContactText!))
        {
            Subject = email.Subject,
            SubjectEncoding = Encoding.UTF8,
        };
        mail.Headers.Add("Message-ID", "<" + message.Id + "@shop.example>"); // the same for every try of one message
        foreach (var header in email.Headers)
        {
            mail.Headers.Add(header.Key, header.Value); // List-Unsubscribe
        }
        // The plain text first, the HTML after it: a mail program shows the last one it can
        if (email.Text is not null)
        {
            mail.AlternateViews.Add(AlternateView.CreateAlternateViewFromString(email.Text, Encoding.UTF8, MediaTypeNames.Text.Plain));
        }
        if (email.Html is not null)
        {
            mail.AlternateViews.Add(AlternateView.CreateAlternateViewFromString(email.Html, Encoding.UTF8, MediaTypeNames.Text.Html));
        }
        return mail;
    }
}
