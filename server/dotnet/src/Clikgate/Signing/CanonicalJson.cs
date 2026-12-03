using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Numerics;
using System.Text;
using System.Text.RegularExpressions;

namespace Clikgate.Signing;

/// <summary>
/// A text that isn't canonical JSON, or a value that has no canonical form. <see cref="Code"/> is one of
/// <c>too_large</c>, <c>invalid_unicode</c>, <c>too_deep</c>, <c>unexpected_character</c>, <c>unexpected_end</c>,
/// <c>invalid_number</c>, <c>invalid_string</c>, <c>invalid_key</c>, <c>duplicate_key</c>, <c>unsorted_keys</c>,
/// <c>unsupported_value</c>.
/// </summary>
public sealed class CanonicalException(string code, int offset = -1)
    : Exception(offset >= 0 ? "not canonical JSON: " + code + " at " + offset.ToString(CultureInfo.InvariantCulture) : "not canonical JSON: " + code)
{
    /// <summary>The reader's or writer's code.</summary>
    public string Code { get; } = code;

    /// <summary>Where in the text (UTF-16 units from the start), or -1.</summary>
    public int Offset { get; } = offset;
}

/// <summary>
/// Canonical JSON: the one byte form of every signed document. Whoever makes a document writes it with
/// <see cref="Write(object?)"/>; a signer reads it with <see cref="Read(string)"/>, which accepts exactly the text the writer
/// produces and nothing else, so the text the rules checked is, byte for byte, the text that is signed. Values: null,
/// <see cref="bool"/>, <see cref="long"/>, <see cref="double"/>, <see cref="string"/>, lists and dictionaries.
/// </summary>
public static class CanonicalJson
{
    /// <summary>The largest canonical document, in UTF-8 bytes.</summary>
    public const int MaxBytes = 1_048_576;

    /// <summary>The deepest nesting (the top-level value is level 1).</summary>
    public const int MaxDepth = 32;

    /// <summary>2^53 - 1.</summary>
    public const long MaxInteger = 9_007_199_254_740_991L;

    private static readonly Regex NumberPattern = new("^-?(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?\\z", RegexOptions.CultureInvariant);

    /// <summary>True when <paramref name="literal"/> is a canonical number.</summary>
    public static bool IsCanonicalNumber(string literal)
    {
        if (!NumberPattern.IsMatch(literal))
        {
            return false;
        }
        var unsigned = literal.StartsWith("-", StringComparison.Ordinal) ? literal.Substring(1) : literal;
        var point = unsigned.IndexOf('.');
        if (point < 0)
        {
            if (unsigned == "0")
            {
                return !literal.StartsWith("-", StringComparison.Ordinal);
            }
            if (unsigned.Length > 16)
            {
                return false;
            }
            return unsigned.Length < 16 || string.CompareOrdinal(unsigned, MaxInteger.ToString(CultureInfo.InvariantCulture)) <= 0;
        }
        var whole = unsigned.Substring(0, point);
        var fraction = unsigned.Substring(point + 1);
        if (whole == "0")
        {
            var zeros = 0;
            while (zeros < fraction.Length && fraction[zeros] == '0')
            {
                zeros++;
            }
            return zeros <= 5 && fraction.Length - zeros <= 15;
        }
        return whole.Length + fraction.Length <= 15;
    }

    /// <summary>The canonical text of a number, or null when it has none.</summary>
    public static string? CanonicalNumber(object value)
    {
        string literal;
        switch (value)
        {
            case long or int or short or byte or sbyte or uint or ushort:
                literal = Convert.ToInt64(value, CultureInfo.InvariantCulture).ToString(CultureInfo.InvariantCulture);
                break;
            case ulong u:
                literal = u.ToString(CultureInfo.InvariantCulture);
                break;
            case BigInteger big:
                literal = big.ToString(CultureInfo.InvariantCulture);
                break;
            case decimal m:
                literal = m == 0 ? "0" : TrimDecimal(m.ToString(CultureInfo.InvariantCulture));
                break;
            case double or float:
                var d = Convert.ToDouble(value, CultureInfo.InvariantCulture);
                if (double.IsNaN(d) || double.IsInfinity(d))
                {
                    return null;
                }
                if (d == 0)
                {
                    return BitConverter.DoubleToInt64Bits(d) < 0 ? null : "0";
                }
                var shortest = SigningJson.Shortest(d);
                if (shortest is null)
                {
                    return null;
                }
                literal = shortest;
                break;
            default:
                return null;
        }
        return IsCanonicalNumber(literal) ? literal : null;
    }

