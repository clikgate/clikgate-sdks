using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.CompilerServices;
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
    public static string Fold(string text) => Fold(text, false);

    /// <summary>
    /// <see cref="Fold(string)"/>; with <paramref name="apart"/>, a dropped character that follows a word character
    /// leaves a space, so that what it glued is set apart.
    /// </summary>
    public static string Fold(string text, bool apart)
    {
        var output = new List<int>(text.Length);
        foreach (var codePoint in CodePoints(text))
        {
            if (codePoint < 0x7f)
            {
                output.Add(codePoint >= 0x41 && codePoint <= 0x5a ? codePoint + 0x20 : codePoint);
            }
            else if (codePoint == 0x7f || TextData.InRanges(codePoint, Data.FoldRemove))
            {
                if (apart && output.Count > 0 && IsWordPoint(output[output.Count - 1]))
                {
                    output.Add(0x20);
                }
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

    /// <summary>True for a code point that is part of a word in a folded text.</summary>
    private static bool IsWordPoint(int codePoint)
    {
        if (codePoint < 0x80)
        {
            return (codePoint >= 0x61 && codePoint <= 0x7a) || (codePoint >= 0x30 && codePoint <= 0x39);
        }
        return !TextData.InRanges(codePoint, Data.Separators);
    }

    /// <summary>
    /// A text with its glued words set apart, before it is folded: a space where a small letter is followed by a
    /// capital, and on both sides of the last capital of a run of capitals that a small letter follows.
    /// </summary>
    public static string CapitalsApart(string value)
    {
        var points = CodePoints(value);
        bool Upper(int index) => index >= 0 && index < points.Count && (points[index] < 0x80 ? points[index] is >= 0x41 and <= 0x5a : TextData.InRanges(points[index], Data.Capitals));
        bool Lower(int index) => index >= 0 && index < points.Count && (points[index] < 0x80 ? points[index] is >= 0x61 and <= 0x7a : TextData.InRanges(points[index], Data.SmallLetters));
        var output = new StringBuilder(value.Length + 8);
        for (var i = 0; i < points.Count; i++)
        {
            var last = Upper(i) && Upper(i - 1) && Lower(i + 1);
            if (Upper(i) && (Lower(i - 1) || last))
            {
                output.Append(' ');
            }
            Append(output, points[i]);
            if (last)
            {
                output.Append(' ');
            }
        }
        return output.ToString();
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
    /// What a text does with the order it is shown in: <c>refused</c> when it holds an embedding, an override or an
    /// isolate, or a direction mark and no right-to-left character; <c>mixed</c> when it holds a right-to-left character
    /// (it is then also read in the orders a screen shows it in); <c>plain</c> otherwise.
    /// </summary>
    public static string TextDirection(string text)
    {
        var marks = false;
        var rightToLeft = false;
        var controls = false;
        var points = CodePoints(text);
        for (var i = 0; i < points.Count; i++)
        {
            var codePoint = points[i];
            // A carriage return is a line end only with its line feed: by itself screens differ on it
            if (codePoint == 0x0d ? !(i + 1 < points.Count && points[i + 1] == 0x0a) : Data.LineControls.Contains(codePoint))
            {
                controls = true;
            }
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
        if (rightToLeft)
        {
            return controls ? "refused" : "mixed";
        }
        return marks ? "refused" : "plain";
    }

    // THE ORDER A SCREEN SHOWS

    private const int Neutral = 0;
    private const int Left = 1;
    private const int Right = 2;
    private const int DigitSide = 3;

    private static readonly System.Collections.Concurrent.ConcurrentDictionary<int, int> Kinds = new();
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<int, bool> DigitLikes = new();

    private static string FromCodePoint(int codePoint) => codePoint >= 0xd800 && codePoint <= 0xdfff ? ((char)codePoint).ToString() : char.ConvertFromUtf32(codePoint);

    /// <summary>True when the code point is read as digits and nothing else (<c>7</c>, a digit of any script, a circled digit).</summary>
    private static bool DigitLike(int codePoint)
    {
        if (codePoint < 0x80)
        {
            return codePoint >= 0x30 && codePoint <= 0x39;
        }
        return DigitLikes.GetOrAdd(codePoint, point =>
        {
            var folded = Fold(FromCodePoint(point));
            return folded.Length > 0 && folded.All(c => c >= '0' && c <= '9');
        });
    }

    /// <summary>How a screen sets one code point: from the left, from the right, as a digit, or with whatever stands around it.</summary>
    private static int KindOf(int codePoint)
    {
        if (codePoint < 0x80)
        {
            if ((codePoint >= 0x41 && codePoint <= 0x5a) || (codePoint >= 0x61 && codePoint <= 0x7a))
            {
                return Left;
            }
            return codePoint >= 0x30 && codePoint <= 0x39 ? DigitSide : Neutral;
        }
        // By its bidirectional class and by nothing else: what a character is read as says nothing about where a screen puts it
        return Kinds.GetOrAdd(codePoint, point =>
            Data.RightToLeftMarks.Contains(point) || TextData.InRanges(point, Data.RightToLeft) ? Right
            : point == Data.LeftToRightMark || TextData.InRanges(point, Data.LeftToRight) ? Left
            : TextData.InRanges(point, Data.EuropeanNumbers) ? DigitSide
            : Neutral);
    }

    private readonly struct Segment(int from, int to, int side)
    {
        public int From { get; } = from;

        public int To { get; } = to;

        public int Side { get; } = side;
    }

    /// <summary>One line cut into its parts, with the side of its first strong character and the number of parts.</summary>
    private static (List<Segment> Segments, int First, int Parts) SegmentsOf(List<int> line, byte[] spans, int offset)
    {
        var sides = new int[line.Count];
        var first = Neutral;
        for (var i = 0; i < line.Count; i++)
        {
            // A placeholder takes no side: a phone puts something there as a piece of its own
            var kind = spans[offset + i] != 0 ? Neutral : KindOf(line[i]);
            sides[i] = kind;
            if (first == Neutral && (kind == Left || kind == Right))
            {
                first = kind;
            }
        }
        var last = first == Neutral ? Left : first;
        for (var i = 0; i < line.Count; i++)
        {
            var point = line[i];
            if (i > 0 && point >= 0x300 && TextData.InRanges(point, Data.NonspacingMarks))
            {
                sides[i] = sides[i - 1];
            }
            else if (sides[i] == DigitSide)
            {
                sides[i] = last;
            }
            else if (sides[i] != Neutral)
            {
                last = sides[i];
            }
        }
        var segments = new List<Segment>();
        var parts = 0;
        var at = 0;
        while (at < line.Count)
        {
            if (sides[at] == Neutral)
            {
                var stop = at;
                while (stop < line.Count && sides[stop] == Neutral)
                {
                    stop++;
                }
                segments.Add(new Segment(at, stop, Neutral));
                at = stop;
                continue;
            }
            var side = sides[at];
            var end = at + 1;
            for (var next = end; next < line.Count; next++)
            {
                if (sides[next] == Neutral)
                {
                    continue;
                }
                if (sides[next] != side)
                {
                    break;
                }
                end = next + 1;
            }
            segments.Add(new Segment(at, end, side));
            parts++;
            at = end;
        }
        return (segments, first, parts);
    }

    private sealed class Unit
    {
        public List<int> Points { get; } = [];

        public bool Digit { get; set; }

        public bool Joiner { get; set; }
    }

    /// <summary>
    /// A stretch of a line cut into units: a placeholder whole, and every other character with the marks and the
    /// invisible characters that follow it. <paramref name="spans"/> marks the placeholders (1 for a <c>{</c>, 2 for
    /// what follows it), from <paramref name="offset"/>.
    /// </summary>
    private static List<(List<int> Points, bool Placeholder)> UnitsOf(List<int> stretch, byte[] spans, int offset)
    {
        var units = new List<(List<int> Points, bool Placeholder)>();
        for (var i = 0; i < stretch.Count; i++)
        {
            var point = stretch[i];
            var span = spans[offset + i];
            if (span == 1)
            {
                units.Add(([point], true));
            }
            else if (units.Count > 0 && (span == 2 || (point >= 0x80 && (IsMark(point) || TextData.InRanges(point, Data.FoldRemove)))))
            {
                units[units.Count - 1].Points.Add(point);
            }
            else
            {
                units.Add(([point], false));
            }
        }
        return units;
    }

    /// <summary>A right-to-left part as a screen sets it, read from the left: its units in reverse, with every number kept as it is.</summary>
    private static List<int> Mirrored(List<int> part, byte[] spans, int offset)
    {
        var units = new List<Unit>();
        foreach (var (points, placeholder) in UnitsOf(part, spans, offset))
        {
            var point = points[0];
            var unit = new Unit { Digit = !placeholder && DigitLike(point), Joiner = !placeholder && point < 0x80 && Data.NumberJoiners.Contains(((char)point).ToString()) };
            unit.Points.AddRange(points);
            units.Add(unit);
        }
        var atoms = new List<List<int>>();
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            var before = i > 0 ? units[i - 1] : null;
            var twoBefore = i > 1 ? units[i - 2] : null;
            var after = i + 1 < units.Count ? units[i + 1] : null;
            var tail = atoms.Count > 0 ? atoms[atoms.Count - 1] : null;
            var joins = (unit.Digit && before is not null && (before.Digit || (before.Joiner && twoBefore?.Digit == true))) || (unit.Joiner && before?.Digit == true && after?.Digit == true);
            if (joins && tail is not null)
            {
                tail.AddRange(unit.Points);
            }
            else
            {
                atoms.Add([.. unit.Points]);
            }
        }
        var output = new List<int>(part.Count);
        for (var i = atoms.Count - 1; i >= 0; i--)
        {
            output.AddRange(atoms[i]);
        }
        return output;
    }

    /// <summary>What stands between two parts of a line that is set from the other side: its units stand in reverse order.</summary>
    private static List<int> TurnedGap(List<int> gap, byte[] spans, int offset)
    {
        var units = UnitsOf(gap, spans, offset);
        var output = new List<int>(gap.Count);
        for (var i = units.Count - 1; i >= 0; i--)
        {
            output.AddRange(units[i].Points);
        }
        return output;
    }

    /// <summary>The orders a text with right-to-left characters is read in besides the one it was sent in.</summary>
    public sealed class DisplayOrders(List<string> fromLeft, List<string> fromRight)
    {
        /// <summary>The text as an eye reads it from the left, in the orders that differ.</summary>
        public IReadOnlyList<string> FromLeft { get; } = fromLeft;

        /// <summary>The text as an eye reads it from the right, where that differs from the order it was sent in.</summary>
        public IReadOnlyList<string> FromRight { get; } = fromRight;
    }

    private static string TextOf(List<int> points)
    {
        var output = new StringBuilder(points.Count);
        foreach (var point in points)
        {
            Append(output, point);
        }
        return output.ToString();
    }

    /// <summary>
    /// The orders a screen shows a text in. A screen sets every line by itself. What stands between the parts of a
    /// turned line runs the other way with them. A placeholder takes no side and stays whole.
    /// </summary>
    public static DisplayOrders ShownOrders(string value)
    {
        var points = CodePoints(value);
        var chars = Js.Chars(value);
        // For each character: 0, or 1 for the `{` of a placeholder and 2 for the rest of it
        var spans = new byte[points.Count];
        for (var i = 0; i < chars.Count; i++)
        {
            var found = chars[i] == "{" ? PlaceholderAt(chars, i) : null;
            if (found is not { } p)
            {
                continue;
            }
            spans[i] = 1;
            for (var j = i + 1; j < p.End; j++)
            {
                spans[j] = 2;
            }
            i = p.End - 1;
        }
        var output = new List<int>[] { [], [], [], [], [] };
        var start = 0;
        for (var at = 0; at <= points.Count; at++)
        {
            var end = at == points.Count || Data.LineEnds.Contains(FromCodePoint(points[at]));
            if (!end)
            {
                continue;
            }
            var line = points.GetRange(start, at - start);
            var (segments, first, parts) = SegmentsOf(line, spans, start);
            List<int> Piece(Segment segment, bool turn, bool mirror)
            {
                var stretch = line.GetRange(segment.From, segment.To - segment.From);
                if (segment.Side == Neutral)
                {
                    return turn ? TurnedGap(stretch, spans, start + segment.From) : stretch;
                }
                return mirror && segment.Side == Right ? Mirrored(stretch, spans, start + segment.From) : stretch;
            }
            // A screen sets a line whose one part runs from the right from the right
            var alone = parts == 1 && segments.Any(segment => segment.Side == Right);
            void Write(List<int> target, bool turn, bool mirror)
            {
                if (turn && (parts >= 2 || (mirror && alone)))
                {
                    for (var i = segments.Count - 1; i >= 0; i--)
                    {
                        target.AddRange(Piece(segments[i], true, mirror));
                    }
                }
                else
                {
                    foreach (var segment in segments)
                    {
                        target.AddRange(Piece(segment, false, mirror));
                    }
                }
            }
            Write(output[0], first == Right, true);
            Write(output[1], false, true);
            Write(output[2], true, true);
            Write(output[3], first == Left, false);
            Write(output[4], true, false);
            if (at < points.Count)
            {
                foreach (var target in output)
                {
                    target.Add(points[at]);
                }
            }
            start = at + 1;
        }
        var texts = output.Select(TextOf).ToList();
        var fromLeft = new List<string>();
        foreach (var item in texts.Take(3))
        {
            if (!fromLeft.Contains(item))
            {
                fromLeft.Add(item);
            }
        }
        var fromRight = new List<string>();
        foreach (var item in texts.Skip(3))
        {
            if (item != value && !fromRight.Contains(item))
            {
                fromRight.Add(item);
            }
        }
        return new DisplayOrders(fromLeft, fromRight);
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

        /// <summary>
        /// What stands between the word before and this one that ends a sentence part (the <c>Ends…</c> flags): an end
        /// directly after that word, which ends nothing after a word that never ends a sentence, or any other end; each
        /// with whether a question mark is among it. Kept so that a way that joins single letters into a word can ask
        /// again which ends hold.
        /// </summary>
        public int Ends { get; set; }

        /// <summary>A comma stands between the word before and this one.</summary>
        public bool CommaBefore { get; set; }

        /// <summary>The sentence part this word is in ends with a question mark.</summary>
        public bool Question { get; set; }

        /// <summary>
        /// Something that parts what is said stands between the word before and this one, and is no comma and no sentence
        /// end: a dash, a bullet, a colon, an ellipsis, a mark that ends nothing, a word that is left out. A request is
        /// found across it; an excuse is not carried across it: for the excuses it is a comma.
        /// </summary>
        public bool PauseBefore { get; set; }

        /// <summary>The name of the placeholder this word is: a place a phone fills in, and no word of the text.</summary>
        public string? Placeholder { get; set; }

        /// <summary>How many word characters of the text stand before this word (a placeholder counts as one).</summary>
        public int Offset { get; set; }

        /// <summary>How many word characters the word has (a placeholder: one).</summary>
        public int Size { get; set; }

        /// <summary>The first reading of the same order has no word that starts here with as many characters: this reading made it.</summary>
        public bool Cut { get; set; }

        public Token Copy() => (Token)MemberwiseClone();
    }

    /// <summary>A copy of the word with a comma before it.</summary>
    private static Token WithComma(Token token)
    {
        var copy = token.Copy();
        copy.CommaBefore = true;
        return copy;
    }

    /// <summary>The paragraph separator: a line break for the words of a text, and a sign between the groups of a number.</summary>
    private const string Paragraph = "\u2029";

    // What ends a sentence part between two words: directly after the word before (nothing but spaces and line breaks
    // between), or after something else; and whether a question mark is among it
    private const int EndsDirect = 1;
    private const int EndsDirectQuestion = 2;
    private const int EndsOther = 4;
    private const int EndsOtherQuestion = 8;

    /// <summary>What ends a sentence part after the last word of a cut text, for each cut.</summary>
    private static readonly ConditionalWeakTable<List<Token>, StrongBox<int>> Tails = new();

    private static bool IsOpenWord(Token? token) => token is not null && token.Placeholder is null && Data.OpenWords.Contains(token.Bare);

    private static Token? TokenAt(List<Token> stream, int index) => index >= 0 && index < stream.Count ? stream[index] : null;

    /// <summary>One past the <c>}</c> of the placeholder that starts at <paramref name="at"/>, with its name; else null.</summary>
    private static (int End, string Name)? PlaceholderAt(List<string> chars, int at)
    {
        if (At(chars, at) != "{")
        {
            return null;
        }
        foreach (var name in Data.Placeholders)
        {
            if (At(chars, at + name.Length + 1) != "}")
            {
                continue;
            }
            var same = true;
            for (var i = 0; i < name.Length && same; i++)
            {
                same = At(chars, at + 1 + i) == name[i].ToString();
            }
            if (same)
            {
                return (at + name.Length + 2, name);
            }
        }
        return null;
    }

    /// <summary>True for a word character from U+0080 that isn't a mark.</summary>
    private static bool IsForeign(string c)
    {
        var codePoint = Js.CodePoint(c);
        return codePoint >= 0x80 && !TextData.InRanges(codePoint, Data.Separators) && !IsMark(codePoint);
    }

    /// <summary>
    /// The words of a folded text, with what stands between them. With <paramref name="latin"/> (the Latin reading), a
    /// word also ends where an ASCII letter or digit meets a letter of another script, and a word of one such letter is
    /// no word. A placeholder is one word, which matches no entry.
    /// </summary>
    private static List<Token> Tokens(string folded, bool keepSigns, bool latin = false, bool digits = false)
    {
        var chars = Js.Chars(folded);
        var output = new List<Token>();
        var current = new StringBuilder();
        var foreign = false;
        var pendingBreak = false;
        var pendingComma = false;
        var pendingPause = false;
        var ends = 0;
        var clauseStart = 0;
        var lineBreaks = 0;
        // Whether the last character of the word being read that is no mark was a digit
        bool? digit = null;
        // True until the first character of a line that is no space
        var lineStart = true;
        // True while nothing but spaces has been met since the last word
        var afterWord = false;
        // The word characters met so far, and how many stood before the word being read
        var seen = 0;
        var wordStart = 0;
        void Flush()
        {
            if (current.Length == 0)
            {
                return;
            }
            var raw = current.ToString();
            var bare = WithoutMarks(raw);
            var length = SigningText.CodePointLength(bare);
            if (bare.Length > 0 && !(latin && foreign && length == 1))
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
                    Offset = wordStart,
                    Size = seen - wordStart,
                    PauseBefore = pendingPause && output.Count > 0,
                    Ends = output.Count > 0 ? ends : 0,
                });
                pendingBreak = false;
                pendingComma = false;
                pendingPause = false;
                ends = 0;
                afterWord = true;
            }
            else
            {
                // A word that is left out stands between its neighbours like a sign
                afterWord = false;
                pendingPause = true;
            }
            current.Clear();
            digit = null;
        }
        for (var i = 0; i < chars.Count; i++)
        {
            var c = chars[i];
            var filled = c == "{" ? PlaceholderAt(chars, i) : null;
            if (filled is { } placeholder)
            {
                Flush();
                var word = "{" + placeholder.Name + "}";
                if (pendingBreak)
                {
                    clauseStart = output.Count;
                }
                output.Add(new Token
                {
                    Raw = word,
                    Bare = word,
                    Key = word,
                    BreakBefore = pendingBreak && output.Count > 0,
                    CommaBefore = pendingComma && output.Count > 0,
                    Placeholder = placeholder.Name,
                    Offset = seen,
                    Size = 1,
                    PauseBefore = pendingPause && output.Count > 0,
                    Ends = output.Count > 0 ? ends : 0,
                });
                seen++;
                pendingBreak = false;
                pendingComma = false;
                pendingPause = false;
                ends = 0;
                lineBreaks = 0;
                lineStart = false;
                afterWord = false;
                i = placeholder.End - 1;
                continue;
            }
            if (IsWordChar(c))
            {
                if (latin && !IsMark(Js.CodePoint(c)))
                {
                    var other = IsForeign(c);
                    if (current.Length > 0 && other != foreign)
                    {
                        Flush();
                    }
                    foreign = other;
                }
                if (digits && !IsMark(Js.CodePoint(c)))
                {
                    // A letter after a digit, or a digit after a letter, starts a new word
                    var now = IsDigit(c);
                    if (current.Length > 0 && digit is bool before && before != now)
                    {
                        Flush();
                    }
                    digit = now;
                }
                if (current.Length == 0)
                {
                    wordStart = seen;
                }
                seen++;
                current.Append(c);
                lineBreaks = 0;
                lineStart = false;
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
            // The last word is one that never ends a sentence, and nothing but spaces and line breaks came after it
            var direct = afterWord;
            var open = direct && IsOpenWord(output[output.Count - 1]);
            if (Data.LineBreaks.Contains(c))
            {
                // A carriage return and its line feed are one line break
                if (!(c == "\n" && At(chars, i - 1) == "\r"))
                {
                    lineBreaks++;
                }
                if (lineBreaks >= 2)
                {
                    ends |= direct ? EndsDirect : EndsOther;
                }
                if (lineBreaks >= 2 && !open)
                {
                    pendingBreak = true;
                }
                // One line break is a space for a request, and parts what is said for an excuse
                pendingPause = true;
                lineStart = true;
                continue;
            }
            if (Data.Spaces.Contains(c))
            {
                continue;
            }
            lineBreaks = 0;
            afterWord = false;
            var between = IsWordChar(At(chars, i - 1)) && IsWordChar(At(chars, i + 1));
            if (Data.Pauses.Contains(c))
            {
                // A hyphen, a dash or a bullet starts an item of a list at the start of a line, and is a pause anywhere else
                if (lineStart)
                {
                    ends |= direct ? EndsDirect : EndsOther;
                }
                if (lineStart && !open)
                {
                    pendingBreak = true;
                }
                // Between two words that it does not join ("re-enter"), it parts what is said
                if (!between)
                {
                    pendingPause = true;
                }
                lineStart = false;
                continue;
            }
            lineStart = false;
            var ellipsis = c == "." && (At(chars, i - 1) == "." || At(chars, i + 1) == ".");
            // Directly between two word characters a mark ends nothing (`3.5`, `your.pin`)
            var ending = Data.ClauseEnds.Contains(c) && !between && !ellipsis;
            if (ending)
            {
                ends |= (direct ? EndsDirect : EndsOther) | (Data.QuestionMarks.Contains(c) ? (direct ? EndsDirectQuestion : EndsOtherQuestion) : 0);
            }
            if (ending && !open)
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
            else if (!Data.Quotes.Contains(c) && !(between && Data.WordJoiners.Contains(c)))
            {
                // Anything else that stands between two words parts what is said: a mark that ends nothing, a colon, a
                // bracket, a symbol. A request is read across it, an excuse is not. A quotation mark parts nothing, and
                // neither does a colon or a slash inside a word (`12:30`, `and/or`)
                pendingPause = true;
            }
        }
        Flush();
        Tails.Add(output, new StrongBox<int>(ends));
        return output;
    }

    /// <summary>
    /// Says again where the sentence parts of a way end, from what stands between its words: for a way whose words are
    /// not the ones the text was cut into. The word before a sentence end is the word of the way that is read:
    /// <c>y.o.u.r.</c> joined of its letters is <c>your</c>, after which nothing ends a sentence part.
    /// </summary>
    private static void Settle(List<Token> stream, int tail)
    {
        var start = 0;
        void Asked(int from, int to)
        {
            for (var j = from; j < to; j++)
            {
                stream[j].Question = true;
            }
        }
        for (var i = 0; i < stream.Count; i++)
        {
            var token = stream[i];
            token.Question = false;
            if (i == 0)
            {
                token.BreakBefore = false;
                continue;
            }
            var open = IsOpenWord(stream[i - 1]);
            // An end directly after a word that never ends a sentence ends nothing, and parts what is said
            if ((token.Ends & EndsDirect) != 0 && open)
            {
                token.PauseBefore = true;
            }
            token.BreakBefore = (token.Ends & EndsOther) != 0 || ((token.Ends & EndsDirect) != 0 && !open);
            if (!token.BreakBefore)
            {
                continue;
            }
            if ((token.Ends & EndsOtherQuestion) != 0 || ((token.Ends & EndsDirectQuestion) != 0 && !open))
            {
                Asked(start, i);
            }
            start = i;
        }
        if ((tail & EndsOtherQuestion) != 0 || ((tail & EndsDirectQuestion) != 0 && !IsOpenWord(TokenAt(stream, stream.Count - 1))))
        {
            Asked(start, stream.Count);
        }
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
                var lastOfRun = run[run.Count - 1];
                first.Size = lastOfRun.Offset + lastOfRun.Size - first.Offset;
                first.Raw = string.Concat(run.Select(t => t.Raw));
                first.Bare = bare;
                first.Key = Skeleton(bare);
                first.Single = false;
                output.Add(first);
                joined = true;
            }
            else
            {
                output.AddRange(run.Select(token => token.Copy()));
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
                output.Add(token.Copy());
            }
        }
        Flush();
        if (!joined)
        {
            return null;
        }
        // The words of this way are its own: which sentence ends hold is asked of them
        var tail = Tails.TryGetValue(plain, out var box) ? box.Value : 0;
        Settle(output, tail);
        Tails.Add(output, new StrongBox<int>(tail));
        return output;
    }

    /// <summary>The readings of one folded text: with the signs inside words kept and as separators, each with single characters joined.</summary>
    private static void ReadingsOf(string folded, bool latin, List<List<Token>> into)
    {
        var kept = Tokens(folded, true, latin);
        var bases = new List<List<Token>> { kept };
        if (kept.Any(token => Data.InnerSigns.Any(sign => token.Raw.IndexOf(sign, StringComparison.Ordinal) >= 0)))
        {
            bases.Add(Tokens(folded, false, latin));
        }
        // A word of letters and digits is also read with a word ending wherever the two meet ("enter0your")
        if (kept.Any(token => token.Placeholder is null && token.Bare.Any(ch => ch >= '0' && ch <= '9') && token.Bare.Any(ch => ch < '0' || ch > '9')))
        {
            bases.Add(Tokens(folded, false, latin, true));
        }
        foreach (var stream in bases)
        {
            into.Add(stream);
            var joined = JoinedSingles(stream);
            if (joined is not null)
            {
                into.Add(joined);
            }
        }
    }

    /// <summary>True when a folded text holds a letter or a digit of a script other than the Latin one.</summary>
    private static bool HasForeign(string folded) => Js.Chars(folded).Any(c => Js.CodePoint(c) >= 0x80 && IsForeign(c));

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

        internal DisplayOrders? Orders { get; set; }

        /// <summary>Which order of the text each reading reads.</summary>
        internal List<string> Families { get; } = [];

        /// <summary>The first reading of each order.</summary>
        internal Dictionary<string, int> Firsts { get; } = new(StringComparer.Ordinal);
    }

    internal static PreparedText Prepare(string value) => new(value);

    /// <summary>
    /// Every way a text's words are read: as the text was sent; the same in the Latin reading, for a text that holds a
    /// letter of another script; and, for a text with right-to-left characters, the same for every order a screen shows
    /// it in.
    /// </summary>
    private static List<List<Token>> StreamsOf(PreparedText prepared)
    {
        if (prepared.Streams is not null)
        {
            return prepared.Streams;
        }
        var streams = new List<List<Token>>();
        var families = prepared.Families;
        void Read(string folded, bool latin, string family)
        {
            ReadingsOf(folded, latin, streams);
            while (families.Count < streams.Count)
            {
                families.Add(family);
            }
        }
        var mixed = prepared.Direction == "mixed";
        var texts = new List<(string Folded, DisplayOrders? Orders)> { (prepared.Folded, mixed ? OrdersOf(prepared) : null) };
        // The same text with its glued words set apart: at a capital, and where an invisible character stands
        var apart = CapitalsApart(prepared.Value);
        var foldedApart = Fold(apart, true);
        if (foldedApart != prepared.Folded)
        {
            texts.Add((foldedApart, mixed ? FoldedOrders(apart, true) : null));
        }
        foreach (var (folded, orders) in texts)
        {
            Read(folded, false, "sent");
            if (orders is not null)
            {
                for (var i = 0; i < orders.FromLeft.Count; i++)
                {
                    Read(orders.FromLeft[i], true, "left " + i.ToString(System.Globalization.CultureInfo.InvariantCulture));
                }
                for (var i = 0; i < orders.FromRight.Count; i++)
                {
                    Read(orders.FromRight[i], false, "right " + i.ToString(System.Globalization.CultureInfo.InvariantCulture));
                }
            }
            else if (HasForeign(folded))
            {
                Read(folded, true, "sent");
            }
        }
        // The first reading of each order says which words a reader sees: a word of a later reading that it doesn't cut
        // the same way was made by that reading
        var cuts = new Dictionary<string, HashSet<(int, int)>>(StringComparer.Ordinal);
        for (var index = 0; index < streams.Count; index++)
        {
            var family = families[index];
            if (!cuts.TryGetValue(family, out var seen))
            {
                cuts[family] = new HashSet<(int, int)>(streams[index].Select(token => (token.Offset, token.Size)));
                prepared.Firsts[family] = index;
                continue;
            }
            foreach (var token in streams[index])
            {
                if (!seen.Contains((token.Offset, token.Size)))
                {
                    token.Cut = true;
                }
            }
        }
        prepared.Streams = streams;
        return streams;
    }

    private static DisplayOrders FoldedOrders(string value, bool apart)
    {
        var orders = ShownOrders(value);
        return new DisplayOrders(orders.FromLeft.Select(item => Fold(item, apart)).ToList(), orders.FromRight.Select(item => Fold(item, apart)).ToList());
    }

    /// <summary>The orders a screen shows a text in, each folded. Empty for a text without right-to-left characters.</summary>
    private static DisplayOrders OrdersOf(PreparedText prepared)
    {
        prepared.Orders ??= prepared.Direction == "mixed" ? FoldedOrders(prepared.Value, false) : new DisplayOrders([], []);
        return prepared.Orders;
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
        var shown = SigningText.TrimSpaces(exact ? written.Substring(1) : written);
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

    /// <summary>True for a placeholder whose value may be any few words (a name).</summary>
    private static bool AnyWords(Token token) => token.Placeholder is not null && Data.PlaceholderValues.TryGetValue(token.Placeholder, out var value) && value.Words;

    private static bool Plural(string key, string want) =>
        key.Length > want.Length && key.StartsWith(want, StringComparison.Ordinal)
        && (key.Length == want.Length + 1 ? key.EndsWith("s", StringComparison.Ordinal) : key.Length == want.Length + 2 && key.EndsWith("es", StringComparison.Ordinal));

    /// <summary>
    /// One past the last word when the words of an entry stand at <paramref name="at"/>, inside one sentence part; else
    /// -1. A loose word may also be two neighbouring text words run together, or three when the middle one is short. A
    /// placeholder whose value may be any words stands for any one word of an entry of several words.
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
        if (token.Placeholder is not null)
        {
            return keys.Count >= 2 && AnyWords(token) ? WordsEnd(stream, at + 1, kind, raws, keys, noun, index + 1) : -1;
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
        if (next is not null && !next.BreakBefore && !next.CommaBefore && next.Placeholder is null)
        {
            var key = token.Key + next.Key;
            if (key == want || (noun && Plural(key, want)))
            {
                var end = WordsEnd(stream, at + 2, kind, raws, keys, noun, index + 1);
                if (end >= 0)
                {
                    return end;
                }
            }
            // Three neighbouring words, when the middle one is short: "pass wo rd"
            if (JoinsThree(stream, at))
            {
                var three = key + stream[at + 2].Key;
                if (three == want || (noun && Plural(three, want)))
                {
                    return WordsEnd(stream, at + 3, kind, raws, keys, noun, index + 1);
                }
            }
        }
        return -1;
    }

    private static int WordsEnd(List<Token> stream, int at, Entry item, bool noun) => WordsEnd(stream, at, item.Kind, item.Raws, item.Keys, noun);

    /// <summary>True when the words at <paramref name="at"/> and the two after it may be read as one.</summary>
    private static bool JoinsThree(List<Token> stream, int at)
    {
        var middle = TokenAt(stream, at + 1);
        var last = TokenAt(stream, at + 2);
        if (middle is null || last is null || last.BreakBefore || last.CommaBefore || last.Placeholder is not null)
        {
            return false;
        }
        return SigningText.CodePointLength(middle.Bare) <= Data.JoinedMiddle;
    }

    /// <summary>Entries by their first word, so a text is walked once whatever the length of the list.</summary>
    private sealed class Index<T>
        where T : class
    {
        private readonly Dictionary<string, List<T>> _loose = new(StringComparer.Ordinal);
        private readonly Dictionary<string, List<T>> _exact = new(StringComparer.Ordinal);
        private readonly Dictionary<T, int> _order = [];

        /// <summary>The entries of several words, in the order of the list: what a placeholder may be the first word of.</summary>
        private readonly List<T> _several = [];

        public Index(List<T> items, Func<T, Kind> kind, Func<T, string> firstRaw, Func<T, string> firstKey, Func<T, int> words)
        {
            Size = items.Count;
            foreach (var item in items)
            {
                _order[item] = _order.Count;
                if (words(item) >= 2)
                {
                    _several.Add(item);
                }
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
            if (token.Placeholder is not null)
            {
                return AnyWords(token) ? _several : [];
            }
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
            if (next is not null && !next.BreakBefore && !next.CommaBefore && next.Placeholder is null)
            {
                keys.Add(token.Key + next.Key);
                if (JoinsThree(stream, at))
                {
                    keys.Add(token.Key + next.Key + stream[at + 2].Key);
                }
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

    private static Index<Entry> EntryIndex(List<Entry> items) => new(items, e => e.Kind, e => e.Raws[0], e => e.Keys[0], e => e.Keys.Count);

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

        public bool Has(Token? token) => token is not null && !token.Cut && (_bares.Contains(token.Bare) || _raws.Contains(token.Raw));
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
            if (token.Cut || (j > 0 && token.BreakBefore))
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

    /// <summary>
    /// Where the allowed phrases stand in the first reading of an order: for each match, the place of its first character
    /// and the place after its last. Allowed phrases are looked for in that reading and in no other.
    /// </summary>
    private static List<(int From, int To)> AllowedPlaces(List<Token> stream, WordList list)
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
                    var last = stream[i + phrase.Bares.Count - 1];
                    covered.Add((stream[i].Offset, last.Offset + last.Size));
                }
            }
        }
        return covered;
    }

    /// <summary>The allowed places of each order of a text, made when first asked for.</summary>
    private static Func<string, List<(int From, int To)>> PlacesOf(PreparedText text, List<List<Token>> streams, WordList list)
    {
        var made = new Dictionary<string, List<(int From, int To)>>(StringComparer.Ordinal);
        return family =>
        {
            if (!made.TryGetValue(family, out var places))
            {
                places = AllowedPlaces(streams[text.Firsts[family]], list);
                made[family] = places;
            }
            return places;
        };
    }

    /// <summary>True when the words from <paramref name="from"/> up to <paramref name="to"/> of a reading stand inside one match of an allowed phrase.</summary>
    private static bool Inside(List<Token> stream, int from, int to, List<(int From, int To)> covered)
    {
        if (covered.Count == 0 || to <= from)
        {
            return false;
        }
        var last = stream[to - 1];
        var low = stream[from].Offset;
        var high = last.Offset + last.Size;
        return covered.Any(c => low >= c.From && high <= c.To);
    }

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
        // An occurrence counts unless its words stand inside an allowed phrase of the first reading of its order
        var places = PlacesOf(prepared, streams, list);
        var hit = new HashSet<Entry>();
        for (var number = 0; number < streams.Count; number++)
        {
            var stream = streams[number];
            var covered = places(prepared.Families[number]);
            for (var at = 0; at < stream.Count; at++)
            {
                foreach (var item in index.Candidates(stream, at, true))
                {
                    if (hit.Contains(item))
                    {
                        continue;
                    }
                    var end = WordsEnd(stream, at, item, true);
                    if (end >= 0 && !Inside(stream, at, end, covered))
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
        return new Pattern { Written = SigningText.TrimSpaces(body), Kind = parts[0].Kind, Raws = parts[0].Raws, Keys = parts[0].Keys, Parts = parts, Words = parts.Sum(p => p.Keys.Count) };
    }

    /// <summary>One past the last word of the pattern when it stands at <paramref name="at"/>, else -1.</summary>
    private static int PatternEnd(List<Token> stream, Pattern item, int at, List<(int From, int To)>? pieces = null)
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
                    pieces?.Add((start, partEnd));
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

        public Index<Entry> After { get; set; } = null!;

        public List<Entry> Negations { get; set; } = [];

        public List<Entry> SubjectNegations { get; set; } = [];

        public List<Entry> Conditions { get; set; } = [];

        /// <summary>Telling-offs, some of several words ("report", "hang up").</summary>
        public List<Entry> Warnings { get; set; } = [];

        /// <summary>Pretending, with what must follow the verb ("pretending to", "posing as").</summary>
        public List<Entry> Posing { get; set; } = [];

        public Dictionary<string, WordSet> Sets { get; } = new(StringComparer.Ordinal);

        public WordSet this[string name] => Sets[name];

        /// <summary>This language's own words that are written with a mark and would otherwise read as a secret word without it.</summary>
        public HashSet<string> OwnMarked { get; } = new(StringComparer.Ordinal);
    }

    private static readonly string[] WordSetNames =
    [
        "own", "secondPerson", "subordinators", "openers", "prepositions", "determiners", "pronouns", "auxiliaries", "linked", "particles", "conjunctions", "softeners", "emphasis", "voidBefore",
        "ask", "objects", "to", "askingForms", "announcing", "hostile", "neutral", "cautions", "reaching", "thirdPerson", "demonstratives", "relatives", "verdicts", "being", "articles", "refusals", "firstPerson",
    ];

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
            var requests = words["requests"].Concat(extraRequestList).Select(MakePattern).Where(p => p is not null).Select(p => p!).ToList();
            var group = new RequestGroup();
            foreach (var name in new[] { "requests", "after", "negations", "auxiliaries", "linked", "conjunctions", "softeners", "conditions" })
            {
                foreach (var item in Entries(words[name]))
                {
                    if (item.Kind == Kind.Exact && item.Raws.Count == 1 && item.Raws[0] != item.Bares[0])
                    {
                        group.OwnMarked.Add(item.Raws[0]);
                    }
                }
            }
            List<Entry> Several(string name) => Entries(words[name]).Where(e => e.Kind != Kind.Unspaced).ToList();
            group.Requests = new Index<Pattern>(requests, p => p.Kind, p => p.Raws[0], p => p.Keys[0], p => p.Keys.Count);
            group.After = EntryIndex(Several("after"));
            group.Negations = Several("negations");
            group.SubjectNegations = Several("subjectNegations");
            group.Conditions = Several("conditions");
            group.Warnings = Several("warnings");
            group.Posing = Several("posing");
            foreach (var name in WordSetNames)
            {
                group.Sets[name] = new WordSet(words[name]);
            }
            groups.Add(group);
        }
        var secrets = groups.Count == 0 ? [] : Entries(secretWords.Concat(extraSecrets)).Where(e => e.Kind != Kind.Unspaced).ToList();
        return new SecretRequestRules(groups, EntryIndex(secrets));
    }

    /// <summary>The request entries of one group as they stand in one reading.</summary>
    private sealed class Requests(int length)
    {
        /// <summary>For each word, one past the last word of the longest request entry that starts there (0: none).</summary>
        public int[] Ends { get; } = new int[length];

        /// <summary>For each word that such an entry ends on, where the entry starts (-1: none).</summary>
        public int[] StartOf { get; } = Enumerable.Repeat(-1, length).ToArray();

        public Pattern?[] Found { get; } = new Pattern?[length];

        /// <summary>For each word that an entry starts at: where the pieces of that entry stand.</summary>
        public List<(int From, int To)>?[] Pieces { get; } = new List<(int From, int To)>?[length];
    }

    private static Requests RequestsOf(RequestGroup group, List<Token> stream)
    {
        var output = new Requests(stream.Count);
        for (var at = 0; at < stream.Count; at++)
        {
            Pattern? best = null;
            var bestEnd = -1;
            List<(int From, int To)> bestPieces = [];
            foreach (var request in group.Requests.Candidates(stream, at, false))
            {
                var stands = new List<(int From, int To)>();
                var end = PatternEnd(stream, request, at, stands);
                if (end >= 0 && (best is null || request.Words > best.Words))
                {
                    best = request;
                    bestEnd = end;
                    bestPieces = stands;
                }
            }
            if (best is null)
            {
                continue;
            }
            output.Ends[at] = bestEnd;
            output.Found[at] = best;
            output.Pieces[at] = bestPieces;
            if (output.StartOf[bestEnd - 1] == -1)
            {
                output.StartOf[bestEnd - 1] = at;
            }
        }
        return output;
    }

    /// <summary>Where a negation that ends on the word at <paramref name="end"/> starts, or -1.</summary>
    private static int NegationEnding(RequestGroup group, List<Token> stream, int end)
    {
        foreach (var negation in group.Negations)
        {
            var start = end - negation.Bares.Count + 1;
            if (!StrictAt(stream, start, negation))
            {
                continue;
            }
            var voided = start > 0 && !stream[start].BreakBefore && group["voidBefore"].Has(stream[start - 1]);
            if (!voided)
            {
                return start;
            }
        }
        return -1;
    }

    /// <summary>True when the request entry that starts at <paramref name="start"/> is not the last of a list.</summary>
    private static bool Listed(RequestGroup group, List<Token> stream, int start, Requests requests)
    {
        var end = start < requests.Ends.Length ? requests.Ends[start] : 0;
        var after = TokenAt(stream, end);
        if (end <= 0 || after is null || after.BreakBefore)
        {
            return false;
        }
        if (group["conjunctions"].Has(after))
        {
            return end + 1 < stream.Count && !stream[end + 1].BreakBefore && requests.Ends[end + 1] > 0;
        }
        return after.CommaBefore && requests.Ends[end] > 0;
    }

    /// <summary>Where a negation that reaches the word at <paramref name="at"/> starts, or -1, through the words of one verb group.</summary>
    private static int NegationBefore(RequestGroup group, List<Token> stream, int at, Requests requests)
    {
        var i = at - 1;
        for (var steps = 0; i >= 0 && steps < Data.NegationReach; steps++)
        {
            var next = stream[i + 1];
            var current = stream[i];
            if (next.BreakBefore)
            {
                return -1;
            }
            var start = NegationEnding(group, stream, i);
            var entryStart = requests.StartOf[i];
            // A comma after a request entry is crossed only into a list: the entry after the comma is itself followed by a
            // comma or a conjunction and one more entry ("never share, send or give")
            var coordinated = entryStart >= 0 && (next.CommaBefore ? Listed(group, stream, i + 1, requests) : group["conjunctions"].Has(next));
            // Two verbs of reaching somebody are one list too: "never call, text or email you to ask"
            var reaching = group["linked"].Has(current) && group["linked"].Has(next);
            if (next.CommaBefore && !coordinated && !reaching && !(start >= 0 && group["emphasis"].Has(next)))
            {
                return -1;
            }
            if (start >= 0)
            {
                return start;
            }
            if (coordinated)
            {
                i = entryStart - 1;
                continue;
            }
            if (group["auxiliaries"].Has(current))
            {
                i--;
                continue;
            }
            if (group["linked"].Has(current))
            {
                var j = i + 1;
                while (j < at && !stream[j].BreakBefore && (group["linked"].Has(stream[j]) || group["particles"].Has(stream[j])))
                {
                    j++;
                }
                // What follows it, up to and with the request's first word ("never ask you to request …")
                if (!stream[j].BreakBefore && (group["to"].Has(stream[j]) || group["conjunctions"].Has(stream[j])))
                {
                    i--;
                    continue;
                }
            }
            if (group["conjunctions"].Has(current) && (requests.Ends[i + 1] > 0 || group["ask"].Has(next) || group["linked"].Has(next)))
            {
                i--;
                continue;
            }
            if (group["softeners"].Has(current) && i > 0 && !current.BreakBefore
                && (NegationEnding(group, stream, i - 1) >= 0 || group["auxiliaries"].Has(stream[i - 1]) || group["to"].Has(stream[i - 1])))
            {
                i--;
                continue;
            }
            // The noun of a negation that is the one who acts, directly before the first auxiliary of the verb group
            if (!group["auxiliaries"].Has(next) || current.CommaBefore)
            {
                return -1;
            }
            return SubjectNegation(group, stream, i);
        }
        return -1;
    }

    /// <summary>Where the negation starts whose noun is the word at <paramref name="noun"/>, or -1.</summary>
    private static int SubjectNegation(RequestGroup group, List<Token> stream, int noun)
    {
        // A pronoun is no noun: "no we will ask you" is "no", and then a sentence of its own
        if (group["pronouns"].Has(stream[noun]) || group["firstPerson"].Has(stream[noun]))
        {
            return -1;
        }
        int Ending(int end)
        {
            if (end < 0 || stream[end + 1].BreakBefore || stream[end + 1].CommaBefore)
            {
                return -1;
            }
            foreach (var negation in group.SubjectNegations)
            {
                var start = end - negation.Bares.Count + 1;
                if (StrictAt(stream, start, negation))
                {
                    return start;
                }
            }
            return -1;
        }
        // "no agent will"
        var direct = Ending(noun - 1);
        if (direct >= 0)
        {
            return direct;
        }
        // "no one from PayEase will", "nobody at the bank will"
        var before = noun - 1;
        if (before >= 1 && !stream[noun].BreakBefore && !stream[noun].CommaBefore && group["determiners"].Has(stream[before]))
        {
            before--;
        }
        if (before >= 1 && !stream[before + 1].BreakBefore && !stream[before + 1].CommaBefore && group["prepositions"].Has(stream[before]))
        {
            return Ending(before - 1);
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

    /// <summary>True when the word at <paramref name="at"/> is negated, and no condition word stands left of the negation.</summary>
    private static bool Negated(RequestGroup group, List<Token> stream, int at, Requests requests)
    {
        var start = NegationBefore(group, stream, at, requests);
        return start >= 0 && !ConditionBefore(group, stream, start);
    }

    /// <summary>One past the last word of the entry of <paramref name="list"/> that stands at <paramref name="at"/>, inside one sentence part and with no comma in it; else -1.</summary>
    private static int EntryAt(List<Token> stream, int at, List<Entry> list)
    {
        foreach (var item in list)
        {
            if (!StrictAt(stream, at, item))
            {
                continue;
            }
            var comma = false;
            for (var j = 1; j < item.Bares.Count; j++)
            {
                if (stream[at + j].CommaBefore)
                {
                    comma = true;
                }
            }
            if (!comma)
            {
                return at + item.Bares.Count;
            }
        }
        return -1;
    }

    /// <summary>Where the entry of <paramref name="list"/> that ends on the word at <paramref name="end"/> starts, with no comma in it; else -1.</summary>
    private static int EntryEnding(List<Token> stream, int end, List<Entry> list)
    {
        foreach (var item in list)
        {
            var start = end - item.Bares.Count + 1;
            if (start >= 0 && EntryAt(stream, start, [item]) == end + 1)
            {
                return start;
            }
        }
        return -1;
    }

    /// <summary>True when the words <paramref name="from"/> and <paramref name="to"/> stand in one sentence part with no comma between them.</summary>
    private static bool Together(List<Token> stream, int from, int to)
    {
        if (from < 0 || to >= stream.Count)
        {
            return false;
        }
        for (var j = from + 1; j <= to; j++)
        {
            if (stream[j].BreakBefore || stream[j].CommaBefore)
            {
                return false;
            }
        }
        return true;
    }

    /// <summary>True when a negation ends directly before the word at <paramref name="at"/>, with at most two words of auxiliaries or softeners between.</summary>
    private static bool NegationJustBefore(RequestGroup group, List<Token> stream, int at)
    {
        var i = at - 1;
        for (var passed = 0; passed <= 2 && i >= 0 && Together(stream, i, at); passed++)
        {
            if (NegationEnding(group, stream, i) >= 0)
            {
                return true;
            }
            if (!group["auxiliaries"].Has(stream[i]) && !group["softeners"].Has(stream[i]))
            {
                return false;
            }
            i--;
        }
        return false;
    }

    /// <summary>Where a telling-off that ends on the word at <paramref name="end"/> starts, or -1.</summary>
    private static int TellingEnding(RequestGroup group, List<Token> stream, int end)
    {
        var start = EntryEnding(stream, end, group.Warnings);
        if (start >= 0)
        {
            return NegationJustBefore(group, stream, start) ? -1 : start;
        }
        if (group["refusals"].Has(TokenAt(stream, end)) && NegationJustBefore(group, stream, end))
        {
            return end;
        }
        return -1;
    }

    /// <summary>One past a verdict that starts at <paramref name="at"/> ("is a scam", "is not us"), else -1.</summary>
    private static int VerdictAt(RequestGroup group, List<Token> stream, int at)
    {
        if (!group["being"].Has(TokenAt(stream, at)))
        {
            return -1;
        }
        var next = at + 1;
        if (!Together(stream, at, next))
        {
            return -1;
        }
        if (NegationEnding(group, stream, next) == next)
        {
            return Together(stream, next, next + 1) && group["firstPerson"].Has(stream[next + 1]) ? next + 2 : -1;
        }
        if (group["articles"].Has(stream[next]))
        {
            next++;
        }
        return Together(stream, at, next) && group["verdicts"].Has(stream[next]) ? next + 1 : -1;
    }

    /// <summary>True when a warning stands before the one who asks, at <paramref name="subject"/>, and is about it.</summary>
    private static bool WarnedBefore(RequestGroup group, List<Token> stream, int subject)
    {
        var i = subject - 1;
        var article = i >= 0 && (group["articles"].Has(stream[i]) || group["determiners"].Has(stream[i]));
        // "… if a caller asks", "… when someone asks"
        var condition = EntryEnding(stream, article ? i - 1 : i, group.Conditions);
        if (condition >= 0 && Together(stream, condition, subject))
        {
            var before = condition - 1;
            if (before < 0 || !Together(stream, before, condition))
            {
                return false;
            }
            // "it is a scam if", "that's fraud when"
            for (var from = before - 2; from <= before; from++)
            {
                if (from >= 0 && VerdictAt(group, stream, from) == before + 1)
                {
                    return true;
                }
            }
            if (group["pronouns"].Has(stream[before]) || group["objects"].Has(stream[before]))
            {
                before--;
            }
            return before >= 0 && Together(stream, before, condition) && TellingEnding(group, stream, before) >= 0;
        }
        for (var passed = 0; passed < 2 && i >= 0 && (group["determiners"].Has(stream[i]) || group["articles"].Has(stream[i]) || group["prepositions"].Has(stream[i])); passed++)
        {
            i--;
        }
        if (i < 0 || !Together(stream, i, subject))
        {
            return false;
        }
        return TellingEnding(group, stream, i) >= 0 || (group["cautions"].Has(stream[i]) && !NegationJustBefore(group, stream, i));
    }

    /// <summary>True when a warning follows the request whose secret ends before <paramref name="secretEnd"/>.</summary>
    private static bool WarnedAfter(RequestGroup group, List<Token> stream, int secretEnd)
    {
        if (secretEnd < stream.Count && Together(stream, secretEnd - 1, secretEnd) && VerdictAt(group, stream, secretEnd) >= 0)
        {
            return true;
        }
        var at = secretEnd;
        while (at < stream.Count && at < secretEnd + Data.WarningReach && !stream[at].CommaBefore && !stream[at].BreakBefore)
        {
            at++;
        }
        if (at >= stream.Count || at >= secretEnd + Data.WarningReach)
        {
            return false;
        }
        bool InClause(int index) => index < stream.Count && Together(stream, at, index);
        while (InClause(at + 1) && group["softeners"].Has(stream[at]))
        {
            at++;
        }
        // "it's a scam", "is fraud"
        if (VerdictAt(group, stream, at) >= 0 || (group["pronouns"].Has(stream[at]) && InClause(at + 1) && VerdictAt(group, stream, at + 1) >= 0))
        {
            return true;
        }
        // "be careful.", "beware."
        var caution = group["being"].Has(stream[at]) && InClause(at + 1) ? at + 1 : at;
        if (group["cautions"].Has(stream[caution]))
        {
            return caution + 1 == stream.Count || stream[caution + 1].BreakBefore;
        }
        // "report it", "do not respond", "hang up on them"
        var end = EntryAt(stream, at, group.Warnings);
        if (end < 0)
        {
            var start = at;
            if (InClause(start + 1) && group["secondPerson"].Has(stream[start]))
            {
                start++;
            }
            for (var passed = 0; passed < 2 && InClause(start + 1) && group["auxiliaries"].Has(stream[start]); passed++)
            {
                start++;
            }
            var negation = EntryAt(stream, start, group.Negations);
            if (negation < 0)
            {
                return false;
            }
            var next = negation;
            for (var passed = 0; passed < 2 && InClause(next) && !group["refusals"].Has(stream[next]) && (group["auxiliaries"].Has(stream[next]) || group["softeners"].Has(stream[next])); passed++)
            {
                next++;
            }
            if (!InClause(next) || !group["refusals"].Has(stream[next]))
            {
                return false;
            }
            // What follows the refusal in its clause is short: "it", "it with anyone", "to such calls"
            return !InClause(next + 4);
        }
        if (!InClause(end))
        {
            return true;
        }
        if (group["prepositions"].Has(stream[end]) && InClause(end + 1))
        {
            end++;
        }
        var word = stream[end];
        if (group["pronouns"].Has(word) || group["objects"].Has(word) || group["conjunctions"].Has(word) || group["neutral"].Has(word) || group["firstPerson"].Has(word))
        {
            return true;
        }
        // "ignore the call"; in French the pronoun is written like the article, and ends the clause ("signalez-le")
        return (group["determiners"].Has(word) || group["articles"].Has(word)) && (!InClause(end + 1) || group["neutral"].Has(stream[end + 1]));
    }

    /// <summary>True when the hostile one at <paramref name="subject"/> is the one who asks with the word at <paramref name="ask"/>.</summary>
    private static bool AsksWith(RequestGroup group, List<Token> stream, int subject, int ask)
    {
        for (var k = subject + 1; k <= ask; k++)
        {
            if (stream[k].CommaBefore)
            {
                return false;
            }
        }
        var at = subject + 1;
        while (at < ask && group["auxiliaries"].Has(stream[at]))
        {
            at++;
        }
        if (at == ask)
        {
            return true;
        }
        var posing = EntryAt(stream, at, group.Posing) >= 0;
        if (!posing && !group["reaching"].Has(stream[at]) && !group["neutral"].Has(stream[at]))
        {
            return false;
        }
        // The word that joins the asking word stands after the verb: in "a scammer whoever asks" the verb is that word
        // itself, and nothing joins
        var joined = ask - 1 > at && (group["conjunctions"].Has(stream[ask - 1]) || group["relatives"].Has(stream[ask - 1]));
        // Somebody who pretends is known for what he is, whatever word he asks with
        if (!joined && !posing && !group["askingForms"].Has(stream[ask]))
        {
            return false;
        }
        var until = joined ? ask - 1 : ask;
        if (until - (at + 1) > 6)
        {
            return false;
        }
        if (!posing)
        {
            for (var j = at + 1; j < until; j++)
            {
                if (group["firstPerson"].Has(stream[j]))
                {
                    return false;
                }
            }
        }
        return true;
    }

    /// <summary>True when the request that starts at <paramref name="at"/> (its entry's own words: <paramref name="words"/>) is someone else's, reported in a warning.</summary>
    private static bool Reported(RequestGroup group, List<Token> stream, int at, List<(int From, int To)> words, int secretEnd)
    {
        // The asking word: one of the request entry's own words, or the one left of the `to` word before the request
        var ask = -1;
        foreach (var (from, to) in words)
        {
            for (var j = from; j < to && ask < 0; j++)
            {
                if (group["ask"].Has(stream[j]))
                {
                    ask = j;
                }
            }
        }
        if (ask < 0)
        {
            if (at < 2 || stream[at].BreakBefore || !group["to"].Has(stream[at - 1]))
            {
                return false;
            }
            bool Skippable(Token? token) =>
                group["objects"].Has(token) || group["auxiliaries"].Has(token) || group["linked"].Has(token) || group["conjunctions"].Has(token) || group["softeners"].Has(token);
            var i = at - 2;
            while (i >= 0 && !stream[i + 1].BreakBefore && !group["ask"].Has(stream[i]) && Skippable(stream[i]))
            {
                i--;
            }
            if (i < 0 || stream[i + 1].BreakBefore || !group["ask"].Has(stream[i]))
            {
                return false;
            }
            for (var j = i + 1; j < at; j++)
            {
                if (group["firstPerson"].Has(stream[j]))
                {
                    return false;
                }
            }
            ask = i;
        }
        // Who asks: looked for up to a few words left of the asking word
        // The asking word itself may say that somebody will ask ("demandera")
        var announced = group["announcing"].Has(stream[ask]);
        for (var j = ask - 1; j >= 0 && j >= ask - Data.ReportReach; j--)
        {
            var token = stream[j];
            if (stream[j + 1].BreakBefore)
            {
                return false;
            }
            if (group["firstPerson"].Has(token))
            {
                // The sender, as the one somebody pretends to be: "pretend to be us", "claiming to be from our team"
                var k = j - 1;
                var start = -1;
                for (var passed = 0; passed <= 3 && k >= 0 && Together(stream, k, j); passed++)
                {
                    start = EntryEnding(stream, k, group.Posing);
                    if (start >= 0 || !(group["to"].Has(stream[k]) || group["being"].Has(stream[k]) || group["prepositions"].Has(stream[k])))
                    {
                        break;
                    }
                    k--;
                }
                if (start < 0)
                {
                    return false;
                }
                j = start + 1;
                continue;
            }
            if (group["announcing"].Has(token))
            {
                announced = true;
            }
            var before = j > 0 && !token.BreakBefore ? stream[j - 1] : null;
            // Somebody who pretends is a hostile one: "someone pretending to be from PayEase"
            var pretender = group["neutral"].Has(token) && Together(stream, j, j + 1) && EntryAt(stream, j + 1, group.Posing) >= 0;
            if (group["hostile"].Has(token) || pretender)
            {
                if (AsksWith(group, stream, j, ask))
                {
                    return true;
                }
                continue;
            }
            // "they", "it" directly after a condition are whoever it may be: "if they ask for your PIN, …"
            var whoever = group["thirdPerson"].Has(token) && before is not null && !token.CommaBefore && EntryEnding(stream, j - 1, group.Conditions) >= 0;
            if (!whoever)
            {
                if (!group["neutral"].Has(token))
                {
                    continue;
                }
                // Right after a verb of its own group, or after the hostile one, it is a verb, and who asks stands further
                // left. After a word of `to` it is what the verb is about
                if (before is not null && ((group["auxiliaries"].Has(before) && !group["to"].Has(before)) || group["hostile"].Has(before)))
                {
                    continue;
                }
                // Right after a verb of reaching somebody it is what somebody sends, and who sends it stands further left
                if (before is not null && group["reaching"].Has(before))
                {
                    continue;
                }
                // The sender's own: "our caller", "this message"
                if (before is not null && (group["firstPerson"].Has(before) || group["demonstratives"].Has(before)))
                {
                    return false;
                }
            }
            // Somebody will ask: an announcement, whatever is said around it
            if (announced)
            {
                return false;
            }
            if (!whoever && WarnedBefore(group, stream, j))
            {
                return true;
            }
            // A question about somebody's request speaks of whoever asks, like a condition
            var general = whoever || group["askingForms"].Has(stream[ask]) || group["relatives"].Has(TokenAt(stream, ask - 1)) || stream[ask].Question || ConditionBefore(group, stream, j);
            return general && WarnedAfter(group, stream, secretEnd);
        }
        return false;
    }

    /// <summary>True when the request says what the reader needs, and so asks nothing ("you'll need your PIN to pay").</summary>
    private static bool ReadersOwn(RequestGroup group, List<Token> stream, int at, List<(int From, int To)> words)
    {
        var own = false;
        foreach (var (from, to) in words)
        {
            for (var j = from; j < to; j++)
            {
                if (group["own"].Has(stream[j]))
                {
                    own = true;
                }
            }
        }
        if (!own)
        {
            return false;
        }
        var i = at - 1;
        while (i >= 0 && !stream[i + 1].BreakBefore && !stream[i + 1].CommaBefore && group["auxiliaries"].Has(stream[i]))
        {
            i--;
        }
        if (i < 0 || stream[i + 1].BreakBefore || stream[i + 1].CommaBefore || !group["secondPerson"].Has(stream[i]))
        {
            return false;
        }
        // The reader must start its clause: the one who needs, not the one somebody calls
        var reader = stream[i];
        if (i == 0 || reader.BreakBefore || reader.CommaBefore)
        {
            return true;
        }
        var before = stream[i - 1];
        if (group["subordinators"].Has(before))
        {
            return true;
        }
        foreach (var condition in group.Conditions)
        {
            if (StrictAt(stream, i - condition.Bares.Count, condition))
            {
                return true;
            }
        }
        return (group["openers"].Has(before) || group["conjunctions"].Has(before)) && (i == 1 || before.BreakBefore || before.CommaBefore);
    }

    private sealed class Found(string value, bool excused, int reading)
    {
        public string Value { get; } = value;

        public bool Excused { get; set; } = excused;

        /// <summary>The reading that found it first, and alone decides whether it is excused.</summary>
        public int Reading { get; } = reading;
    }

    private sealed class SecretAt(int end, string written, string? marked)
    {
        public int End { get; } = end;

        public string Written { get; } = written;

        public string? Marked { get; } = marked;
    }

    /// <summary>
    /// The requests for secrets in a text: a request word followed, within a few words and inside one sentence part, by
    /// a secret word; unless the request is negated, is someone else's reported in a warning, says what the reader needs,
    /// or stands inside an allowed phrase. Each is returned once, as <c>&lt;request word&gt; … &lt;secret word&gt;</c>.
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
        // Each request found, by the order it is read in and where its words stand there. The first reading that finds a
        // request decides whether it is excused, and what a later reading makes of it changes nothing
        var found = new Dictionary<string, Found>(StringComparer.Ordinal);
        var order = new List<Found>();
        var places = PlacesOf(prepared, streams, list);
        const string Ellipsis = " … ";
        for (var index = 0; index < streams.Count; index++)
        {
            var stream = streams[index];
            var family = prepared.Families[index];
            void Note(string key, string written, bool isExcused)
            {
                if (!found.TryGetValue(key, out var earlier))
                {
                    var made = new Found(written, isExcused, index);
                    found[key] = made;
                    order.Add(made);
                }
                else if (isExcused && earlier.Reading == index)
                {
                    earlier.Excused = true;
                }
            }
            string Place(int at) => stream[at].Offset.ToString(System.Globalization.CultureInfo.InvariantCulture);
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
            var covered = places(family);
            // A value a phone fills in is not signed and may be any few words: it is read as a word that asks. Nothing
            // excuses it but an allowed phrase
            for (var at = 0; at < stream.Count; at++)
            {
                var name = stream[at].Placeholder;
                if (name is null || !(Data.PlaceholderValues.TryGetValue(name, out var value) && value.Words))
                {
                    continue;
                }
                for (var start = at + 1; start <= at + 1 + Data.RequestReach && start < stream.Count; start++)
                {
                    if (stream[start].BreakBefore)
                    {
                        break;
                    }
                    if (!secretsAt.TryGetValue(start, out var secret))
                    {
                        continue;
                    }
                    Note(family + ":" + Place(at) + ":value", "{" + name + "}" + Ellipsis + secret.Written, Inside(stream, at, secret.End, covered));
                    break;
                }
            }
            // The words as the excuses read them: with a comma wherever a pause stands. A request is found across a dash, a
            // colon or an ellipsis ("Enter your - PIN"); an excuse is not carried across one ("We never will - enter your PIN")
            var paused = stream.Any(token => token.PauseBefore && !token.CommaBefore);
            var view = paused ? stream.Select(token => token.PauseBefore && !token.CommaBefore ? WithComma(token) : token).ToList() : stream;
            foreach (RequestGroup group in rules.Groups)
            {
                var requests = RequestsOf(group, stream);
                // The request entries that the excuses speak of, found in those words
                Requests? viewed = null;
                Requests Context() => viewed ??= paused ? RequestsOf(group, view) : requests;
                // `at` is where the request starts, `words` the words of its entry (for a request that follows its secret:
                // of the secret, and the reader's own need is then no excuse), `to` the end of everything it is made of
                // An excuse holds only when it holds both ways: with a comma read at every pause, and with a space read
                // there. So a pause carries no excuse across it, and gives none either
                bool Both(Func<List<Token>, Requests, bool> holds) => holds(view, Context()) && (!paused || holds(stream, requests));
                bool Excused(int at, List<(int From, int To)> words, int to, bool entry) =>
                    Inside(stream, at, to, covered) ||
                    (!stream[at].Question && Both((read, found) => Negated(group, read, at, found))) ||
                    Both((read, _) => Reported(group, read, at, words, to)) ||
                    (entry && Both((read, _) => ReadersOwn(group, read, at, words)));
                for (var at = 0; at < stream.Count; at++)
                {
                    var bestEnd = requests.Ends[at];
                    var best = requests.Found[at];
                    if (best is null)
                    {
                        continue;
                    }
                    // An entry that a placeholder stands in for a word of is the same request as the placeholder's own
                    var known = false;
                    for (var j = at; j < bestEnd && !known; j++)
                    {
                        known = stream[j].Placeholder is not null && found.TryGetValue(family + ":" + Place(j) + ":value", out var own) && !own.Excused;
                    }
                    if (known)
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
                        Note(family + ":" + Place(at) + ":" + Place(start), best.Written + Ellipsis + secret.Written, Excused(at, requests.Pieces[at] ?? [(at, bestEnd)], secret.End, true));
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
                        Note(family + ":" + Place(start) + ":after", secret.Written + Ellipsis + matched.Written, Excused(start, [(start, secret.End)], end, false));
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
        if (value.Length == 0 || value.Length > 18)
        {
            return false;
        }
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

    /// <summary><c>8:00</c>, <c>08:00</c>, <c>23:59:59</c>: an hour, then minutes, then perhaps seconds, joined by colons.</summary>
    private static bool IsTime(List<string> groups, List<string> separators)
    {
        if (groups.Count != 2 && groups.Count != 3)
        {
            return false;
        }
        var hour = groups[0];
        if (hour.Length > 2 || !InRange(hour, 0, 23))
        {
            return false;
        }
        return groups.Skip(1).All(group => group.Length == 2 && InRange(group, 0, 59)) && separators.All(separator => separator == ":");
    }

    /// <summary>A date, a time, or two of them side by side.</summary>
    private static bool IsDatesAndTimes(List<string> groups, List<string> separators)
    {
        bool Piece(int from, int to) =>
            IsDate(groups.GetRange(from, to - from)) || IsTime(groups.GetRange(from, to - from), separators.Skip(from).Take(Math.Max(0, to - 1 - from)).ToList());
        foreach (var first in new[] { 2, 3 })
        {
            if (first > groups.Count || !Piece(0, first))
            {
                continue;
            }
            if (first == groups.Count)
            {
                return true;
            }
            var rest = groups.Count - first;
            if ((rest == 2 || rest == 3) && Piece(first, groups.Count))
            {
                return true;
            }
        }
        return false;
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

    /// <summary>The most digits a count or an amount holds before its decimal part.</summary>
    private const int MaxAmountDigits = 9;

    private static bool CommaGrouped(List<string> groups, List<string> separators)
    {
        var whole = WholePart(groups, separators);
        return string.Concat(whole.Groups).Length <= MaxAmountDigits && Grouped(whole.Groups, whole.Separators, [","]);
    }

    private static bool LooksLikeAmount(List<string> groups, List<string> separators)
    {
        var whole = WholePart(groups, separators);
        var first = whole.Groups[0];
        if (string.Concat(whole.Groups).Length > MaxAmountDigits)
        {
            return false;
        }
        if (whole.Groups.Count == 1)
        {
            return first == "0" || !first.StartsWith("0", StringComparison.Ordinal);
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
    /// The contact details in a text, in the order found, each kind and value once: in the text as it was sent, then as a
    /// screen shows it to an eye that reads from the left.
    /// </summary>
    public static List<ContactFinding> ContactDetails(string text, ContactAllowances allow) => ContactDetails(Prepare(text), allow);

    internal static List<ContactFinding> ContactDetails(PreparedText prepared, ContactAllowances allow)
    {
        var found = new List<ContactFinding>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        void Add(string kind, string item)
        {
            if (seen.Add(kind + "\n" + item))
            {
                found.Add(new ContactFinding(kind, item));
            }
        }
        ContactsIn(prepared.Folded, allow, Add);
        foreach (var folded in OrdersOf(prepared).FromLeft)
        {
            ContactsIn(folded, allow, Add);
        }
        return found;
    }

    private static readonly ContactAllowances NothingAllowed = MakeContactAllowances([], []);

    /// <summary>True when the text as it stands (not the other orders of a right-to-left text) holds a web address.</summary>
    internal static bool HoldsWebAddress(string text)
    {
        if (text.Length == 0)
        {
            return false;
        }
        var found = false;
        ContactsIn(Fold(text), NothingAllowed, (kind, _) => found |= kind == "web_address");
        return found;
    }

    /// <summary>The text folded, without its marks, and with a space for every character that still isn't ASCII.</summary>
    internal static string AsciiOnly(string text)
    {
        var output = new System.Text.StringBuilder(text.Length);
        foreach (var c in WithoutMarks(Fold(text)))
        {
            output.Append(c < 0x80 ? c : ' ');
        }
        return output.ToString();
    }

    /// <summary>The contact details of one folded text.</summary>
    private static void ContactsIn(string folded, ContactAllowances allow, Action<string, string> add)
    {
        var chars = Js.Chars(WithoutMarks(folded));
        var length = chars.Count;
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
        bool IsTaken(int at) => at >= 0 && at < length && taken[at];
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
        bool IsSpace(string c) => Data.Spaces.Contains(c) || Data.LineBreaks.Contains(c);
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
                add("email_address", item);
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
                    add("web_address", Slice(chars, start, end));
                }
                i = end;
                continue;
            }
            // A dot before it hides nothing: ".evil.com" is looked at like "evil.com"
            if (!IsLabel(chars[i]) || IsLabel(before) || before == "@")
            {
                continue;
            }
            var host = Host(i);
            var lastLabel = host.Labels[host.Labels.Count - 1];
            var second = host.Labels.Count >= 2 ? host.Labels[host.Labels.Count - 2] : null;
            var path = At(chars, host.End) == "/";
            // "5.am" and "10.pm" are times of day, and the only numbers before a top-level domain that are no address
            var hour = host.Labels.Count == 2 && second is not null && second.Length is >= 1 and <= 2 && second.All(c => c >= '0' && c <= '9') && lastLabel is "am" or "pm";
            var isAddress = host.Labels.Count >= 2 && !hour && !IsLabel(At(chars, host.End)) && (host.Labels[0] == "www" || Tlds.Contains(lastLabel));
            if (isAddress)
            {
                var end = path ? UntilSpace(host.End) : host.End;
                Take(i, end);
                if (!HostAllowed(string.Join(".", host.Labels), allow))
                {
                    add("web_address", Slice(chars, i, end));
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
                add("social_handle", item);
            }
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

        // Dial codes: *123#, *123*4*5#, #123#, with spaces or without, and with letters read as digits
        int PastSpaces(int from)
        {
            var at = from;
            while (At(chars, at) is { } c && Data.Spaces.Contains(c))
            {
                at++;
            }
            return at;
        }
        for (var i = 0; i < length; i++)
        {
            if ((chars[i] != "*" && chars[i] != "#") || taken[i])
            {
                continue;
            }
            var at = i;
            var spaced = false;
            while (true)
            {
                var from = PastSpaces(at + 1);
                var to = from;
                while (IsDigit(At(digits, to)))
                {
                    to++;
                }
                var sign = PastSpaces(to);
                if (to == from || (At(chars, sign) != "*" && At(chars, sign) != "#"))
                {
                    break;
                }
                if (from != at + 1 || sign != to)
                {
                    spaced = true;
                }
                at = sign;
            }
            // A code ends with "#". Written with spaces, it is one only when no letter or digit follows it
            if (at == i || At(chars, at) != "#" || (spaced && IsAsciiWord(At(chars, at + 1))))
            {
                continue;
            }
            var item = Slice(chars, i, at + 1);
            Take(i, at + 1);
            if (!AllowedText(item))
            {
                add("ussd_code", item);
            }
            i = at;
        }

        // Where a placeholder starts, with its end and the digits its value can bring
        var filled = new Dictionary<int, (int End, int Digits)>();
        for (var i = 0; i < length; i++)
        {
            var placeholder = chars[i] == "{" ? PlaceholderAt(chars, i) : null;
            if (placeholder is not { } p)
            {
                continue;
            }
            var brings = Data.PlaceholderValues.TryGetValue(p.Name, out var value) ? value.Digits : 0;
            if (brings > 0)
            {
                filled[i] = (p.End, brings);
            }
            i = p.End - 1;
        }

        // Phone and account numbers: 7 or more digits, alone or in groups
        // Between two groups of a number a paragraph separator is a sign like any other, not a line break: a screen that
        // draws nothing for it shows the groups together
        bool IsLineBreak(string? c) => c is not null && c != Paragraph && Data.LineBreaks.Contains(c);
        void Report(int from, int end, List<string> groups, List<string> separators, bool plus, bool brackets, List<int> brought)
        {
            var all = string.Concat(groups);
            var values = brought.Sum();
            if (all.Length + values < 7)
            {
                return;
            }
            for (var j = from; j < end; j++)
            {
                if (IsTaken(j))
                {
                    return;
                }
            }
            if (values > 0)
            {
                // A number that a value is part of: no shape excuses it. A placeholder by itself is no number, nor are
                // two groups that are each a name or a year
                var pair = groups.Count == 2 && groups.Select((group, index) => brought[index] > 0 ? brought[index] <= 4 : group.Length == 4 && InRange(group, 1900, 2100)).All(x => x);
                if (groups.Count >= 2 && !pair)
                {
                    add("phone_or_account_number", Slice(chars, from, end));
                }
                return;
            }
            if (!plus && !brackets)
            {
                if (CommaGrouped(groups, separators) || IsDatesAndTimes(groups, separators))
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
            add("phone_or_account_number", Slice(chars, from, end));
        }
        for (var i = 0; i < length; i++)
        {
            if (!filled.ContainsKey(i) && (!IsDigit(digits[i]) || IsDigit(At(digits, i - 1))))
            {
                continue;
            }
            var plus = At(chars, i - 1) == "+";
            var groups = new List<string>();
            var starts = new List<int>();
            var ends = new List<int>();
            var separators = new List<string>();
            var lineBreakAfter = new List<bool>();
            var bracketAfter = new List<bool>();
            var valuesOf = new List<int>();
            var values = 0;
            var at = i;
            while (true)
            {
                var start = at;
                var isValue = filled.TryGetValue(at, out var value);
                if (isValue)
                {
                    at = value.End;
                    groups.Add(string.Empty);
                    valuesOf.Add(value.Digits);
                    values += value.Digits;
                }
                else
                {
                    while (IsDigit(At(digits, at)))
                    {
                        at++;
                    }
                    groups.Add(Slice(digits, start, at));
                    valuesOf.Add(0);
                }
                starts.Add(start);
                ends.Add(at);
                // What may stand between two groups: any run of spaces, at most one line break, and at most NumberSigns
                // other characters that are no letters, no digits and no currency signs. A letter that is drawn as a dash
                // or a dot is a sign here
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
                    if ((IsWordChar(c) && !Data.NumberDashes.Contains(c)) || Data.CurrencySigns.Contains(c) || filled.ContainsKey(next) || others == Data.NumberSigns)
                    {
                        break;
                    }
                    others++;
                }
                // A placeholder stands for digits: it joins the group next to it with or without anything between them
                var touching = isValue || filled.ContainsKey(next);
                if ((next == at && !touching) || breaks > 1 || !(IsDigit(At(digits, next)) || filled.ContainsKey(next)))
                {
                    break;
                }
                var between = Slice(chars, at, next);
                bracketAfter.Add(between.IndexOf('(') >= 0 || between.IndexOf(')') >= 0);
                // One separator character is itself; a run of spaces and line breaks is a space; anything else is kept whole
                separators.Add(between.Length == 1 && !IsLineBreak(between)
                    ? between
                    : Js.Chars(between).All(item => Data.Spaces.Contains(item) || IsLineBreak(item)) ? " " : between);
                lineBreakAfter.Add(breaks > 0);
                at = next;
            }
            var numberFrom = plus ? i - 1 : i;
            var last = ends[ends.Count - 1];
            i = last - 1;
            var total = string.Concat(groups).Length + values;
            if (total >= 10 || !lineBreakAfter.Contains(true))
            {
                Report(numberFrom, last, groups, separators, plus, bracketAfter.Contains(true), valuesOf);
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
                // A "+" directly before a line's first group belongs to that line's part, as it does to a number
                var partStart = starts[first];
                var partPlus = first == 0 ? plus : At(chars, partStart - 1) == "+";
                Report(partPlus ? partStart - 1 : partStart, ends[j], groups.GetRange(first, j + 1 - first), separators.GetRange(first, j - first), partPlus, bracketAfter.GetRange(first, j - first).Contains(true), valuesOf.GetRange(first, j + 1 - first));
                first = j + 1;
            }
        }
    }

    private static bool TwoOrMoreLetters(string text) => text.Length >= 2 && text.All(c => c >= 'a' && c <= 'z');

    /// <summary>True when the number stands right after or right before a currency sign or word, with at most one space between.</summary>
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

    /// <summary>
    /// The placeholders of a folded text that are joined to what stands next to them, each once, in the order found. A
    /// placeholder must be a word of its own.
    /// </summary>
    public static List<string> JoinedPlaceholders(string folded)
    {
        var chars = Js.Chars(folded);
        var output = new List<string>();
        var ends = new HashSet<int>();
        var starts = new List<(int Start, int End, string Name)>();
        var startSet = new HashSet<int>();
        for (var i = 0; i < chars.Count; i++)
        {
            var placeholder = chars[i] == "{" ? PlaceholderAt(chars, i) : null;
            if (placeholder is not { } p)
            {
                continue;
            }
            starts.Add((i, p.End, p.Name));
            startSet.Add(i);
            ends.Add(p.End);
            i = p.End - 1;
        }
        // A letter, a digit or a mark of any script; or the brace of another placeholder
        bool Word(int at) => IsWordChar(At(chars, at)) || (at >= 0 && ends.Contains(at + 1)) || startSet.Contains(at);
        bool Sign(int at) => At(chars, at) is { } c && Data.PlaceholderSigns.Contains(c);
        bool Currency(int from, int to, bool prefix)
        {
            var text = Slice(chars, from, to);
            return Data.CurrencyWords.Contains(text) || (prefix && Data.CurrencyPrefixes.Contains(text));
        }
        foreach (var (start, end, name) in starts)
        {
            var joined = false;
            // Before it
            if (Word(start - 1))
            {
                // A currency word may stand directly before an amount: "NGN{reward_amount}"
                var from = start - 1;
                while (IsLetter(At(chars, from - 1)))
                {
                    from--;
                }
                joined = !(name == "reward_amount" && IsLetter(At(chars, start - 1)) && !Word(from - 1) && Currency(from, start, true));
            }
            else if (Sign(start - 1))
            {
                var from = start - 1;
                var hard = false;
                while (Sign(from))
                {
                    if (!Data.PlaceholderSoftSigns.Contains(chars[from]))
                    {
                        hard = true;
                    }
                    from--;
                }
                joined = hard || Word(from);
            }
            // After it
            if (!joined && Word(end))
            {
                var to = end;
                while (IsLetter(At(chars, to)))
                {
                    to++;
                }
                joined = !(name == "reward_amount" && IsLetter(At(chars, end)) && !Word(to) && Currency(end, to, false));
            }
            else if (!joined && Sign(end))
            {
                var to = end;
                var hard = false;
                while (Sign(to))
                {
                    if (!Data.PlaceholderSoftSigns.Contains(chars[to]))
                    {
                        hard = true;
                    }
                    to++;
                }
                joined = hard || Word(to);
            }
            if (joined && !output.Contains(name))
            {
                output.Add(name);
            }
        }
        return output;
    }

    /// <summary>A text as a phone shows it when some of its placeholders have no value: each replaced by its fallback text, in one pass.</summary>
    public static string WithFallbacks(string value, IReadOnlyDictionary<string, string> fallbacks)
    {
        var chars = Js.Chars(value);
        var output = new StringBuilder(value.Length);
        for (var i = 0; i < chars.Count; i++)
        {
            var placeholder = chars[i] == "{" ? PlaceholderAt(chars, i) : null;
            if (placeholder is { } p && fallbacks.TryGetValue(p.Name, out var filled))
            {
                output.Append(filled);
                i = p.End - 1;
            }
            else
            {
                output.Append(chars[i]);
            }
        }
        return output.ToString();
    }

    private static bool AsciiWordText(string text, bool spaces) => text.Length > 0 && text.All(c => (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || (spaces && c == ' '));

    /// <summary>The built-in request words of one word as a phone compares them, in every language.</summary>
    public static List<string> ValueRequestWords()
    {
        var output = new List<string>();
        foreach (var language in Data.RequestLanguages)
        {
            if (!Data.RequestWordsByLanguage.TryGetValue(language, out var words))
            {
                continue;
            }
            foreach (var item in Entries(words["requests"].Concat(words["after"])))
            {
                var word = item.Keys[0];
                // A word that an app's tables don't hold yet is left out, by the word as it is written in its list
                if (item.Kind == Kind.Loose && item.Keys.Count == 1 && AsciiWordText(word, false) && !Data.ValueHeldWords.Contains(item.Bares[0]) && !output.Contains(word))
                {
                    output.Add(word);
                }
            }
        }
        return output;
    }

    /// <summary>The contact words as a phone compares them.</summary>
    public static List<string> ValueContactWords()
    {
        var output = new List<string>();
        foreach (var item in Entries(Data.ValueContactWords))
        {
            var word = item.Keys[0];
            if (item.Keys.Count == 1 && !output.Contains(word))
            {
                output.Add(word);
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
                if (item.Kind != Kind.Unspaced && AsciiWordText(words, true) && !Data.ValueHeldWords.Contains(string.Join(" ", item.Bares)) && !output.Contains(words))
                {
                    output.Add(words);
                }
            }
        }
        return output;
    }
}
