using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Messaging;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;

namespace Clikgate.AspNetCore;

/// <summary>
/// Gives the values of the variables a message needs (<see cref="Messages.OnValues"/>), as a service: register it with
/// <c>services.AddScoped&lt;IMessageValues, CustomerValues>()</c>. Every message has a scope of its own.
/// </summary>
public interface IMessageValues
{
    /// <summary>The values by name: texts and whole numbers. A name that is missing takes the fallback your team wrote.</summary>
    Task<IReadOnlyDictionary<string, object?>?> GetAsync(ValuesRequest request, CancellationToken cancellationToken);
}

/// <summary>
/// Finds where a message goes (<see cref="Messages.OnContact{T}"/>), as a service: register it with
/// <c>services.AddScoped&lt;IMessageContact, CustomerContact>()</c>.
/// </summary>
public interface IMessageContact
{
    /// <summary>The address, the number or the push tokens; null when the customer has none, or a <see cref="SendOutcome"/> that ends the message.</summary>
    Task<object?> FindAsync(ContactRequest request, CancellationToken cancellationToken);
}

/// <summary>
/// Sends the messages of one channel (<c>Messages.OnSend</c>), as a service: register it with
/// <c>services.AddScoped&lt;IMessageSender&lt;EmailMessage>, EmailSender>()</c>.
/// </summary>
/// <typeparam name="TMessage"><see cref="EmailMessage"/>, <see cref="SmsMessage"/> or <see cref="PushMessage"/>.</typeparam>
public interface IMessageSender<TMessage>
    where TMessage : Message
{
    /// <summary>Sends one message and says what became of it. Return <see cref="SendOutcome.Retry"/> only when it is certain that nothing was sent.</summary>
    Task<SendOutcome> SendAsync(TMessage message, CancellationToken cancellationToken);
}

/// <summary>Options of <c>AddClikgateMessages()</c>, also read from the section <c>Clikgate:Messages</c>.</summary>
public sealed class ClikgateMessagesOptions
{
    /// <summary>
    /// The variables your server fills: names and what they are, never a value. In the configuration:
    /// <c>Clikgate:Messages:Variables:first_name</c> = <c>The customer's first name</c>.
    /// </summary>
    public IList<MessageVariable> Variables { get; } = [];

    /// <summary>Ask Clikgate for messages over an outgoing connection, from the application's start to its end (default true). False with the webhook route alone.</summary>
    public bool Connect { get; set; } = true;

    /// <summary>The webhook endpoint's secret (<c>whsec_…</c>) for <c>MapClikgateMessages()</c>. Default: <c>CLIKGATE_WEBHOOK_SECRET</c> from the environment.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    [System.Runtime.Serialization.IgnoreDataMember]
    [System.Diagnostics.DebuggerBrowsable(System.Diagnostics.DebuggerBrowsableState.Never)]
    public string? WebhookSecret { get; set; }
}

/// <summary>
/// Gives the registered services to the client and connects when the application starts; when it stops, waits for the
/// messages in hand while the services still work.
/// </summary>
internal sealed class ClikgateMessagesService(ClikgateClient client, IOptions<ClikgateMessagesOptions> options, IServiceScopeFactory scopes, IServiceProviderIsService registered) : IHostedService
{
    private static readonly TimeSpan Drain = TimeSpan.FromSeconds(10);

    public Task StartAsync(CancellationToken cancellationToken)
    {
        var messages = client.Messages;
        if (options.Value.Variables.Count > 0)
        {
            messages.SetVariables(options.Value.Variables);
        }
        if (registered.IsService(typeof(IMessageValues)))
        {
            messages.OnValues((request, ct) => InScopeAsync<IMessageValues, IReadOnlyDictionary<string, object?>?>(service => service.GetAsync(request, ct)));
        }
        if (registered.IsService(typeof(IMessageContact)))
        {
            messages.OnContact((request, ct) => InScopeAsync<IMessageContact, object?>(service => service.FindAsync(request, ct)));
        }
        Send(MessageChannel.Email);
        Send(MessageChannel.Sms);
        Send(MessageChannel.Push);
        if (options.Value.Connect)
        {
            messages.Connect();
        }
        return Task.CompletedTask;
    }

    private void Send<TMessage>(MessageChannel<TMessage> channel)
        where TMessage : Message
    {
        if (registered.IsService(typeof(IMessageSender<TMessage>)))
        {
            client.Messages.OnSend(channel, (message, ct) => InScopeAsync<IMessageSender<TMessage>, SendOutcome>(service => service.SendAsync(message, ct)));
        }
    }

    private async Task<TResult> InScopeAsync<TService, TResult>(Func<TService, Task<TResult>> work)
        where TService : notnull
    {
        var scope = scopes.CreateAsyncScope();
        try
        {
            return await work(scope.ServiceProvider.GetRequiredService<TService>()).ConfigureAwait(false);
        }
        finally
        {
            try
            {
                await scope.DisposeAsync().ConfigureAwait(false);
            }
            catch (Exception)
            {
                // What became of the message is known already: a service that can't be disposed of doesn't change it
            }
        }
    }

    public async Task StopAsync(CancellationToken cancellationToken)
    {
        var stopped = client.Messages.DisconnectAsync(Drain);
        await Task.WhenAny(stopped, Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken)).ConfigureAwait(false);
    }
}
