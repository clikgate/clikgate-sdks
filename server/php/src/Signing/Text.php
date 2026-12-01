<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The text rules: folding a text so that case, accents, look-alike letters and digits of any script compare as one
 * thing, then finding requests for secrets, blocked words and contact details in it. Every step is spelt out and
 * uses only the fixed tables of {@see Data}: nothing here asks the runtime about Unicode (no normalisation, no case
 * mapping, no character classes), so every Clikgate SDK gives the same answer for the same text.
 *
 * @phpstan-type WordToken array{raw: string, bare: string, key: string, single: bool, breakBefore: bool, commaBefore: bool, question: bool}
 * @phpstan-type Entry array{id: int, written: string, kind: string, raws: list<string>, bares: list<string>, keys: list<string>, run: string}
 * @phpstan-type Pattern array{id: int, written: string, kind: string, raws: list<string>, keys: list<string>, parts: list<Entry>, words: int}
 * @phpstan-type Index array{exact: array<array-key, list<int>>, loose: array<array-key, list<int>>, size: int}
 * @phpstan-type WordSet array{bares: array<array-key, true>, raws: array<array-key, true>}
 * @phpstan-type Group array{requests: Index, requestItems: list<Pattern>, requestKeys: array<array-key, true>, requestRaws: array<array-key, true>, after: Index, afterItems: list<Entry>, negations: list<Entry>, bridges: WordSet, voidBefore: WordSet, conditions: list<Entry>, ask: WordSet, objects: WordSet, to: WordSet, hostile: WordSet, neutral: WordSet, warnings: WordSet, voidAfter: WordSet, firstPerson: WordSet, ownMarked: array<array-key, true>}
 * @phpstan-type WordList array{blocked: Index, blockedItems: list<Entry>, blockedOrder: list<Entry>, allowed: list<Entry>}
 * @phpstan-type SecretRules array{groups: list<Group>, secrets: Index, secretItems: list<Entry>}
 * @phpstan-type Allowances array{entries: list<string>, domains: list<string>}
 */
final class Text
{
    /** @var array<int, list<int>>|null the folding table, as code points */
    private static ?array $foldMap = null;
    /** @var array<string, bool> */
    private static array $wordChars = [];
    /** @var array<string, bool> */
    private static array $markChars = [];
    /** @var array<string, array<array-key, true>> */
    private static array $sets = [];
    /** @var array<array-key, true>|null */
    private static ?array $tlds = null;

    /**
     * A table of {@see Data} as a set of its texts.
     *
     * @param list<string> $items
     *
     * @return array<array-key, true>
     */
    private static function set(string $name, array $items): array
    {
        return self::$sets[$name] ??= array_fill_keys($items, true);
    }

    // FOLDING

    /**
     * The code points of a UTF-8 text. A byte that doesn't start a character is read as U+FFFD.
     *
     * @return list<int>
     */
    private static function codePoints(string $text): array
    {
        $out = [];
        $length = \strlen($text);
        for ($i = 0; $i < $length;) {
            $byte = \ord($text[$i]);
            if ($byte < 0x80) {
                $out[] = $byte;
                ++$i;
                continue;
            }
            $size = $byte >= 0xF0 ? 4 : ($byte >= 0xE0 ? 3 : ($byte >= 0xC0 ? 2 : 0));
            if (0 === $size || $i + $size > $length) {
                $out[] = 0xFFFD;
                ++$i;
                continue;
            }
            $out[] = Bytes::codePoint(substr($text, $i, $size));
            $i += $size;
        }

        return $out;
    }

    private static function isMarkPoint(int $codePoint): bool
    {
        return $codePoint >= 0x300 && Bytes::inRanges($codePoint, Data::MARKS);
    }

    private static function isMark(string $char): bool
    {
        if (!isset(self::$markChars[$char])) {
            if (\count(self::$markChars) > 50_000) {
                self::$markChars = [];
            }
            self::$markChars[$char] = \strlen($char) > 1 && self::isMarkPoint(Bytes::codePoint($char));
        }

        return self::$markChars[$char];
    }

    /**
     * Folds a text for matching, one code point at a time, with the folding table and nothing else:
     * 1. below U+0080, `A` to `Z` become `a` to `z`;
     * 2. a code point of the table's `remove` ranges is dropped (invisible characters, direction marks, variation
     *    selectors);
     * 3. a Hangul syllable comes apart into its letters, by arithmetic;
     * 4. any other code point is replaced by what the table's `map` gives for it, or kept when it isn't there;
     * 5. in every run of marks, the marks are put in ascending order, so the order they were typed in doesn't matter.
     */
    public static function fold(string $value): string
    {
        if (null === self::$foldMap) {
            self::$foldMap = [];
            foreach (Data::FOLD_MAP as $from => $to) {
                self::$foldMap[$from] = self::codePoints($to);
            }
        }
        $map = self::$foldMap;
        $out = [];
        foreach (self::codePoints($value) as $codePoint) {
            if ($codePoint < 0x80) {
                $out[] = $codePoint >= 0x41 && $codePoint <= 0x5A ? $codePoint + 0x20 : $codePoint;
            } elseif (Bytes::inRanges($codePoint, Data::FOLD_REMOVE)) {
                continue;
            } elseif ($codePoint >= 0xAC00 && $codePoint <= 0xD7A3) {
                $index = $codePoint - 0xAC00;
                $out[] = 0x1100 + intdiv($index, 588);
                $out[] = 0x1161 + intdiv($index % 588, 28);
                if (0 !== $index % 28) {
                    $out[] = 0x11A7 + $index % 28;
                }
            } elseif (isset($map[$codePoint])) {
                foreach ($map[$codePoint] as $item) {
                    $out[] = $item;
                }
            } else {
                $out[] = $codePoint;
            }
        }
        $count = \count($out);
        for ($i = 0; $i < $count;) {
            if (!self::isMarkPoint($out[$i])) {
                ++$i;
                continue;
            }
            $end = $i;
            while ($end < $count && self::isMarkPoint($out[$end])) {
                ++$end;
            }
            if ($end - $i > 1) {
                $sorted = \array_slice($out, $i, $end - $i);
                sort($sorted);
                foreach ($sorted as $j => $item) {
                    $out[$i + $j] = $item;
                }
            }
            $i = $end;
        }
        $text = '';
        foreach ($out as $codePoint) {
            $text .= Bytes::fromCodePoint($codePoint);
        }

        return $text;
    }

    /** A folded text without its marks. */
    private static function withoutMarks(string $folded): string
    {
        if (1 !== preg_match('/[\x80-\xff]/', $folded)) {
            return $folded;
        }
        $out = '';
        foreach (Bytes::chars($folded) as $char) {
            if (!self::isMark($char)) {
                $out .= $char;
            }
        }

        return $out;
    }

    /** A word with look-alike signs and digits read as letters (`p1n`, `pln`, `p!n` are all `pin`). */
    private static function skeleton(string $bare): string
    {
        $skeleton = Data::SKELETON;
        $out = '';
        foreach (Bytes::chars($bare) as $char) {
            $out .= isset($skeleton[$char]) ? (string) $skeleton[$char] : $char;
        }

        return $out;
    }

    /**
     * What a text does with the order it is read in: `refused` when it holds a direction override, or a direction
     * mark and no right-to-left letter; `mixed` when it holds direction marks next to right-to-left letters (its
     * words are then also read in reverse); `plain` otherwise.
     */
    public static function textDirection(string $value): string
    {
        $marks = false;
        $rightToLeft = false;
        foreach (self::codePoints($value) as $codePoint) {
            if ($codePoint < 0x590) {
                continue;
            }
            if (\in_array($codePoint, Data::DIRECTION_OVERRIDES, true)) {
                return 'refused';
            }
            if (\in_array($codePoint, Data::DIRECTION_MARKS, true)) {
                $marks = true;
            } elseif (Bytes::inRanges($codePoint, Data::RIGHT_TO_LEFT)) {
                $rightToLeft = true;
            }
        }
        if (!$marks) {
            return 'plain';
        }

        return $rightToLeft ? 'mixed' : 'refused';
    }

