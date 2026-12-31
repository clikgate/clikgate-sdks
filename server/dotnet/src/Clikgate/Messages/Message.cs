using System;
using System.Collections.Generic;
using System.Diagnostics;

namespace Clikgate.Messaging;

/// <summary>Where a message goes: <see cref="Email"/>, <see cref="Sms"/> or <see cref="Push"/>.</summary>
public abstract class MessageChannel
{
    private protected MessageChannel(string value) => Value = value;

    /// <summary>Email.</summary>
    public static MessageChannel<EmailMessage> Email { get; } = new("email");

    /// <summary>SMS.</summary>
    public static MessageChannel<SmsMessage> Sms { get; } = new("sms");

    /// <summary>Push notifications.</summary>
    public static MessageChannel<PushMessage> Push { get; } = new("push");

    /// <summary>In the order they are always named.</summary>
    internal static IReadOnlyList<MessageChannel> All { get; } = [Email, Sms, Push];

    /// <summary><c>email</c>, <c>sms</c> or <c>push</c>.</summary>
    public string Value { get; }

    /// <summary>The channel of a text: <c>email</c>, <c>sms</c> or <c>push</c>.</summary>
    /// <exception cref="InvalidRequestException">Another text (<c>invalid_channel</c>).</exception>
    public static MessageChannel From(string? value) => Find(value) ?? throw Unknown();

    internal static MessageChannel? Find(object? value)
    {
        foreach (var channel in All)
        {
            if (value is string text && text == channel.Value)
            {
                return channel;
            }
        }
        return null;
    }

    internal static InvalidRequestException Unknown() => Internal.Errors.Local("invalid_channel", "The channel must be email, sms or push.", "channel");

    /// <inheritdoc/>
    public override string ToString() => Value;
}

/// <summary>A channel and the kind of message its send function gets.</summary>
/// <typeparam name="TMessage">The message.</typeparam>
public sealed class MessageChannel<TMessage> : MessageChannel
    where TMessage : Message
{
    internal MessageChannel(string value)
        : base(value)
    {
    }
}

/// <summary>A variable your server fills: its name and what it is. Never a value.</summary>
/// <param name="name">A letter, then up to 39 letters, digits or <c>_</c> (ASCII).</param>
/// <param name="description">What it is, for your team in the flow editor (at most 120 characters).</param>
public sealed class MessageVariable(string name, string? description = null)
{
    /// <summary>The name.</summary>
    public string Name { get; } = name;

    /// <summary>What it is.</summary>
    public string? Description { get; } = description;

    /// <summary>The name.</summary>
    public override string ToString() => Name ?? string.Empty;
}

/// <summary>What an <see cref="Messages.OnValues"/> function gets: whose values, and which names the message uses.</summary>
public sealed class ValuesRequest
{
    internal ValuesRequest(string customerId, IReadOnlyList<string> needed, MessageChannel channel)
    {
        CustomerId = customerId;
        Needed = needed;
        Channel = channel;
    }

    /// <summary>Your own ID of the customer.</summary>
    public string CustomerId { get; }

    /// <summary>The names this message uses. Others you return are ignored.</summary>
    public IReadOnlyList<string> Needed { get; }

    /// <summary>The message's channel.</summary>
    public MessageChannel Channel { get; }

    /// <summary>Without the customer ID.</summary>
    public override string ToString() => "ValuesRequest(" + Channel + ")";
}

/// <summary>What an <see cref="Messages.OnContact{T}"/> function gets.</summary>
public sealed class ContactRequest
{
    internal ContactRequest(string customerId, MessageChannel channel)
    {
        CustomerId = customerId;
        Channel = channel;
    }

    /// <summary>Your own ID of the customer.</summary>
    public string CustomerId { get; }

    /// <summary>The message's channel.</summary>
    public MessageChannel Channel { get; }

    /// <summary>Without the customer ID.</summary>
    public override string ToString() => "ContactRequest(" + Channel + ")";
}

/// <summary>
/// One message to send: an <see cref="EmailMessage"/>, an <see cref="SmsMessage"/> or a <see cref="PushMessage"/>.
/// <see cref="ToString"/> shows its ID and channel only, so a message in a log line gives nothing away.
/// </summary>
[DebuggerDisplay("{ToString(),nq}")]
public abstract class Message
{
    private readonly SendRequest _request;

    private protected Message(SendRequest request, object? contact)
    {
        _request = request;
        Contact = contact;
    }

    /// <summary>
    /// The request's ID (<c>srq_…</c>). It never changes for one message: give it to a provider that takes an idempotency
    /// key, and use it in <see cref="Messages.ReportDeliveryAsync"/>.
    /// </summary>
    public string Id => _request.Id;

    /// <summary>The channel.</summary>
    public MessageChannel Channel => _request.Channel;

    /// <summary>Your own ID of the customer.</summary>
    public string CustomerId => _request.CustomerId;

    /// <summary>False for a Test request.</summary>
    public bool Livemode => _request.Livemode;

    /// <summary>The flow (<c>flow_…</c>).</summary>
    public string? FlowId => _request.FlowId;

    /// <summary>The flow's step.</summary>
    public string? StepId => _request.StepId;

    /// <summary><c>marketing</c> or <c>service</c>.</summary>
    public string? Purpose => _request.Purpose;

    /// <summary>When the message is too late to send (RFC 3339). The SDK has looked at it already.</summary>
    public string ExpiresAt => _request.ExpiresAt;

    /// <summary>What your <see cref="Messages.OnContact{T}"/> function returned; null without one.</summary>
    public object? Contact { get; }

