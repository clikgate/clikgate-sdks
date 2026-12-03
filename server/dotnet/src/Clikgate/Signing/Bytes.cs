using System;
using System.Collections.Generic;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Clikgate.Signing;

/// <summary>
/// Byte and text encodings of the signing core: base32 (keys), base64url (signatures), hex (digests), strict UTF-8,
/// SHA-256, HMAC-SHA256 and a constant-time comparison.
/// </summary>
public static class SigningBytes
{
    private const string Base32 = "abcdefghijklmnopqrstuvwxyz234567";
    private static readonly UTF8Encoding StrictUtf8 = new(false, true);

    /// <summary>RFC 4648 base32, lowercase, no padding.</summary>
    public static string Base32Encode(byte[] bytes)
    {
        var output = new StringBuilder();
        int buffer = 0, bits = 0;
        foreach (var b in bytes)
        {
            buffer = (buffer << 8) | b;
            bits += 8;
            while (bits >= 5)
            {
                bits -= 5;
                output.Append(Base32[(buffer >> bits) & 31]);
            }
            buffer &= (1 << bits) - 1;
        }
        if (bits > 0)
        {
            output.Append(Base32[(buffer << (5 - bits)) & 31]);
        }
        return output.ToString();
    }

    /// <summary>Strict decoder for <see cref="Base32Encode"/>; null for anything it can't have written.</summary>
    public static byte[]? Base32Decode(string text)
    {
        var rest = text.Length % 8;
        if (rest is 1 or 3 or 6)
        {
            return null;
        }
        var output = new byte[text.Length * 5 / 8];
        int buffer = 0, bits = 0, index = 0;
        foreach (var c in text)
        {
            var value = Base32.IndexOf(c);
            if (value < 0)
            {
                return null;
            }
            buffer = (buffer << 5) | value;
            bits += 5;
            if (bits >= 8)
            {
                bits -= 8;
                output[index++] = (byte)((buffer >> bits) & 255);
                buffer &= (1 << bits) - 1;
            }
        }
        return buffer != 0 ? null : output;
    }

    /// <summary>base64url without padding.</summary>
    public static string Base64UrlEncode(byte[] bytes) => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    /// <summary>Strict base64url: the URL alphabet only, no padding, canonical trailing bits. Null for anything else.</summary>
    public static byte[]? Base64UrlDecode(string text)
    {
        if (text.Length % 4 == 1)
        {
            return null;
        }
        foreach (var c in text)
        {
            if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_'))
            {
                return null;
            }
        }
        var padded = text.Replace('-', '+').Replace('_', '/');
        padded += new string('=', (4 - padded.Length % 4) % 4);
        byte[] bytes;
        try
        {
            bytes = Convert.FromBase64String(padded);
        }
        catch (FormatException)
        {
            return null;
        }
        return Base64UrlEncode(bytes) == text ? bytes : null;
    }

    /// <summary>Lowercase hex.</summary>
    public static string HexEncode(byte[] bytes)
    {
        var output = new StringBuilder(bytes.Length * 2);
        foreach (var b in bytes)
        {
            output.Append(b.ToString("x2", CultureInfo.InvariantCulture));
        }
        return output.ToString();
    }

    /// <summary>Lowercase hex only. Null for anything else.</summary>
    public static byte[]? HexDecode(string text)
    {
        if (text.Length % 2 != 0)
        {
            return null;
        }
        var output = new byte[text.Length / 2];
        for (var i = 0; i < output.Length; i++)
        {
            var high = HexValue(text[i * 2]);
            var low = HexValue(text[i * 2 + 1]);
            if (high < 0 || low < 0)
            {
                return null;
            }
            output[i] = (byte)((high << 4) | low);
        }
        return output;
    }

    private static int HexValue(char c) => c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;

    /// <summary>UTF-8 bytes of a text.</summary>
    public static byte[] Utf8(string text) => Encoding.UTF8.GetBytes(text);

    /// <summary>Strict UTF-8: null for invalid sequences (overlong forms, surrogates, truncated characters). A BOM is kept.</summary>
    public static string? Utf8Decode(byte[] bytes)
    {
        try
        {
            return StrictUtf8.GetString(bytes);
        }
        catch (ArgumentException)
        {
            return null;
        }
    }