    // WORDS

    private static function isAsciiWord(?string $char): bool
    {
        return null !== $char && 1 === \strlen($char) && (($char >= 'a' && $char <= 'z') || ($char >= '0' && $char <= '9'));
    }

    private static function isDigit(?string $char): bool
    {
        return null !== $char && 1 === \strlen($char) && $char >= '0' && $char <= '9';
    }

    private static function isLetter(?string $char): bool
    {
        return null !== $char && 1 === \strlen($char) && $char >= 'a' && $char <= 'z';
    }

    private static function isWordChar(?string $char): bool
    {
        if (null === $char || '' === $char) {
            return false;
        }
        if (1 === \strlen($char)) {
            return self::isAsciiWord($char);
        }
        if (!isset(self::$wordChars[$char])) {
            if (\count(self::$wordChars) > 50_000) {
                self::$wordChars = [];
            }
            self::$wordChars[$char] = !Bytes::inRanges(Bytes::codePoint($char), Data::SEPARATORS);
        }

        return self::$wordChars[$char];
    }

    private static function has(string $table, ?string $char): bool
    {
        if (null === $char) {
            return false;
        }
        $set = match ($table) {
            'inner' => self::set('inner', Data::INNER_SIGNS),
            'lines' => self::set('lines', Data::LINE_BREAKS),
            'spaces' => self::set('spaces', Data::SPACES),
            'clause' => self::set('clause', Data::CLAUSE_ENDS),
            'question' => self::set('question', Data::QUESTION_MARKS),
            'commas' => self::set('commas', Data::COMMAS),
            'numbers' => self::set('numbers', Data::NUMBER_SEPARATORS),
            default => self::set('currency', Data::CURRENCY_SIGNS),
        };

        return isset($set[$char]);
    }

    /**
     * The words of a folded text, with what stands between them.
     * - A word is a run of ASCII letters and digits and of characters from U+0080 that aren't separators.
     * - With `$keepSigns`, a run of `@ $ ! |` with an ASCII letter or digit on both sides is part of the word.
     * - A sentence part ends at a clause end that doesn't have a word character directly on both sides, and at a
     *   blank line. One line break is a space.
     *
     * @return list<WordToken>
     */
    private static function tokens(string $folded, bool $keepSigns): array
    {
        $chars = Bytes::chars($folded);
        $length = \count($chars);
        $out = [];
        $current = '';
        $pendingBreak = false;
        $pendingComma = false;
        $clauseStart = 0;
        $lineBreaks = 0;
        for ($i = 0; $i < $length; ++$i) {
            $char = $chars[$i];
            if (self::isWordChar($char)) {
                $current .= $char;
                $lineBreaks = 0;
                continue;
            }
            if ($keepSigns && self::has('inner', $char) && self::isAsciiWord($chars[$i - 1] ?? null)) {
                $end = $i;
                while (self::has('inner', $chars[$end] ?? null)) {
                    ++$end;
                }
                if (self::isAsciiWord($chars[$end] ?? null)) {
                    $current .= implode('', \array_slice($chars, $i, $end - $i));
                    $i = $end - 1;
                    continue;
                }
            }
            self::flushWord($out, $current, $pendingBreak, $pendingComma, $clauseStart);
            if (self::has('lines', $char)) {
                // A carriage return and its line feed are one line break
                if (!("\n" === $char && "\r" === ($chars[$i - 1] ?? null))) {
                    ++$lineBreaks;
                }
                if ($lineBreaks >= 2) {
                    $pendingBreak = true;
                }
                continue;
            }
            if (self::has('spaces', $char)) {
                continue;
            }
            $lineBreaks = 0;
            if (self::has('clause', $char) && !(self::isWordChar($chars[$i - 1] ?? null) && self::isWordChar($chars[$i + 1] ?? null))) {
                $pendingBreak = true;
                if (self::has('question', $char)) {
                    $count = \count($out);
                    for ($j = $clauseStart; $j < $count; ++$j) {
                        $token = $out[$j];
                        $token['question'] = true;
                        $out[$j] = $token;
                    }
                }
            } elseif (self::has('commas', $char)) {
                $pendingComma = true;
            }
        }
        self::flushWord($out, $current, $pendingBreak, $pendingComma, $clauseStart);

        return $out;
    }

    /**
     * Ends the word being read, if any, and adds it with what stood before it. A word of marks only is no word.
     *
     * @param list<WordToken> $out
     */
    private static function flushWord(array &$out, string &$current, bool &$pendingBreak, bool &$pendingComma, int &$clauseStart): void
    {
        if ('' === $current) {
            return;
        }
        $bare = self::withoutMarks($current);
        if ('' !== $bare) {
            $count = \count($out);
            if ($pendingBreak) {
                $clauseStart = $count;
            }
            $out[] = [
                'raw' => $current,
                'bare' => $bare,
                'key' => self::skeleton($bare),
                'single' => self::isAsciiWord($bare),
                'breakBefore' => $pendingBreak && $count > 0,
                'commaBefore' => $pendingComma && $count > 0,
                'question' => false,
            ];
            $pendingBreak = false;
            $pendingComma = false;
        }
        $current = '';
    }

    /**
     * The same words with every run of two or more single-character words joined into one (`p i n`, `o.t.p`).
     *
     * @param list<WordToken> $plain
     *
     * @return list<WordToken>|null
     */
    private static function joinedSingles(array $plain): ?array
    {
        $out = [];
        $run = [];
        $joined = false;
        foreach ($plain as $token) {
            if ($token['single']) {
                $run[] = $token;
            } else {
                $joined = self::flushRun($out, $run) || $joined;
                $out[] = $token;
            }
        }
        $joined = self::flushRun($out, $run) || $joined;

        return $joined ? $out : null;
    }

    /**
     * Adds a run of single-character words: joined into one word when there are two or more. True when it joined.
     *
     * @param list<WordToken> $out
     * @param list<WordToken> $run
     */
    private static function flushRun(array &$out, array &$run): bool
    {
        $joined = false;
        if (\count($run) >= 2) {
            $bare = implode('', array_column($run, 'bare'));
            $first = $run[0];
            $first['raw'] = implode('', array_column($run, 'raw'));
            $first['bare'] = $bare;
            $first['key'] = self::skeleton($bare);
            $first['single'] = false;
            $out[] = $first;
            $joined = true;
        } else {
            foreach ($run as $token) {
                $out[] = $token;
            }
        }
        $run = [];

        return $joined;
    }

    /**
     * The same words in reverse order: how a line set from right to left shows them.
     *
     * @param list<WordToken> $stream
     *
     * @return list<WordToken>
     */
    private static function reversed(array $stream): array
    {
        $out = [];
        $last = \count($stream) - 1;
        for ($i = $last; $i >= 0; --$i) {
            $token = $stream[$i];
            $token['breakBefore'] = $i < $last && $stream[$i + 1]['breakBefore'];
            $token['commaBefore'] = $i < $last && $stream[$i + 1]['commaBefore'];
            $out[] = $token;
        }

        return $out;
    }

    /**
     * Every way a text's words are read: as they are; with `@ $ ! |` between letters as separators instead of
     * letters, when that differs; each of those with runs of single characters joined, when there are any; and,
     * for a text that mixes directions, all of these in reverse.
     *
     * @return list<list<WordToken>>
     */
    private static function streamsOf(PreparedText $prepared): array
    {
        if (null !== $prepared->streams) {
            return $prepared->streams;
        }
        $kept = self::tokens($prepared->folded, true);
        $base = [$kept];
        $signs = false;
        foreach ($kept as $token) {
            foreach (Data::INNER_SIGNS as $sign) {
                if (str_contains($token['raw'], $sign)) {
                    $signs = true;
                }
            }
        }
        if ($signs) {
            $base[] = self::tokens($prepared->folded, false);
        }
        $streams = [];
        foreach ($base as $stream) {
            $streams[] = $stream;
            $joined = self::joinedSingles($stream);
            if (null !== $joined) {
                $streams[] = $joined;
            }
        }
        if ('mixed' === $prepared->direction) {
            foreach ($streams as $stream) {
                $streams[] = self::reversed($stream);
            }
        }

        return $prepared->streams = $streams;
    }

