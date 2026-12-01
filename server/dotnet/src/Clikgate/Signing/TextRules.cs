using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace Clikgate.Signing;

/// <summary>A contact detail found in a text.</summary>
public sealed record ContactFinding(string Kind, string Value);

/// <summary>
/// The text rules: folding a text so that case, accents, look-alike letters and digits of any script compare as one
/// thing, then finding requests for secrets, blocked words and contact details in it. Every step is spelt out and uses
/// only the fixed tables of <c>data.json</c> and <c>fold.json</c>: nothing here asks the runtime about Unicode (no
/// normalisation, no case mapping, no character classes), so every port gives the same answer for the same text.
/// </summary>
public static class TextRules
{
    private static TextData Data => TextData.Instance;

    // FOLDING

    private static bool IsMark(int codePoint) => codePoint >= 0x300 && TextData.InRanges(codePoint, Data.Marks);

    private static void Append(StringBuilder output, int codePoint)
    {
        if (codePoint >= 0xd800 && codePoint <= 0xdfff)
        {
            output.Append((char)codePoint);
        }
        else
        {
            output.Append(char.ConvertFromUtf32(codePoint));
        }
    }

    /// <summary>The code points of a text; a lone surrogate is a code point of its own.</summary>
    internal static List<int> CodePoints(string text)
    {
        var output = new List<int>(text.Length);
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (char.IsHighSurrogate(c) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]))
            {
                output.Add(char.ConvertToUtf32(c, text[i + 1]));
                i++;
            }
            else
            {
                output.Add(c);
            }
        }
        return output;
    }

    /// <summary>
    /// Folds a text for matching, one code point at a time, with the folding table and nothing else: a code point of
    /// the table's <c>remove</c> is dropped; a Hangul syllable comes apart into its letters by arithmetic; any other code
    /// point is replaced by what the table's <c>map</c> gives for it, or kept; then in every run of marks the marks are
    /// put in ascending order.
    /// </summary>
    public static string Fold(string text)
    {
        var output = new List<int>(text.Length);
        foreach (var codePoint in CodePoints(text))
        {
            if (codePoint < 0x80)
            {
                output.Add(codePoint >= 0x41 && codePoint <= 0x5a ? codePoint + 0x20 : codePoint);
            }
            else if (TextData.InRanges(codePoint, Data.FoldRemove))
            {
                continue;
            }
            else if (codePoint >= 0xac00 && codePoint <= 0xd7a3)
            {
                var index = codePoint - 0xac00;
                output.Add(0x1100 + index / 588);
                output.Add(0x1161 + index % 588 / 28);
                if (index % 28 != 0)
                {
                    output.Add(0x11a7 + index % 28);
                }
            }
            else if (Data.FoldMap.TryGetValue(codePoint, out var mapped))
            {
                output.AddRange(CodePoints(mapped));
            }
            else
            {
                output.Add(codePoint);
            }
        }
        for (var i = 0; i < output.Count;)
        {
            if (!IsMark(output[i]))
            {
                i++;
                continue;
            }
            var end = i;
            while (end < output.Count && IsMark(output[end]))
            {
                end++;
            }
            if (end - i > 1)
            {
                output.Sort(i, end - i, Comparer<int>.Default);
            }
            i = end;
        }
        var result = new StringBuilder(output.Count);
        foreach (var codePoint in output)
        {
            Append(result, codePoint);
        }
        return result.ToString();
    }

    /// <summary>A folded text without its marks.</summary>
    private static string WithoutMarks(string folded)
    {
        var output = new StringBuilder(folded.Length);
        foreach (var c in Js.Chars(folded))
        {
            if (!IsMark(Js.CodePoint(c)))
            {
                output.Append(c);
            }
        }
        return output.ToString();
    }

    /// <summary>A word with look-alike signs and digits read as letters.</summary>
    private static string Skeleton(string bare)
    {
        var output = new StringBuilder(bare.Length);
        foreach (var c in Js.Chars(bare))
        {
            output.Append(Data.Skeleton.TryGetValue(c, out var replaced) ? replaced : c);
        }
        return output.ToString();
    }

    /// <summary>
    /// What a text does with the order it is read in: <c>refused</c> when it holds a direction override, or a direction
    /// mark and no right-to-left letter; <c>mixed</c> when it holds direction marks next to right-to-left letters (its
    /// words are then also read in reverse); <c>plain</c> otherwise.
    /// </summary>
    public static string TextDirection(string text)
    {
        var marks = false;
        var rightToLeft = false;
        foreach (var codePoint in CodePoints(text))
        {
            if (codePoint < 0x590)
            {
                continue;
            }
            if (Data.DirectionOverrides.Contains(codePoint))
            {
                return "refused";
            }
            if (Data.DirectionMarks.Contains(codePoint))
            {
                marks = true;
            }
            else if (TextData.InRanges(codePoint, Data.RightToLeft))
            {
                rightToLeft = true;
            }
        }
        if (!marks)
        {
            return "plain";
        }
        return rightToLeft ? "mixed" : "refused";
    }

    // WORDS

    private static string? At(List<string> chars, int index) => index >= 0 && index < chars.Count ? chars[index] : null;

    private static bool IsAsciiWord(string? c) => c is not null && c.Length == 1 && ((c[0] >= 'a' && c[0] <= 'z') || (c[0] >= '0' && c[0] <= '9'));

    private static bool IsDigit(string? c) => c is not null && c.Length == 1 && c[0] >= '0' && c[0] <= '9';

    private static bool IsLetter(string? c) => c is not null && c.Length == 1 && c[0] >= 'a' && c[0] <= 'z';

    private static bool IsWordChar(string? c)
    {
        if (c is null)
        {
            return false;
        }
        var codePoint = Js.CodePoint(c);
        if (codePoint < 0x80)
        {
            return IsAsciiWord(c);
        }
        return !TextData.InRanges(codePoint, Data.Separators);
    }

    internal sealed class Token
    {
        /// <summary>The word as folded, marks included.</summary>
        public string Raw { get; set; } = string.Empty;

        /// <summary>The word without its marks.</summary>
        public string Bare { get; set; } = string.Empty;

        /// <summary><see cref="Bare"/> with look-alike signs and digits read as letters.</summary>
        public string Key { get; set; } = string.Empty;

        /// <summary>One ASCII letter or digit.</summary>
        public bool Single { get; set; }

        /// <summary>A sentence part ended between the word before and this one.</summary>
        public bool BreakBefore { get; set; }

        /// <summary>A comma stands between the word before and this one.</summary>
        public bool CommaBefore { get; set; }

        /// <summary>The sentence part this word is in ends with a question mark.</summary>
        public bool Question { get; set; }

        public Token Copy() => (Token)MemberwiseClone();
    }

    private static Token? TokenAt(List<Token> stream, int index) => index >= 0 && index < stream.Count ? stream[index] : null;

    /// <summary>
    /// The words of a folded text, with what stands between them. A word is a run of ASCII letters and digits and of
    /// characters from U+0080 that aren't separators; with <paramref name="keepSigns"/>, a run of <c>@ $ ! |</c> with an
    /// ASCII letter or digit on both sides is part of the word. A sentence part ends at a clause end that doesn't have a
    /// word character directly on both sides, and at a blank line. One line break is a space.
    /// </summary>
    private static List<Token> Tokens(string folded, bool keepSigns)
    {
        var chars = Js.Chars(folded);
        var output = new List<Token>();
        var current = new StringBuilder();
        var pendingBreak = false;
        var pendingComma = false;
        var clauseStart = 0;
        var lineBreaks = 0;
        void Flush()
        {
            if (current.Length == 0)
            {
                return;
            }
            var raw = current.ToString();
            var bare = WithoutMarks(raw);
            if (bare.Length > 0)
            {
                if (pendingBreak)
                {
                    clauseStart = output.Count;
                }
                output.Add(new Token
                {
                    Raw = raw,
                    Bare = bare,
                    Key = Skeleton(bare),
                    Single = bare.Length == 1 && IsAsciiWord(bare),
                    BreakBefore = pendingBreak && output.Count > 0,
                    CommaBefore = pendingComma && output.Count > 0,
                });
                pendingBreak = false;
                pendingComma = false;
            }
            current.Clear();
        }
        for (var i = 0; i < chars.Count; i++)
        {
            var c = chars[i];
            if (IsWordChar(c))
            {
                current.Append(c);
                lineBreaks = 0;
                continue;
            }
            if (keepSigns && Data.InnerSigns.Contains(c) && IsAsciiWord(At(chars, i - 1)))
            {
                var end = i;
                while (end < chars.Count && Data.InnerSigns.Contains(chars[end]))
                {
                    end++;
                }
                if (IsAsciiWord(At(chars, end)))
                {
                    for (var j = i; j < end; j++)
                    {
                        current.Append(chars[j]);
                    }
                    i = end - 1;
                    continue;
                }
            }
            Flush();
            if (Data.LineBreaks.Contains(c))
            {
                // A carriage return and its line feed are one line break
                if (!(c == "\n" && At(chars, i - 1) == "\r"))
                {
                    lineBreaks++;
                }
                if (lineBreaks >= 2)
                {
                    pendingBreak = true;
                }
                continue;
            }
            if (Data.Spaces.Contains(c))
            {
                continue;
            }
            lineBreaks = 0;
            if (Data.ClauseEnds.Contains(c) && !(IsWordChar(At(chars, i - 1)) && IsWordChar(At(chars, i + 1))))
            {
                pendingBreak = true;
                if (Data.QuestionMarks.Contains(c))
                {
                    for (var j = clauseStart; j < output.Count; j++)
                    {
                        output[j].Question = true;
                    }
                }
            }
            else if (Data.Commas.Contains(c))
            {
                pendingComma = true;
            }
        }
        Flush();
        return output;
    }

    /// <summary>The same words with every run of two or more single-character words joined into one, or null when there is none.</summary>
    private static List<Token>? JoinedSingles(List<Token> plain)
    {
        var output = new List<Token>();
        var run = new List<Token>();
        var joined = false;
        void Flush()
        {
            if (run.Count >= 2)
            {
                var bare = string.Concat(run.Select(t => t.Bare));
                var first = run[0].Copy();
                first.Raw = string.Concat(run.Select(t => t.Raw));
                first.Bare = bare;
                first.Key = Skeleton(bare);
                first.Single = false;
                output.Add(first);
                joined = true;
            }
            else
            {
                output.AddRange(run);
            }
            run = [];
        }
        foreach (var token in plain)
        {
            if (token.Single)
            {
                run.Add(token);
            }
            else
            {
                Flush();
                output.Add(token);
            }
        }
        Flush();
        return joined ? output : null;
    }

    /// <summary>The same words in reverse order: how a line set from right to left shows them.</summary>
    private static List<Token> Reversed(List<Token> stream)
    {
        var output = new List<Token>(stream.Count);
        for (var i = stream.Count - 1; i >= 0; i--)
        {
            var copy = stream[i].Copy();
            copy.BreakBefore = i < stream.Count - 1 && stream[i + 1].BreakBefore;
            copy.CommaBefore = i < stream.Count - 1 && stream[i + 1].CommaBefore;
            output.Add(copy);
        }
        return output;
    }

    /// <summary>A text folded once, for the rules that look at it.</summary>
    internal sealed class PreparedText
    {
        public PreparedText(string value)
        {
            Value = value;
            Folded = Fold(value);
            Direction = TextDirection(value);
            FoldedLength = SigningText.CodePointLength(Folded);
        }

        public string Value { get; }

        public string Folded { get; }

        public string Direction { get; }

        /// <summary>The number of code points of the folded text.</summary>
        public int FoldedLength { get; }

        internal List<List<Token>>? Streams { get; set; }
    }

    internal static PreparedText Prepare(string value) => new(value);

    /// <summary>
    /// Every way a text's words are read: as they are; with <c>@ $ ! |</c> between letters as separators instead of
    /// letters, when that differs; each of those with runs of single characters joined, when there are any; and, for a
    /// text that mixes directions, all of these in reverse.
    /// </summary>
    private static List<List<Token>> StreamsOf(PreparedText prepared)
    {
        if (prepared.Streams is not null)
        {
            return prepared.Streams;
        }
        var kept = Tokens(prepared.Folded, true);
        var bases = new List<List<Token>> { kept };
        var signs = kept.Any(token => Data.InnerSigns.Any(sign => token.Raw.IndexOf(sign, StringComparison.Ordinal) >= 0));
        if (signs)
        {
            bases.Add(Tokens(prepared.Folded, false));
        }
        var streams = new List<List<Token>>();
        foreach (var stream in bases)
        {
            streams.Add(stream);
            var joined = JoinedSingles(stream);
            if (joined is not null)
            {
                streams.Add(joined);
            }
        }
        if (prepared.Direction == "mixed")
        {
            foreach (var stream in streams.ToList())
            {
                streams.Add(Reversed(stream));
            }
        }
        prepared.Streams = streams;
        return streams;
    }

    // LIST ENTRIES

    internal enum Kind
    {
        Loose,
        Exact,
        Unspaced,
    }

    internal sealed class Entry
    {
        /// <summary>The entry as it was written (reported in refusals), without a leading <c>=</c>.</summary>
        public string Written { get; set; } = string.Empty;

        public Kind Kind { get; set; }

        /// <summary>The entry's words as folded, marks included.</summary>
        public List<string> Raws { get; set; } = [];

        /// <summary>The same without marks.</summary>
        public List<string> Bares { get; set; } = [];

        /// <summary>The same with look-alikes read as letters.</summary>
        public List<string> Keys { get; set; } = [];

        /// <summary>For unspaced entries: the entry's words run together, without marks.</summary>
        public string Run { get; set; } = string.Empty;
    }

    /// <summary>Prepares a list entry: with a leading <c>=</c> it is exact; in a script written without spaces, unspaced; otherwise loose.</summary>
    private static Entry? MakeEntry(string written)
    {
        var exact = written.StartsWith("=", StringComparison.Ordinal);
        var shown = exact ? written.Substring(1) : written;
        var folded = Fold(shown);
        var words = Tokens(folded, true);
        if (words.Count == 0)
        {
            return null;
        }
        var entry = new Entry
        {
            Written = shown,
            Kind = Kind.Loose,
            Raws = words.Select(t => t.Raw).ToList(),
            Bares = words.Select(t => t.Bare).ToList(),
            Keys = words.Select(t => t.Key).ToList(),
        };
        if (exact)
        {
            entry.Kind = Kind.Exact;
        }
        else if (CodePoints(folded).Any(cp => TextData.InRanges(cp, Data.UnspacedScripts)))
        {
            entry.Kind = Kind.Unspaced;
            entry.Run = string.Concat(entry.Bares);
        }
        return entry;
    }

    private static List<Entry> Entries(IEnumerable<string> items)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var output = new List<Entry>();
        foreach (var item in items)
        {
            var prepared = MakeEntry(item);
            if (prepared is null)
            {
                continue;
            }
            var key = prepared.Kind + ":" + string.Join(" ", prepared.Kind == Kind.Exact ? prepared.Raws : prepared.Keys);
            if (seen.Add(key))
            {
                output.Add(prepared);
            }
        }
        return output;
    }

    private static bool Plural(string key, string want) =>
        key.Length > want.Length && key.StartsWith(want, StringComparison.Ordinal)
        && (key.Length == want.Length + 1 ? key.EndsWith("s", StringComparison.Ordinal) : key.Length == want.Length + 2 && key.EndsWith("es", StringComparison.Ordinal));

    /// <summary>
    /// One past the last word when the words of an entry stand at <paramref name="at"/>, inside one sentence part; else
    /// -1. A loose word matches a text word with the same letters once marks are set aside and look-alikes are read as
    /// letters; it may also be two neighbouring text words run together. With <paramref name="noun"/>, a final <c>s</c>
    /// or <c>es</c> on the text word is allowed. An exact word matches only itself, marks included.
    /// </summary>
    private static int WordsEnd(List<Token> stream, int at, Kind kind, List<string> raws, List<string> keys, bool noun, int index = 0)
    {
        if (index == keys.Count)
        {
            return at;
        }
        var token = TokenAt(stream, at);
        if (token is null || (index > 0 && token.BreakBefore))
        {
            return -1;
        }
        if (kind == Kind.Exact)
        {
            return token.Raw == raws[index] ? WordsEnd(stream, at + 1, kind, raws, keys, noun, index + 1) : -1;
        }
        var want = keys[index];
        if (token.Key == want || (noun && Plural(token.Key, want)))
        {
            var end = WordsEnd(stream, at + 1, kind, raws, keys, noun, index + 1);
            if (end >= 0)
            {
                return end;
            }
        }
        var next = TokenAt(stream, at + 1);
        if (next is not null && !next.BreakBefore && !next.CommaBefore)
        {
            var key = token.Key + next.Key;
            if (key == want || (noun && Plural(key, want)))
            {
                return WordsEnd(stream, at + 2, kind, raws, keys, noun, index + 1);
            }
        }
        return -1;
    }

    private static int WordsEnd(List<Token> stream, int at, Entry item, bool noun) => WordsEnd(stream, at, item.Kind, item.Raws, item.Keys, noun);

    /// <summary>Entries by their first word, so a text is walked once whatever the length of the list.</summary>
    private sealed class Index<T>
        where T : class
    {
        private readonly Dictionary<string, List<T>> _loose = new(StringComparer.Ordinal);
        private readonly Dictionary<string, List<T>> _exact = new(StringComparer.Ordinal);
        private readonly Dictionary<T, int> _order = [];

        public Index(List<T> items, Func<T, Kind> kind, Func<T, string> firstRaw, Func<T, string> firstKey)
        {
            Size = items.Count;
            foreach (var item in items)
            {
                _order[item] = _order.Count;
                var exact = kind(item) == Kind.Exact;
                var map = exact ? _exact : _loose;
                var first = exact ? firstRaw(item) : firstKey(item);
                if (!map.TryGetValue(first, out var list))
                {
                    map[first] = list = [];
                }
                list.Add(item);
            }
        }

        public int Size { get; }

        /// <summary>The entries that could start at <paramref name="at"/>, in the order of the list.</summary>
        public List<T> Candidates(List<Token> stream, int at, bool noun)
        {
            var token = stream[at];
            var output = new List<T>();
            void Add(string key, Dictionary<string, List<T>> map)
            {
                if (!map.TryGetValue(key, out var list))
                {
                    return;
                }
                foreach (var item in list)
                {
                    if (!output.Contains(item))
                    {
                        output.Add(item);
                    }
                }
            }
            Add(token.Raw, _exact);
            var keys = new List<string> { token.Key };
            var next = TokenAt(stream, at + 1);
            if (next is not null && !next.BreakBefore && !next.CommaBefore)
            {
                keys.Add(token.Key + next.Key);
            }
            foreach (var key in keys)
            {
                Add(key, _loose);
                if (noun && key.EndsWith("s", StringComparison.Ordinal))
                {
                    Add(key.Substring(0, key.Length - 1), _loose);
                    if (key.EndsWith("es", StringComparison.Ordinal))
                    {
                        Add(key.Substring(0, key.Length - 2), _loose);
                    }
                }
            }
            if (output.Count >= 2)
            {
                output.Sort((a, b) => _order[a].CompareTo(_order[b]));
            }
            return output;
        }
    }

    private static Index<Entry> EntryIndex(List<Entry> items) => new(items, e => e.Kind, e => e.Raws[0], e => e.Keys[0]);

    /// <summary>Single words compared strictly: a plain entry by the word without its marks, an exact one marks and all.</summary>
    private sealed class WordSet
    {
        private readonly HashSet<string> _bares = new(StringComparer.Ordinal);
        private readonly HashSet<string> _raws = new(StringComparer.Ordinal);

        public WordSet(IEnumerable<string> items)
        {
            foreach (var item in Entries(items))
            {
                if (item.Kind == Kind.Unspaced || item.Bares.Count != 1)
                {
                    continue;
                }
                if (item.Kind == Kind.Exact)
                {
                    _raws.Add(item.Raws[0]);
                }
                else
                {
                    _bares.Add(item.Bares[0]);
                }
            }
        }

        public bool Has(Token? token) => token is not null && (_bares.Contains(token.Bare) || _raws.Contains(token.Raw));
    }

    /// <summary>True when the words of a strictly compared entry stand at <paramref name="at"/>, inside one sentence part.</summary>
    private static bool StrictAt(List<Token> stream, int at, Entry item)
    {
        if (at < 0 || at + item.Bares.Count > stream.Count)
        {
            return false;
        }
        for (var j = 0; j < item.Bares.Count; j++)
        {
            var token = stream[at + j];
            if (j > 0 && token.BreakBefore)
            {
                return false;
            }
            if (item.Kind == Kind.Exact ? token.Raw != item.Raws[j] : token.Bare != item.Bares[j])
            {
                return false;
            }
        }
        return true;
    }

    // BLOCKED WORDS AND ALLOWED PHRASES

    /// <summary>A prepared word list: built once from the rules, used for every text.</summary>
    public sealed class WordList
    {
        internal WordList(List<Entry> blocked, List<Entry> allowed)
        {
            BlockedOrder = blocked;
            Blocked = EntryIndex(blocked.Where(e => e.Kind != Kind.Unspaced).ToList());
            Allowed = allowed;
        }

        internal List<Entry> BlockedOrder { get; }

        internal object Blocked { get; }

        /// <summary>Allowed phrases are compared strictly: with or without accents, never through look-alikes.</summary>
        internal List<Entry> Allowed { get; }
    }

    /// <summary>Prepares blocked words and allowed phrases.</summary>
    public static WordList MakeWordList(IEnumerable<string> blocked, IEnumerable<string> allowedPhrases) => new(Entries(blocked), Entries(allowedPhrases));

    /// <summary>The ranges of words that stand inside an allowed phrase.</summary>
    private static List<(int From, int To)> AllowedRanges(List<Token> stream, WordList list)
    {
        var covered = new List<(int, int)>();
        foreach (var phrase in list.Allowed)
        {
            if (phrase.Kind == Kind.Unspaced)
            {
                continue;
            }
            for (var i = 0; i + phrase.Bares.Count <= stream.Count; i++)
            {
                if (StrictAt(stream, i, phrase))
                {
                    covered.Add((i, i + phrase.Bares.Count));
                }
            }
        }
        return covered;
    }

    private static bool Inside(int from, int to, List<(int From, int To)> covered) => covered.Any(c => from >= c.From && to <= c.To);

    /// <summary>
    /// The blocked words in a text, as they are written in the list, in the list's order. An occurrence inside an allowed
    /// phrase doesn't count; any other occurrence of the same word still does.
    /// </summary>
    public static List<string> BlockedWords(string text, WordList list) => BlockedWords(Prepare(text), list);

    internal static List<string> BlockedWords(PreparedText prepared, WordList list)
    {
        if (list.BlockedOrder.Count == 0)
        {
            return [];
        }
        var streams = StreamsOf(prepared);
        var index = (Index<Entry>)list.Blocked;
        var hit = new HashSet<Entry>();
        foreach (var stream in streams)
        {
            var covered = AllowedRanges(stream, list);
            for (var at = 0; at < stream.Count; at++)
            {
                foreach (var item in index.Candidates(stream, at, true))
                {
                    if (hit.Contains(item))
                    {
                        continue;
                    }
                    var end = WordsEnd(stream, at, item, true);
                    if (end >= 0 && !Inside(at, end, covered))
                    {
                        hit.Add(item);
                    }
                }
            }
        }
        // For scripts written without spaces: the text's words run together, with allowed phrases cut out of it
        var unspaced = list.BlockedOrder.Where(e => e.Kind == Kind.Unspaced).ToList();
        if (unspaced.Count > 0)
        {
            var run = string.Concat(streams[0].Select(t => t.Bare));
            foreach (var phrase in list.Allowed)
            {
                if (phrase.Kind == Kind.Unspaced && phrase.Run.Length > 0)
                {
                    run = string.Join(" ", Js.Split(run, phrase.Run));
                }
            }
            foreach (var item in unspaced)
            {
                if (run.IndexOf(item.Run, StringComparison.Ordinal) >= 0)
                {
                    hit.Add(item);
                }
            }
        }
        return list.BlockedOrder.Where(hit.Contains).Select(e => e.Written).ToList();
    }

    // REQUESTS FOR SECRETS

    /// <summary>A request entry: one or more runs of words; <c>...</c> between runs stands for up to a few other words.</summary>
    private sealed class Pattern
    {
        public string Written { get; set; } = string.Empty;

        public Kind Kind { get; set; }

        public List<string> Raws { get; set; } = [];

        public List<string> Keys { get; set; } = [];

        public List<Entry> Parts { get; set; } = [];

        /// <summary>The number of words, for choosing the longest entry that starts at a word.</summary>
        public int Words { get; set; }
    }

    private static Pattern? MakePattern(string written)
    {
        var exact = written.StartsWith("=", StringComparison.Ordinal);
        var body = exact ? written.Substring(1) : written;
        var pieces = Js.Split(body, "...").Select(piece => MakeEntry((exact ? "=" : string.Empty) + SigningText.TrimSpaces(piece))).ToList();
        if (pieces.Count == 0 || pieces.Any(p => p is null || p.Kind == Kind.Unspaced))
        {
            return null;
        }
        var parts = pieces.Select(p => p!).ToList();
        return new Pattern { Written = body, Kind = parts[0].Kind, Raws = parts[0].Raws, Keys = parts[0].Keys, Parts = parts, Words = parts.Sum(p => p.Keys.Count) };
    }

    /// <summary>One past the last word of the pattern when it stands at <paramref name="at"/>, else -1.</summary>
    private static int PatternEnd(List<Token> stream, Pattern item, int at)
    {
        var end = at;
        for (var index = 0; index < item.Parts.Count; index++)
        {
            var part = item.Parts[index];
            var found = -1;
            for (var gap = 0; gap <= (index == 0 ? 0 : Data.RequestGap); gap++)
            {
                var start = end + gap;
                if (index > 0 && (TokenAt(stream, start)?.BreakBefore ?? true))
                {
                    break;
                }
                var partEnd = WordsEnd(stream, start, part, false);
                if (partEnd >= 0)
                {
                    found = partEnd;
                    break;
                }
            }
            if (found < 0)
            {
                return -1;
            }
            end = found;
        }
        return end;
    }

    private sealed class RequestGroup
    {
        public Index<Pattern> Requests { get; set; } = null!;

        public HashSet<string> RequestKeys { get; } = new(StringComparer.Ordinal);

        public HashSet<string> RequestRaws { get; } = new(StringComparer.Ordinal);

        public Index<Entry> After { get; set; } = null!;

        public List<Entry> Negations { get; set; } = [];

        public WordSet Bridges { get; set; } = null!;

        public WordSet VoidBefore { get; set; } = null!;

        public List<Entry> Conditions { get; set; } = [];

        public WordSet Ask { get; set; } = null!;

        public WordSet Objects { get; set; } = null!;

        public WordSet To { get; set; } = null!;

        public WordSet Hostile { get; set; } = null!;

        public WordSet Neutral { get; set; } = null!;

        public WordSet Warnings { get; set; } = null!;

        public WordSet VoidAfter { get; set; } = null!;

        public WordSet FirstPerson { get; set; } = null!;

        /// <summary>This language's own words that are written with a mark and would otherwise read as a secret word without it.</summary>
        public HashSet<string> OwnMarked { get; } = new(StringComparer.Ordinal);
    }

    /// <summary>The prepared rule against requests for secrets: built once from the settings, used for every text.</summary>
    public sealed class SecretRequestRules
    {
        internal SecretRequestRules(List<object> groups, object secrets)
        {
            Groups = groups;
            Secrets = secrets;
        }

        internal List<object> Groups { get; }

        internal object Secrets { get; }
    }

    /// <summary>
    /// Prepares the rule. <paramref name="languages"/> choose the built-in lists; <paramref name="extraSecrets"/> and
    /// <paramref name="extraRequests"/> are the organisation's own additions (request words are added to every chosen
    /// language). No language: the rule is off.
    /// </summary>
    public static SecretRequestRules MakeSecretRequestRules(IEnumerable<string> languages, IEnumerable<string> extraSecrets, IEnumerable<string> extraRequests)
    {
        var groups = new List<object>();
        var secretWords = new List<string>(Data.SecretWords.TryGetValue("all", out var all) ? all : []);
        var extraRequestList = extraRequests.ToList();
        foreach (var language in languages)
        {
            if (!Data.RequestWordsByLanguage.TryGetValue(language, out var words))
            {
                continue;
            }
            if (Data.SecretWords.TryGetValue(language, out var own))
            {
                secretWords.AddRange(own);
            }
            var requests = words.Requests.Concat(extraRequestList).Select(MakePattern).Where(p => p is not null).Select(p => p!).ToList();
            var group = new RequestGroup();
            foreach (var item in requests)
            {
                foreach (var part in item.Parts)
                {
                    for (var i = 0; i < part.Keys.Count; i++)
                    {
                        if (part.Kind == Kind.Exact)
                        {
                            group.RequestRaws.Add(part.Raws[i]);
                        }
                        else
                        {
                            group.RequestKeys.Add(part.Keys[i]);
                        }
                    }
                }
            }
            foreach (var list in new[] { words.Requests, words.After, words.Negations, words.Bridges, words.Conditions })
            {
                foreach (var item in Entries(list))
                {
                    if (item.Kind == Kind.Exact && item.Raws.Count == 1 && item.Raws[0] != item.Bares[0])
                    {
                        group.OwnMarked.Add(item.Raws[0]);
                    }
                }
            }
            group.Requests = new Index<Pattern>(requests, p => p.Kind, p => p.Raws[0], p => p.Keys[0]);
            group.After = EntryIndex(Entries(words.After).Where(e => e.Kind != Kind.Unspaced).ToList());
            group.Negations = Entries(words.Negations).Where(e => e.Kind != Kind.Unspaced).ToList();
            group.Bridges = new WordSet(words.Bridges);
            group.VoidBefore = new WordSet(words.VoidBefore);
            group.Conditions = Entries(words.Conditions).Where(e => e.Kind != Kind.Unspaced).ToList();
            group.Ask = new WordSet(words.Ask);
            group.Objects = new WordSet(words.Objects);
            group.To = new WordSet(words.To);
            group.Hostile = new WordSet(words.Hostile);
            group.Neutral = new WordSet(words.Neutral);
            group.Warnings = new WordSet(words.Warnings);
            group.VoidAfter = new WordSet(words.VoidAfter);
            group.FirstPerson = new WordSet(words.FirstPerson);
            groups.Add(group);
        }
        var secrets = groups.Count == 0 ? [] : Entries(secretWords.Concat(extraSecrets)).Where(e => e.Kind != Kind.Unspaced).ToList();
        return new SecretRequestRules(groups, EntryIndex(secrets));
    }

    private static bool IsRequestWord(RequestGroup group, Token token) => group.RequestKeys.Contains(token.Key) || group.RequestRaws.Contains(token.Raw);

    /// <summary>Where a negation that reaches the word at <paramref name="at"/> starts, or -1.</summary>
    private static int NegationBefore(RequestGroup group, List<Token> stream, int at)
    {
        for (int i = at - 1, steps = 0; i >= 0 && steps < Data.NegationReach; i--, steps++)
        {
            var next = stream[i + 1];
            var current = stream[i];
            if (next.BreakBefore)
            {
                return -1;
            }
            if (next.CommaBefore && !IsRequestWord(group, current))
            {
                return -1;
            }
            foreach (var negation in group.Negations)
            {
                var start = i - negation.Bares.Count + 1;
                if (!StrictAt(stream, start, negation))
                {
                    continue;
                }
                // "why not", "why don't you": a suggestion, not a negation
                var voided = start > 0 && !stream[start].BreakBefore && group.VoidBefore.Has(stream[start - 1]);
                if (!voided)
                {
                    return start;
                }
            }
            if (!group.Bridges.Has(current) && !IsRequestWord(group, current))
            {
                return -1;
            }
        }
        return -1;
    }

    /// <summary>True when a condition word stands left of the word at <paramref name="before"/>, in its sentence part, with no comma between.</summary>
    private static bool ConditionBefore(RequestGroup group, List<Token> stream, int before)
    {
        for (int i = before - 1, steps = 0; i >= 0 && steps < Data.ConditionReach; i--, steps++)
        {
            var next = stream[i + 1];
            if (next.BreakBefore || next.CommaBefore)
            {
                return false;
            }
            foreach (var condition in group.Conditions)
            {
                if (StrictAt(stream, i - condition.Bares.Count + 1, condition))
                {
                    return true;
                }
            }
        }
        return false;
    }

    /// <summary>True when the word at <paramref name="at"/> is negated, and the negation isn't part of a threat.</summary>
    private static bool Negated(RequestGroup group, List<Token> stream, int at)
    {
        var start = NegationBefore(group, stream, at);
        return start >= 0 && !ConditionBefore(group, stream, start);
    }

    private static bool NegationEndingAt(RequestGroup group, List<Token> stream, int end) =>
        group.Negations.Any(negation => StrictAt(stream, end - negation.Bares.Count + 1, negation));

    /// <summary>True when a warning stands in the words <paramref name="from"/> up to <paramref name="to"/>.</summary>
    private static bool WarningIn(RequestGroup group, List<Token> stream, int from, int to)
    {
        for (var i = Math.Max(0, from); i < to && i < stream.Count; i++)
        {
            var token = stream[i];
            if (group.Warnings.Has(token))
            {
                var before = i > 0 && !token.BreakBefore && NegationEndingAt(group, stream, i - 1);
                if (!before)
                {
                    return true;
                }
            }
            foreach (var negation in group.Negations)
            {
                if (!StrictAt(stream, i, negation))
                {
                    continue;
                }
                var end = i + negation.Bares.Count;
                var one = TokenAt(stream, end);
                var two = TokenAt(stream, end + 1);
                var voided = (one is not null && !one.BreakBefore && group.VoidAfter.Has(one))
                    || (one is not null && two is not null && !one.BreakBefore && !two.BreakBefore && group.VoidAfter.Has(two));
                if (!voided)
                {
                    return true;
                }
            }
        }
        return false;
    }

    /// <summary>True when the request at <paramref name="at"/> is someone else's, reported in a warning.</summary>
    private static bool Reported(RequestGroup group, List<Token> stream, int at, int secretEnd)
    {
        if (at < 2 || stream[at].BreakBefore || !group.To.Has(stream[at - 1]))
        {
            return false;
        }
        var i = at - 2;
        bool Skippable(Token? token) => group.Objects.Has(token) || group.Bridges.Has(token);
        while (i >= 0 && !stream[i + 1].BreakBefore && !group.Ask.Has(stream[i]) && Skippable(stream[i]))
        {
            i--;
        }
        if (i < 0 || stream[i + 1].BreakBefore || !group.Ask.Has(stream[i]))
        {
            return false;
        }
        for (var j = i + 1; j < at; j++)
        {
            if (group.FirstPerson.Has(stream[j]))
            {
                return false;
            }
        }
        for (var j = i - 1; j >= 0 && j >= i - Data.ReportReach; j--)
        {
            if (stream[j + 1].BreakBefore || group.FirstPerson.Has(stream[j]))
            {
                return false;
            }
            if (group.Hostile.Has(stream[j]))
            {
                return true;
            }
            if (!group.Neutral.Has(stream[j]))
            {
                continue;
            }
            // The start of the sentence part the subject is in
            var partStart = j;
            while (partStart > 0 && !stream[partStart].BreakBefore)
            {
                partStart--;
            }
            if (WarningIn(group, stream, Math.Max(partStart, j - Data.WarningReach), j))
            {
                return true;
            }
            var partEnd = secretEnd;
            while (partEnd < stream.Count && !stream[partEnd].BreakBefore)
            {
                partEnd++;
            }
            return ConditionBefore(group, stream, j) && WarningIn(group, stream, secretEnd, Math.Min(partEnd, secretEnd + Data.WarningReach));
        }
        return false;
    }

    private sealed class Found(string value, bool excused)
    {
        public string Value { get; } = value;

        public bool Excused { get; set; } = excused;
    }

    private sealed class SecretAt(int end, string written, string? marked)
    {
        public int End { get; } = end;

        public string Written { get; } = written;

        public string? Marked { get; } = marked;
    }

    /// <summary>
    /// The requests for secrets in a text: a request word followed, within a few words and inside one sentence part, by
    /// a secret word; unless the request is negated, is someone else's reported in a warning, or stands inside an allowed
    /// phrase. Each is returned once, as <c>&lt;request word&gt; \u2026 &lt;secret word&gt;</c> in the lists' own spelling.
    /// </summary>
    public static List<string> SecretRequests(string text, SecretRequestRules rules, WordList list) => SecretRequests(Prepare(text), rules, list);

    internal static List<string> SecretRequests(PreparedText prepared, SecretRequestRules rules, WordList list)
    {
        if (rules.Groups.Count == 0)
        {
            return [];
        }
        var streams = StreamsOf(prepared);
        var secrets = (Index<Entry>)rules.Secrets;
        var found = new Dictionary<string, Found>(StringComparer.Ordinal);
        var order = new List<Found>();
        void Note(string key, string written, bool isExcused)
        {
            if (!found.TryGetValue(key, out var earlier))
            {
                var made = new Found(written, isExcused);
                found[key] = made;
                order.Add(made);
            }
            else if (isExcused)
            {
                earlier.Excused = true;
            }
        }
        for (var index = 0; index < streams.Count; index++)
        {
            var stream = streams[index];
            // Where each secret word starts, with where it ends: the first entry of the list that matches there
            var secretsAt = new SortedDictionary<int, SecretAt>();
            for (var at = 0; at < stream.Count; at++)
            {
                foreach (var secret in secrets.Candidates(stream, at, true))
                {
                    var end = WordsEnd(stream, at, secret, true);
                    if (end < 0)
                    {
                        continue;
                    }
                    var token = stream[at];
                    secretsAt[at] = new SecretAt(end, secret.Written, end == at + 1 && token.Raw != token.Bare ? token.Raw : null);
                    break;
                }
            }
            if (secretsAt.Count == 0)
            {
                continue;
            }
            var covered = AllowedRanges(stream, list);
            bool Excused(RequestGroup group, int at, int from, int to) =>
                Inside(from, to, covered) || (!stream[at].Question && Negated(group, stream, at)) || Reported(group, stream, at, to);
            foreach (RequestGroup group in rules.Groups)
            {
                for (var at = 0; at < stream.Count; at++)
                {
                    // The longest request entry that starts here
                    Pattern? best = null;
                    var bestEnd = -1;
                    foreach (var request in group.Requests.Candidates(stream, at, false))
                    {
                        var end = PatternEnd(stream, request, at);
                        if (end >= 0 && (best is null || request.Words > best.Words))
                        {
                            best = request;
                            bestEnd = end;
                        }
                    }
                    if (best is null)
                    {
                        continue;
                    }
                    for (var start = bestEnd; start <= bestEnd + Data.RequestReach && start < stream.Count; start++)
                    {
                        if (start > at && stream[start].BreakBefore)
                        {
                            break;
                        }
                        if (!secretsAt.TryGetValue(start, out var secret) || (secret.Marked is not null && group.OwnMarked.Contains(secret.Marked)))
                        {
                            continue;
                        }
                        Note(index + ":" + at, best.Written + " \u2026 " + secret.Written, Excused(group, at, at, secret.End));
                        break;
                    }
                }
                if (group.After.Size == 0)
                {
                    continue;
                }
                foreach (var pair in secretsAt)
                {
                    var start = pair.Key;
                    var secret = pair.Value;
                    if (secret.Marked is not null && group.OwnMarked.Contains(secret.Marked))
                    {
                        continue;
                    }
                    for (var at = secret.End; at <= secret.End + Data.RequestGap && at < stream.Count; at++)
                    {
                        if (stream[at].BreakBefore)
                        {
                            break;
                        }
                        Entry? matched = null;
                        var end = -1;
                        foreach (var word in group.After.Candidates(stream, at, false))
                        {
                            end = WordsEnd(stream, at, word, false);
                            if (end >= 0)
                            {
                                matched = word;
                                break;
                            }
                        }
                        if (matched is null)
                        {
                            continue;
                        }
                        Note(index + ":" + start + ":after", secret.Written + " \u2026 " + matched.Written, Excused(group, start, start, end));
                        break;
                    }
                }
            }
        }
        var output = new List<string>();
        foreach (var item in order)
        {
            if (!item.Excused && !output.Contains(item.Value))
            {
                output.Add(item.Value);
            }
        }
        return output;
    }

    // CONTACT DETAILS

    /// <summary>What the organisation allows in text: contact details as written in the rules, and its web domains.</summary>
    public sealed class ContactAllowances
    {
        internal ContactAllowances(List<string> entries, List<string> domains)
        {
            Entries = entries;
            Domains = domains;
        }

        /// <summary><c>text.contact_details</c>, folded, without marks, trimmed.</summary>
        internal List<string> Entries { get; }

        /// <summary>Hosts allowed as written (<c>payease.com</c>) or with every subdomain (<c>*.payease.com</c>).</summary>
        internal List<string> Domains { get; }
    }

    /// <summary>Prepares the allowances: entries are compared as a text is, folded, without marks and trimmed.</summary>
    public static ContactAllowances MakeContactAllowances(IEnumerable<string> contactDetails, IEnumerable<string> domains) =>
        new(contactDetails.Select(item => SigningText.TrimSpaces(WithoutMarks(Fold(item)))).ToList(), domains.ToList());

    private static string DigitsOf(string text) => new(text.Where(c => c >= '0' && c <= '9').ToArray());

    private static readonly Regex DomainEntry = new("^[a-z0-9-]+(\\.[a-z0-9-]+)+\\z", RegexOptions.CultureInvariant);

    private static bool HostAllowed(string host, ContactAllowances allow)
    {
        foreach (var item in allow.Domains)
        {
            if (item.StartsWith("*.", StringComparison.Ordinal) ? host.EndsWith(item.Substring(1), StringComparison.Ordinal) : host == item)
            {
                return true;
            }
        }
        foreach (var item in allow.Entries)
        {
            if (DomainEntry.IsMatch(item) && (host == item || host.EndsWith("." + item, StringComparison.Ordinal)))
            {
                return true;
            }
        }
        return false;
    }

    private static readonly Lazy<HashSet<string>> TldsLazy = new(() =>
    {
        var output = new HashSet<string>(Data.TopLevelDomains, StringComparer.Ordinal);
        // The domains of other scripts are looked for as a text would hold them once folded
        foreach (var item in Data.UnicodeTopLevelDomains)
        {
            output.Add(WithoutMarks(Fold(item)));
        }
        return output;
    });

    private static HashSet<string> Tlds => TldsLazy.Value;

    private static bool InRange(string value, long low, long high)
    {
        var number = long.Parse(value, System.Globalization.CultureInfo.InvariantCulture);
        return number >= low && number <= high;
    }

    /// <summary>Dates and year ranges, not phone numbers.</summary>
    private static bool IsDate(List<string> groups)
    {
        static bool Year(string value) => value.Length == 4 && InRange(value, 1900, 2100);
        static bool Short(string value) => value.Length <= 2;
        if (groups.Count == 2)
        {
            return Year(groups[0]) && Year(groups[1]);
        }
        if (groups.Count != 3)
        {
            return false;
        }
        string a = groups[0], b = groups[1], c = groups[2];
        if (Short(a) && Short(b) && Year(c))
        {
            return (InRange(a, 1, 31) && InRange(b, 1, 12)) || (InRange(a, 1, 12) && InRange(b, 1, 31));
        }
        return Year(a) && Short(b) && Short(c) && InRange(b, 1, 12) && InRange(c, 1, 31);
    }

    /// <summary>The groups without a decimal part.</summary>
    private static (List<string> Groups, List<string> Separators) WholePart(List<string> groups, List<string> separators)
    {
        var last = separators.Count > 0 ? separators[separators.Count - 1] : null;
        var tail = groups[groups.Count - 1];
        if (groups.Count >= 2 && (last == "." || last == ",") && tail.Length <= 2 && (groups.Count == 2 || last != separators[0]))
        {
            return (groups.Take(groups.Count - 1).ToList(), separators.Take(separators.Count - 1).ToList());
        }
        return (groups.ToList(), separators.ToList());
    }

    /// <summary>Thousands written in threes after a first group of one to three digits, all with the same separator.</summary>
    private static bool Grouped(List<string> groups, List<string> separators, string[] by)
    {
        var first = groups[0];
        if (groups.Count < 2 || first.Length > 3 || first.StartsWith("0", StringComparison.Ordinal))
        {
            return false;
        }
        if (!by.Contains(separators[0]) || separators.Any(item => item != separators[0]))
        {
            return false;
        }
        return groups.Skip(1).All(group => group.Length == 3);
    }

    private static bool CommaGrouped(List<string> groups, List<string> separators)
    {
        var whole = WholePart(groups, separators);
        return Grouped(whole.Groups, whole.Separators, [","]);
    }

    private static bool LooksLikeAmount(List<string> groups, List<string> separators)
    {
        var whole = WholePart(groups, separators);
        var first = whole.Groups[0];
        if (whole.Groups.Count == 1)
        {
            return first.Length <= 9 && (first == "0" || !first.StartsWith("0", StringComparison.Ordinal));
        }
        return Grouped(whole.Groups, whole.Separators, [",", ".", " "]);
    }

    private static string Slice(List<string> chars, int from, int to)
    {
        var output = new StringBuilder();
        for (var i = Math.Max(0, from); i < to && i < chars.Count; i++)
        {
            output.Append(chars[i]);
        }
        return output.ToString();
    }

    /// <summary>
    /// The contact details in a text, in the order found, each kind and value once. The text is folded first and its
    /// marks are set aside, so digits of any script, full-width forms and letters with accents count.
    /// </summary>
    public static List<ContactFinding> ContactDetails(string text, ContactAllowances allow) => ContactDetails(Prepare(text), allow);

    internal static List<ContactFinding> ContactDetails(PreparedText prepared, ContactAllowances allow)
    {
        var chars = Js.Chars(WithoutMarks(prepared.Folded));
        var length = chars.Count;
        var found = new List<ContactFinding>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        void Add(string kind, string item)
        {
            if (seen.Add(kind + "\n" + item))
            {
                found.Add(new ContactFinding(kind, item));
            }
        }
        bool AllowedText(string item) => allow.Entries.Contains(item);
        // Positions already explained as part of an email, a web address or a dial code
        var taken = new bool[length];
        void Take(int from, int to)
        {
            for (var j = Math.Max(0, from); j < to && j < length; j++)
            {
                taken[j] = true;
            }
        }
        bool IsLocal(string? c) => IsAsciiWord(c) || c is "." or "_" or "%" or "+" or "-";
        // A label of a host: ASCII letters, digits and hyphens, or letters of another script
        bool IsLabel(string? c) => IsAsciiWord(c) || c == "-" || (c is not null && Js.CodePoint(c) >= 0x80 && IsWordChar(c));
        (int End, List<string> Labels) Host(int from)
        {
            var labels = new List<string>();
            var at = from;
            while (true)
            {
                var start = at;
                while (IsLabel(At(chars, at)))
                {
                    at++;
                }
                if (at == start)
                {
                    break;
                }
                labels.Add(Slice(chars, start, at));
                if (At(chars, at) == "." && IsLabel(At(chars, at + 1)))
                {
                    at++;
                }
                else
                {
                    break;
                }
            }
            return (at, labels);
        }
        bool IsSpace(string c) => Data.Spaces.Contains(c) || Data.LineBreaks.Contains(c) || c == "\u2029";
        int UntilSpace(int from)
        {
            var at = from;
            while (at < length && at - from < 200 && !IsSpace(chars[at]))
            {
                at++;
            }
            return at;
        }

        // Email addresses
        for (var i = 0; i < length; i++)
        {
            if (chars[i] != "@")
            {
                continue;
            }
            var start = i;
            while (IsLocal(At(chars, start - 1)))
            {
                start--;
            }
            var domain = Host(i + 1);
            var last = domain.Labels.Count > 0 ? domain.Labels[domain.Labels.Count - 1] : null;
            if (start == i || domain.Labels.Count < 2 || last is null || !(TwoOrMoreLetters(last) || Tlds.Contains(last)))
            {
                continue;
            }
            var item = Slice(chars, start, domain.End);
            Take(start, domain.End);
            if (!AllowedText(item))
            {
                Add("email_address", item);
            }
        }

        // Web addresses: a scheme, "www.", or a host that ends in a top-level domain
        for (var i = 0; i < length; i++)
        {
            if (taken[i])
            {
                continue;
            }
            var before = At(chars, i - 1);
            if (chars[i] == ":" && At(chars, i + 1) == "/" && At(chars, i + 2) == "/" && IsLetter(before))
            {
                var start = i;
                while (IsAsciiWord(At(chars, start - 1)) || At(chars, start - 1) is "+" or "." or "-")
                {
                    start--;
                }
                var end = UntilSpace(i + 3);
                var target = Host(i + 3);
                Take(start, end);
                if (!(Slice(chars, start, i) == "https" && target.Labels.Count >= 2 && HostAllowed(string.Join(".", target.Labels), allow)))
                {
                    Add("web_address", Slice(chars, start, end));
                }
                i = end;
                continue;
            }
            if (!IsLabel(chars[i]) || IsLabel(before) || before == "." || before == "@")
            {
                continue;
            }
            var host = Host(i);
            var lastLabel = host.Labels[host.Labels.Count - 1];
            var second = host.Labels.Count >= 2 ? host.Labels[host.Labels.Count - 2] : null;
            var path = At(chars, host.End) == "/";
            var isAddress = host.Labels.Count >= 2 && second is not null && second.Any(c => !((c >= '0' && c <= '9') || c == '-'))
                && !IsLabel(At(chars, host.End)) && (host.Labels[0] == "www" || Tlds.Contains(lastLabel));
            if (isAddress)
            {
                var end = path ? UntilSpace(host.End) : host.End;
                Take(i, end);
                if (!HostAllowed(string.Join(".", host.Labels), allow))
                {
                    Add("web_address", Slice(chars, i, end));
                }
            }
            i = Math.Max(i, host.End - 1);
        }

        // Handles: "@name" that isn't the middle of an email address
        for (var i = 0; i < length; i++)
        {
            if (chars[i] != "@" || taken[i] || IsAsciiWord(At(chars, i - 1)))
            {
                continue;
            }
            var end = i + 1;
            while (IsAsciiWord(At(chars, end)) || At(chars, end) is "_" or ".")
            {
                end++;
            }
            while (end > i + 1 && chars[end - 1] == ".")
            {
                end--;
            }
            if (end - i - 1 < 3)
            {
                continue;
            }
            var item = Slice(chars, i, end);
            if (!AllowedText(item))
            {
                Add("social_handle", item);
            }
        }

        // Dial codes: *123#, *123*4*5#, #123#
        for (var i = 0; i < length; i++)
        {
            if ((chars[i] != "*" && chars[i] != "#") || !IsDigit(At(chars, i + 1)))
            {
                continue;
            }
            var at = i;
            while ((At(chars, at) is "*" or "#") && IsDigit(At(chars, at + 1)))
            {
                at++;
                while (IsDigit(At(chars, at)))
                {
                    at++;
                }
            }
            if (At(chars, at) != "#")
            {
                continue;
            }
            var item = Slice(chars, i, at + 1);
            Take(i, at + 1);
            if (!AllowedText(item))
            {
                Add("ussd_code", item);
            }
            i = at;
        }

        // Letters written for digits inside a run of digits: "O8O3 l23 4567"
        var digits = new List<string>(chars);
        for (var i = 0; i < length;)
        {
            var c = chars[i];
            if (!IsDigit(c) && !Data.DigitLetters.ContainsKey(c))
            {
                i++;
                continue;
            }
            var end = i;
            var real = 0;
            while (end < length && (IsDigit(chars[end]) || Data.DigitLetters.ContainsKey(chars[end])))
            {
                if (IsDigit(chars[end]))
                {
                    real++;
                }
                end++;
            }
            if (end - i >= 3 && real >= 1 && real < end - i && !IsAsciiWord(At(chars, i - 1)) && !IsAsciiWord(At(chars, end)))
            {
                for (var j = i; j < end; j++)
                {
                    digits[j] = Data.DigitLetters.TryGetValue(chars[j], out var d) ? d : chars[j];
                }
            }
            i = end;
        }

        // Phone and account numbers: 7 or more digits, alone or in groups
        bool IsLineBreak(string? c) => c is not null && Data.LineBreaks.Contains(c);
        void Report(int from, int end, List<string> groups, List<string> separators, bool plus, bool brackets)
        {
            var all = string.Concat(groups);
            if (all.Length < 7)
            {
                return;
            }
            for (var j = from; j < end; j++)
            {
                if (j >= 0 && j < length && taken[j])
                {
                    return;
                }
            }
            if (!plus && !brackets)
            {
                if (CommaGrouped(groups, separators) || IsDate(groups))
                {
                    return;
                }
                if (LooksLikeAmount(groups, separators) && IsAmount(chars, from, end))
                {
                    return;
                }
            }
            if (allow.Entries.Any(item => DigitsOf(item).Length >= 7 && DigitsOf(item) == all))
            {
                return;
            }
            Add("phone_or_account_number", Slice(chars, from, end));
        }
        for (var i = 0; i < length; i++)
        {
            if (!IsDigit(digits[i]) || IsDigit(At(digits, i - 1)))
            {
                continue;
            }
            var plus = At(chars, i - 1) == "+";
            var groups = new List<string>();
            var starts = new List<int>();
            var ends = new List<int>();
            var separators = new List<string>();
            var lineBreakAfter = new List<bool>();
            var at = i;
            var brackets = false;
            while (true)
            {
                var start = at;
                while (IsDigit(At(digits, at)))
                {
                    at++;
                }
                groups.Add(Slice(digits, start, at));
                starts.Add(start);
                ends.Add(at);
                // What may stand between two groups: any run of spaces, at most one line break and at most three other separators
                var next = at;
                var others = 0;
                var breaks = 0;
                for (; next < length; next++)
                {
                    var c = chars[next];
                    if (Data.Spaces.Contains(c))
                    {
                        continue;
                    }
                    if (IsLineBreak(c))
                    {
                        if (!(c == "\n" && At(chars, next - 1) == "\r"))
                        {
                            breaks++;
                        }
                        if (breaks > 1)
                        {
                            break;
                        }
                        continue;
                    }
                    if (!Data.NumberSeparators.Contains(c) || others == 3)
                    {
                        break;
                    }
                    others++;
                }
                if (next == at || breaks > 1 || !IsDigit(At(digits, next)))
                {
                    break;
                }
                var between = Slice(chars, at, next);
                if (between.IndexOf('(') >= 0 || between.IndexOf(')') >= 0)
                {
                    brackets = true;
                }
                // One separator character is itself; a run of spaces and line breaks is a space; anything else is kept whole
                separators.Add(between.Length == 1 && !IsLineBreak(between)
                    ? between
                    : Js.Chars(between).All(item => Data.Spaces.Contains(item) || IsLineBreak(item)) ? " " : between);
                lineBreakAfter.Add(breaks > 0);
                at = next;
            }
            var from = plus ? i - 1 : i;
            var last = ends[ends.Count - 1];
            i = last - 1;
            var total = string.Concat(groups).Length;
            if (total >= 10 || !lineBreakAfter.Contains(true))
            {
                Report(from, last, groups, separators, plus, brackets);
                continue;
            }
            // A number of fewer than ten digits doesn't run over a line break: each line's part is looked at by itself
            var first = 0;
            for (var j = 0; j <= separators.Count; j++)
            {
                if (j < separators.Count && !lineBreakAfter[j])
                {
                    continue;
                }
                Report(first == 0 ? from : starts[first], ends[j], groups.Skip(first).Take(j + 1 - first).ToList(), separators.Skip(first).Take(j - first).ToList(), plus && first == 0, brackets);
                first = j + 1;
            }
        }
        return found;
    }

    private static bool TwoOrMoreLetters(string text) => text.Length >= 2 && text.All(c => c >= 'a' && c <= 'z');

    /// <summary>
    /// True when the number from <paramref name="from"/> to <paramref name="to"/> stands right after or right before a
    /// currency sign or word, with at most one space between. A currency prefix counts only straight before the digits.
    /// </summary>
    private static bool IsAmount(List<string> chars, int from, int to)
    {
        var before = from - 1;
        var spaced = At(chars, before) == " ";
        if (spaced)
        {
            before--;
        }
        var sign = At(chars, before);
        if (sign is not null && Data.CurrencySigns.Contains(sign))
        {
            return true;
        }
        if (IsLetter(sign))
        {
            var start = before;
            while (IsLetter(At(chars, start - 1)))
            {
                start--;
            }
            if (!IsDigit(At(chars, start - 1)))
            {
                var word = Slice(chars, start, before + 1);
                if (Data.CurrencyWords.Contains(word) || (!spaced && Data.CurrencyPrefixes.Contains(word)))
                {
                    return true;
                }
            }
        }
        var after = to;
        if (At(chars, after) == " ")
        {
            after++;
        }
        var next = At(chars, after);
        if (next is not null && Data.CurrencySigns.Contains(next))
        {
            return true;
        }
        if (IsLetter(next))
        {
            var end = after;
            while (IsLetter(At(chars, end)))
            {
                end++;
            }
            if (!IsDigit(At(chars, end)) && Data.CurrencyWords.Contains(Slice(chars, after, end)))
            {
                return true;
            }
        }
        return false;
    }

    private static readonly Regex PlaceholderPattern = new("\\{([^{}]*)\\}", RegexOptions.CultureInvariant);

    /// <summary>The <c>{name}</c> tokens of a text: what it asks the phone to fill in.</summary>
    public static List<string> PlaceholdersIn(string text)
    {
        var output = new List<string>();
        foreach (Match match in PlaceholderPattern.Matches(text))
        {
            if (!output.Contains(match.Groups[1].Value))
            {
                output.Add(match.Groups[1].Value);
            }
        }
        return output;
    }

    /// <summary>The built-in secret words as a phone compares them: folded, without marks, look-alikes read as letters.</summary>
    public static List<string> ValueSecretWords()
    {
        var output = new List<string>();
        foreach (var list in Data.SecretWords.Values)
        {
            foreach (var item in Entries(list))
            {
                var words = string.Join(" ", item.Keys);
                if (item.Kind != Kind.Unspaced && words.Length > 0 && words.All(c => (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == ' ') && !output.Contains(words))
                {
                    output.Add(words);
                }
            }
        }
        return output;
    }
}