    private static string TrimDecimal(string text)
    {
        if (text.IndexOf('.') < 0)
        {
            return text;
        }
        text = text.TrimEnd('0');
        return text.EndsWith(".", StringComparison.Ordinal) ? text.Substring(0, text.Length - 1) : text;
    }

    private static void WriteString(StringBuilder output, string text, bool key)
    {
        output.Append('"');
        foreach (var unit in text)
        {
            if (key && unit > 0xd7ff)
            {
                throw new CanonicalException("invalid_key");
            }
            switch (unit)
            {
                case '"':
                    output.Append("\\\"");
                    break;
                case '\\':
                    output.Append("\\\\");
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
                    if (unit < 0x20)
                    {
                        throw new CanonicalException("invalid_string");
                    }
                    output.Append(unit);
                    break;
            }
        }
        output.Append('"');
    }

    private static void Write(StringBuilder output, object? value, int depth)
    {
        switch (value)
        {
            case null:
                output.Append("null");
                return;
            case bool b:
                output.Append(b ? "true" : "false");
                return;
            case string s:
                if (!SigningBytes.IsWellFormed(s))
                {
                    throw new CanonicalException("invalid_unicode");
                }
                WriteString(output, s, false);
                return;
            case IDictionary map:
                if (depth >= MaxDepth)
                {
                    throw new CanonicalException("too_deep");
                }
                var keys = new List<string>();
                foreach (var key in map.Keys)
                {
                    if (key is not string k)
                    {
                        throw new CanonicalException("unsupported_value");
                    }
                    keys.Add(k);
                }
                keys.Sort(string.CompareOrdinal);
                output.Append('{');
                for (var i = 0; i < keys.Count; i++)
                {
                    if (!SigningBytes.IsWellFormed(keys[i]))
                    {
                        throw new CanonicalException("invalid_unicode");
                    }
                    if (i > 0)
                    {
                        output.Append(',');
                    }
                    WriteString(output, keys[i], true);
                    output.Append(':');
                    Write(output, map[keys[i]], depth + 1);
                }
                output.Append('}');
                return;
            case IList list:
                if (depth >= MaxDepth)
                {
                    throw new CanonicalException("too_deep");
                }
                output.Append('[');
                for (var i = 0; i < list.Count; i++)
                {
                    if (i > 0)
                    {
                        output.Append(',');
                    }
                    Write(output, list[i], depth + 1);
                }
                output.Append(']');
                return;
            default:
                if (value is long or int or short or byte or sbyte or uint or ushort or ulong or double or float or decimal or BigInteger)
                {
                    output.Append(CanonicalNumber(value) ?? throw new CanonicalException("invalid_number"));
                    return;
                }
                throw new CanonicalException("unsupported_value");
        }
    }

    /// <summary>The canonical text of a JSON value. Throws <see cref="CanonicalException"/> for a value with none.</summary>
    public static string Write(object? value)
    {
        var output = new StringBuilder();
        Write(output, value, 0);
        var text = output.ToString();
        if (SigningBytes.Utf8Length(text) > MaxBytes)
        {
            throw new CanonicalException("too_large");
        }
        return text;
    }

    /// <summary><see cref="Write(object?)"/> as UTF-8 bytes: what is hashed and signed.</summary>
    public static byte[] Bytes(object? value) => SigningBytes.Utf8(Write(value));

    /// <summary>Reads canonical JSON strictly. Throws <see cref="CanonicalException"/>.</summary>
    public static object? Read(string text)
    {
        if (SigningBytes.Utf8Length(text) > MaxBytes)
        {
            throw new CanonicalException("too_large");
        }
        if (!SigningBytes.IsWellFormed(text))
        {
            throw new CanonicalException("invalid_unicode");
        }
        return new Parser(text).Parse();
    }

    /// <summary>Reads canonical JSON from bytes: strict UTF-8 first; a byte order mark is not accepted.</summary>
    public static object? Read(byte[] bytes)
    {
        if (bytes.Length > MaxBytes)
        {
            throw new CanonicalException("too_large");
        }
        var text = SigningBytes.Utf8Decode(bytes) ?? throw new CanonicalException("invalid_unicode");
        return new Parser(text).Parse();
    }

    private sealed class Parser(string text)
    {
        private int _at;

        public object? Parse()
        {
            var value = Value(1);
            if (_at != text.Length)
            {
                throw new CanonicalException("unexpected_character", _at);
            }
            return value;
        }

        private int CharAt(int index) => index < text.Length ? text[index] : -1;

        private object? Value(int depth)
        {
            var c = CharAt(_at);
            if (c < 0)
            {
                throw new CanonicalException("unexpected_end", _at);
            }
            switch (c)
            {
                case '{':
                    return Obj(depth);
                case '[':
                    return Arr(depth);
                case '"':
                    return Str(false);
                case 't':
                    return Literal("true", true);
                case 'f':
                    return Literal("false", false);
                case 'n':
                    return Literal("null", null);
            }
            if (c == '-' || (c >= '0' && c <= '9'))
            {
                return Number();
            }
            throw new CanonicalException("unexpected_character", _at);
        }