    /** A text folded once, for the three rules that look at it. */
    public static function prepareText(string $value): PreparedText
    {
        $folded = self::fold($value);

        return new PreparedText($value, $folded, self::textDirection($value), Bytes::codePointLength($folded));
    }

    private static function prepared(string|PreparedText $value): PreparedText
    {
        return \is_string($value) ? self::prepareText($value) : $value;
    }

    // LIST ENTRIES

    /**
     * Prepares a list entry. Written with a leading `=` it is `exact`; in a script written without spaces,
     * `unspaced`; otherwise `loose`. An entry without a word is null.
     *
     * @return Entry|null
     */
    private static function entry(string $written, int $id = 0): ?array
    {
        $exact = str_starts_with($written, '=');
        $shown = $exact ? substr($written, 1) : $written;
        $folded = self::fold($shown);
        $words = self::tokens($folded, true);
        if ([] === $words) {
            return null;
        }
        $raws = array_column($words, 'raw');
        $bares = array_column($words, 'bare');
        $keys = array_column($words, 'key');
        if ($exact) {
            return ['id' => $id, 'written' => $shown, 'kind' => 'exact', 'raws' => $raws, 'bares' => $bares, 'keys' => $keys, 'run' => ''];
        }
        foreach (self::codePoints($folded) as $codePoint) {
            if (Bytes::inRanges($codePoint, Data::UNSPACED_SCRIPTS)) {
                return ['id' => $id, 'written' => $shown, 'kind' => 'unspaced', 'raws' => $raws, 'bares' => $bares, 'keys' => $keys, 'run' => implode('', $bares)];
            }
        }

        return ['id' => $id, 'written' => $shown, 'kind' => 'loose', 'raws' => $raws, 'bares' => $bares, 'keys' => $keys, 'run' => ''];
    }

    /**
     * Prepared entries, each once: of two entries with the same words the first counts. Each is numbered by its
     * place in the list returned.
     *
     * @param list<string> $items
     *
     * @return list<Entry>
     */
    private static function entries(array $items): array
    {
        $seen = [];
        $out = [];
        foreach ($items as $item) {
            $prepared = self::entry($item, \count($out));
            if (null === $prepared) {
                continue;
            }
            $key = $prepared['kind'] . ':' . implode(' ', 'exact' === $prepared['kind'] ? $prepared['raws'] : $prepared['keys']);
            if (!isset($seen[$key])) {
                $seen[$key] = true;
                $out[] = $prepared;
            }
        }

        return $out;
    }

    /**
     * @param list<Entry> $items
     *
     * @return list<Entry>
     */
    private static function spaced(array $items): array
    {
        return array_values(array_filter($items, static fn(array $item): bool => 'unspaced' !== $item['kind']));
    }

    private static function plural(string $key, string $want): bool
    {
        $length = \strlen($key);
        $wanted = \strlen($want);
        if ($length <= $wanted || !str_starts_with($key, $want)) {
            return false;
        }

        return $length === $wanted + 1 ? str_ends_with($key, 's') : $length === $wanted + 2 && str_ends_with($key, 'es');
    }

    /**
     * One past the last word when the words of an entry stand at `$at`, inside one sentence part; else -1. A loose
     * word matches a text word with the same letters once marks are set aside and look-alikes are read as letters;
     * it may also be two neighbouring text words run together (`pass word`). With `$noun`, a final `s` or `es` on
     * the text word is allowed. An exact word matches only itself, marks included.
     *
     * @param list<WordToken>                                                $stream
     * @param array{kind: string, raws: list<string>, keys: list<string>} $item
     */
    private static function wordsEnd(array $stream, int $at, array $item, bool $noun, int $index = 0): int
    {
        if ($index === \count($item['keys'])) {
            return $at;
        }
        $token = $stream[$at] ?? null;
        if (null === $token || ($index > 0 && $token['breakBefore'])) {
            return -1;
        }
        if ('exact' === $item['kind']) {
            return $token['raw'] === $item['raws'][$index] ? self::wordsEnd($stream, $at + 1, $item, $noun, $index + 1) : -1;
        }
        $want = $item['keys'][$index];
        if ($token['key'] === $want || ($noun && self::plural($token['key'], $want))) {
            $end = self::wordsEnd($stream, $at + 1, $item, $noun, $index + 1);
            if ($end >= 0) {
                return $end;
            }
        }
        $next = $stream[$at + 1] ?? null;
        if (null !== $next && !$next['breakBefore'] && !$next['commaBefore']) {
            $key = $token['key'] . $next['key'];
            if ($key === $want || ($noun && self::plural($key, $want))) {
                return self::wordsEnd($stream, $at + 2, $item, $noun, $index + 1);
            }
        }

        return -1;
    }

    /**
     * Entries by their first word, so a text is walked once whatever the length of the list. The index holds
     * places in the list it was made from.
     *
     * @param list<array{kind: string, raws: list<string>, keys: list<string>}> $items
     *
     * @return Index
     */
    private static function index(array $items): array
    {
        $exact = [];
        $loose = [];
        foreach ($items as $place => $item) {
            if ('exact' === $item['kind']) {
                $exact[$item['raws'][0]][] = $place;
            } else {
                $loose[$item['keys'][0]][] = $place;
            }
        }

        return ['exact' => $exact, 'loose' => $loose, 'size' => \count($items)];
    }

    /**
     * The places of the entries that could start at `$at`, in the order of the list.
     *
     * @param Index       $index
     * @param list<WordToken> $stream
     *
     * @return list<int>
     */
    private static function candidates(array $index, array $stream, int $at, bool $noun): array
    {
        $token = $stream[$at];
        $out = [];
        foreach ($index['exact'][$token['raw']] ?? [] as $place) {
            $out[$place] = true;
        }
        $keys = [$token['key']];
        $next = $stream[$at + 1] ?? null;
        if (null !== $next && !$next['breakBefore'] && !$next['commaBefore']) {
            $keys[] = $token['key'] . $next['key'];
        }
        foreach ($keys as $key) {
            $lists = [$index['loose'][$key] ?? []];
            if ($noun && str_ends_with($key, 's')) {
                $lists[] = $index['loose'][substr($key, 0, -1)] ?? [];
                if (str_ends_with($key, 'es')) {
                    $lists[] = $index['loose'][substr($key, 0, -2)] ?? [];
                }
            }
            foreach ($lists as $list) {
                foreach ($list as $place) {
                    $out[$place] = true;
                }
            }
        }
        $places = array_keys($out);
        sort($places);

        return $places;
    }

    /**
     * Single words compared strictly: a plain entry by the word without its marks, an exact one marks and all.
     * These lists hold single words; an entry of several words has no meaning in them and is left out.
     *
     * @param list<string> $items
     *
     * @return WordSet
     */
    private static function wordSet(array $items): array
    {
        $bares = [];
        $raws = [];
        foreach (self::entries($items) as $item) {
            if ('unspaced' === $item['kind'] || 1 !== \count($item['bares'])) {
                continue;
            }
            if ('exact' === $item['kind']) {
                $raws[$item['raws'][0]] = true;
            } else {
                $bares[$item['bares'][0]] = true;
            }
        }

        return ['bares' => $bares, 'raws' => $raws];
    }

    /**
     * @param WordSet    $set
     * @param WordToken|null $token
     */
    private static function inSet(array $set, ?array $token): bool
    {
        return null !== $token && (isset($set['bares'][$token['bare']]) || isset($set['raws'][$token['raw']]));
    }

    /**
     * True when the words of a strictly compared entry stand at `$at`, inside one sentence part.
     *
     * @param list<WordToken> $stream
     * @param Entry       $item
     */
    private static function strictAt(array $stream, int $at, array $item): bool
    {
        $count = \count($item['bares']);
        if ($at < 0 || $at + $count > \count($stream)) {
            return false;
        }
        for ($j = 0; $j < $count; ++$j) {
            $token = $stream[$at + $j];
            if ($j > 0 && $token['breakBefore']) {
                return false;
            }
            if ('exact' === $item['kind'] ? $token['raw'] !== $item['raws'][$j] : $token['bare'] !== $item['bares'][$j]) {
                return false;
            }
        }

        return true;
    }

