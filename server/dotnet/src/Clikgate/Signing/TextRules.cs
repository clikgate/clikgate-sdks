using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace Clikgate.Signing;

/// <summary>A contact detail found in a text.</summary>
public sealed record ContactFinding(string Kind, string Value);

/// <summary>
/// The text rules: folding a text so look-alikes, case and digits of any script compare as one thing, then finding
/// requests for secrets, blocked words and contact details in it. Every step uses the fixed tables of <c>data.json</c>,
/// so every port gives the same answer for the same text.
/// </summary>
public static class TextRules
{
    private static TextData Data => TextData.Instance;

    private static int DigitValue(int codePoint)
    {
        var zeros = Data.DigitZeros;
        int low = 0, high = zeros.Length - 1;
        while (low <= high)
        {
            var middle = (low + high) >> 1;
            var zero = zeros[middle];
            if (codePoint < zero)
            {
                high = middle - 1;
            }
            else if (codePoint > zero + 9)
            {
                low = middle + 1;
            }
            else
            {
                return codePoint - zero;
            }
        }
        return -1;
    }

    private static string Lookalikes(string text)
    {
        var output = new StringBuilder();
        foreach (var c in Js.Chars(text))
        {
            output.Append(Data.Lookalikes.TryGetValue(c, out var replaced) ? replaced : c);
        }
        return output.ToString();
    }

    private static string Nfkd(string text)
    {
        try
        {
            return text.Normalize(NormalizationForm.FormKD);
        }
        catch (ArgumentException)
        {
            return text;
        }
    }

    /// <summary>Folds a text for matching (look-alikes, NFKD, look-alikes again, invisible characters out, lowercase in the listed blocks, digits of any script to 0-9).</summary>
    public static string Fold(string text)
    {
        var decomposed = Lookalikes(Nfkd(Lookalikes(text)));
        var output = new StringBuilder();
        foreach (var c in Js.Chars(decomposed))
        {
            var codePoint = Js.CodePoint(c);
            if (TextData.InRanges(codePoint, Data.Ignorable))
            {
                continue;
            }
            var digit = DigitValue(codePoint);
            if (digit >= 0)
            {
                output.Append((char)('0' + digit));
                continue;
            }
            if (TextData.InRanges(codePoint, Data.Lowercase) && c.Length == 1)
            {
                output.Append(char.ToLowerInvariant(c[0]));
                continue;
            }
            output.Append(c);
        }
        return output.ToString();
    }

    private static bool IsAsciiWord(string? c) => c is { Length: 1 } && ((c[0] >= 'a' && c[0] <= 'z') || (c[0] >= '0' && c[0] <= '9'));

    private static bool IsDigit(string? c) => c is { Length: 1 } && c[0] >= '0' && c[0] <= '9';

    private static bool IsLetter(string? c) => c is { Length: 1 } && c[0] >= 'a' && c[0] <= 'z';

    private static bool IsWordChar(string c)
    {
        var codePoint = Js.CodePoint(c);
        return codePoint < 0x80 ? IsAsciiWord(c) : !TextData.InRanges(codePoint, Data.Separators);
    }

    private static string StripMarks(string text)
    {
        var output = new StringBuilder();
        foreach (var c in Js.Chars(text))
        {
            if (!TextData.InRanges(Js.CodePoint(c), Data.Marks))
            {
                output.Append(c);
            }
        }
        return output.ToString();
    }

    private static List<string> StripMarks(List<string> words) => words.Select(StripMarks).ToList();

    private sealed class Token(string text, int from, int to, bool breakBefore, bool commaBefore, bool question)
    {
        public string Text { get; } = text;

        public int From { get; } = from;

        public int To { get; } = to;

        public bool BreakBefore { get; } = breakBefore;

        public bool CommaBefore { get; } = commaBefore;

        public bool Question { get; set; } = question;
    }

    private static string? At(List<string> chars, int index) => index >= 0 && index < chars.Count ? chars[index] : null;

