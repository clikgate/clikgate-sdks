using System;
using System.Collections.Generic;

namespace Clikgate.Messaging;

/// <summary>Where a filled content goes. There is no default: a text put into HTML must be escaped.</summary>
public enum FillFormat
{
    /// <summary>Into HTML, as text or in a quoted attribute: every value is escaped.</summary>
    Html = 1,

    /// <summary>Plain text of any number of lines: an SMS, the text part of an email.</summary>
    Text = 2,

    /// <summary>One line of plain text: a subject, a title, a name.</summary>
    Line = 3,
}

/// <summary>A variable of <see cref="Messages.Fill"/>.</summary>
/// <example><code>
/// new FillVariable("first_name") { Fallback = "there" }
/// new FillVariable("unsubscribe_url") { IsLink = true }
/// </code></example>
public sealed class FillVariable
{
    /// <summary>Creates a text variable: a name, a date, an amount you have written out.</summary>
    public FillVariable(string name)
    {
        Name = string.IsNullOrEmpty(name) ? throw Internal.Errors.Local("invalid_argument", "Each variable needs a name.", "variables") : name;
    }

    /// <summary>The name, as written in the content.</summary>
    public string Name { get; }

    /// <summary>True for a web address (<c>https://…</c>). It never takes a fallback.</summary>
    public bool IsLink { get; init; }

    /// <summary>Used when the value is missing. Without one (null), the content can't be filled without a value.</summary>
    public string? Fallback { get; init; }

    /// <summary>True for a variable whose value is <see cref="Value"/>: the values you give aren't asked.</summary>
    public bool FromClikgate { get; init; }

    /// <summary>The value of a variable that is <see cref="FromClikgate"/>.</summary>
    public string? Value { get; init; }

    /// <summary>The name only.</summary>
    public override string ToString() => "FillVariable(" + Name + ")";
}

/// <summary>Options of <see cref="Messages.Fill"/>.</summary>
public sealed class FillOptions
{
    /// <summary>The variables. Default: those of <see cref="Messages.SetVariables(MessageVariable[])"/>, without fallbacks, and the link <c>unsubscribe_url</c>.</summary>
    public IReadOnlyList<FillVariable>? Variables { get; init; }

    /// <summary>How variables are written (<see cref="VariableStyles"/>). Default: the client's <see cref="MessagesOptions.VariableStyle"/>.</summary>
    public string? Style { get; init; }
}