    // BLOCKED WORDS AND ALLOWED PHRASES

    /**
     * A prepared word list: built once from the rules, used for every text. Allowed phrases are compared strictly:
     * with or without accents, never through look-alikes.
     *
     * @param list<string> $blocked
     * @param list<string> $allowedPhrases
     *
     * @return WordList
     */
    public static function wordList(array $blocked, array $allowedPhrases): array
    {
        $list = self::entries($blocked);
        $items = self::spaced($list);

        return ['blocked' => self::index($items), 'blockedItems' => $items, 'blockedOrder' => $list, 'allowed' => self::entries($allowedPhrases)];
    }

    /**
     * The ranges of words that stand inside an allowed phrase.
     *
     * @param list<WordToken> $stream
     * @param WordList    $list
     *
     * @return list<array{0: int, 1: int}>
     */
    private static function allowedRanges(array $stream, array $list): array
    {
        $covered = [];
        $length = \count($stream);
        foreach ($list['allowed'] as $phrase) {
            if ('unspaced' === $phrase['kind']) {
                continue;
            }
            $count = \count($phrase['bares']);
            for ($i = 0; $i + $count <= $length; ++$i) {
                if (self::strictAt($stream, $i, $phrase)) {
                    $covered[] = [$i, $i + $count];
                }
            }
        }

        return $covered;
    }

    /** @param list<array{0: int, 1: int}> $covered */
    private static function inside(int $from, int $to, array $covered): bool
    {
        foreach ($covered as [$low, $high]) {
            if ($from >= $low && $to <= $high) {
                return true;
            }
        }

        return false;
    }

    /**
     * The blocked words in a text, as they are written in the list, in the list's order. An occurrence that lies
     * inside an allowed phrase doesn't count; any other occurrence of the same word still does.
     *
     * @param WordList $list
     *
     * @return list<string>
     */
    public static function blockedWords(string|PreparedText $value, array $list): array
    {
        if ([] === $list['blockedOrder']) {
            return [];
        }
        $streams = self::streamsOf(self::prepared($value));
        $hit = [];
        foreach ($streams as $stream) {
            $covered = self::allowedRanges($stream, $list);
            $length = \count($stream);
            for ($at = 0; $at < $length; ++$at) {
                foreach (self::candidates($list['blocked'], $stream, $at, true) as $place) {
                    $item = $list['blockedItems'][$place];
                    if (isset($hit[$item['id']])) {
                        continue;
                    }
                    $end = self::wordsEnd($stream, $at, $item, true);
                    if ($end >= 0 && !self::inside($at, $end, $covered)) {
                        $hit[$item['id']] = true;
                    }
                }
            }
        }
        // For scripts written without spaces: the text's words run together, with allowed phrases cut out of it
        $unspaced = array_filter($list['blockedOrder'], static fn(array $item): bool => 'unspaced' === $item['kind']);
        if ([] !== $unspaced) {
            $run = implode('', array_column($streams[0], 'bare'));
            foreach ($list['allowed'] as $phrase) {
                if ('unspaced' === $phrase['kind'] && '' !== $phrase['run']) {
                    $run = str_replace($phrase['run'], ' ', $run);
                }
            }
            foreach ($unspaced as $item) {
                if (str_contains($run, $item['run'])) {
                    $hit[$item['id']] = true;
                }
            }
        }
        $out = [];
        foreach ($list['blockedOrder'] as $item) {
            if (isset($hit[$item['id']])) {
                $out[] = $item['written'];
            }
        }

        return $out;
    }

    // REQUESTS FOR SECRETS

    /**
     * A request entry: one or more runs of words; `...` between runs stands for up to `request_gap` other words.
     *
     * @return Pattern|null
     */
    private static function pattern(string $written, int $id): ?array
    {
        $exact = str_starts_with($written, '=');
        $shown = $exact ? substr($written, 1) : $written;
        $parts = [];
        foreach (explode('...', $shown) as $piece) {
            $part = self::entry(($exact ? '=' : '') . Bytes::trimSpaces($piece));
            if (null === $part || 'unspaced' === $part['kind']) {
                return null;
            }
            $parts[] = $part;
        }
        $first = $parts[0];
        $words = 0;
        foreach ($parts as $part) {
            $words += \count($part['keys']);
        }

        return ['id' => $id, 'written' => $shown, 'kind' => $first['kind'], 'raws' => $first['raws'], 'keys' => $first['keys'], 'parts' => $parts, 'words' => $words];
    }

    /**
     * One past the last word of `$item` when it stands at `$at`, else -1.
     *
     * @param list<WordToken> $stream
     * @param Pattern     $item
     */
    private static function patternEnd(array $stream, array $item, int $at): int
    {
        $end = $at;
        foreach ($item['parts'] as $index => $part) {
            $found = -1;
            $reach = 0 === $index ? 0 : Data::REQUEST_GAP;
            for ($gap = 0; $gap <= $reach; ++$gap) {
                $start = $end + $gap;
                if ($index > 0 && ($stream[$start]['breakBefore'] ?? true)) {
                    break;
                }
                $partEnd = self::wordsEnd($stream, $start, $part, false);
                if ($partEnd >= 0) {
                    $found = $partEnd;
                    break;
                }
            }
            if ($found < 0) {
                return -1;
            }
            $end = $found;
        }

        return $end;
    }

    /**
     * Prepares the rule against requests for secrets. `$languages` choose the built-in lists; `$extraSecrets` and
     * `$extraRequests` are the organisation's own additions (request words are added to every chosen language).
     * No language: the rule is off.
     *
     * @param list<string> $languages
     * @param list<string> $extraSecrets
     * @param list<string> $extraRequests
     *
     * @return SecretRules
     */
    public static function secretRequestRules(array $languages, array $extraSecrets = [], array $extraRequests = []): array
    {
        $groups = [];
        $all = Data::SECRET_WORDS;
        $secretWords = $all['all'];
        $lists = Data::REQUEST_WORDS;
        foreach ($languages as $language) {
            $words = $lists[$language] ?? null;
            if (null === $words) {
                continue;
            }
            foreach ($all[$language] ?? [] as $word) {
                $secretWords[] = $word;
            }
            $requests = [];
            foreach ([...$words['requests'], ...$extraRequests] as $written) {
                $pattern = self::pattern($written, \count($requests));
                if (null !== $pattern) {
                    $requests[] = $pattern;
                }
            }
            $requestKeys = [];
            $requestRaws = [];
            $ownMarked = [];
            foreach ($requests as $item) {
                foreach ($item['parts'] as $part) {
                    foreach ($part['keys'] as $i => $key) {
                        if ('exact' === $part['kind']) {
                            $requestRaws[$part['raws'][$i]] = true;
                        } else {
                            $requestKeys[$key] = true;
                        }
                    }
                }
            }
            foreach ([$words['requests'], $words['after'], $words['negations'], $words['bridges'], $words['conditions']] as $list) {
                foreach (self::entries($list) as $item) {
                    if ('exact' === $item['kind'] && 1 === \count($item['raws']) && $item['raws'][0] !== $item['bares'][0]) {
                        $ownMarked[$item['raws'][0]] = true;
                    }
                }
            }
            $after = self::spaced(self::entries($words['after']));
            $groups[] = [
                'requests' => self::index($requests),
                'requestItems' => $requests,
                'requestKeys' => $requestKeys,
                'requestRaws' => $requestRaws,
                'after' => self::index($after),
                'afterItems' => $after,
                'negations' => self::spaced(self::entries($words['negations'])),
                'bridges' => self::wordSet($words['bridges']),
                'voidBefore' => self::wordSet($words['voidBefore']),
                'conditions' => self::spaced(self::entries($words['conditions'])),
                'ask' => self::wordSet($words['ask']),
                'objects' => self::wordSet($words['objects']),
                'to' => self::wordSet($words['to']),
                'hostile' => self::wordSet($words['hostile']),
                'neutral' => self::wordSet($words['neutral']),
                'warnings' => self::wordSet($words['warnings']),
                'voidAfter' => self::wordSet($words['voidAfter']),
                'firstPerson' => self::wordSet($words['firstPerson']),
                'ownMarked' => $ownMarked,
            ];
        }
        $secrets = [] === $groups ? [] : self::spaced(self::entries([...$secretWords, ...$extraSecrets]));

        return ['groups' => $groups, 'secrets' => self::index($secrets), 'secretItems' => $secrets];
    }

