using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;

namespace Clikgate.Signing;

/// <summary>
/// The fixed tables of the text and address rules, from <c>data.json</c> and <c>fold.json</c> (the conformance vectors'
/// own files, embedded in the assembly unchanged). Every port uses these same tables and never its runtime's Unicode
/// data. Ranges are inclusive pairs of code points, sorted and not overlapping.
/// </summary>
internal sealed class TextData
{
    private static readonly Lazy<TextData> Lazy = new(() => new TextData(Js.Obj(SigningJson.Parse(Resource("data.json"))), Js.Obj(SigningJson.Parse(Resource("fold.json")))));

    public static TextData Instance => Lazy.Value;

    internal static byte[] Resource(string name)
    {
        using var stream = typeof(TextData).Assembly.GetManifestResourceStream("Clikgate.Signing." + name)
            ?? throw new InvalidOperationException("the signing tables (" + name + ") are missing from the Clikgate assembly");
        using var copy = new MemoryStream();
        stream.CopyTo(copy);
        return copy.ToArray();
    }

    /// <summary>The words of one language that turn a mention of a secret into a request for it, and the ones that undo that, by list name.</summary>
    internal sealed class RequestWords(Dictionary<string, object?> raw)
    {
        public List<string> this[string name] => Strings(raw, name);
    }

    /// <summary>What a signer takes a filled-in value for: whether it may be any words, and how many digits it brings.</summary>
    internal sealed record PlaceholderValue(bool Words, int Digits);

    /// <summary>The limits of one kind of value filled in on the phone.</summary>
    internal sealed class ValueShape(Dictionary<string, object?> raw)
    {
        public int MaxCharacters { get; } = (int)Js.Whole(raw["max_characters"]);

        public int MaxWords { get; } = (int)Js.Whole(raw["max_words"]);

        public int MaxDigits { get; } = (int)Js.Whole(raw["max_digits"]);

        /// <summary>It may instead hold one run of four digits that is a year.</summary>
        public bool Year { get; } = raw.TryGetValue("year", out var y) && y is true;

        /// <summary>It may be a phrase of several words.</summary>
        public bool Phrase { get; } = raw.TryGetValue("phrase", out var p) && p is true;

        public HashSet<string> Punctuation { get; } = new(Strings(raw, "punctuation"), StringComparer.Ordinal);
    }

    /// <summary>The letters of one script a value may hold, and what each is read as.</summary>
    internal sealed class ValueScript
    {
        public ValueScript(Dictionary<string, object?> raw)
        {
            Name = (string)raw["script"]!;
            Marks = Ranges(raw["marks"]);
            var ranges = new List<int[]>();
            foreach (var item in Js.Arr(raw["ranges"]))
            {
                var range = Js.Obj(item);
                var from = (int)Js.Whole(range["from"]);
                var to = (int)Js.Whole(range["to"]);
                ranges.Add([from, to]);
                var bases = range.TryGetValue("bases", out var b) && b is not null ? Js.Arr(b).Select(v => (string)v!).ToList() : null;
                for (var point = from; point <= to; point++)
                {
                    Bases[point] = bases is null ? "." : bases[point - from];
                }
            }
            Letters = ranges.ToArray();
        }

        public string Name { get; }

        public int[][] Marks { get; }

        public int[][] Letters { get; }

        /// <summary>For every letter of the script, what it is read as ("." for a letter with no Latin reading).</summary>
        public Dictionary<int, string> Bases { get; } = [];
    }

