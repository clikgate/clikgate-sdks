using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace Clikgate.Signing;

/// <summary>A text that isn't JSON.</summary>
public sealed class SigningJsonException(string message) : Exception(message);

/// <summary>
/// Plain JSON for what isn't signed: signing requests and answers, the outgoing connection and the approval webhook.
/// It reads and writes the way the reference does (a repeated key keeps its first place and its last value; numbers with
/// a fraction or an exponent are decimals), so a request means the same thing to every port. Documents are never read
/// with this: they go through <see cref="CanonicalJson"/>.
/// </summary>
public static class SigningJson
{
    private const int MaxDepth = 512;

    /// <summary>Reads a JSON text into dictionaries, lists, strings, longs, doubles, booleans and null.</summary>
    public static object? Parse(string text) => Parse(text, false);

    /// <summary>
    /// <see cref="Parse(string)"/>; with <paramref name="exactNumbers"/>, a number stays what was written: a whole one is a
    /// long or a <see cref="System.Numerics.BigInteger"/>, one with a fraction or an exponent a double, also <c>1.0</c>.
    /// </summary>
    internal static object? Parse(string text, bool exactNumbers)
    {
        var reader = new Reader(text, exactNumbers);
        reader.Space();
        var value = reader.Value(0);
        reader.Space();
        if (reader.At != text.Length)
        {
            throw new SigningJsonException("unexpected text after the value");
        }
        return value;
    }

    /// <summary>Reads UTF-8 JSON; invalid UTF-8 is an error, and so is a byte order mark before the value.</summary>
    public static object? Parse(byte[] bytes)
    {
        var text = SigningBytes.Utf8Decode(bytes) ?? throw new SigningJsonException("not UTF-8");
        return Parse(text);
    }

    /// <summary>Writes a JSON value (dictionaries in JavaScript's key order).</summary>
    public static string Stringify(object? value)
    {
        var output = new StringBuilder();
        Write(output, value);
        return output.ToString();
    }

    /// <summary><see cref="Stringify"/> as UTF-8.</summary>
    public static byte[] Bytes(object? value) => Encoding.UTF8.GetBytes(Stringify(value));

    private static void Write(StringBuilder output, object? value)
    {
        switch (value)
        {
            case null:
                output.Append("null");
                break;
            case bool b:
                output.Append(b ? "true" : "false");
                break;
            case string s:
                Quote(output, s);
                break;
            case Dictionary<string, object?> map:
                output.Append('{');
                var first = true;
                foreach (var entry in Js.Entries(map))
                {
                    if (!first)
                    {
                        output.Append(',');
                    }
                    first = false;
                    Quote(output, entry.Key);
                    output.Append(':');
                    Write(output, entry.Value);
                }
                output.Append('}');
                break;
            case IDictionary other:
                output.Append('{');
                var firstOther = true;
                foreach (DictionaryEntry entry in other)
                {
                    if (!firstOther)
                    {
                        output.Append(',');
                    }
                    firstOther = false;
                    Quote(output, Convert.ToString(entry.Key, CultureInfo.InvariantCulture) ?? string.Empty);
                    output.Append(':');
                    Write(output, entry.Value);
                }
                output.Append('}');
                break;
            case IList list:
                output.Append('[');
                for (var i = 0; i < list.Count; i++)
                {
                    if (i > 0)
                    {
                        output.Append(',');
                    }
                    Write(output, list[i]);
                }
                output.Append(']');
                break;
            default:
                if (Js.IsNumber(value))
                {
                    var d = Js.Number(value);
                    output.Append(double.IsNaN(d) || double.IsInfinity(d) ? "null" : NumberText(value));
                }
                else
                {
                    Quote(output, value.ToString() ?? string.Empty);
                }
                break;
        }
    }