    /**
     * @param Group $group
     * @param WordToken $token
     */
    private static function isRequestWord(array $group, array $token): bool
    {
        return isset($group['requestKeys'][$token['key']]) || isset($group['requestRaws'][$token['raw']]);
    }

    /**
     * Where a negation that reaches the word at `$at` starts, or -1: see {@see negated()}.
     *
     * @param Group       $group
     * @param list<WordToken> $stream
     */
    private static function negationBefore(array $group, array $stream, int $at): int
    {
        for ($i = $at - 1, $steps = 0; $i >= 0 && $steps < Data::NEGATION_REACH; --$i, ++$steps) {
            $next = $stream[$i + 1];
            $current = $stream[$i];
            if ($next['breakBefore']) {
                return -1;
            }
            if ($next['commaBefore'] && !self::isRequestWord($group, $current)) {
                return -1;
            }
            foreach ($group['negations'] as $negation) {
                $start = $i - \count($negation['bares']) + 1;
                if (!self::strictAt($stream, $start, $negation)) {
                    continue;
                }
                // "why not", "why don't you": a suggestion, not a negation
                $voided = $start > 0 && !$stream[$start]['breakBefore'] && self::inSet($group['voidBefore'], $stream[$start - 1]);
                if (!$voided) {
                    return $start;
                }
            }
            if (!self::inSet($group['bridges'], $current) && !self::isRequestWord($group, $current)) {
                return -1;
            }
        }

        return -1;
    }

