using System;

namespace Clikgate.Messaging;

/// <summary>The options of <c>client.Messages</c> (<see cref="ClikgateOptions.Messages"/>). Every one is optional.</summary>
/// <example><code>new ClikgateOptions { Messages = { VariableStyle = VariableStyles.Percent, SendTimeout = TimeSpan.FromSeconds(30) } }</code></example>
public sealed class MessagesOptions
{
    private static readonly TimeSpan MaxValuesTimeout = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan MaxSendTimeout = TimeSpan.FromSeconds(600);

    /// <summary>How variables are written in the content your server gets: one of <see cref="VariableStyles"/> (default <c>{{ }}</c>).</summary>
    public string VariableStyle { get; set; } = VariableStyles.DoubleBraces;

    /// <summary>How long your <see cref="Messages.OnValues"/> function may take (default 2 s, at most 30 s).</summary>
    public TimeSpan ValuesTimeout { get; set; } = TimeSpan.FromSeconds(2);

    /// <summary>How long a send function may take (default 60 s, at most 600 s).</summary>
    public TimeSpan SendTimeout { get; set; } = TimeSpan.FromSeconds(60);

    /// <summary>How many messages are handled at the same time on the connection, 1 to 20 (default 5).</summary>
    public int Concurrency { get; set; } = 5;

    /// <summary>A checked copy.</summary>
    internal MessagesOptions Checked()
    {
        if (VariableStyles.Find(VariableStyle) is null)
        {
            throw Invalid("Messages.VariableStyle must be '{{ }}', '{ }', '*| |*' or '% %'.");
        }
        Time("ValuesTimeout", ValuesTimeout, MaxValuesTimeout);
        Time("SendTimeout", SendTimeout, MaxSendTimeout);
        if (Concurrency is < 1 or > 20)
        {
            throw Invalid("Messages.Concurrency must be a whole number from 1 to 20.");
        }
        return (MessagesOptions)MemberwiseClone();
    }

    private static void Time(string name, TimeSpan value, TimeSpan max)
    {
        if (value <= TimeSpan.Zero || value > max)
        {
            throw Invalid("Messages." + name + " must be more than 0 and at most " + ((int)max.TotalSeconds).ToString(System.Globalization.CultureInfo.InvariantCulture) + " seconds.");
        }
    }

    internal static ConfigurationException Invalid(string message) => new(message, "invalid_option", "messages");
}