    private static void Quote(StringBuilder output, string text)
    {
        output.Append('"');
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            switch (c)
            {
                case '"':
                    output.Append("\\\"");
                    break;
                case '\\':
                    output.Append("\\\\");
                    break;
                case '\b':
                    output.Append("\\b");
                    break;
                case '\f':
                    output.Append("\\f");
                    break;
                case '\n':
                    output.Append("\\n");
                    break;
                case '\r':
                    output.Append("\\r");
                    break;
                case '\t':
                    output.Append("\\t");
                    break;
                default:
                    var lone = (char.IsHighSurrogate(c) && !(i + 1 < text.Length && char.IsLowSurrogate(text[i + 1])))
                        || (char.IsLowSurrogate(c) && !(i > 0 && char.IsHighSurrogate(text[i - 1])));
                    if (c < 0x20 || lone)
                    {
                        output.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                    }
                    else
                    {
                        output.Append(c);
                    }
                    break;
            }
        }
        output.Append('"');
    }

    /// <summary>The shortest decimal (at most 17 significant digits) that reads back as <paramref name="d"/>, without exponent; null when it can't be written plainly.</summary>
    internal static string? Shortest(double d)
    {
        if (d == Math.Floor(d) && Math.Abs(d) < 9.2e18)
        {
            return ((long)d).ToString(CultureInfo.InvariantCulture);
        }
        for (var digits = 1; digits <= 17; digits++)
        {
            var text = d.ToString("E" + (digits - 1).ToString(CultureInfo.InvariantCulture), CultureInfo.InvariantCulture);
            if (double.Parse(text, NumberStyles.Float, CultureInfo.InvariantCulture) == d)
            {
                return Plain(text);
            }
        }
        return null;
    }

    /// <summary>Scientific text (<c>1.2345E-007</c>) written out plainly (<c>0.00000012345</c>).</summary>
    private static string Plain(string scientific)
    {
        var e = scientific.IndexOf('E');
        var mantissa = scientific.Substring(0, e);
        var exponent = int.Parse(scientific.Substring(e + 1), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture);
        var negative = mantissa.StartsWith("-", StringComparison.Ordinal);
        var digits = mantissa.TrimStart('-').Replace(".", string.Empty).TrimEnd('0');
        if (digits.Length == 0)
        {
            return "0";
        }
        // digits = d1 d2 d3 …, value = 0.d1d2d3… × 10^(exponent + 1)
        var point = exponent + 1;
        string body;
        if (point <= 0)
        {
            body = "0." + new string('0', -point) + digits;
        }
        else if (point >= digits.Length)
        {
            body = digits + new string('0', point - digits.Length);
        }
        else
        {
            body = digits.Substring(0, point) + "." + digits.Substring(point);
        }
        return negative ? "-" + body : body;
    }

    /// <summary>A number as JavaScript writes it (<c>String(n)</c>).</summary>
    internal static string NumberText(object value)
    {
        if (value is long or int or short or byte)
        {
            return Convert.ToInt64(value, CultureInfo.InvariantCulture).ToString(CultureInfo.InvariantCulture);
        }
        var d = Js.Number(value);
        if (double.IsNaN(d))
        {
            return "NaN";
        }
        if (double.IsInfinity(d))
        {
            return d > 0 ? "Infinity" : "-Infinity";
        }
        if (d == 0)
        {
            return "0";
        }
        var size = Math.Abs(d);
        if (size >= 1e-6 && size < 1e21)
        {
            return Shortest(d) ?? d.ToString("R", CultureInfo.InvariantCulture);
        }
        for (var digits = 1; digits <= 17; digits++)
        {
            var text = d.ToString("E" + (digits - 1).ToString(CultureInfo.InvariantCulture), CultureInfo.InvariantCulture);
            if (double.Parse(text, NumberStyles.Float, CultureInfo.InvariantCulture) != d)
            {
                continue;
            }
            var e = text.IndexOf('E');
            var mantissa = text.Substring(0, e);
            if (mantissa.IndexOf('.') >= 0)
            {
                mantissa = mantissa.TrimEnd('0').TrimEnd('.');
            }
            var exponent = int.Parse(text.Substring(e + 1), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture);
            return mantissa + "e" + (exponent >= 0 ? "+" : "-") + Math.Abs(exponent).ToString(CultureInfo.InvariantCulture);
        }
        return d.ToString("R", CultureInfo.InvariantCulture);
    }

    private sealed class Reader(string text, bool exactNumbers)
    {
        public int At { get; private set; }

        public void Space()
        {
            while (At < text.Length && text[At] is ' ' or '\t' or '\n' or '\r')
            {
                At++;
            }
        }

        private char Next() => At < text.Length ? text[At] : throw new SigningJsonException("unexpected end");

        private bool StartsWith(string word) => string.CompareOrdinal(text, At, word, 0, word.Length) == 0 && At + word.Length <= text.Length;

        public object? Value(int depth)
        {
            if (depth > MaxDepth)
            {
                throw new SigningJsonException("too deep");
            }
            var c = Next();
            if (c == '{')
            {
                At++;
                var output = new Dictionary<string, object?>(StringComparer.Ordinal);
                Space();
                if (Next() == '}')
                {
                    At++;
                    return output;
                }
                while (true)
                {
                    Space();
                    if (Next() != '"')
                    {
                        throw new SigningJsonException("expected a key");
                    }
                    var key = Str();
                    Space();
                    if (Next() != ':')
                    {
                        throw new SigningJsonException("expected :");
                    }
                    At++;
                    Space();
                    output[key] = Value(depth + 1);
                    Space();
                    var after = Next();
                    At++;
                    if (after == '}')
                    {
                        return output;
                    }
                    if (after != ',')
                    {
                        throw new SigningJsonException("expected , or }");
                    }
                }
            }
            if (c == '[')
            {
                At++;
                var output = new List<object?>();
                Space();
                if (Next() == ']')
                {
                    At++;
                    return output;
                }
                while (true)
                {
                    Space();
                    output.Add(Value(depth + 1));
                    Space();
                    var after = Next();
                    At++;
                    if (after == ']')
                    {
                        return output;
                    }
                    if (after != ',')
                    {
                        throw new SigningJsonException("expected , or ]");
                    }
                }
            }
            if (c == '"')
            {
                return Str();
            }
            if (StartsWith("true"))
            {
                At += 4;
                return true;
            }
            if (StartsWith("false"))
            {
                At += 5;
                return false;
            }
            if (StartsWith("null"))
            {
                At += 4;
                return null;
            }
            if (c == '-' || (c >= '0' && c <= '9'))
            {
                return Num();
            }
            throw new SigningJsonException("unexpected character");
        }

        private int Digits()
        {
            var start = At;
            while (At < text.Length && text[At] >= '0' && text[At] <= '9')
            {
                At++;
            }
            return At - start;
        }

        private object Num()
        {
            var start = At;
            if (text[At] == '-')
            {
                At++;
            }
            if (At < text.Length && text[At] == '0')
            {
                At++;
            }
            else if (Digits() == 0)
            {
                throw new SigningJsonException("bad number");
            }
            var whole = true;
            if (At < text.Length && text[At] == '.')
            {
                At++;
                if (Digits() == 0)
                {
                    throw new SigningJsonException("bad number");
                }
                whole = false;
            }
            if (At < text.Length && (text[At] == 'e' || text[At] == 'E'))
            {
                At++;
                if (At < text.Length && (text[At] == '+' || text[At] == '-'))
                {
                    At++;
                }
                if (Digits() == 0)
                {
                    throw new SigningJsonException("bad number");
                }
                whole = false;
            }
            var literal = text.Substring(start, At - start);
            if (whole && literal.Length <= 18)
            {
                return long.Parse(literal, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture);
            }
            // As large as a value may be long: beyond it, no value
            if (whole && exactNumbers && literal.Length <= 1001)
            {
                return System.Numerics.BigInteger.Parse(literal, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture);
            }
            double d;
            try
            {
                d = double.Parse(literal, NumberStyles.Float, CultureInfo.InvariantCulture);
            }
            catch (OverflowException) when (exactNumbers)
            {
                // .NET Framework only; elsewhere it is infinity
                return double.PositiveInfinity;
            }
            if (exactNumbers)
            {
                return d;
            }
            if (d == Math.Floor(d) && Math.Abs(d) <= CanonicalJson.MaxInteger && !(d == 0 && literal.StartsWith("-", StringComparison.Ordinal)))
            {
                return (long)d;
            }
            return d;
        }

        private string Str()
        {
            At++;
            var output = new StringBuilder();
            while (true)
            {
                var c = Next();
                At++;
                if (c == '"')
                {
                    return output.ToString();
                }
                if (c < 0x20)
                {
                    throw new SigningJsonException("control character in a string");
                }
                if (c != '\\')
                {
                    output.Append(c);
                    continue;
                }
                var e = Next();
                At++;
                switch (e)
                {
                    case '"' or '\\' or '/':
                        output.Append(e);
                        break;
                    case 'b':
                        output.Append('\b');
                        break;
                    case 'f':
                        output.Append('\f');
                        break;
                    case 'n':
                        output.Append('\n');
                        break;
                    case 'r':
                        output.Append('\r');
                        break;
                    case 't':
                        output.Append('\t');
                        break;
                    case 'u':
                        if (At + 4 > text.Length)
                        {
                            throw new SigningJsonException("bad escape");
                        }
                        var code = 0;
                        for (var i = 0; i < 4; i++)
                        {
                            var h = text[At + i];
                            var v = h >= '0' && h <= '9' ? h - '0' : h >= 'a' && h <= 'f' ? h - 'a' + 10 : h >= 'A' && h <= 'F' ? h - 'A' + 10 : -1;
                            if (v < 0)
                            {
                                throw new SigningJsonException("bad escape");
                            }
                            code = code * 16 + v;
                        }
                        At += 4;
                        output.Append((char)code);
                        break;
                    default:
                        throw new SigningJsonException("bad escape");
                }
            }
        }
    }
}
