using System;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Clikgate.Internal;

namespace Clikgate;

/// <summary>
/// Hashed email and phone for ad network matching (SPEC 25), from <see cref="HashForAds.Hash(string?, string?)"/>:
/// SHA-256 values as 64 lowercase hex characters, wired as <c>hashed_email</c>, <c>hashed_phone_e164</c> and
/// <c>hashed_phone_digits</c>. A property is null when its input wasn't given. Pass it with
/// <see cref="GoalOptions.WithHashed(HashedIdentifiers?)"/>.
/// </summary>
public sealed class HashedIdentifiers
{
    internal HashedIdentifiers(string? hashedEmail, string? hashedPhoneE164, string? hashedPhoneDigits)
    {
        HashedEmail = hashedEmail;
        HashedPhoneE164 = hashedPhoneE164;
        HashedPhoneDigits = hashedPhoneDigits;
    }

    /// <summary>SHA-256 of the email, trimmed and lowercased, or null.</summary>
    public string? HashedEmail { get; }

    /// <summary>SHA-256 of the phone in E.164 with the <c>+</c> (<c>+2348031234567</c>), or null.</summary>
    public string? HashedPhoneE164 { get; }

    /// <summary>SHA-256 of the phone digits with the country code, no <c>+</c> (<c>2348031234567</c>), or null.</summary>
    public string? HashedPhoneDigits { get; }

    /// <summary>Never shows the hashes (they are left out of logs, like values).</summary>
    public override string ToString() =>
        "HashedIdentifiers { HashedEmail = " + Shown(HashedEmail) + ", HashedPhoneE164 = " + Shown(HashedPhoneE164) + ", HashedPhoneDigits = " + Shown(HashedPhoneDigits) + " }";

    private static string Shown(string? v) => v is null ? "null" : "[set]";
}

/// <summary>
/// Hashed email and phone for ad network matching (SPEC 25). Pure and offline: no client needed.
/// </summary>
/// <remarks>
/// Normalise and hash a customer's email and / or phone on your own server, for a goal's
/// <see cref="GoalOptions.HashedEmail"/>, <see cref="GoalOptions.HashedPhoneE164"/> and
/// <see cref="GoalOptions.HashedPhoneDigits"/>. They are used only if the business turned on matching by hashed email
/// or phone for a destination. In private mode, hash on your own server: Clikgate never hashes for you there.
/// </remarks>
/// <example>
/// <code>
/// clikgate.Goal("account_opened", new GoalOptions { Reference = "APP-55231", ClickId = clickId }
///     .WithHashed(HashForAds.Hash(customer.Email, customer.Phone)));   // e.g. "+234 803 123 4567"
/// </code>
/// </example>
public static class HashForAds
{
    private static readonly Regex Sha256Hex = new("^[0-9a-f]{64}$", RegexOptions.CultureInvariant);
    private static readonly Regex E164Digits = new("^[1-9][0-9]{6,14}$", RegexOptions.CultureInvariant);
    private static readonly string[] Fields = ["hashed_email", "hashed_phone_e164", "hashed_phone_digits"];

    /// <summary>
    /// Hashes an email and / or a phone. A null input gives no value (its property is null).
    /// <list type="bullet">
    /// <item><description>email: trimmed and lowercased (culture-invariant, as JavaScript and Python lowercase: a
    /// word-final capital sigma becomes <c>ς</c>, and <c>İ</c> becomes <c>i</c> + U+0307); it must contain
    /// <c>@</c>.</description></item>
    /// <item><description>phone: must include its country code (start with <c>+</c> or <c>00</c>); spaces and punctuation
    /// are removed and the result must be 7-15 digits starting with 1-9. A national number such as <c>0803 123 4567</c>
    /// is refused: add the country code yourself, the SDK never guesses it.</description></item>
    /// </list>
    /// </summary>
    /// <param name="email">The customer's email, or null.</param>
    /// <param name="phone">The customer's phone with its country code (<c>+234 803 123 4567</c> or <c>00234…</c>), or null.</param>
    /// <exception cref="InvalidRequestException"><c>invalid_argument</c> with <c>Param</c> <c>email</c> or <c>phone</c>; the input is never in the message.</exception>
    public static HashedIdentifiers Hash(string? email, string? phone)
    {
        string? hashedEmail = null;
        string? hashedE164 = null;
        string? hashedDigits = null;
        if (email is not null)
        {
            var value = Lower(Trim(email));
            if (value.IndexOf('@') < 0)
            {
                throw Errors.Local("invalid_argument", "email must be an email address (it contains @).", "email");
            }
            hashedEmail = Sha256(value);
        }
        if (phone is not null)
        {
            var trimmed = Trim(phone);
            var sb = new StringBuilder(trimmed.Length);
            foreach (var c in trimmed)
            {
                if (c >= '0' && c <= '9')
                {
                    sb.Append(c);
                }
            }
            var digits = sb.ToString();
            if (trimmed.StartsWith("00", StringComparison.Ordinal))
            {
                digits = digits.Substring(2);
            }
            else if (!trimmed.StartsWith("+", StringComparison.Ordinal))
            {
                digits = string.Empty;
            }
            if (!E164Digits.IsMatch(digits))
            {
                throw Errors.Local("invalid_argument", "phone must include its country code, e.g. \"+234 803 123 4567\" (7-15 digits after the +).", "phone");
            }
            hashedE164 = Sha256("+" + digits);
            hashedDigits = Sha256(digits);
        }
        return new HashedIdentifiers(hashedEmail, hashedE164, hashedDigits);
    }