    /// <summary><see cref="Contact"/> when it is a text (an address, a phone number), else null.</summary>
    public string? ContactText => Contact as string;

    /// <summary>The content as the wire has it.</summary>
    internal abstract Dictionary<string, object?> ContentMap();

    /// <summary>The ID and the channel, and nothing else.</summary>
    public sealed override string ToString() => "Message(" + MessageText.ShownId(Id) + ", " + Channel + ")";
}

/// <summary>An email to send.</summary>
public sealed class EmailMessage : Message
{
    internal EmailMessage(SendRequest request, object? contact, EmailContent email)
        : base(request, contact) => Email = email;

    /// <summary>The filled content.</summary>
    public EmailContent Email { get; }

    internal override Dictionary<string, object?> ContentMap() => Email.ToMap();
}

/// <summary>An SMS to send.</summary>
public sealed class SmsMessage : Message
{
    internal SmsMessage(SendRequest request, object? contact, SmsContent sms)
        : base(request, contact) => Sms = sms;

    /// <summary>The filled content.</summary>
    public SmsContent Sms { get; }

    internal override Dictionary<string, object?> ContentMap() => Sms.ToMap();
}

/// <summary>A push notification to send.</summary>
public sealed class PushMessage : Message
{
    internal PushMessage(SendRequest request, object? contact, PushContent push)
        : base(request, contact) => Push = push;

    /// <summary>The filled content.</summary>
    public PushContent Push { get; }

    internal override Dictionary<string, object?> ContentMap() => Push.ToMap();
}

/// <summary>The filled content of an email.</summary>
[DebuggerDisplay("{ToString(),nq}")]
public sealed class EmailContent
{
    internal EmailContent(string subject, string? fromName, string? html, string? text, string? providerTemplateId, IReadOnlyDictionary<string, string>? templateData, IReadOnlyDictionary<string, string> headers)
    {
        Subject = subject;
        FromName = fromName;
        Html = html;
        Text = text;
        ProviderTemplateId = providerTemplateId;
        TemplateData = templateData;
        Headers = headers;
    }

    /// <summary>The subject.</summary>
    public string Subject { get; }

    /// <summary>The sender's name your team wrote, or null; the address is your own.</summary>
    public string? FromName { get; }

    /// <summary>The filled HTML, its values escaped.</summary>
    public string? Html { get; }

    /// <summary>The plain text part.</summary>
    public string? Text { get; }

    /// <summary>The ID of a template at your provider, instead of <see cref="Html"/>.</summary>
    public string? ProviderTemplateId { get; }

    /// <summary>With a <see cref="ProviderTemplateId"/>: every variable by name, for the template, which must escape it. Else null.</summary>
    public IReadOnlyDictionary<string, string>? TemplateData { get; }

    /// <summary>Headers to set on the email: <c>List-Unsubscribe</c>, when the message has an unsubscribe link.</summary>
    public IReadOnlyDictionary<string, string> Headers { get; }

    internal Dictionary<string, object?> ToMap() => new(StringComparer.Ordinal)
    {
        ["subject"] = Subject,
        ["from_name"] = FromName,
        ["html"] = Html,
        ["text"] = Text,
        ["provider_template_id"] = ProviderTemplateId,
        ["template_data"] = TemplateData,
        ["headers"] = Headers,
    };

    /// <summary>Nothing of the content: this is what ends up in a log.</summary>
    public override string ToString() => "EmailContent(…)";
}

/// <summary>The filled content of an SMS.</summary>
[DebuggerDisplay("{ToString(),nq}")]
public sealed class SmsContent
{
    internal SmsContent(string text) => Text = text;

    /// <summary>The text.</summary>
    public string Text { get; }

    internal Dictionary<string, object?> ToMap() => new(StringComparer.Ordinal) { ["text"] = Text };

    /// <summary>Nothing of the content: this is what ends up in a log.</summary>
    public override string ToString() => "SmsContent(…)";
}

/// <summary>The filled content of a push notification.</summary>
[DebuggerDisplay("{ToString(),nq}")]
public sealed class PushContent
{
    internal PushContent(string? appId, string title, string body, string? imageUrl, string? deepLink, RichPush? rich = null)
    {
        AppId = appId;
        Title = title;
        Body = body;
        ImageUrl = imageUrl;
        DeepLink = deepLink;
        Rich = rich;
    }

    /// <summary>The app (<c>app_…</c>).</summary>
    public string? AppId { get; }

    /// <summary>The title.</summary>
    public string Title { get; }

    /// <summary>The text.</summary>
    public string Body { get; }

    /// <summary>The address of the picture.</summary>
    public string? ImageUrl { get; }

    /// <summary>What opens when the notification is tapped.</summary>
    public string? DeepLink { get; }

    /// <summary>
    /// The rich push design, for the app's rich push add-on; null for a plain push. <see cref="Title"/> and
    /// <see cref="Body"/> stay the plain push. <see cref="RichPush.Data"/> gives what the push carries for it.
    /// </summary>
    public RichPush? Rich { get; }

    internal Dictionary<string, object?> ToMap() => new(StringComparer.Ordinal)
    {
        ["app_id"] = AppId,
        ["title"] = Title,
        ["body"] = Body,
        ["image_url"] = ImageUrl,
        ["deep_link"] = DeepLink,
        ["rich"] = Rich?.ToMap(),
    };

    /// <summary>Nothing of the content: this is what ends up in a log.</summary>
    public override string ToString() => "PushContent(…)";
}