        private object? Literal(string word, object? value)
        {
            for (var i = 0; i < word.Length; i++)
            {
                var c = CharAt(_at + i);
                if (c < 0)
                {
                    throw new CanonicalException("unexpected_end", _at + i);
                }
                if (c != word[i])
                {
                    throw new CanonicalException("unexpected_character", _at + i);
                }
            }
            _at += word.Length;
            return value;
        }

        private object Number()
        {
            var start = _at;
            while (_at < text.Length)
            {
                var c = text[_at];
                if ((c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E')
                {
                    _at++;
                }
                else
                {
                    break;
                }
            }
            var literal = text.Substring(start, _at - start);
            if (!IsCanonicalNumber(literal))
            {
                throw new CanonicalException("invalid_number", start);
            }
            if (literal.IndexOf('.') < 0)
            {
                return long.Parse(literal, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture);
            }
            return double.Parse(literal, NumberStyles.Float, CultureInfo.InvariantCulture);
        }

        private string Str(bool key)
        {
            var start = _at;
            _at++;
            var output = new StringBuilder();
            var from = _at;
            while (true)
            {
                if (_at >= text.Length)
                {
                    throw new CanonicalException("unexpected_end", _at);
                }
                var unit = text[_at];
                if (unit == '"')
                {
                    break;
                }
                if (key && unit > 0xd7ff)
                {
                    throw new CanonicalException("invalid_key", start);
                }
                if (unit < 0x20)
                {
                    throw new CanonicalException("invalid_string", _at);
                }
                if (unit == '\\')
                {
                    output.Append(text, from, _at - from);
                    var escape = CharAt(_at + 1);
                    if (escape < 0)
                    {
                        throw new CanonicalException("unexpected_end", _at + 1);
                    }
                    output.Append(escape switch
                    {
                        '"' => '"',
                        '\\' => '\\',
                        'n' => '\n',
                        'r' => '\r',
                        't' => '\t',
                        _ => throw new CanonicalException("invalid_string", _at),
                    });
                    _at += 2;
                    from = _at;
                }
                else
                {
                    _at++;
                }
            }
            output.Append(text, from, _at - from);
            _at++;
            return output.ToString();
        }

        private List<object?> Arr(int depth)
        {
            if (depth > MaxDepth)
            {
                throw new CanonicalException("too_deep", _at);
            }
            _at++;
            var output = new List<object?>();
            if (CharAt(_at) == ']')
            {
                _at++;
                return output;
            }
            while (true)
            {
                output.Add(Value(depth + 1));
                var c = CharAt(_at);
                if (c == ',')
                {
                    _at++;
                }
                else if (c == ']')
                {
                    _at++;
                    return output;
                }
                else
                {
                    throw new CanonicalException(c < 0 ? "unexpected_end" : "unexpected_character", _at);
                }
            }
        }

        private Dictionary<string, object?> Obj(int depth)
        {
            if (depth > MaxDepth)
            {
                throw new CanonicalException("too_deep", _at);
            }
            _at++;
            var output = new Dictionary<string, object?>(StringComparer.Ordinal);
            if (CharAt(_at) == '}')
            {
                _at++;
                return output;
            }
            string? previous = null;
            while (true)
            {
                var keyAt = _at;
                var quote = CharAt(_at);
                if (quote < 0)
                {
                    throw new CanonicalException("unexpected_end", _at);
                }
                if (quote != '"')
                {
                    throw new CanonicalException("unexpected_character", _at);
                }
                var key = Str(true);
                if (previous is not null)
                {
                    if (key == previous)
                    {
                        throw new CanonicalException("duplicate_key", keyAt);
                    }
                    if (string.CompareOrdinal(key, previous) < 0)
                    {
                        throw new CanonicalException("unsorted_keys", keyAt);
                    }
                }
                previous = key;
                var colon = CharAt(_at);
                if (colon < 0)
                {
                    throw new CanonicalException("unexpected_end", _at);
                }
                if (colon != ':')
                {
                    throw new CanonicalException("unexpected_character", _at);
                }
                _at++;
                output[key] = Value(depth + 1);
                var c = CharAt(_at);
                if (c == ',')
                {
                    _at++;
                }
                else if (c == '}')
                {
                    _at++;
                    return output;
                }
                else
                {
                    throw new CanonicalException(c < 0 ? "unexpected_end" : "unexpected_character", _at);
                }
            }
        }
    }
}