    /**
     * True when a condition word (`if`, `unless`) stands left of the word at `$before`, in its sentence part, with
     * no comma between.
     *
     * @param Group       $group
     * @param list<WordToken> $stream
     */
    private static function conditionBefore(array $group, array $stream, int $before): bool
    {
        for ($i = $before - 1, $steps = 0; $i >= 0 && $steps < Data::CONDITION_REACH; --$i, ++$steps) {
            $next = $stream[$i + 1];
            if ($next['breakBefore'] || $next['commaBefore']) {
                return false;
            }
            foreach ($group['conditions'] as $condition) {
                if (self::strictAt($stream, $i - \count($condition['bares']) + 1, $condition)) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * True when the word at `$at` is negated: going left through bridge words and other request words only, inside
     * the sentence part, a negation is reached. A comma may be crossed only right after a request word ("never
     * share, send or give"). A negation with a condition word to its left and no comma between is a threat, not a
     * negation ("if you don't verify your BVN, …").
     *
     * @param Group       $group
     * @param list<WordToken> $stream
     */
    private static function negated(array $group, array $stream, int $at): bool
    {
        $start = self::negationBefore($group, $stream, $at);

        return $start >= 0 && !self::conditionBefore($group, $stream, $start);
    }

    /**
     * @param Group       $group
     * @param list<WordToken> $stream
     */
    private static function negationEndingAt(array $group, array $stream, int $end): bool
    {
        foreach ($group['negations'] as $negation) {
            if (self::strictAt($stream, $end - \count($negation['bares']) + 1, $negation)) {
                return true;
            }
        }

        return false;
    }

    /**
     * True when a warning stands in the words `$from` up to `$to`: a warning word that isn't negated, or a negation
     * that isn't followed by a word of `voidAfter`.
     *
     * @param Group       $group
     * @param list<WordToken> $stream
     */
    private static function warningIn(array $group, array $stream, int $from, int $to): bool
    {
        $length = \count($stream);
        for ($i = max(0, $from); $i < $to && $i < $length; ++$i) {
            $token = $stream[$i];
            if (self::inSet($group['warnings'], $token)) {
                $before = $i > 0 && !$token['breakBefore'] && self::negationEndingAt($group, $stream, $i - 1);
                if (!$before) {
                    return true;
                }
            }
            foreach ($group['negations'] as $negation) {
                if (!self::strictAt($stream, $i, $negation)) {
                    continue;
                }
                $end = $i + \count($negation['bares']);
                $one = $stream[$end] ?? null;
                $two = $stream[$end + 1] ?? null;
                $voided = (null !== $one && !$one['breakBefore'] && self::inSet($group['voidAfter'], $one))
                    || (null !== $one && null !== $two && !$one['breakBefore'] && !$two['breakBefore'] && self::inSet($group['voidAfter'], $two));
                if (!$voided) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * True when the request at `$at` is someone else's, reported in a warning: "if anyone asks you to share your
     * PIN, report it". Left of the request word: the `to` word, then who is asked, then the asking word; and within
     * `report_reach` words before that, who asks, with no first-person word anywhere in between. A subject of
     * `hostile` ("scammers") is a warning by itself. A subject of `neutral` ("anyone", "a call") is one only when
     * the text says so: a warning stands before the subject, or a condition word stands before it and a warning
     * after the secret, all inside the sentence part.
     *
     * @param Group       $group
     * @param list<WordToken> $stream
     */
    private static function reported(array $group, array $stream, int $at, int $secretEnd): bool
    {
        if ($at < 2 || $stream[$at]['breakBefore'] || !self::inSet($group['to'], $stream[$at - 1])) {
            return false;
        }
        $i = $at - 2;
        while ($i >= 0 && !$stream[$i + 1]['breakBefore'] && !self::inSet($group['ask'], $stream[$i]) && (self::inSet($group['objects'], $stream[$i]) || self::inSet($group['bridges'], $stream[$i]))) {
            --$i;
        }
        if ($i < 0 || $stream[$i + 1]['breakBefore'] || !self::inSet($group['ask'], $stream[$i])) {
            return false;
        }
        for ($j = $i + 1; $j < $at; ++$j) {
            if (self::inSet($group['firstPerson'], $stream[$j])) {
                return false;
            }
        }
        $length = \count($stream);
        for ($j = $i - 1; $j >= 0 && $j >= $i - Data::REPORT_REACH; --$j) {
            if ($stream[$j + 1]['breakBefore'] || self::inSet($group['firstPerson'], $stream[$j])) {
                return false;
            }
            if (self::inSet($group['hostile'], $stream[$j])) {
                return true;
            }
            if (!self::inSet($group['neutral'], $stream[$j])) {
                continue;
            }
            // The start of the sentence part the subject is in
            $partStart = $j;
            while ($partStart > 0 && !$stream[$partStart]['breakBefore']) {
                --$partStart;
            }
            if (self::warningIn($group, $stream, max($partStart, $j - Data::WARNING_REACH), $j)) {
                return true;
            }
            $partEnd = $secretEnd;
            while ($partEnd < $length && !$stream[$partEnd]['breakBefore']) {
                ++$partEnd;
            }

            return self::conditionBefore($group, $stream, $j) && self::warningIn($group, $stream, $secretEnd, min($partEnd, $secretEnd + Data::WARNING_REACH));
        }

        return false;
    }

    /**
     * True when the request at `$at` is excused: it lies inside an allowed phrase, it is negated (and isn't in a
     * question), or it is someone else's, reported in a warning.
     *
     * @param Group                       $group
     * @param list<WordToken>             $stream
     * @param list<array{0: int, 1: int}> $covered
     */
    private static function excused(array $group, array $stream, array $covered, int $at, int $from, int $to): bool
    {
        return self::inside($from, $to, $covered)
            || (!$stream[$at]['question'] && self::negated($group, $stream, $at))
            || self::reported($group, $stream, $at, $to);
    }

    /**
     * The requests for secrets in a text: a request word followed, within `request_reach` words and inside one
     * sentence part, by a secret word; unless the request is negated, is someone else's reported in a warning, or
     * stands inside an allowed phrase. Each is returned once, as `<request word> … <secret word>` in the lists' own
     * spelling. Plain mentions of a secret are not requests.
     *
     * @param SecretRules $rules
     * @param WordList    $list
     *
     * @return list<string>
     */
    public static function secretRequests(string|PreparedText $value, array $rules, array $list): array
    {
        if ([] === $rules['groups']) {
            return [];
        }
        $streams = self::streamsOf(self::prepared($value));
        // Each request found, by where it stands; it is excused when any language that has this request word excuses it
        $found = [];
        $note = static function (string $key, string $written, bool $isExcused) use (&$found): void {
            if (!isset($found[$key])) {
                $found[$key] = ['value' => $written, 'excused' => $isExcused];
            } elseif ($isExcused) {
                $found[$key]['excused'] = true;
            }
        };
        foreach ($streams as $index => $stream) {
            $length = \count($stream);
            // Where each secret word starts, with where it ends: the first entry of the list that matches there
            $secretsAt = [];
            for ($at = 0; $at < $length; ++$at) {
                foreach (self::candidates($rules['secrets'], $stream, $at, true) as $place) {
                    $secret = $rules['secretItems'][$place];
                    $end = self::wordsEnd($stream, $at, $secret, true);
                    if ($end < 0) {
                        continue;
                    }
                    $token = $stream[$at];
                    $secretsAt[$at] = ['end' => $end, 'written' => $secret['written'], 'marked' => $end === $at + 1 && $token['raw'] !== $token['bare'] ? $token['raw'] : null];
                    break;
                }
            }
            if ([] === $secretsAt) {
                continue;
            }
            $covered = self::allowedRanges($stream, $list);
            foreach ($rules['groups'] as $group) {
                for ($at = 0; $at < $length; ++$at) {
                    // The longest request entry that starts here
                    $best = null;
                    $bestEnd = -1;
                    foreach (self::candidates($group['requests'], $stream, $at, false) as $place) {
                        $request = $group['requestItems'][$place];
                        $end = self::patternEnd($stream, $request, $at);
                        if ($end >= 0 && (null === $best || $request['words'] > $best['words'])) {
                            $best = $request;
                            $bestEnd = $end;
                        }
                    }
                    if (null === $best) {
                        continue;
                    }
                    for ($start = $bestEnd; $start <= $bestEnd + Data::REQUEST_REACH && $start < $length; ++$start) {
                        if ($start > $at && $stream[$start]['breakBefore']) {
                            break;
                        }
                        $secret = $secretsAt[$start] ?? null;
                        if (null === $secret || (null !== $secret['marked'] && isset($group['ownMarked'][$secret['marked']]))) {
                            continue;
                        }
                        $note("{$index}:{$at}", "{$best['written']} … {$secret['written']}", self::excused($group, $stream, $covered, $at, $at, $secret['end']));
                        break;
                    }
                }
                if (0 === $group['after']['size']) {
                    continue;
                }
                foreach ($secretsAt as $start => $secret) {
                    if (null !== $secret['marked'] && isset($group['ownMarked'][$secret['marked']])) {
                        continue;
                    }
                    for ($at = $secret['end']; $at <= $secret['end'] + Data::REQUEST_GAP && $at < $length; ++$at) {
                        if ($stream[$at]['breakBefore']) {
                            break;
                        }
                        $matched = null;
                        $end = -1;
                        foreach (self::candidates($group['after'], $stream, $at, false) as $place) {
                            $word = $group['afterItems'][$place];
                            $end = self::wordsEnd($stream, $at, $word, false);
                            if ($end >= 0) {
                                $matched = $word;
                                break;
                            }
                        }
                        if (null === $matched) {
                            continue;
                        }
                        $note("{$index}:{$start}:after", "{$secret['written']} … {$matched['written']}", self::excused($group, $stream, $covered, $start, $start, $end));
                        break;
                    }
                }
            }
        }
        $out = [];
        foreach ($found as $item) {
            if (!$item['excused'] && !\in_array($item['value'], $out, true)) {
                $out[] = $item['value'];
            }
        }

        return $out;
    }

    // CONTACT DETAILS

    /**
     * What the organisation allows in text: `text.contact_details`, compared as a text is (folded, without marks,
     * without the spaces and tabs at its ends), and its web domains (`payease.com`, `*.payease.com`).
     *
     * @param list<string> $contactDetails
     * @param list<string> $domains
     *
     * @return Allowances
     */
    public static function contactAllowances(array $contactDetails, array $domains): array
    {
        return [
            'entries' => array_map(static fn(string $item): string => Bytes::trimSpaces(self::withoutMarks(self::fold($item))), $contactDetails),
            'domains' => $domains,
        ];
    }

    private static function digitsOf(string $value): string
    {
        return (string) preg_replace('/[^0-9]/', '', $value);
    }

    /** @param Allowances $allow */
    private static function hostAllowed(string $host, array $allow): bool
    {
        foreach ($allow['domains'] as $item) {
            if (str_starts_with($item, '*.') ? str_ends_with($host, substr($item, 1)) : $host === $item) {
                return true;
            }
        }
        foreach ($allow['entries'] as $item) {
            if (1 === preg_match('/^[a-z0-9-]+(\.[a-z0-9-]+)+$/D', $item) && ($host === $item || str_ends_with($host, ".{$item}"))) {
                return true;
            }
        }

        return false;
    }

    /** @return array<array-key, true> */
    private static function tlds(): array
    {
        if (null === self::$tlds) {
            self::$tlds = array_fill_keys(Data::TOP_LEVEL_DOMAINS, true);
            // The domains of other scripts are looked for as a text would hold them once folded
            foreach (Data::UNICODE_TOP_LEVEL_DOMAINS as $item) {
                self::$tlds[self::withoutMarks(self::fold($item))] = true;
            }
        }

        return self::$tlds;
    }

    private static function inRange(string $value, int $low, int $high): bool
    {
        $number = (int) $value;

        return $number >= $low && $number <= $high;
    }

    /**
     * `25-12-2026`, `12.25.2026`, `25/12/2026`, `2026-12-25` and `2026-2027`: dates and year ranges, not phone numbers.
     *
     * @param list<string> $groups
     */
    private static function isDate(array $groups): bool
    {
        $year = static fn(string $value): bool => 4 === \strlen($value) && self::inRange($value, 1900, 2100);
        $short = static fn(string $value): bool => \strlen($value) <= 2;
        if (2 === \count($groups)) {
            return $year($groups[0]) && $year($groups[1]);
        }
        if (3 !== \count($groups)) {
            return false;
        }
        [$a, $b, $c] = $groups;
        if ($short($a) && $short($b) && $year($c)) {
            return (self::inRange($a, 1, 31) && self::inRange($b, 1, 12)) || (self::inRange($a, 1, 12) && self::inRange($b, 1, 31));
        }

        return $year($a) && $short($b) && $short($c) && self::inRange($b, 1, 12) && self::inRange($c, 1, 31);
    }

    /**
     * The groups without a decimal part: `1,500.50` is `1`, `500`; `1500,5` is `1500`.
     *
     * @param list<string> $groups
     * @param list<string> $separators
     *
     * @return array{groups: list<string>, separators: list<string>}
     */
    private static function wholePart(array $groups, array $separators): array
    {
        $last = $separators[\count($separators) - 1] ?? null;
        $tail = $groups[\count($groups) - 1];
        if (\count($groups) >= 2 && ('.' === $last || ',' === $last) && \strlen($tail) <= 2 && (2 === \count($groups) || $last !== $separators[0])) {
            return ['groups' => \array_slice($groups, 0, -1), 'separators' => \array_slice($separators, 0, -1)];
        }

        return ['groups' => $groups, 'separators' => $separators];
    }

    /**
     * Thousands written in threes after a first group of one to three digits, all with the same separator.
     *
     * @param list<string> $groups
     * @param list<string> $separators
     * @param list<string> $by
     */
    private static function grouped(array $groups, array $separators, array $by): bool
    {
        $first = $groups[0];
        if (\count($groups) < 2 || \strlen($first) > 3 || str_starts_with($first, '0')) {
            return false;
        }
        if (!\in_array($separators[0], $by, true)) {
            return false;
        }
        foreach ($separators as $item) {
            if ($item !== $separators[0]) {
                return false;
            }
        }
        foreach (\array_slice($groups, 1) as $group) {
            if (3 !== \strlen($group)) {
                return false;
            }
        }

        return true;
    }

    /**
     * `5,000,000`: a count written with commas, never a phone number.
     *
     * @param list<string> $groups
     * @param list<string> $separators
     */
    private static function commaGrouped(array $groups, array $separators): bool
    {
        $whole = self::wholePart($groups, $separators);

        return self::grouped($whole['groups'], $whole['separators'], [',']);
    }

    /**
     * No leading zero, and either at most nine digits in one group or thousands in threes.
     *
     * @param list<string> $groups
     * @param list<string> $separators
     */
    private static function looksLikeAmount(array $groups, array $separators): bool
    {
        $whole = self::wholePart($groups, $separators);
        $first = $whole['groups'][0];
        if (1 === \count($whole['groups'])) {
            return \strlen($first) <= 9 && ('0' === $first || !str_starts_with($first, '0'));
        }

        return self::grouped($whole['groups'], $whole['separators'], [',', '.', ' ']);
    }

    /**
     * The contact details in a text, in the order found, each kind and value once. The text is folded first and
     * its marks are set aside, so digits of any script, full-width forms and letters with accents count.
     *
     * @param Allowances $allow
     *
     * @return list<array{kind: string, value: string}>
     */
    public static function contactDetails(string|PreparedText $value, array $allow): array
    {
        $chars = Bytes::chars(self::withoutMarks(self::prepared($value)->folded));
        $length = \count($chars);
        $found = [];
        $seen = [];
        $add = static function (string $kind, string $item) use (&$found, &$seen): void {
            $key = "{$kind}\n{$item}";
            if (!isset($seen[$key])) {
                $seen[$key] = true;
                $found[] = ['kind' => $kind, 'value' => $item];
            }
        };
        $slice = static fn(int $from, int $to): string => implode('', \array_slice($chars, $from, max(0, $to - $from)));
        $allowedText = static fn(string $item): bool => \in_array($item, $allow['entries'], true);
        $tlds = self::tlds();
        // Positions already explained as part of an email, a web address or a dial code
        $taken = array_fill(0, $length, false);
        $take = static function (int $from, int $to) use (&$taken): void {
            for ($j = $from; $j < $to; ++$j) {
                $taken[$j] = true;
            }
        };
        $isLocal = static fn(?string $char): bool => self::isAsciiWord($char) || (null !== $char && 1 === \strlen($char) && str_contains('._%+-', $char));
        // A label of a host: ASCII letters, digits and hyphens, or letters of another script
        $isLabel = static fn(?string $char): bool => self::isAsciiWord($char) || '-' === $char || (null !== $char && \strlen($char) > 1 && self::isWordChar($char));
        /** A host starting at `$from`: labels joined by dots. */
        $host = static function (int $from) use ($chars, $isLabel, $slice): array {
            $labels = [];
            $at = $from;
            for (;;) {
                $start = $at;
                while ($isLabel($chars[$at] ?? null)) {
                    ++$at;
                }
                if ($at === $start) {
                    break;
                }
                $labels[] = $slice($start, $at);
                if ('.' === ($chars[$at] ?? null) && $isLabel($chars[$at + 1] ?? null)) {
                    ++$at;
                } else {
                    break;
                }
            }

            return ['end' => $at, 'labels' => $labels];
        };
        $isSpace = static fn(string $char): bool => self::has('spaces', $char) || self::has('lines', $char) || "\u{2029}" === $char;
        $untilSpace = static function (int $from) use ($chars, $length, $isSpace): int {
            $at = $from;
            while ($at < $length && $at - $from < 200 && !$isSpace($chars[$at])) {
                ++$at;
            }

            return $at;
        };

        // Email addresses
        for ($i = 0; $i < $length; ++$i) {
            if ('@' !== $chars[$i]) {
                continue;
            }
            $start = $i;
            while ($isLocal($chars[$start - 1] ?? null)) {
                --$start;
            }
            $domain = $host($i + 1);
            $last = $domain['labels'][\count($domain['labels']) - 1] ?? null;
            if ($start === $i || \count($domain['labels']) < 2 || null === $last || !(1 === preg_match('/^[a-z]{2,}$/D', $last) || isset($tlds[$last]))) {
                continue;
            }
            $item = $slice($start, $domain['end']);
            $take($start, $domain['end']);
            if (!$allowedText($item)) {
                $add('email_address', $item);
            }
        }

        // Web addresses: a scheme, "www.", or a host that ends in a top-level domain
        for ($i = 0; $i < $length; ++$i) {
            if ($taken[$i]) {
                continue;
            }
            $before = $chars[$i - 1] ?? null;
            if (':' === $chars[$i] && '/' === ($chars[$i + 1] ?? null) && '/' === ($chars[$i + 2] ?? null) && self::isLetter($before)) {
                $start = $i;
                while (self::isAsciiWord($chars[$start - 1] ?? null) || \in_array($chars[$start - 1] ?? null, ['+', '.', '-'], true)) {
                    --$start;
                }
                $end = $untilSpace($i + 3);
                $target = $host($i + 3);
                $take($start, $end);
                if (!('https' === $slice($start, $i) && \count($target['labels']) >= 2 && self::hostAllowed(implode('.', $target['labels']), $allow))) {
                    $add('web_address', $slice($start, $end));
                }
                $i = $end;
                continue;
            }
            if (!$isLabel($chars[$i]) || $isLabel($before) || '.' === $before || '@' === $before) {
                continue;
            }
            $target = $host($i);
            $labels = $target['labels'];
            $count = \count($labels);
            $last = $labels[$count - 1] ?? '';
            $second = $labels[$count - 2] ?? null;
            $path = '/' === ($chars[$target['end']] ?? null);
            $isAddress = $count >= 2 && null !== $second && 1 === preg_match('/[^0-9-]/', $second) && !$isLabel($chars[$target['end']] ?? null) && ('www' === $labels[0] || isset($tlds[$last]));
            if ($isAddress) {
                $end = $path ? $untilSpace($target['end']) : $target['end'];
                $take($i, $end);
                if (!self::hostAllowed(implode('.', $labels), $allow)) {
                    $add('web_address', $slice($i, $end));
                }
            }
            $i = max($i, $target['end'] - 1);
        }

        // Handles: "@name" that isn't the middle of an email address
        for ($i = 0; $i < $length; ++$i) {
            if ('@' !== $chars[$i] || $taken[$i] || self::isAsciiWord($chars[$i - 1] ?? null)) {
                continue;
            }
            $end = $i + 1;
            while (self::isAsciiWord($chars[$end] ?? null) || '_' === ($chars[$end] ?? null) || '.' === ($chars[$end] ?? null)) {
                ++$end;
            }
            while ($end > $i + 1 && '.' === $chars[$end - 1]) {
                --$end;
            }
            if ($end - $i - 1 < 3) {
                continue;
            }
            $item = $slice($i, $end);
            if (!$allowedText($item)) {
                $add('social_handle', $item);
            }
        }

        // Dial codes: *123#, *123*4*5#, #123#
        for ($i = 0; $i < $length; ++$i) {
            if (('*' !== $chars[$i] && '#' !== $chars[$i]) || !self::isDigit($chars[$i + 1] ?? null)) {
                continue;
            }
            $at = $i;
            while (('*' === ($chars[$at] ?? null) || '#' === ($chars[$at] ?? null)) && self::isDigit($chars[$at + 1] ?? null)) {
                ++$at;
                while (self::isDigit($chars[$at] ?? null)) {
                    ++$at;
                }
            }
            if ('#' !== ($chars[$at] ?? null)) {
                continue;
            }
            $item = $slice($i, $at + 1);
            $take($i, $at + 1);
            if (!$allowedText($item)) {
                $add('ussd_code', $item);
            }
            $i = $at;
        }

        // Letters written for digits inside a run of digits: "O8O3 l23 4567"
        $digitLetters = Data::DIGIT_LETTERS;
        $isDigitLetter = static fn(?string $char): bool => null !== $char && 1 === \strlen($char) && !self::isDigit($char) && isset($digitLetters[$char]);
        $digits = $chars;
        for ($i = 0; $i < $length;) {
            $char = $chars[$i];
            if (!self::isDigit($char) && !$isDigitLetter($char)) {
                ++$i;
                continue;
            }
            $end = $i;
            $real = 0;
            while ($end < $length && (self::isDigit($chars[$end]) || $isDigitLetter($chars[$end]))) {
                if (self::isDigit($chars[$end])) {
                    ++$real;
                }
                ++$end;
            }
            if ($end - $i >= 3 && $real >= 1 && $real < $end - $i && !self::isAsciiWord($chars[$i - 1] ?? null) && !self::isAsciiWord($chars[$end] ?? null)) {
                for ($j = $i; $j < $end; ++$j) {
                    $digits[$j] = $isDigitLetter($chars[$j]) ? (string) $digitLetters[$chars[$j]] : $chars[$j];
                }
            }
            $i = $end;
        }

        // Phone and account numbers: 7 or more digits, alone or in groups
        $isLineBreak = static fn(?string $char): bool => self::has('lines', $char);
        $report = static function (int $from, int $end, array $groups, array $separators, bool $plus, bool $brackets) use (&$taken, $chars, $allow, $add, $slice): void {
            /** @var list<string> $groups */
            /** @var list<string> $separators */
            $all = implode('', $groups);
            if (\strlen($all) < 7) {
                return;
            }
            for ($j = $from; $j < $end; ++$j) {
                if ($taken[$j]) {
                    return;
                }
            }
            if (!$plus && !$brackets) {
                if (self::commaGrouped($groups, $separators) || self::isDate($groups)) {
                    return;
                }
                if (self::looksLikeAmount($groups, $separators) && self::isAmount($chars, $from, $end)) {
                    return;
                }
            }
            foreach ($allow['entries'] as $item) {
                $own = self::digitsOf($item);
                if (\strlen($own) >= 7 && $own === $all) {
                    return;
                }
            }
            $add('phone_or_account_number', $slice($from, $end));
        };
        for ($i = 0; $i < $length; ++$i) {
            if (!self::isDigit($digits[$i]) || self::isDigit($digits[$i - 1] ?? null)) {
                continue;
            }
            $plus = '+' === ($chars[$i - 1] ?? null);
            $groups = [];
            $starts = [];
            $ends = [];
            $separators = [];
            $lineBreakAfter = [];
            $at = $i;
            $brackets = false;
            for (;;) {
                $start = $at;
                while (self::isDigit($digits[$at] ?? null)) {
                    ++$at;
                }
                $groups[] = implode('', \array_slice($digits, $start, $at - $start));
                $starts[] = $start;
                $ends[] = $at;
                // What may stand between two groups: any run of spaces, at most one line break and at most three
                // other separators
                $next = $at;
                $others = 0;
                $breaks = 0;
                for (; $next < $length; ++$next) {
                    $char = $chars[$next];
                    if (self::has('spaces', $char)) {
                        continue;
                    }
                    if ($isLineBreak($char)) {
                        if (!("\n" === $char && "\r" === ($chars[$next - 1] ?? null))) {
                            ++$breaks;
                        }
                        if ($breaks > 1) {
                            break;
                        }
                        continue;
                    }
                    if (!self::has('numbers', $char) || 3 === $others) {
                        break;
                    }
                    ++$others;
                }
                if ($next === $at || $breaks > 1 || !self::isDigit($digits[$next] ?? null)) {
                    break;
                }
                $between = \array_slice($chars, $at, $next - $at);
                $text = implode('', $between);
                if (str_contains($text, '(') || str_contains($text, ')')) {
                    $brackets = true;
                }
                // One separator character is itself; a run of spaces and line breaks is a space; anything else is kept whole
                if (1 === \count($between) && !$isLineBreak($text)) {
                    $separators[] = $text;
                } else {
                    $blank = true;
                    foreach ($between as $item) {
                        if (!self::has('spaces', $item) && !$isLineBreak($item)) {
                            $blank = false;
                        }
                    }
                    $separators[] = $blank ? ' ' : $text;
                }
                $lineBreakAfter[] = $breaks > 0;
                $at = $next;
            }
            $from = $plus ? $i - 1 : $i;
            $end = $ends[\count($ends) - 1];
            $i = $end - 1;
            $total = \strlen(implode('', $groups));
            if ($total >= 10 || !\in_array(true, $lineBreakAfter, true)) {
                $report($from, $end, $groups, $separators, $plus, $brackets);
                continue;
            }
            // A number of fewer than ten digits doesn't run over a line break: each line's part is looked at by itself
            $first = 0;
            $count = \count($separators);
            for ($j = 0; $j <= $count; ++$j) {
                if ($j < $count && true !== $lineBreakAfter[$j]) {
                    continue;
                }
                $report(0 === $first ? $from : $starts[$first], $ends[$j], \array_slice($groups, $first, $j + 1 - $first), \array_slice($separators, $first, $j - $first), $plus && 0 === $first, $brackets);
                $first = $j + 1;
            }
        }

        return $found;
    }

    /**
     * True when the number from `$from` to `$to` stands right after or right before a currency sign or word, with
     * at most one space between. A word of `currency_prefixes` counts only straight before the digits.
     *
     * @param list<string> $chars
     */
    private static function isAmount(array $chars, int $from, int $to): bool
    {
        $before = $from - 1;
        $spaced = ' ' === ($chars[$before] ?? null);
        if ($spaced) {
            --$before;
        }
        $sign = $chars[$before] ?? null;
        if (self::has('currency', $sign)) {
            return true;
        }
        if (self::isLetter($sign)) {
            $start = $before;
            while (self::isLetter($chars[$start - 1] ?? null)) {
                --$start;
            }
            if (!self::isDigit($chars[$start - 1] ?? null)) {
                $word = implode('', \array_slice($chars, $start, $before + 1 - $start));
                if (\in_array($word, Data::CURRENCY_WORDS, true) || (!$spaced && \in_array($word, Data::CURRENCY_PREFIXES, true))) {
                    return true;
                }
            }
        }
        $after = $to;
        if (' ' === ($chars[$after] ?? null)) {
            ++$after;
        }
        $next = $chars[$after] ?? null;
        if (self::has('currency', $next)) {
            return true;
        }
        if (self::isLetter($next)) {
            $end = $after;
            while (self::isLetter($chars[$end] ?? null)) {
                ++$end;
            }
            if (!self::isDigit($chars[$end] ?? null) && \in_array(implode('', \array_slice($chars, $after, $end - $after)), Data::CURRENCY_WORDS, true)) {
                return true;
            }
        }

        return false;
    }

    /**
     * The `{name}` tokens of a text: what it asks the phone to fill in.
     *
     * @return list<string>
     */
    public static function placeholdersIn(string $value): array
    {
        $out = [];
        if (false !== preg_match_all('/\{([^{}]*)\}/', $value, $matches)) {
            foreach ($matches[1] as $name) {
                if (!\in_array($name, $out, true)) {
                    $out[] = $name;
                }
            }
        }

        return $out;
    }

    /**
     * The built-in secret words as a phone compares them: folded, without marks, look-alikes read as letters.
     *
     * @return list<string>
     */
    public static function valueSecretWords(): array
    {
        $out = [];
        foreach (Data::SECRET_WORDS as $list) {
            foreach (self::entries($list) as $item) {
                $words = implode(' ', $item['keys']);
                if ('unspaced' !== $item['kind'] && 1 === preg_match('/^[a-z0-9 ]+$/D', $words) && !\in_array($words, $out, true)) {
                    $out[] = $words;
                }
            }
        }

        return $out;
    }
}
