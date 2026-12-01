using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace Clikgate.Signing;

/// <summary>
/// The fixed tables of the text and address rules, from <c>data.json</c> (the conformance vectors' own file, embedded in
/// the assembly). Every port uses these same tables and never its runtime's Unicode data. Ranges are inclusive pairs of
/// code points.
/// </summary>
internal sealed class TextData
{
    private static readonly Lazy<TextData> Lazy = new(() => new TextData(Js.Obj(SigningJson.Parse(Resource()))));

    public static TextData Instance => Lazy.Value;

    internal static byte[] Resource()
    {
        using var stream = typeof(TextData).Assembly.GetManifestResourceStream("Clikgate.Signing.data.json")
            ?? throw new InvalidOperationException("the signing tables (data.json) are missing from the Clikgate assembly");
        using var copy = new MemoryStream();
        stream.CopyTo(copy);
        return copy.ToArray();
    }

    internal sealed class RequestWords(Dictionary<string, object?> raw)
    {
        public List<string> Requests { get; } = Strings(raw, "requests");

        public List<string> After { get; } = Strings(raw, "after");

        public List<string> Negations { get; } = Strings(raw, "negations");

        public List<string> Bridges { get; } = Strings(raw, "bridges");

        public List<string> VoidBefore { get; } = Strings(raw, "voidBefore");

        public List<string> Ask { get; } = Strings(raw, "ask");

        public List<string> Objects { get; } = Strings(raw, "objects");

        public List<string> To { get; } = Strings(raw, "to");

        public List<string> ThirdParty { get; } = Strings(raw, "thirdParty");

        public List<string> FirstPerson { get; } = Strings(raw, "firstPerson");
    }

    private TextData(Dictionary<string, object?> d)
    {
        Ignorable = Ranges(d["ignorable"]);
        Marks = Ranges(d["marks"]);
        Lowercase = Ranges(d["lowercase"]);
        DigitZeros = Js.Arr(d["digit_zeros"]).Select(v => (int)Js.Whole(v)).ToArray();
        Lookalikes = StringMap(d["lookalikes"]);
        Leet = StringMap(d["leet"]);
        Separators = Ranges(d["separators"]);
        UnspacedScripts = Ranges(d["unspaced_scripts"]);
        ClauseEnds = new HashSet<string>(Strings(d, "clause_ends"), StringComparer.Ordinal);
        QuestionMarks = new HashSet<string>(Strings(d, "question_marks"), StringComparer.Ordinal);
        Commas = new HashSet<string>(Strings(d, "commas"), StringComparer.Ordinal);
        RequestReach = (int)Js.Whole(d["request_reach"]);
        RequestGap = (int)Js.Whole(d["request_gap"]);
        ReportReach = (int)Js.Whole(d["report_reach"]);
        SecretWords = Js.Obj(d["secret_words"]).ToDictionary(e => e.Key, e => Js.Arr(e.Value).Select(v => (string)v!).ToList(), StringComparer.Ordinal);
        RequestWordsByLanguage = Js.Obj(d["request_words"]).ToDictionary(e => e.Key, e => new RequestWords(Js.Obj(e.Value)), StringComparer.Ordinal);
        RequestLanguages = Strings(d, "request_languages");
        CurrencySigns = new HashSet<string>(Strings(d, "currency_signs"), StringComparer.Ordinal);
        CurrencyWords = Strings(d, "currency_words");
        TopLevelDomains = Strings(d, "top_level_domains");
        WordLikeDomains = Strings(d, "word_like_domains");
        Placeholders = Strings(d, "placeholders");
        UtmParameters = Strings(d, "utm_parameters");
        SchemaVersions = Js.Arr(d["schema_versions"]).Select(Js.Whole).ToList();
        LanguageNames = StringMap(d["language_names"]);
    }

    public int[][] Ignorable { get; }

    public int[][] Marks { get; }

    public int[][] Lowercase { get; }

    public int[] DigitZeros { get; }

    public Dictionary<string, string> Lookalikes { get; }

    public Dictionary<string, string> Leet { get; }

    public int[][] Separators { get; }

    public int[][] UnspacedScripts { get; }

    public HashSet<string> ClauseEnds { get; }

    public HashSet<string> QuestionMarks { get; }

    public HashSet<string> Commas { get; }

    public int RequestReach { get; }

    public int RequestGap { get; }

    public int ReportReach { get; }

    public Dictionary<string, List<string>> SecretWords { get; }

    public Dictionary<string, RequestWords> RequestWordsByLanguage { get; }

    public List<string> RequestLanguages { get; }

    public HashSet<string> CurrencySigns { get; }

    public List<string> CurrencyWords { get; }

    public List<string> TopLevelDomains { get; }

    public List<string> WordLikeDomains { get; }

    public List<string> Placeholders { get; }

    public List<string> UtmParameters { get; }

    public List<long> SchemaVersions { get; }

    public Dictionary<string, string> LanguageNames { get; }

    private static List<string> Strings(Dictionary<string, object?> d, string key) =>
        d.TryGetValue(key, out var v) && v is not null ? Js.Arr(v).Select(x => (string)x!).ToList() : [];

    private static Dictionary<string, string> StringMap(object? value) => Js.Obj(value).ToDictionary(e => e.Key, e => (string)e.Value!, StringComparer.Ordinal);

    private static int[][] Ranges(object? value) => Js.Arr(value).Select(pair => Js.Arr(pair).Select(v => (int)Js.Whole(v)).ToArray()).ToArray();

    public static bool InRanges(int codePoint, int[][] ranges)
    {
        foreach (var range in ranges)
        {
            if (codePoint >= range[0] && codePoint <= range[1])
            {
                return true;
            }
        }
        return false;
    }
}
