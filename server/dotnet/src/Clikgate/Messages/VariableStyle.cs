using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;

namespace Clikgate.Messaging;

/// <summary>How a variable is written in the content your server gets (<see cref="MessagesOptions.VariableStyle"/>).</summary>
public static class VariableStyles
{
    /// <summary><c>{{first_name}}</c> (the default).</summary>
    public const string DoubleBraces = "{{ }}";

    /// <summary><c>{first_name}</c></summary>
    public const string Braces = "{ }";

    /// <summary><c>*|first_name|*</c></summary>
    public const string Stars = "*| |*";

    /// <summary><c>%first_name%</c></summary>
    public const string Percent = "% %";

    private const string Name = "([A-Za-z][A-Za-z0-9_]{0,39})";

    private static readonly Dictionary<string, Regex> Patterns = new(StringComparer.Ordinal)
    {
        [DoubleBraces] = Make("\\{\\{[ \\t]*", "[ \\t]*\\}\\}"),
        [Braces] = Make("\\{[ \\t]*", "[ \\t]*\\}"),
        [Stars] = Make("\\*\\|[ \\t]*", "[ \\t]*\\|\\*"),
        [Percent] = Make("%", "%"),
    };

    private static Regex Make(string open, string close) => new(open + Name + close, RegexOptions.CultureInvariant);

    /// <summary>What finds the variables of a style in a content (the name is group 1), or null for a style there isn't.</summary>
    internal static Regex? Find(string? style) => style is not null && Patterns.TryGetValue(style, out var pattern) ? pattern : null;
}