    /// <summary>Refuses a hashed wire field that isn't 64 lowercase hex characters (the value is never echoed).</summary>
    internal static void CheckWire(JsonObject wire)
    {
        foreach (var field in Fields)
        {
            if (!wire.TryGetPropertyValue(field, out var v) || v is null)
            {
                continue;
            }
            if (Json.Str(v) is not { } s || !Sha256Hex.IsMatch(s))
            {
                throw Errors.Local("invalid_hashed_identifier", field + " must be a SHA-256 hash as 64 lowercase hex characters (use HashForAds.Hash).", field);
            }
        }
    }

    /// <summary>
    /// Lowercases culture-invariantly, with the two rules JavaScript's <c>toLowerCase()</c> and Python's
    /// <c>lower()</c> apply that <see cref="string.ToLowerInvariant()"/> doesn't (it maps one character to one):
    /// <c>İ</c> (U+0130) becomes the two characters <c>i</c> + U+0307, and a capital sigma <c>Σ</c> becomes the final
    /// <c>ς</c> where Unicode's Final_Sigma condition holds, else <c>σ</c>. So <c>ΟΔΟΣ@EXAMPLE.COM</c> hashes as
    /// <c>οδος@example.com</c> and <c>İSTANBUL@EXAMPLE.COM</c> as <c>i̇stanbul@example.com</c> in every SDK.
    /// </summary>
    internal static string Lower(string s)
    {
        if (s.IndexOf('\u03A3') >= 0)
        {
            var chars = s.ToCharArray();
            for (var i = 0; i < chars.Length; i++)
            {
                if (chars[i] == '\u03A3')
                {
                    chars[i] = FinalSigma(s, i) ? '\u03C2' : '\u03C3';
                }
            }
            s = new string(chars);
        }
        if (s.IndexOf('\u0130') >= 0)
        {
            s = s.Replace("\u0130", "i\u0307");
        }
        return s.ToLowerInvariant();
    }

    /// <summary>
    /// Unicode's Final_Sigma condition for the <c>Σ</c> at <paramref name="at"/>: a cased letter comes before it and
    /// none after it, skipping case-ignorable characters (such as <c>.</c> and combining marks) on both sides.
    /// </summary>
    private static bool FinalSigma(string s, int at)
    {
        var before = false;
        var j = at;
        while (j > 0)
        {
            j--;
            if (j > 0 && char.IsSurrogatePair(s[j - 1], s[j]))
            {
                j--;
            }
            if (CaseIgnorable(s, j))
            {
                continue;
            }
            before = Cased(s, j);
            break;
        }
        if (!before)
        {
            return false;
        }
        j = at + 1;
        while (j < s.Length)
        {
            if (!CaseIgnorable(s, j))
            {
                return !Cased(s, j);
            }
            j += char.IsSurrogatePair(s, j) ? 2 : 1;
        }
        return true;
    }

    /// <summary>Unicode's Cased property: upper, lower and title case letters, and Other_Lowercase and Other_Uppercase.</summary>
    private static bool Cased(string s, int i)
    {
        switch (CharUnicodeInfo.GetUnicodeCategory(s, i))
        {
            case UnicodeCategory.UppercaseLetter:
            case UnicodeCategory.LowercaseLetter:
            case UnicodeCategory.TitlecaseLetter:
                return true;
            default:
                return InRanges(CodePoint(s, i), OtherCased);
        }
    }