    /// <summary>The number of UTF-8 bytes of a well-formed string.</summary>
    public static long Utf8Length(string text)
    {
        long length = 0;
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (c < 0x80)
            {
                length += 1;
            }
            else if (c < 0x800)
            {
                length += 2;
            }
            else if (char.IsHighSurrogate(c) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]))
            {
                length += 4;
                i++;
            }
            else
            {
                length += 3;
            }
        }
        return length;
    }

    /// <summary>True when the string has no lone surrogate.</summary>
    public static bool IsWellFormed(string text)
    {
        for (var i = 0; i < text.Length; i++)
        {
            var unit = text[i];
            if (unit >= 0xd800 && unit <= 0xdbff)
            {
                if (i + 1 >= text.Length || !(text[i + 1] >= 0xdc00 && text[i + 1] <= 0xdfff))
                {
                    return false;
                }
                i++;
            }
            else if (unit >= 0xdc00 && unit <= 0xdfff)
            {
                return false;
            }
        }
        return true;
    }

    /// <summary>SHA-256 of the parts, in order.</summary>
    public static byte[] Sha256(params byte[][] parts)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        foreach (var part in parts)
        {
            hash.AppendData(part);
        }
        return hash.GetHashAndReset();
    }

    /// <summary>HMAC-SHA256.</summary>
    public static byte[] HmacSha256(byte[] key, byte[] message)
    {
        using var mac = new HMACSHA256(key);
        return mac.ComputeHash(message);
    }

    /// <summary>Constant-time comparison. A different length is a mismatch, still compared without an early exit.</summary>
    public static bool ConstantTimeEqual(byte[] a, byte[] b)
    {
        var other = a.Length == b.Length ? b : a;
        var difference = a.Length == b.Length ? 0 : 1;
        for (var i = 0; i < a.Length; i++)
        {
            difference |= a[i] ^ other[i];
        }
        return difference == 0;
    }

    /// <summary>The parts joined.</summary>
    public static byte[] Concat(params byte[][] parts)
    {
        var length = 0;
        foreach (var part in parts)
        {
            length += part.Length;
        }
        var output = new byte[length];
        var offset = 0;
        foreach (var part in parts)
        {
            Buffer.BlockCopy(part, 0, output, offset, part.Length);
            offset += part.Length;
        }
        return output;
    }

    internal static byte[] Slice(byte[] bytes, int from, int to)
    {
        var output = new byte[to - from];
        Buffer.BlockCopy(bytes, from, output, 0, output.Length);
        return output;
    }

    internal static byte[] Hex(string text) => HexDecode(text) ?? throw new ArgumentException("not hex", nameof(text));
}

/// <summary>
/// Helpers for JSON values as the signing core holds them: null, <see cref="bool"/>, <see cref="long"/> (whole numbers),
/// <see cref="double"/> (decimals), <see cref="string"/>, <see cref="List{T}"/> and <see cref="Dictionary{TKey, TValue}"/>
/// (keys in the order read). Comparisons and key order follow the reference implementation exactly.
/// </summary>
internal static class Js
{
    public static bool IsObject(object? value) => value is Dictionary<string, object?>;

    public static Dictionary<string, object?> Obj(object? value) => (Dictionary<string, object?>)value!;

    public static bool IsArray(object? value) => value is List<object?>;

    public static List<object?> Arr(object? value) => (List<object?>)value!;

    public static bool IsNumber(object? value) => value is long or int or double or float or decimal or short or byte;

    public static double Number(object? value) => Convert.ToDouble(value, CultureInfo.InvariantCulture);

    public static long Whole(object? value) => (long)Number(value);

    /// <summary>A JSON number with no fraction (as <c>Number.isInteger</c>).</summary>
    public static bool IsInteger(object? value)
    {
        switch (value)
        {
            case long or int or short or byte:
                return true;
            case double d:
                return !double.IsNaN(d) && !double.IsInfinity(d) && d == Math.Floor(d);
            case float f:
                return !float.IsNaN(f) && !float.IsInfinity(f) && f == Math.Floor(f);
            case decimal m:
                return m == decimal.Truncate(m);
            default:
                return false;
        }
    }

    public static bool IsInteger(object? value, double low, double high) => IsInteger(value) && Number(value) >= low && Number(value) <= high;

    /// <summary>JavaScript's <c>===</c> for values that are not objects or arrays.</summary>
    public static bool Same(object? a, object? b)
    {
        if (a is null || b is null)
        {
            return a is null && b is null;
        }
        if (IsNumber(a) && IsNumber(b))
        {
            return Number(a) == Number(b);
        }
        if (a is string || a is bool)
        {
            return a.Equals(b);
        }
        return ReferenceEquals(a, b);
    }