    private TextData(Dictionary<string, object?> d, Dictionary<string, object?> f)
    {
        UnicodeVersion = (string)d["unicode_version"]!;
        TableVersion = Js.Whole(d["table_version"]);
        FoldUnicodeVersion = (string)f["unicode_version"]!;
        FoldTableVersion = Js.Whole(f["table_version"]);
        FoldRemove = Ranges(f["remove"]);
        foreach (var e in Js.Obj(f["map"]))
        {
            var to = string.Concat(((string)e.Value!).Split(' ').Select(h => char.ConvertFromUtf32(int.Parse(h, NumberStyles.HexNumber, CultureInfo.InvariantCulture))));
            FoldMap[int.Parse(e.Key, NumberStyles.HexNumber, CultureInfo.InvariantCulture)] = to;
        }
        Marks = Ranges(d["marks"]);
        Separators = Ranges(d["separators"]);
        RightToLeft = Ranges(d["right_to_left"]);
        DirectionOverrides = new HashSet<int>(Js.Arr(d["direction_overrides"]).Select(v => (int)Js.Whole(v)));
        DirectionMarks = new HashSet<int>(Js.Arr(d["direction_marks"]).Select(v => (int)Js.Whole(v)));
        LeftToRight = Ranges(d["left_to_right"]);
        EuropeanNumbers = Ranges(d["european_numbers"]);
        NonspacingMarks = Ranges(d["nonspacing_marks"]);
        Capitals = Ranges(d["capitals"]);
        SmallLetters = Ranges(d["small_letters"]);
        LineControls = new HashSet<int>(Js.Arr(d["line_controls"]).Select(v => (int)Js.Whole(v)));
        Pauses = new HashSet<string>(Strings(d, "pauses"), StringComparer.Ordinal);
        OpenWords = new HashSet<string>(Strings(d, "open_words"), StringComparer.Ordinal);
        Quotes = new HashSet<string>(Strings(d, "quotes"), StringComparer.Ordinal);
        WordJoiners = new HashSet<string>(Strings(d, "word_joiners"), StringComparer.Ordinal);
        RightToLeftMarks = new HashSet<int>(Js.Arr(d["right_to_left_marks"]).Select(v => (int)Js.Whole(v)));
        LeftToRightMark = (int)Js.Whole(d["left_to_right_mark"]);
        JoinedMiddle = (int)Js.Whole(d["joined_middle"]);
        LineEnds = new HashSet<string>(Strings(d, "line_ends"), StringComparer.Ordinal);
        NumberJoiners = new HashSet<string>(Strings(d, "number_joiners"), StringComparer.Ordinal);
        NumberSigns = (int)Js.Whole(d["number_signs"]);
        NumberDashes = new HashSet<string>(Strings(d, "number_dashes"), StringComparer.Ordinal);
        ValueHeldWords = new HashSet<string>(Strings(d, "value_held_words"), StringComparer.Ordinal);
        PlaceholderValues = Js.Obj(d["placeholder_values"]).ToDictionary(e => e.Key, e => new PlaceholderValue(Js.Obj(e.Value)["words"] is true, (int)Js.Whole(Js.Obj(e.Value)["digits"])), StringComparer.Ordinal);
        PlaceholderSigns = new HashSet<string>(Strings(d, "placeholder_signs"), StringComparer.Ordinal);
        PlaceholderSoftSigns = new HashSet<string>(Strings(d, "placeholder_soft_signs"), StringComparer.Ordinal);
        MaxShownTextCodePoints = (int)Js.Whole(d["max_shown_text_code_points"]);
        ValueYears = Js.Arr(d["value_years"]).Select(v => (int)Js.Whole(v)).ToArray();
        ValueAbbreviations = Strings(d, "value_abbreviations");
        ValueRequestWordsTable = Strings(d, "value_request_words");
        ValueContactWords = Strings(d, "value_contact_words");
        Skeleton = StringMap(d["skeleton"]);
        InnerSigns = new HashSet<string>(Strings(d, "inner_signs"), StringComparer.Ordinal);
        UnspacedScripts = Ranges(d["unspaced_scripts"]);
        ClauseEnds = new HashSet<string>(Strings(d, "clause_ends"), StringComparer.Ordinal);
        QuestionMarks = new HashSet<string>(Strings(d, "question_marks"), StringComparer.Ordinal);
        Commas = new HashSet<string>(Strings(d, "commas"), StringComparer.Ordinal);
        LineBreaks = new HashSet<string>(Strings(d, "line_breaks"), StringComparer.Ordinal);
        Spaces = new HashSet<string>(Strings(d, "spaces"), StringComparer.Ordinal);
        OtherSpaces = Ranges(d["other_spaces"]);
        RequestReach = (int)Js.Whole(d["request_reach"]);
        RequestGap = (int)Js.Whole(d["request_gap"]);
        ReportReach = (int)Js.Whole(d["report_reach"]);
        NegationReach = (int)Js.Whole(d["negation_reach"]);
        ConditionReach = (int)Js.Whole(d["condition_reach"]);
        WarningReach = (int)Js.Whole(d["warning_reach"]);
        foreach (var e in Js.Obj(d["secret_words"]))
        {
            SecretWords[e.Key] = Js.Arr(e.Value).Select(v => (string)v!).ToList();
        }
        RequestWordsByLanguage = Js.Obj(d["request_words"]).ToDictionary(e => e.Key, e => new RequestWords(Js.Obj(e.Value)), StringComparer.Ordinal);
        RequestLanguages = Strings(d, "request_languages");
        CurrencySigns = new HashSet<string>(Strings(d, "currency_signs"), StringComparer.Ordinal);
        CurrencyWords = new HashSet<string>(Strings(d, "currency_words"), StringComparer.Ordinal);
        CurrencyPrefixes = new HashSet<string>(Strings(d, "currency_prefixes"), StringComparer.Ordinal);
        DigitLetters = StringMap(d["digit_letters"]);
        TopLevelDomains = Strings(d, "top_level_domains");
        UnicodeTopLevelDomains = Strings(d, "unicode_top_level_domains");
        ClikgateLinkDomains = Strings(d, "clikgate_link_domains");
        SharedSuffixes = Strings(d, "shared_suffixes");
        SharedSecondLevels = Strings(d, "shared_second_levels");
        UnsafeSchemes = Strings(d, "unsafe_schemes");
        Placeholders = Strings(d, "placeholders");
        UtmParameters = Strings(d, "utm_parameters");
        SchemaVersions = Js.Arr(d["schema_versions"]).Select(Js.Whole).ToList();
        LanguageNames = StringMap(d["language_names"]);
        MaxTextCodePoints = (int)Js.Whole(d["max_text_code_points"]);
        MaxDocumentTextCodePoints = (int)Js.Whole(d["max_document_text_code_points"]);
        MaxTexts = (int)Js.Whole(d["max_texts"]);
        MaxActions = (int)Js.Whole(d["max_actions"]);
        ValueShapes = Js.Obj(d["value_shapes"]).ToDictionary(e => e.Key, e => new ValueShape(Js.Obj(e.Value)), StringComparer.Ordinal);
        ValueMarks = Ranges(d["value_marks"]);
        ValueMaxMarks = (int)Js.Whole(d["value_max_marks"]);
        ValueScripts = Js.Arr(d["value_letters"]).Select(v => new ValueScript(Js.Obj(v))).ToList();
        ValueSecretWords = Strings(d, "value_secret_words");
    }

