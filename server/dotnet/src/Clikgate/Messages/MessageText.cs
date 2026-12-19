using System;
using System.Text;
using System.Text.RegularExpressions;
using Clikgate.Signing;

namespace Clikgate.Messaging;

/// <summary>Small things with texts. What is a letter, a digit or a space is said here, never by the culture or the runtime's tables.</summary>
internal static class MessageText
{
    private static readonly Regex Id = new("^[A-Za-z0-9_-]{1,64}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex Code = new("^[a-z0-9_]{1,60}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex Class = new("^[A-Za-z0-9_]{1,60}\\z", RegexOptions.CultureInvariant);

    /// <summary>1 to 64 ASCII letters, digits, <c>_</c> and <c>-</c>.</summary>
    public static bool IsId(string id) => Id.IsMatch(id);

    /// <summary>A request's ID as it may be logged: an ID, or nothing.</summary>
    public static string ShownId(string id) => IsId(id) ? id : "(unreadable)";

    /// <summary>A code of the API as it may be logged.</summary>
    public static string ShownCode(string? code) => code is not null && Code.IsMatch(code) ? code : "refused";

    /// <summary>The class of what an application threw: its message can hold an address.</summary>
    public static string ClassName(Exception error)
    {
        var name = error.GetType().Name;
        var generic = name.IndexOf('`');
        name = generic < 0 ? name : name.Substring(0, generic);
        return Class.IsMatch(name) ? name : "an exception";
    }

    public static bool LongerThan(string text, int codePoints) => text.Length > codePoints && SigningText.CodePointLength(text) > codePoints;

    /// <summary>The first code points of a text.</summary>
    public static string Cut(string text, int codePoints) => text.Length <= codePoints ? text : SigningText.FirstCodePoints(text, codePoints);

    /// <summary>Without the spaces, tabs, CR and LF at its ends.</summary>
    public static string Trimmed(string text)
    {
        int from = 0, to = text.Length;
        while (from < to && IsSpace(text[from]))
        {
            from++;
        }
        while (to > from && IsSpace(text[to - 1]))
        {
            to--;
        }
        return text.Substring(from, to - from);
    }

    private static bool IsSpace(char c) => c is ' ' or '\t' or '\n' or '\r';

    /// <summary>What a reader sees between two words: a space, a tab, a line or paragraph end, or a no-break space.</summary>
    public static bool IsGap(char c) => c is ' ' or '\t' or '\r' or '\n' or '\u00a0' or '\u2028' or '\u2029';

    /// <summary>The space characters of HTML.</summary>
    public static bool IsBlank(char c) => c is ' ' or '\t' or '\n' or '\f' or '\r';

    /// <summary>True when the text has this ASCII word (written in small letters) at a place, in either case of its letters.</summary>
    public static bool HasAt(string text, int at, string word)
    {
        if (at + word.Length > text.Length)
        {
            return false;
        }
        for (var i = 0; i < word.Length; i++)
        {
            var c = text[at + i];
            if ((c >= 'A' && c <= 'Z' ? (char)(c + 0x20) : c) != word[i])
            {
                return false;
            }
        }
        return true;
    }
}

/// <summary>
/// What stands for a variable while a content is read: its number between two <see cref="Text"/> marks, or one
/// <see cref="Link"/> mark. Both are controls, which the content itself is rid of first.
/// </summary>
internal static class Marks
{
    public const char Text = '\u0001';
    public const char Link = '\u0002';

    /// <summary>Puts what <paramref name="with"/> returns in place of each variable: one pass, and nothing in it is read again. Null leaves it as written.</summary>
    public static string Replace(string content, Regex pattern, Func<string, string?> with)
    {
        var output = new StringBuilder(content.Length + 64);
        var at = 0;
        for (var match = pattern.Match(content); match.Success; match = match.NextMatch())
        {
            if (with(match.Groups[1].Value) is not { } put)
            {
                continue;
            }
            output.Append(content, at, match.Index - at).Append(put);
            at = match.Index + match.Length;
        }
        return output.Append(content, at, content.Length - at).ToString();
    }

    public static string Without(string content) => content.Replace("\u0001", string.Empty).Replace("\u0002", string.Empty);

    /// <summary>The number in a mark that starts at <paramref name="at"/>, and the place after the mark.</summary>
    public static (int Number, int End) Read(string text, int at)
    {
        var number = 0;
        for (at++; text[at] != Text; at++)
        {
            number = number * 10 + (text[at] - '0');
        }
        return (number, at + 1);
    }
}