    /// <summary>
    /// The entries of an object in canonical key order (UTF-16 code unit order, as section 1 of the specification sorts
    /// keys). Everything that walks an object walks it in this order, never in the order the keys were read in.
    /// </summary>
    public static List<KeyValuePair<string, object?>> Entries(Dictionary<string, object?> map)
    {
        var output = new List<KeyValuePair<string, object?>>(map);
        output.Sort((x, y) => string.CompareOrdinal(x.Key, y.Key));
        return output;
    }

    /// <summary>The code points of a text, each as a string of one or two UTF-16 units (<c>Array.from(text)</c>).</summary>
    public static List<string> Chars(string text)
    {
        var output = new List<string>(text.Length);
        for (var i = 0; i < text.Length;)
        {
            var n = char.IsHighSurrogate(text[i]) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]) ? 2 : 1;
            output.Add(text.Substring(i, n));
            i += n;
        }
        return output;
    }

    public static int CodePoints(string text) => Chars(text).Count;

    public static int CodePoint(string c) => c.Length == 2 ? char.ConvertToUtf32(c[0], c[1]) : c[0];

    /// <summary><c>String(value)</c> for a JSON value.</summary>
    public static string Str(object? value)
    {
        switch (value)
        {
            case null:
                return "null";
            case bool b:
                return b ? "true" : "false";
            case string s:
                return s;
            case Dictionary<string, object?>:
                return "[object Object]";
            case List<object?> list:
                var output = new StringBuilder();
                for (var i = 0; i < list.Count; i++)
                {
                    if (i > 0)
                    {
                        output.Append(',');
                    }
                    if (list[i] is not null)
                    {
                        output.Append(Str(list[i]));
                    }
                }
                return output.ToString();
            default:
                return SigningJson.NumberText(value);
        }
    }

    /// <summary>JavaScript's <c>trim()</c>: Unicode white space and line terminators.</summary>
    public static string Trim(string text)
    {
        const string spaces = "\t\n\u000b\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
        int start = 0, end = text.Length;
        while (start < end && spaces.IndexOf(text[start]) >= 0)
        {
            start++;
        }
        while (end > start && spaces.IndexOf(text[end - 1]) >= 0)
        {
            end--;
        }
        return text.Substring(start, end - start);
    }

    public static bool IsJsSpace(char c) => Trim(c.ToString()).Length == 0;

    /// <summary>JavaScript's <c>split</c> with a plain separator: every part, empty ones included.</summary>
    public static string[] Split(string text, string separator) => text.Split([separator], StringSplitOptions.None);
}

/// <summary>
/// The text conventions of the signing specification: lengths in code points, lowercase of <c>A</c> to <c>Z</c> only,
/// trimming of spaces and tabs only. Never the runtime's own case mapping, white space or character classes.
/// </summary>
internal static class SigningText
{
    /// <summary>The number of code points of a text (a lone surrogate counts as one).</summary>
    public static int CodePointLength(string text)
    {
        var length = 0;
        for (var i = 0; i < text.Length; i++)
        {
            if (char.IsHighSurrogate(text[i]) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]))
            {
                i++;
            }
            length++;
        }
        return length;
    }

    /// <summary>The first <paramref name="count"/> code points of a text.</summary>
    public static string FirstCodePoints(string text, int count)
    {
        var length = 0;
        var i = 0;
        for (; i < text.Length && length < count; i++)
        {
            if (char.IsHighSurrogate(text[i]) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]))
            {
                i++;
            }
            length++;
        }
        return text.Substring(0, i);
    }

    /// <summary><c>A</c> to <c>Z</c> as <c>a</c> to <c>z</c>, and nothing else.</summary>
    public static string AsciiLower(string text)
    {
        var output = new StringBuilder(text.Length);
        foreach (var c in text)
        {
            output.Append(c >= 'A' && c <= 'Z' ? (char)(c + 0x20) : c);
        }
        return output.ToString();
    }

    /// <summary>Without the spaces (U+0020) and tabs (U+0009) at its ends: only these two.</summary>
    public static string TrimSpaces(string text)
    {
        int start = 0, end = text.Length;
        while (start < end && (text[start] == ' ' || text[start] == '\t'))
        {
            start++;
        }
        while (end > start && (text[end - 1] == ' ' || text[end - 1] == '\t'))
        {
            end--;
        }
        return text.Substring(start, end - start);
    }

    /// <summary>True when every character is an ASCII digit (and there is at least one).</summary>
    public static bool AllDigits(string text)
    {
        if (text.Length == 0)
        {
            return false;
        }
        foreach (var c in text)
        {
            if (c < '0' || c > '9')
            {
                return false;
            }
        }
        return true;
    }
}