    public string UnicodeVersion { get; }

    public long TableVersion { get; }

    public string FoldUnicodeVersion { get; }

    public long FoldTableVersion { get; }

    public int[][] FoldRemove { get; }

    public Dictionary<int, string> FoldMap { get; } = [];

    public int[][] Marks { get; }

    public int[][] Separators { get; }

    public int[][] RightToLeft { get; }

    public HashSet<int> DirectionOverrides { get; }

    public HashSet<int> DirectionMarks { get; }

    public HashSet<int> RightToLeftMarks { get; }

    /// <summary>Code points from U+0080 a screen sets from the left (bidirectional class L).</summary>
    public int[][] LeftToRight { get; }

    /// <summary>Code points from U+0080 a screen sets as a digit (class EN).</summary>
    public int[][] EuropeanNumbers { get; }

    /// <summary>Code points a screen sets with the character they stand on (class NSM).</summary>
    public int[][] NonspacingMarks { get; }

    /// <summary>Capitals from U+0080 up.</summary>
    public int[][] Capitals { get; }

    /// <summary>Small letters from U+0080 up.</summary>
    public int[][] SmallLetters { get; }

    /// <summary>Characters that part a line or a paragraph on some screens and not on others.</summary>
    public HashSet<int> LineControls { get; }

    /// <summary>Pauses: a hyphen, the dashes, the bullets and the middle dot.</summary>
    public HashSet<string> Pauses { get; }

    /// <summary>Words that never end a sentence.</summary>
    public HashSet<string> OpenWords { get; }

    public int LeftToRightMark { get; }

    /// <summary>The longest middle word of three that are read as one.</summary>
    public int JoinedMiddle { get; }

    /// <summary>What ends a line for the order a screen shows.</summary>
    public HashSet<string> LineEnds { get; }

    /// <summary>The signs that join two digits into one number in a right-to-left part.</summary>
    public HashSet<string> NumberJoiners { get; }

    /// <summary>Quotation marks, as folding leaves them: for the excuses they part nothing.</summary>
    public HashSet<string> Quotes { get; }