    private static Token? TokenAt(List<Token> stream, int index) => index >= 0 && index < stream.Count ? stream[index] : null;

    private static List<Token> Tokens(string folded)
    {
        var chars = Js.Chars(folded);
        var output = new List<Token>();
        var current = new StringBuilder();
        bool pendingBreak = false, pendingComma = false;
        var clauseStart = 0;
        for (var i = 0; i <= chars.Count; i++)
        {
            var last = i == chars.Count;
            var c = last ? string.Empty : chars[i];
            if (!last)
            {
                if (IsWordChar(c))
                {
                    current.Append(c);
                    continue;
                }
                if ((c == "@" || c == "$") && IsAsciiWord(At(chars, i - 1)))
                {
                    var end = i;
                    while (At(chars, end) is "@" or "$")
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
            }
            if (current.Length > 0)
            {
                if (pendingBreak)
                {
                    clauseStart = output.Count;
                }
                output.Add(new Token(current.ToString(), output.Count, output.Count + 1, pendingBreak, pendingComma, false));
                current.Clear();
                pendingBreak = false;
                pendingComma = false;
            }
            if (last)
            {
                break;
            }
            if (Data.ClauseEnds.Contains(c) || (c == "." && !(IsDigit(At(chars, i - 1)) && IsDigit(At(chars, i + 1)))))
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
        return output;
    }

    private static List<Token> Joined(List<Token> plain)
    {
        var output = new List<Token>();
        var run = new List<Token>();
        void Flush()
        {
            if (run.Count >= 2)
            {
                var first = run[0];
                output.Add(new Token(string.Concat(run.Select(t => t.Text)), first.From, run[run.Count - 1].To, first.BreakBefore, first.CommaBefore, first.Question));
            }
            else
            {
                output.AddRange(run);
            }
            run.Clear();
        }
        foreach (var token in plain)
        {
            if (Js.CodePoints(token.Text) == 1 && IsAsciiWord(token.Text))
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
        return output;
    }

    private static string Leet(string word)
    {
        var output = new StringBuilder();
        foreach (var c in Js.Chars(word))
        {
            output.Append(Data.Leet.TryGetValue(c, out var replaced) ? replaced : c);
        }
        return output.ToString();
    }

    private static readonly Regex PlainWord = new("^[a-z0-9]+\\z", RegexOptions.CultureInvariant);

    internal enum Kind
    {
        Plain,
        Loose,
        Exact,
        Unspaced,
    }

    internal sealed class Entry(string written, Kind kind, List<string> words, string run)
    {
        public string Written { get; } = written;

        public Kind Kind { get; } = kind;

        public List<string> Words { get; } = words;

        public string Run { get; } = run;
    }

    private static Entry? MakeEntry(string written)
    {
        var exact = written.StartsWith("=", StringComparison.Ordinal);
        var shown = exact ? written.Substring(1) : written;
        var folded = Fold(shown);
        var words = Tokens(folded).Select(t => t.Text).ToList();
        if (words.Count == 0)
        {
            return null;
        }
        if (exact)
        {
            return new Entry(shown, Kind.Exact, words, string.Empty);
        }
        if (Js.Chars(folded).Any(c => TextData.InRanges(Js.CodePoint(c), Data.UnspacedScripts)))
        {
            return new Entry(shown, Kind.Unspaced, words, string.Concat(words));
        }
        if (words.All(w => PlainWord.IsMatch(w)))
        {
            return new Entry(shown, Kind.Plain, words, string.Empty);
        }
        return new Entry(shown, Kind.Loose, StripMarks(words), string.Empty);
    }

    private static List<Entry> Entries(IEnumerable<string> items)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var output = new List<Entry>();
        foreach (var item in items)
        {
            var prepared = MakeEntry(item);
            if (prepared is not null && seen.Add(prepared.Kind + ":" + string.Join(" ", prepared.Words)))
            {
                output.Add(prepared);
            }
        }
        return output;
    }

    private static bool SameWord(Kind kind, string textWord, string entryWord) => kind switch
    {
        Kind.Loose => StripMarks(textWord) == entryWord,
        Kind.Exact => textWord == entryWord,
        // A plain entry matches only a plain word: Yoruba "pín" (share) keeps its tone mark and isn't "pin"
        _ => textWord == entryWord || Leet(textWord) == entryWord,
    };

    private static bool WordsAt(List<Token> stream, Kind kind, List<string> words, int at)
    {
        if (at < 0 || at + words.Count > stream.Count)
        {
            return false;
        }
        for (var j = 0; j < words.Count; j++)
        {
            var token = stream[at + j];
            if ((j > 0 && token.BreakBefore) || !SameWord(kind, token.Text, words[j]))
            {
                return false;
            }
        }
        return true;
    }

    private static List<(int From, int To)> Occurrences(List<Token> stream, Kind kind, List<string> words)
    {
        var found = new List<(int, int)>();
        for (var i = 0; i + words.Count <= stream.Count; i++)
        {
            if (WordsAt(stream, kind, words, i))
            {
                found.Add((stream[i].From, stream[i + words.Count - 1].To));
            }
        }
        return found;
    }

    /// <summary>A prepared word list: the organisation's blocked words and allowed phrases.</summary>
    public sealed class WordList
    {
        internal WordList(List<Entry> blocked, List<Entry> allowed)
        {
            Blocked = blocked;
            Allowed = allowed;
        }

        internal List<Entry> Blocked { get; }

        internal List<Entry> Allowed { get; }
    }

    /// <summary>Prepares the blocked words and the allowed phrases.</summary>
    public static WordList MakeWordList(IEnumerable<string> blocked, IEnumerable<string> allowedPhrases)
    {
        // Allowed phrases always match loosely: with or without accents, never through digits read as letters
        var allowed = Entries(allowedPhrases).Select(item => item.Kind == Kind.Unspaced ? item : new Entry(item.Written, Kind.Loose, StripMarks(item.Words), item.Run)).ToList();
        return new WordList(Entries(blocked), allowed);
    }

    private static List<(int From, int To)> AllowedRanges(List<List<Token>> streams, WordList list)
    {
        var covered = new List<(int, int)>();
        foreach (var phrase in list.Allowed)
        {
            if (phrase.Kind == Kind.Unspaced)
            {
                continue;
            }
            foreach (var stream in streams)
            {
                covered.AddRange(Occurrences(stream, Kind.Loose, phrase.Words));
            }
        }
        return covered;
    }

    private static bool Inside(int from, int to, List<(int From, int To)> covered) => covered.Any(r => from >= r.From && to <= r.To);

    /// <summary>The blocked words in a text, as written in the list, in the list's order.</summary>
    public static List<string> BlockedWords(string text, WordList list)
    {
        if (list.Blocked.Count == 0)
        {
            return [];
        }
        var plain = Tokens(Fold(text));
        var streams = new List<List<Token>> { plain, Joined(plain) };
        var covered = AllowedRanges(streams, list);
        var run = string.Concat(plain.Select(t => t.Text));
        foreach (var phrase in list.Allowed)
        {
            if (phrase.Kind == Kind.Unspaced)
            {
                run = run.Replace(phrase.Run, " ");
            }
        }
        var output = new List<string>();
        foreach (var item in list.Blocked)
        {
            var hit = item.Kind == Kind.Unspaced
                ? run.IndexOf(item.Run, StringComparison.Ordinal) >= 0
                : streams.Any(stream => Occurrences(stream, item.Kind, item.Words).Any(r => !Inside(r.From, r.To, covered)));
            if (hit)
            {
                output.Add(item.Written);
            }
        }
        return output;
    }

    // REQUESTS FOR SECRETS

    private sealed class RequestPattern(string written, Kind kind, List<List<string>> parts)
    {
        public string Written { get; } = written;

        public Kind Kind { get; } = kind;

        public List<List<string>> Parts { get; } = parts;
    }

    private static RequestPattern? Pattern(string written)
    {
        var exact = written.StartsWith("=", StringComparison.Ordinal);
        var body = exact ? written.Substring(1) : written;
        var parts = new List<Entry>();
        foreach (var piece in Js.Split(body, "..."))
        {
            var prepared = MakeEntry((exact ? "=" : string.Empty) + Js.Trim(piece));
            if (prepared is null || prepared.Kind == Kind.Unspaced)
            {
                return null;
            }
            parts.Add(prepared);
        }
        if (parts.Count == 0)
        {
            return null;
        }
        var kind = exact ? Kind.Exact : parts.All(p => p.Kind == Kind.Plain) ? Kind.Plain : Kind.Loose;
        return new RequestPattern(exact ? written.Substring(1) : written, kind, parts.Select(p => kind == Kind.Loose ? StripMarks(p.Words) : p.Words).ToList());
    }

    private static int PatternEnd(List<Token> stream, RequestPattern item, int at)
    {
        var end = at;
        for (var index = 0; index < item.Parts.Count; index++)
        {
            var words = item.Parts[index];
            var found = -1;
            for (var gap = 0; gap <= (index == 0 ? 0 : Data.RequestGap); gap++)
            {
                var start = end + gap;
                if (index > 0)
                {
                    var token = TokenAt(stream, start);
                    if (token is null || token.BreakBefore)
                    {
                        break;
                    }
                }
                if (WordsAt(stream, item.Kind, words, start))
                {
                    found = start + words.Count;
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
        public RequestGroup(List<RequestPattern> requests, TextData.RequestWords words)
        {
            Requests = requests;
            RequestWords = requests.SelectMany(item => item.Parts.SelectMany(part => part.Select(word => (item.Kind, word)))).ToList();
            After = Entries(words.After);
            Negations = Entries(words.Negations);
            Bridges = Entries(words.Bridges);
            VoidBefore = Entries(words.VoidBefore);
            Ask = Entries(words.Ask);
            Objects = Entries(words.Objects);
            To = Entries(words.To);
            ThirdParty = Entries(words.ThirdParty);
            FirstPerson = Entries(words.FirstPerson);
        }

        public List<RequestPattern> Requests { get; }

        public List<(Kind Kind, string Word)> RequestWords { get; }

        public List<Entry> After { get; }

        public List<Entry> Negations { get; }

        public List<Entry> Bridges { get; }

        public List<Entry> VoidBefore { get; }

        public List<Entry> Ask { get; }

        public List<Entry> Objects { get; }

        public List<Entry> To { get; }

        public List<Entry> ThirdParty { get; }

        public List<Entry> FirstPerson { get; }
    }

    /// <summary>The prepared rule against requests for secrets.</summary>
    public sealed class SecretRequestRules
    {
        internal SecretRequestRules(List<object> groups, List<Entry> secrets)
        {
            Groups = groups;
            Secrets = secrets;
        }

        internal List<object> Groups { get; }

        internal List<Entry> Secrets { get; }
    }

    /// <summary>Prepares the rule: the built-in lists of <paramref name="languages"/> plus the organisation's own words.</summary>
    public static SecretRequestRules MakeSecretRequestRules(IEnumerable<string> languages, IEnumerable<string> extraSecrets, IEnumerable<string> extraRequests)
    {
        var groups = new List<object>();
        var secretWords = new List<string>();
        if (Data.SecretWords.TryGetValue("all", out var all))
        {
            secretWords.AddRange(all);
        }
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
            var requests = words.Requests.Concat(extraRequestList).Select(Pattern).Where(p => p is not null).Select(p => p!).ToList();
            groups.Add(new RequestGroup(requests, words));
        }
        var secrets = groups.Count == 0 ? [] : Entries(secretWords.Concat(extraSecrets)).Where(e => e.Kind != Kind.Unspaced).ToList();
        return new SecretRequestRules(groups, secrets);
    }

    private static bool IsOne(List<Entry> list, Token? token) => token is not null && list.Any(item => item.Words.Count == 1 && SameWord(item.Kind, token.Text, item.Words[0]));

    private static bool IsRequestWord(RequestGroup group, Token token) => group.RequestWords.Any(item => SameWord(item.Kind, token.Text, item.Word));

    private static bool Negated(RequestGroup group, List<Token> stream, int at)
    {
        for (var i = at - 1; i >= 0; i--)
        {
            var next = stream[i + 1];
            var current = stream[i];
            if (next.BreakBefore)
            {
                return false;
            }
            if (next.CommaBefore && !IsRequestWord(group, current))
            {
                return false;
            }
            foreach (var negation in group.Negations)
            {
                var start = i - negation.Words.Count + 1;
                if (!WordsAt(stream, negation.Kind, negation.Words, start))
                {
                    continue;
                }
                // "why not", "why don't you": a suggestion, not a negation
                var voided = start > 0 && !stream[start].BreakBefore && IsOne(group.VoidBefore, TokenAt(stream, start - 1));
                if (!voided)
                {
                    return true;
                }
            }
            if (!IsOne(group.Bridges, current) && !IsRequestWord(group, current))
            {
                return false;
            }
        }
        return false;
    }

    private static bool Reported(RequestGroup group, List<Token> stream, int at)
    {
        if (group.To.Count == 0 || at < 2 || stream[at].BreakBefore || !IsOne(group.To, TokenAt(stream, at - 1)))
        {
            return false;
        }
        var i = at - 2;
        while (i >= 0 && !stream[i + 1].BreakBefore && !IsOne(group.Ask, stream[i]) && (IsOne(group.Objects, stream[i]) || IsOne(group.Bridges, stream[i])))
        {
            i--;
        }
        if (i < 0 || stream[i + 1].BreakBefore || !IsOne(group.Ask, stream[i]))
        {
            return false;
        }
        for (var j = i + 1; j < at; j++)
        {
            if (IsOne(group.FirstPerson, stream[j]))
            {
                return false;
            }
        }
        for (var j = i - 1; j >= 0 && j >= i - Data.ReportReach; j--)
        {
            if (stream[j + 1].BreakBefore || IsOne(group.FirstPerson, stream[j]))
            {
                return false;
            }
            if (IsOne(group.ThirdParty, stream[j]))
            {
                return true;
            }
        }
        return false;
    }

    private sealed class Found(string value, bool excused)
    {
        public string Value { get; } = value;

        public bool Excused { get; set; } = excused;
    }

    /// <summary>
    /// The requests for secrets in a text, each once, as <c>&lt;request word&gt; … &lt;secret word&gt;</c> in the lists'
    /// spelling. Plain mentions of a secret are not requests.
    /// </summary>
    public static List<string> SecretRequests(string text, SecretRequestRules rules, WordList list)
    {
        if (rules.Groups.Count == 0)
        {
            return [];
        }
        var plain = Tokens(Fold(text));
        var streams = new List<List<Token>> { plain, Joined(plain) };
        var covered = AllowedRanges(streams, list);
        var found = new List<KeyValuePair<string, Found>>();
        var byKey = new Dictionary<string, Found>(StringComparer.Ordinal);
        void Note(string key, string value, bool excused)
        {
            if (!byKey.TryGetValue(key, out var earlier))
            {
                var item = new Found(value, excused);
                byKey[key] = item;
                found.Add(new KeyValuePair<string, Found>(key, item));
            }
            else if (excused)
            {
                earlier.Excused = true;
            }
        }
        for (var index = 0; index < streams.Count; index++)
        {
            var stream = streams[index];
            var secretsAt = new List<(int Start, int End, string Written)>();
            var startsSeen = new HashSet<int>();
            foreach (var secret in rules.Secrets)
            {
                for (var i = 0; i + secret.Words.Count <= stream.Count; i++)
                {
                    if (!startsSeen.Contains(i) && WordsAt(stream, secret.Kind, secret.Words, i))
                    {
                        startsSeen.Add(i);
                        secretsAt.Add((i, i + secret.Words.Count, secret.Written));
                    }
                }
            }
            if (secretsAt.Count == 0)
            {
                continue;
            }
            bool Excused(RequestGroup group, int at, int from, int to) =>
                Inside(stream[from].From, stream[to - 1].To, covered) || (!stream[at].Question && Negated(group, stream, at)) || Reported(group, stream, at);
            foreach (RequestGroup group in rules.Groups)
            {
                foreach (var request in group.Requests)
                {
                    for (var at = 0; at < stream.Count; at++)
                    {
                        var end = PatternEnd(stream, request, at);
                        if (end < 0)
                        {
                            continue;
                        }
                        for (var start = end; start <= end + Data.RequestReach && start < stream.Count; start++)
                        {
                            if (stream[start].BreakBefore)
                            {
                                break;
                            }
                            var secret = secretsAt.FirstOrDefault(s => s.Start == start);
                            if (secret.Written is null)
                            {
                                continue;
                            }
                            Note(index.ToString(CultureInfo.InvariantCulture) + ":" + at.ToString(CultureInfo.InvariantCulture) + ":" + request.Written, request.Written + " … " + secret.Written, Excused(group, at, at, secret.End));
                            break;
                        }
                    }
                }
                foreach (var word in group.After)
                {
                    foreach (var secret in secretsAt)
                    {
                        for (var at = secret.End; at <= secret.End + Data.RequestGap && at < stream.Count; at++)
                        {
                            if (stream[at].BreakBefore)
                            {
                                break;
                            }
                            if (!WordsAt(stream, word.Kind, word.Words, at))
                            {
                                continue;
                            }
                            Note(index.ToString(CultureInfo.InvariantCulture) + ":" + secret.Start.ToString(CultureInfo.InvariantCulture) + ":" + word.Written + ":after", secret.Written + " … " + word.Written, Excused(group, secret.Start, secret.Start, at + word.Words.Count));
                            break;
                        }
                    }
                }
            }
        }
        var output = new List<string>();
        foreach (var item in found)
        {
            if (!item.Value.Excused && !output.Contains(item.Value.Value))
            {
                output.Add(item.Value.Value);
            }
        }
        return output;
    }

    // CONTACT DETAILS

    /// <summary>What the organisation allows in text: its contact details (folded) and its web domains.</summary>
    public sealed class ContactAllowances
    {
        internal ContactAllowances(List<string> entries, List<string> domains)
        {
            Entries = entries;
            Domains = domains;
        }

        internal List<string> Entries { get; }

        internal List<string> Domains { get; }
    }

    /// <summary>Prepares the allowances.</summary>
    public static ContactAllowances MakeContactAllowances(IEnumerable<string> contactDetails, IEnumerable<string> domains) =>
        new(contactDetails.Select(item => Js.Trim(Fold(item))).ToList(), domains.Select(item => item.ToLowerInvariant()).ToList());

    private static string DigitsOf(string text) => new(text.Where(c => c >= '0' && c <= '9').ToArray());

    private static readonly Regex DomainEntry = new("^[a-z0-9-]+(\\.[a-z0-9-]+)+\\z", RegexOptions.CultureInvariant);
    private static readonly Regex TwoLetters = new("^[a-z]{2,}\\z", RegexOptions.CultureInvariant);
    private static readonly Regex ALetter = new("[a-z]", RegexOptions.CultureInvariant);

    private static bool HostAllowed(string host, ContactAllowances allow)
    {
        foreach (var pattern in allow.Domains)
        {
            if (pattern.StartsWith("*.", StringComparison.Ordinal) ? host.EndsWith(pattern.Substring(1), StringComparison.Ordinal) : host == pattern)
            {
                return true;
            }
        }
        return allow.Entries.Any(item => DomainEntry.IsMatch(item) && (host == item || host.EndsWith("." + item, StringComparison.Ordinal)));
    }

    private static bool InRange(string value, double low, double high)
    {
        var number = value.Length == 0 ? 0 : double.Parse(value, NumberStyles.Float, CultureInfo.InvariantCulture);
        return number >= low && number <= high;
    }

    private static bool Year(string value) => value.Length == 4 && InRange(value, 1900, 2100);

    private static bool IsDate(List<string> groups)
    {
        if (groups.Count == 2)
        {
            return Year(groups[0]) && Year(groups[1]);
        }
        if (groups.Count != 3)
        {
            return false;
        }
        string a = groups[0], b = groups[1], c = groups[2];
        if (a.Length <= 2 && b.Length <= 2 && Year(c))
        {
            return (InRange(a, 1, 31) && InRange(b, 1, 12)) || (InRange(a, 1, 12) && InRange(b, 1, 31));
        }
        return Year(a) && b.Length <= 2 && c.Length <= 2 && InRange(b, 1, 12) && InRange(c, 1, 31);
    }

    private const string NumberSeparators = " -.()";
    private const string Spaces = "\t\n\u000b\f\r \u0085\u1680\u2028\u2029";

    private static bool IsLabel(string? c) => IsAsciiWord(c) || c == "-";

    private static bool IsLocal(string? c) => IsAsciiWord(c) || (c is { Length: 1 } && "._%+-".IndexOf(c[0]) >= 0);

    private static string Slice(List<string> chars, int from, int to)
    {
        var output = new StringBuilder();
        for (var i = Math.Max(0, from); i < Math.Min(to, chars.Count); i++)
        {
            output.Append(chars[i]);
        }
        return output.ToString();
    }

    private static (int End, List<string> Labels) Host(List<string> chars, int from)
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

    private static int UntilSpace(List<string> chars, int from)
    {
        var at = from;
        while (at < chars.Count && at - from < 200 && !(chars[at].Length == 1 && Spaces.IndexOf(chars[at][0]) >= 0))
        {
            at++;
        }
        return at;
    }

    private static bool OneOf(string set, string? c) => c is { Length: 1 } && set.IndexOf(c[0]) >= 0;

    private static void Add(List<ContactFinding> found, string kind, string value)
    {
        if (!found.Any(item => item.Kind == kind && item.Value == value))
        {
            found.Add(new ContactFinding(kind, value));
        }
    }

    /// <summary>The contact details in a text, in the order found, each kind and value once. The text is folded first.</summary>
    public static List<ContactFinding> ContactDetails(string text, ContactAllowances allow)
    {
        var chars = Js.Chars(Fold(text));
        var length = chars.Count;
        var found = new List<ContactFinding>();
        var taken = new bool[length];
        void Take(int from, int to)
        {
            for (var k = from; k < to; k++)
            {
                taken[k] = true;
            }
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
            var domain = Host(chars, i + 1);
            var last = domain.Labels.Count == 0 ? null : domain.Labels[domain.Labels.Count - 1];
            if (start == i || domain.Labels.Count < 2 || last is null || !TwoLetters.IsMatch(last))
            {
                continue;
            }
            var value = Slice(chars, start, domain.End);
            Take(start, domain.End);
            if (!allow.Entries.Contains(value))
            {
                Add(found, "email_address", value);
            }
        }

        // Web addresses: a scheme, "www.", or a host that ends in a known top-level domain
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
                var end = UntilSpace(chars, i + 3);
                var target = Host(chars, i + 3);
                Take(start, end);
                if (!(Slice(chars, start, i) == "https" && target.Labels.Count >= 2 && HostAllowed(string.Join(".", target.Labels), allow)))
                {
                    Add(found, "web_address", Slice(chars, start, end));
                }
                i = end;
                continue;
            }
            if (!IsLabel(chars[i]) || IsLabel(before) || before == "." || before == "@")
            {
                continue;
            }
            var host = Host(chars, i);
            var lastLabel = host.Labels[host.Labels.Count - 1];
            var name = string.Join(".", host.Labels);
            var path = At(chars, host.End) == "/";
            var second = host.Labels.Count >= 2 ? host.Labels[host.Labels.Count - 2] : null;
            var isAddress = host.Labels.Count >= 2
                && second is not null
                && ALetter.IsMatch(second)
                && !IsLabel(At(chars, host.End))
                && ((host.Labels[0] == "www" && host.Labels.Count >= 2) || Data.TopLevelDomains.Contains(lastLabel) || (path && Data.WordLikeDomains.Contains(lastLabel)));
            if (isAddress)
            {
                var end = path ? UntilSpace(chars, host.End) : host.End;
                Take(i, end);
                if (!HostAllowed(name, allow))
                {
                    Add(found, "web_address", Slice(chars, i, end));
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
            while (end > i + 1 && At(chars, end - 1) == ".")
            {
                end--;
            }
            if (end - i - 1 < 3)
            {
                continue;
            }
            var value = Slice(chars, i, end);
            if (!allow.Entries.Contains(value))
            {
                Add(found, "social_handle", value);
            }
        }

        // USSD codes: *123#, *123*4*5#
        for (var i = 0; i < length; i++)
        {
            if (chars[i] != "*" || !IsDigit(At(chars, i + 1)))
            {
                continue;
            }
            var at = i;
            while (At(chars, at) == "*" && IsDigit(At(chars, at + 1)))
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
            var value = Slice(chars, i, at + 1);
            Take(i, at + 1);
            if (!allow.Entries.Contains(value))
            {
                Add(found, "ussd_code", value);
            }
            i = at;
        }

        // Phone and account numbers: 7 or more digits, alone or in groups with up to three separators between them
        for (var i = 0; i < length; i++)
        {
            if (!IsDigit(chars[i]) || IsDigit(At(chars, i - 1)))
            {
                continue;
            }
            var plus = At(chars, i - 1) == "+";
            var groups = new List<string>();
            var at = i;
            int end;
            var brackets = false;
            while (true)
            {
                var start = at;
                while (IsDigit(At(chars, at)))
                {
                    at++;
                }
                groups.Add(Slice(chars, start, at));
                end = at;
                var next = at;
                while (next - at < 3 && OneOf(NumberSeparators, At(chars, next)))
                {
                    next++;
                }
                if (next == at || !IsDigit(At(chars, next)))
                {
                    break;
                }
                var between = Slice(chars, at, next);
                if (between.IndexOf('(') >= 0 || between.IndexOf(')') >= 0)
                {
                    brackets = true;
                }
                at = next;
            }
            var digits = string.Concat(groups);
            var from = plus ? i - 1 : i;
            var value = Slice(chars, from, end);
            var wasTaken = false;
            for (var k = from; k < end; k++)
            {
                wasTaken |= taken[k];
            }
            i = end - 1;
            if (digits.Length < 7 || wasTaken)
            {
                continue;
            }
            if (!plus && !brackets && IsDate(groups))
            {
                continue;
            }
            if (!plus && !brackets && IsAmount(chars, from, end))
            {
                continue;
            }
            if (allow.Entries.Any(item => DigitsOf(item).Length >= 7 && DigitsOf(item) == digits))
            {
                continue;
            }
            Add(found, "phone_or_account_number", value);
        }
        return found;
    }

    private static bool IsAmount(List<string> chars, int from, int to)
    {
        var before = from - 1;
        if (At(chars, before) == " ")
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
            if (!IsDigit(At(chars, start - 1)) && Data.CurrencyWords.Contains(Slice(chars, start, before + 1)))
            {
                return true;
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

    /// <summary>The <c>{name}</c> tokens of a text.</summary>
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
}