    /// <summary>
    /// Unicode's Case_Ignorable property: marks (Mn, Me), format characters (Cf), modifier letters and symbols (Lm,
    /// Sk), and the Word_Break MidLetter, MidNumLet and Single_Quote characters.
    /// </summary>
    private static bool CaseIgnorable(string s, int i)
    {
        switch (CharUnicodeInfo.GetUnicodeCategory(s, i))
        {
            case UnicodeCategory.NonSpacingMark:
            case UnicodeCategory.EnclosingMark:
            case UnicodeCategory.Format:
            case UnicodeCategory.ModifierLetter:
            case UnicodeCategory.ModifierSymbol:
                return true;
            default:
                return InRanges(CodePoint(s, i), WordBreakMid);
        }
    }

    private static int CodePoint(string s, int i) => char.IsSurrogatePair(s, i) ? char.ConvertToUtf32(s, i) : s[i];

    private static bool InRanges(int cp, int[] ranges)
    {
        for (var k = 0; k < ranges.Length; k += 2)
        {
            if (cp < ranges[k])
            {
                return false;
            }
            if (cp <= ranges[k + 1])
            {
                return true;
            }
        }
        return false;
    }

    /// <summary>Other_Lowercase and Other_Uppercase (cased characters outside Lu, Ll and Lt), as inclusive ranges.</summary>
    private static readonly int[] OtherCased =
    [
        0x00AA, 0x00AA, 0x00BA, 0x00BA, 0x02B0, 0x02B8, 0x02C0, 0x02C1, 0x02E0, 0x02E4, 0x0345, 0x0345,
        0x037A, 0x037A, 0x0558, 0x0558, 0x058B, 0x058C, 0x10FC, 0x10FC, 0x1D2C, 0x1D6A, 0x1D78, 0x1D78,
        0x1D9B, 0x1DBF, 0x2071, 0x2071, 0x207F, 0x207F, 0x2090, 0x209F, 0x2160, 0x217F, 0x24B6, 0x24E9,
        0x2C7C, 0x2C7D, 0xA69C, 0xA69D, 0xA770, 0xA770, 0xA7F1, 0xA7F4, 0xA7F8, 0xA7F9, 0xAB5C, 0xAB5F,
        0xAB69, 0xAB69, 0x10780, 0x10780, 0x10783, 0x10785, 0x10787, 0x107B0, 0x107B2, 0x107BF,
        0x1DFCD, 0x1DFFF, 0x1E030, 0x1E06D, 0x1F130, 0x1F149, 0x1F150, 0x1F169, 0x1F170, 0x1F189,
    ];

    /// <summary>Word_Break MidLetter, MidNumLet and Single_Quote (case-ignorable outside Mn, Me, Cf, Lm and Sk).</summary>
    private static readonly int[] WordBreakMid =
    [
        0x0027, 0x0027, 0x002E, 0x002E, 0x003A, 0x003A, 0x00B7, 0x00B7, 0x0387, 0x0387, 0x055F, 0x055F,
        0x05F4, 0x05F4, 0x2018, 0x2019, 0x2024, 0x2024, 0x2027, 0x2027, 0xFE13, 0xFE13, 0xFE52, 0xFE52,
        0xFE55, 0xFE55, 0xFF07, 0xFF07, 0xFF0E, 0xFF0E, 0xFF1A, 0xFF1A,
    ];

    /// <summary>Trims Unicode whitespace (and the BOM) at both ends.</summary>
    private static string Trim(string s)
    {
        var start = 0;
        var end = s.Length;
        while (start < end && IsSpace(s[start]))
        {
            start++;
        }
        while (end > start && IsSpace(s[end - 1]))
        {
            end--;
        }
        return s.Substring(start, end - start);
    }

    private static bool IsSpace(char c) => char.IsWhiteSpace(c) || c == '﻿';

    private static string Sha256(string value)
    {
        using var sha = SHA256.Create();
        var digest = sha.ComputeHash(Encoding.UTF8.GetBytes(value));
        var sb = new StringBuilder(digest.Length * 2);
        foreach (var b in digest)
        {
            sb.Append(b.ToString("x2", CultureInfo.InvariantCulture));
        }
        return sb.ToString();
    }
}