    /// <summary>Signs that part nothing when a word character stands directly on both sides of them.</summary>
    public HashSet<string> WordJoiners { get; }

    /// <summary>How many signs may stand between two groups of one number.</summary>
    public int NumberSigns { get; }

    /// <summary>Letters that are drawn as a dash, a dot or a colon: signs between two groups of digits.</summary>
    public HashSet<string> NumberDashes { get; }

    /// <summary>Words of the signer's request and secret lists that the tables an app reads don't hold yet.</summary>
    public HashSet<string> ValueHeldWords { get; }

    public Dictionary<string, PlaceholderValue> PlaceholderValues { get; }

    public HashSet<string> PlaceholderSigns { get; }

    public HashSet<string> PlaceholderSoftSigns { get; }

    /// <summary>The most code points a text may hold as a phone shows it, its fallbacks filled in.</summary>
    public int MaxShownTextCodePoints { get; }

    /// <summary>The years a value may hold: from, to.</summary>
    public int[] ValueYears { get; }

    public List<string> ValueAbbreviations { get; }

    public List<string> ValueRequestWordsTable { get; }

    public List<string> ValueContactWords { get; }

    public Dictionary<string, string> Skeleton { get; }

    public HashSet<string> InnerSigns { get; }

    public int[][] UnspacedScripts { get; }

    public HashSet<string> ClauseEnds { get; }

    public HashSet<string> QuestionMarks { get; }

    public HashSet<string> Commas { get; }

    public HashSet<string> LineBreaks { get; }

    public HashSet<string> Spaces { get; }

    public int[][] OtherSpaces { get; }

    public int RequestReach { get; }

    public int RequestGap { get; }

    public int ReportReach { get; }

    public int NegationReach { get; }

    public int ConditionReach { get; }

    public int WarningReach { get; }

    /// <summary>The secret words by list name (<c>all</c> and the languages), in the order of the file.</summary>
    public Dictionary<string, List<string>> SecretWords { get; } = new(StringComparer.Ordinal);

    public Dictionary<string, RequestWords> RequestWordsByLanguage { get; }

    public List<string> RequestLanguages { get; }

    public HashSet<string> CurrencySigns { get; }

    public HashSet<string> CurrencyWords { get; }

    public HashSet<string> CurrencyPrefixes { get; }


    public Dictionary<string, string> DigitLetters { get; }

    public List<string> TopLevelDomains { get; }

    public List<string> UnicodeTopLevelDomains { get; }

    public List<string> ClikgateLinkDomains { get; }

    public List<string> SharedSuffixes { get; }

    public List<string> SharedSecondLevels { get; }

    public List<string> UnsafeSchemes { get; }

    public List<string> Placeholders { get; }

    public List<string> UtmParameters { get; }

    public List<long> SchemaVersions { get; }

    public Dictionary<string, string> LanguageNames { get; }

    public int MaxTextCodePoints { get; }

    public int MaxDocumentTextCodePoints { get; }

    public int MaxTexts { get; }

    public int MaxActions { get; }

    public Dictionary<string, ValueShape> ValueShapes { get; }

    public int[][] ValueMarks { get; }

    public int ValueMaxMarks { get; }

    public List<ValueScript> ValueScripts { get; }

    public List<string> ValueSecretWords { get; }

    private static List<string> Strings(Dictionary<string, object?> d, string key) =>
        d.TryGetValue(key, out var v) && v is not null ? Js.Arr(v).Select(x => (string)x!).ToList() : [];

    private static Dictionary<string, string> StringMap(object? value) => Js.Obj(value).ToDictionary(e => e.Key, e => (string)e.Value!, StringComparer.Ordinal);

    private static int[][] Ranges(object? value) => Js.Arr(value).Select(pair => Js.Arr(pair).Select(v => (int)Js.Whole(v)).ToArray()).ToArray();

    /// <summary>True when the code point is inside one of the sorted, non-overlapping ranges.</summary>
    public static bool InRanges(int codePoint, int[][] ranges)
    {
        int low = 0, high = ranges.Length - 1;
        while (low <= high)
        {
            var middle = (low + high) >> 1;
            var range = ranges[middle];
            if (codePoint < range[0])
            {
                high = middle - 1;
            }
            else if (codePoint > range[1])
            {
                low = middle + 1;
            }
            else
            {
                return true;
            }
        }
        return false;
    }
}
