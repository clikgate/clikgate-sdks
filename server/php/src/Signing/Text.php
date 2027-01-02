<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The text rules: folding a text so that case, accents, look-alike letters and digits of any script compare as one
 * thing, then finding requests for secrets, blocked words and contact details in it, as the text is sent and in
 * the orders a screen shows it in. Every step is spelt out and uses only the fixed tables of {@see Data}: nothing
 * here asks the runtime about Unicode (no normalisation, no case mapping, no character classes), so every Clikgate
 * SDK gives the same answer for the same text.
 *
 * @phpstan-type WordToken array{raw: string, bare: string, key: string, single: bool, breakBefore: bool, commaBefore: bool, question: bool, placeholder: ?string, offset: int, size: int, pauseBefore: bool, cut: bool, ends: int}
 * @phpstan-type Entry array{id: int, written: string, kind: string, raws: list<string>, bares: list<string>, keys: list<string>, run: string}
 * @phpstan-type Pattern array{id: int, written: string, kind: string, raws: list<string>, keys: list<string>, parts: list<Entry>, words: int}
 * @phpstan-type Index array{exact: array<array-key, list<int>>, loose: array<array-key, list<int>>, several: list<int>, size: int}
 * @phpstan-type WordSet array{bares: array<array-key, true>, raws: array<array-key, true>}
 * @phpstan-type Group array{requests: Index, requestItems: list<Pattern>, after: Index, afterItems: list<Entry>, own: WordSet, secondPerson: WordSet, subordinators: WordSet, openers: WordSet, negations: list<Entry>, subjectNegations: list<Entry>, prepositions: WordSet, determiners: WordSet, pronouns: WordSet, auxiliaries: WordSet, linked: WordSet, particles: WordSet, conjunctions: WordSet, softeners: WordSet, emphasis: WordSet, voidBefore: WordSet, conditions: list<Entry>, ask: WordSet, objects: WordSet, to: WordSet, askingForms: WordSet, announcing: WordSet, hostile: WordSet, neutral: WordSet, warnings: list<Entry>, cautions: WordSet, reaching: WordSet, posing: list<Entry>, thirdPerson: WordSet, demonstratives: WordSet, relatives: WordSet, verdicts: WordSet, being: WordSet, articles: WordSet, refusals: WordSet, firstPerson: WordSet, ownMarked: array<array-key, true>}
 * @phpstan-type Requests array{ends: array<int, int>, startOf: array<int, int>, entries: array<int, Pattern>, pieces: array<int, list<array{0: int, 1: int}>>}
 * @phpstan-type WordList array{blocked: Index, blockedItems: list<Entry>, blockedOrder: list<Entry>, allowed: list<Entry>}
 * @phpstan-type SecretRules array{groups: list<Group>, secrets: Index, secretItems: list<Entry>}
 * @phpstan-type Allowances array{entries: list<string>, domains: list<string>}
 * @phpstan-type DisplayOrders array{fromLeft: list<string>, fromRight: list<string>}
 */
final class Text
{
    /** How a screen sets one code point: with what stands around it, from the left, from the right, as a digit. */
    private const NEUTRAL = 0;
    private const LEFT = 1;
    private const RIGHT = 2;
    private const DIGIT = 3;
    /** The most digits a count or an amount holds before its decimal part: a longer number is taken for a phone or account number. */
    private const MAX_AMOUNT_DIGITS = 9;
    /** The paragraph separator: it ends a sentence part wherever it stands. */
    /** The paragraph separator: a line break for the words of a text, and a sign between the groups of a number. */
    private const PARAGRAPH = "\u{2029}";
    // What ends a sentence part between two words: directly after the word before (nothing but spaces and line
    // breaks between), or after something else; and whether a question mark is among it
    private const ENDS_DIRECT = 1;
    private const ENDS_DIRECT_QUESTION = 2;
    private const ENDS_OTHER = 4;
    private const ENDS_OTHER_QUESTION = 8;
    /** The words that say how to reach somebody, which a name of several words may not hold. */
    private const VALUE_CONTACT_WORDS = [
        'call', 'dial', 'text', 'sms', 'email', 'mail', 'message', 'dm', 'inbox', 'chat', 'whatsapp', 'telegram', 'instagram', 'facebook', 'messenger', 'twitter', 'tiktok',
        'snapchat', 'signal', 'viber', 'imo', 'wechat', 'skype', 'gmail', 'yahoo', 'hotmail', 'outlook', 'ussd',
    ];

    /** @var array<int, list<int>>|null the folding table, as code points */
    private static ?array $foldMap = null;
    /** @var array<string, bool> */
    private static array $wordChars = [];
    /** @var array<string, bool> */
    private static array $markChars = [];
    /** @var array<int, int> */
    private static array $kinds = [];
    /** @var array<int, bool> */
    private static array $digitLikes = [];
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

    private static function has(string $table, ?string $char): bool
    {
        if (null === $char) {
            return false;
        }
        $set = match ($table) {
            'inner' => self::set('inner', Data::INNER_SIGNS),
            'lines' => self::set('lines', Data::LINE_BREAKS),
            'ends' => self::set('ends', Data::LINE_ENDS),
            'spaces' => self::set('spaces', Data::SPACES),
            'clause' => self::set('clause', Data::CLAUSE_ENDS),
            'pauses' => self::set('pauses', Data::PAUSES),
            'open' => self::set('open', Data::OPEN_WORDS),
            'question' => self::set('question', Data::QUESTION_MARKS),
            'commas' => self::set('commas', Data::COMMAS),
            'joiners' => self::set('joiners', Data::NUMBER_JOINERS),
            'signs' => self::set('signs', Data::PLACEHOLDER_SIGNS),
            'soft' => self::set('soft', Data::PLACEHOLDER_SOFT_SIGNS),
            'currencyWords' => self::set('currencyWords', Data::CURRENCY_WORDS),
            'prefixes' => self::set('prefixes', Data::CURRENCY_PREFIXES),
            'quotes' => self::set('quotes', Data::QUOTES),
            'wordJoiners' => self::set('wordJoiners', Data::WORD_JOINERS),
            'numberDashes' => self::set('numberDashes', Data::NUMBER_DASHES),
            'held' => self::set('held', Data::VALUE_HELD_WORDS),
            default => self::set('currency', Data::CURRENCY_SIGNS),
        };

        return isset($set[$char]);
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

    /** @param list<int> $points */
    private static function text(array $points): string
    {
        $out = '';
        foreach ($points as $point) {
            $out .= Bytes::fromCodePoint($point);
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
     * 1. below U+007F, `A` to `Z` become `a` to `z`;
     * 2. a code point of the table's `remove` ranges, or U+007F, is dropped (invisible characters, direction marks,
     *    variation selectors, and the controls a screen draws nothing for);
     * 3. a Hangul syllable comes apart into its letters, by arithmetic;
     * 4. any other code point is replaced by what the table's `map` gives for it, or kept when it isn't there;
     * 5. in every run of marks, the marks are put in ascending order, so the order they were typed in doesn't matter.
     *
     * With `$apart`, a dropped code point that follows a word character leaves a space: the reading in which two
     * words that an invisible character holds together are two words.
     */
    public static function fold(string $value, bool $apart = false): string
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
            if ($codePoint < 0x7F) {
                $out[] = $codePoint >= 0x41 && $codePoint <= 0x5A ? $codePoint + 0x20 : $codePoint;
            } elseif (0x7F === $codePoint || Bytes::inRanges($codePoint, Data::FOLD_REMOVE)) {
                $last = $out[\count($out) - 1] ?? null;
                if ($apart && null !== $last && self::isWordPoint($last)) {
                    $out[] = 0x20;
                }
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

        return self::text(array_values($out));
    }

    /** True for a code point that is part of a word in a folded text: `a` to `z`, a digit, or anything from U+0080 that isn't a separator. */
    private static function isWordPoint(int $codePoint): bool
    {
        if ($codePoint < 0x80) {
            return ($codePoint >= 0x61 && $codePoint <= 0x7A) || ($codePoint >= 0x30 && $codePoint <= 0x39);
        }

        return !Bytes::inRanges($codePoint, Data::SEPARATORS);
    }

    /**
     * A text with its glued words set apart, before it is folded: a space where a small letter is followed by a
     * capital ("EnterYourPIN"), and on both sides of the last capital of a run of capitals that a small letter
     * follows ("PINcode", "PINCode"). A capital and a small letter are what the tables `capitals` and
     * `small_letters` say, in every script and every style of letter.
     */
    public static function capitalsApart(string $value): string
    {
        $points = self::codePoints($value);
        $upper = static fn(?int $point): bool => null !== $point && ($point < 0x80 ? $point >= 0x41 && $point <= 0x5A : Bytes::inRanges($point, Data::CAPITALS));
        $lower = static fn(?int $point): bool => null !== $point && ($point < 0x80 ? $point >= 0x61 && $point <= 0x7A : Bytes::inRanges($point, Data::SMALL_LETTERS));
        $out = '';
        $count = \count($points);
        for ($i = 0; $i < $count; ++$i) {
            $point = $points[$i];
            $isUpper = $upper($point);
            $last = $isUpper && $upper($points[$i - 1] ?? null) && $lower($points[$i + 1] ?? null);
            if ($isUpper && ($lower($points[$i - 1] ?? null) || $last)) {
                $out .= ' ';
            }
            $out .= Bytes::fromCodePoint($point);
            if ($last) {
                $out .= ' ';
            }
        }

        return $out;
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
     * What a text does with the order it is shown in: `refused` when it holds an embedding, an override or an
     * isolate, or a direction mark and no right-to-left character; `mixed` when it holds a right-to-left character
     * (it is then also read in the orders a screen shows it in); `plain` otherwise.
     */
    public static function textDirection(string $value): string
    {
        $marks = false;
        $rightToLeft = false;
        $controls = false;
        $points = self::codePoints($value);
        foreach ($points as $i => $codePoint) {
            // A carriage return is a line end only with its line feed: by itself screens differ on it
            if (0x0D === $codePoint ? 0x0A !== ($points[$i + 1] ?? null) : \in_array($codePoint, Data::LINE_CONTROLS, true)) {
                $controls = true;
            }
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
        if ($rightToLeft) {
            return $controls ? 'refused' : 'mixed';
        }

        return $marks ? 'refused' : 'plain';
    }

    // THE ORDER A SCREEN SHOWS

    /** True when the code point is read as digits and nothing else (`7`, a digit of any script, a circled digit). */
    private static function digitLike(int $codePoint): bool
    {
        if ($codePoint < 0x80) {
            return $codePoint >= 0x30 && $codePoint <= 0x39;
        }
        if (!isset(self::$digitLikes[$codePoint])) {
            $folded = self::fold(Bytes::fromCodePoint($codePoint));
            self::$digitLikes[$codePoint] = '' !== $folded && 1 === preg_match('/^[0-9]+$/D', $folded);
        }

        return self::$digitLikes[$codePoint];
    }

    /**
     * How a screen sets one code point: from the left (a letter, or anything that is read as one), from the right
     * (the right-to-left characters), as a digit (which follows what stands before it), or with whatever stands
     * around it (spaces, punctuation and signs).
     */
    private static function kindOf(int $codePoint): int
    {
        if ($codePoint < 0x80) {
            if (($codePoint >= 0x41 && $codePoint <= 0x5A) || ($codePoint >= 0x61 && $codePoint <= 0x7A)) {
                return self::LEFT;
            }

            return $codePoint >= 0x30 && $codePoint <= 0x39 ? self::DIGIT : self::NEUTRAL;
        }
        if (isset(self::$kinds[$codePoint])) {
            return self::$kinds[$codePoint];
        }
        // By its bidirectional class and by nothing else: what a character is read as says nothing about where a
        // screen puts it
        $kind = self::NEUTRAL;
        if (\in_array($codePoint, Data::RIGHT_TO_LEFT_MARKS, true) || Bytes::inRanges($codePoint, Data::RIGHT_TO_LEFT)) {
            $kind = self::RIGHT;
        } elseif (Data::LEFT_TO_RIGHT_MARK === $codePoint || Bytes::inRanges($codePoint, Data::LEFT_TO_RIGHT)) {
            $kind = self::LEFT;
        } elseif (Bytes::inRanges($codePoint, Data::EUROPEAN_NUMBERS)) {
            $kind = self::DIGIT;
        }

        return self::$kinds[$codePoint] = $kind;
    }

    /**
     * One line cut into its parts. Every character has a side: a letter the left, a right-to-left character the
     * right, a digit the side of the last letter or right-to-left character before it (of the first one of the
     * line when none stands before it; the left when the line has none), and a mark the side of what it stands on.
     * A part is a longest run of characters of one side, with what stands between them. What stands between two
     * parts, and at the ends of the line, belongs to neither.
     *
     * @param list<int>        $line
     * @param array<int, int>  $spans the placeholders of the whole text: 1 for a `{`, 2 for what follows it
     *
     * @return array{segments: list<array{from: int, to: int, side: int}>, first: int, parts: int}
     */
    private static function segmentsOf(array $line, array $spans, int $offset): array
    {
        $count = \count($line);
        $sides = [];
        $first = self::NEUTRAL;
        for ($i = 0; $i < $count; ++$i) {
            // A placeholder takes no side: a phone puts something there as a piece of its own
            $kind = 0 !== ($spans[$offset + $i] ?? 0) ? self::NEUTRAL : self::kindOf($line[$i]);
            $sides[$i] = $kind;
            if (self::NEUTRAL === $first && (self::LEFT === $kind || self::RIGHT === $kind)) {
                $first = $kind;
            }
        }
        $last = self::NEUTRAL === $first ? self::LEFT : $first;
        for ($i = 0; $i < $count; ++$i) {
            $point = $line[$i];
            if ($i > 0 && $point >= 0x300 && Bytes::inRanges($point, Data::NONSPACING_MARKS)) {
                $sides[$i] = $sides[$i - 1];
            } elseif (self::DIGIT === $sides[$i]) {
                $sides[$i] = $last;
            } elseif (self::NEUTRAL !== $sides[$i]) {
                $last = $sides[$i];
            }
        }
        $segments = [];
        $parts = 0;
        $at = 0;
        while ($at < $count) {
            if (self::NEUTRAL === $sides[$at]) {
                $end = $at;
                while ($end < $count && self::NEUTRAL === $sides[$end]) {
                    ++$end;
                }
                $segments[] = ['from' => $at, 'to' => $end, 'side' => self::NEUTRAL];
                $at = $end;
                continue;
            }
            $side = $sides[$at];
            $end = $at + 1;
            for ($next = $end; $next < $count; ++$next) {
                if (self::NEUTRAL === $sides[$next]) {
                    continue;
                }
                if ($sides[$next] !== $side) {
                    break;
                }
                $end = $next + 1;
            }
            $segments[] = ['from' => $at, 'to' => $end, 'side' => $side];
            ++$parts;
            $at = $end;
        }

        return ['segments' => $segments, 'first' => $first, 'parts' => $parts];
    }

    /**
     * A stretch of a line cut into units: a placeholder whole, and every other character with the marks and the
     * invisible characters that follow it. `$spans` marks the placeholders of the stretch (1 for a `{`, 2 for what
     * follows it), by the place of each code point in the stretch.
     *
     * @param list<int>       $stretch
     * @param array<int, int> $spans
     *
     * @return list<array{points: non-empty-list<int>, placeholder: bool}>
     */
    private static function unitsOf(array $stretch, array $spans): array
    {
        $units = [];
        foreach ($stretch as $i => $point) {
            $span = $spans[$i] ?? 0;
            $tail = \count($units) - 1;
            if (1 === $span) {
                $units[] = ['points' => [$point], 'placeholder' => true];
            } elseif ($tail >= 0 && (2 === $span || ($point >= 0x80 && (self::isMarkPoint($point) || Bytes::inRanges($point, Data::FOLD_REMOVE))))) {
                $unit = $units[$tail];
                $unit['points'][] = $point;
                $units[$tail] = $unit;
            } else {
                $units[] = ['points' => [$point], 'placeholder' => false];
            }
        }

        return $units;
    }

    /**
     * A right-to-left part as a screen sets it, read from the left: its units in reverse, with every number kept
     * as it is. A number is a run of digits, with any one of `+ - , . / :` that has a digit directly on both sides.
     *
     * @param list<int>       $part
     * @param array<int, int> $spans
     *
     * @return list<int>
     */
    private static function mirrored(array $part, array $spans): array
    {
        $points = [];
        $digit = [];
        $joiner = [];
        foreach (self::unitsOf($part, $spans) as $unit) {
            $point = $unit['points'][0];
            $points[] = $unit['points'];
            $digit[] = !$unit['placeholder'] && self::digitLike($point);
            $joiner[] = !$unit['placeholder'] && $point < 0x80 && self::has('joiners', Bytes::fromCodePoint($point));
        }
        $atoms = [];
        $count = \count($points);
        for ($i = 0; $i < $count; ++$i) {
            $joins = ($digit[$i] && $i > 0 && ($digit[$i - 1] || ($joiner[$i - 1] && true === ($digit[$i - 2] ?? false))))
                || ($joiner[$i] && true === ($digit[$i - 1] ?? false) && true === ($digit[$i + 1] ?? false));
            $tail = \count($atoms) - 1;
            if ($joins && $tail >= 0) {
                foreach ($points[$i] as $point) {
                    $atoms[$tail][] = $point;
                }
            } else {
                $atoms[] = $points[$i];
            }
        }
        $out = [];
        for ($i = \count($atoms) - 1; $i >= 0; --$i) {
            foreach ($atoms[$i] as $point) {
                $out[] = $point;
            }
        }

        return $out;
    }

    /**
     * What stands between two parts of a line that is set from the other side: it runs the other way too, so its
     * units stand in reverse order. That puts a placeholder on the other side of a full stop next to it.
     *
     * @param list<int>       $gap
     * @param array<int, int> $spans
     *
     * @return list<int>
     */
    private static function turnedGap(array $gap, array $spans): array
    {
        $out = [];
        foreach (array_reverse(self::unitsOf($gap, $spans)) as $unit) {
            foreach ($unit['points'] as $point) {
                $out[] = $point;
            }
        }

        return $out;
    }

    /**
     * The orders a screen shows a text in. A screen sets every line by itself. In a line set from the right, the
     * parts that run from the left stand in reverse order; in a line set from the left, an eye that reads from the
     * right meets the parts in reverse order. What stands between the parts of such a line runs the other way
     * with them. A placeholder (`{`, one of the five names, `}`, as the text was sent) takes no side and stays
     * whole: a phone puts something there as a piece of its own. `fromLeft`: the text as an eye reads it from the
     * left, with every line set from its first letter or right-to-left character, with every line set from the
     * left, and with every line set from the right (those that differ). `fromRight`: the text as an eye reads it
     * from the right, where that differs from the order it was sent in.
     *
     * @return DisplayOrders
     */
    public static function displayOrders(string $value): array
    {
        $points = self::codePoints($value);
        $total = \count($points);
        // For each character: 0, or 1 for the `{` of a placeholder and 2 for the rest of it
        $chars = \array_map(Bytes::fromCodePoint(...), $points);
        $spans = array_fill(0, $total, 0);
        for ($i = 0; $i < $total; ++$i) {
            $found = '{' === $chars[$i] ? self::placeholderAt($chars, $i) : null;
            if (null === $found) {
                continue;
            }
            $spans[$i] = 1;
            for ($j = $i + 1; $j < $found['end']; ++$j) {
                $spans[$j] = 2;
            }
            $i = $found['end'] - 1;
        }
        // 0: from the left, each line from its first strong character; 1: every line from the left; 2: every line
        // from the right; 3: from the right, each line from its first strong character; 4: from the right, every
        // line from the left
        $out = [];
        for ($k = 0; $k < 5; ++$k) {
            $out[$k] = '';
        }
        $start = 0;
        for ($at = 0; $at <= $total; ++$at) {
            $end = $at === $total || self::has('ends', Bytes::fromCodePoint($points[$at]));
            if (!$end) {
                continue;
            }
            $line = \array_slice($points, $start, $at - $start);
            ['segments' => $segments, 'first' => $first, 'parts' => $parts] = self::segmentsOf($line, $spans, $start);
            // A line of one part has nothing to put in another order but what stands around the part. A screen sets a
            // line whose one part runs from the right from the right: what was sent before the part is shown after it
            $alone = false;
            foreach ($segments as $segment) {
                if (1 === $parts && self::RIGHT === $segment['side']) {
                    $alone = true;
                }
            }
            $arrange = static function (bool $turn, bool $mirror) use ($segments, $parts, $line, $spans, $start, $alone): string {
                $turned = $turn && ($parts >= 2 || ($mirror && $alone));
                $out = '';
                foreach ($turned ? array_reverse($segments) : $segments as $segment) {
                    $length = $segment['to'] - $segment['from'];
                    $stretch = \array_slice($line, $segment['from'], $length);
                    $marked = \array_slice($spans, $start + $segment['from'], $length);
                    if (self::NEUTRAL === $segment['side']) {
                        $out .= self::text($turned ? self::turnedGap($stretch, $marked) : $stretch);
                    } else {
                        $out .= self::text($mirror && self::RIGHT === $segment['side'] ? self::mirrored($stretch, $marked) : $stretch);
                    }
                }

                return $out;
            };
            $out[0] .= $arrange(self::RIGHT === $first, true);
            $out[1] .= $arrange(false, true);
            $out[2] .= $arrange(true, true);
            $out[3] .= $arrange(self::LEFT === $first, false);
            $out[4] .= $arrange(true, false);
            if ($at < $total) {
                $breakChar = Bytes::fromCodePoint($points[$at]);
                for ($k = 0; $k < 5; ++$k) {
                    $out[$k] .= $breakChar;
                }
            }
            $start = $at + 1;
        }
        $texts = $out;
        $fromLeft = [];
        foreach (\array_slice($texts, 0, 3) as $item) {
            if (!\in_array($item, $fromLeft, true)) {
                $fromLeft[] = $item;
            }
        }
        $fromRight = [];
        foreach (\array_slice($texts, 3) as $item) {
            if ($item !== $value && !\in_array($item, $fromRight, true)) {
                $fromRight[] = $item;
            }
        }

        return ['fromLeft' => $fromLeft, 'fromRight' => $fromRight];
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

    /** True for a word character from U+0080 that isn't a mark: a letter or a digit that folding left in its own script. */
    private static function isForeign(string $char): bool
    {
        return \strlen($char) > 1 && self::isWordChar($char) && !self::isMark($char);
    }

    /**
     * One past the `}` of the placeholder that starts at `$at` (`{`, one of the five names, `}`), with its name;
     * else null.
     *
     * @param list<string> $chars
     *
     * @return array{end: int, name: string}|null
     */
    private static function placeholderAt(array $chars, int $at): ?array
    {
        if ('{' !== ($chars[$at] ?? null)) {
            return null;
        }
        foreach (Data::PLACEHOLDERS as $name) {
            $length = \strlen($name);
            if ('}' !== ($chars[$at + $length + 1] ?? null)) {
                continue;
            }
            if (implode('', \array_slice($chars, $at + 1, $length)) === $name) {
                return ['end' => $at + $length + 2, 'name' => $name];
            }
        }

        return null;
    }

    /**
     * The words of a folded text, with what stands between them.
     * - A word is a run of ASCII letters and digits and of characters from U+0080 that aren't separators.
     * - With `$keepSigns`, a run of inner signs with an ASCII letter or digit on both sides is part of the word.
     * - A sentence part ends at a clause end that doesn't have a word character directly on both sides, and at a
     *   blank line. One line break is a space.
     * - With `$latin` (the Latin reading): a word also ends where an ASCII letter or digit meets a letter of another
     *   script, and a word of one such letter is no word.
     * - A placeholder (`{campaign_name}`) is one word, which matches no entry: what a phone puts there is not known.
     * - With `$digits`: a word also ends where a letter and a digit meet (`enter0your` is three words).
     * - A pause (a hyphen, a dash, a bullet) ends a sentence part only as the first character of its line. A full
     *   stop next to another full stop is a pause too. And nothing ends a sentence part directly after a word that
     *   never ends one (`your`), with only spaces and line breaks between.
     *
     * @return list<WordToken>
     */
    private static function tokens(string $folded, bool $keepSigns, bool $latin = false, bool $digits = false, int &$tail = 0): array
    {
        $chars = Bytes::chars($folded);
        $length = \count($chars);
        $out = [];
        // What is being read: the word so far and what stood before it. `digit`: whether the last character of
        // the word that is no mark was a digit; `afterWord`: nothing but spaces met since the last word; `seen`:
        // the word characters met so far, and `wordStart` how many stood before the word being read
        $state = ['current' => '', 'foreign' => false, 'pendingBreak' => false, 'pendingComma' => false, 'pendingPause' => false, 'ends' => 0, 'clauseStart' => 0, 'digit' => null, 'afterWord' => false, 'seen' => 0, 'wordStart' => 0];
        $lineBreaks = 0;
        // True until the first character of a line that is no space
        $lineStart = true;
        for ($i = 0; $i < $length; ++$i) {
            $char = $chars[$i];
            $filled = '{' === $char ? self::placeholderAt($chars, $i) : null;
            if (null !== $filled) {
                self::flushWord($out, $state, $latin);
                $word = "{{$filled['name']}}";
                $count = \count($out);
                if ($state['pendingBreak']) {
                    $state['clauseStart'] = $count;
                }
                $out[] = ['raw' => $word, 'bare' => $word, 'key' => $word, 'single' => false, 'breakBefore' => $state['pendingBreak'] && $count > 0, 'commaBefore' => $state['pendingComma'] && $count > 0, 'question' => false, 'placeholder' => $filled['name'], 'offset' => $state['seen'], 'size' => 1, 'pauseBefore' => $state['pendingPause'] && $count > 0, 'cut' => false, 'ends' => $count > 0 ? $state['ends'] : 0];
                ++$state['seen'];
                $state['pendingBreak'] = false;
                $state['pendingComma'] = false;
                $state['pendingPause'] = false;
                $state['ends'] = 0;
                $lineBreaks = 0;
                $lineStart = false;
                $state['afterWord'] = false;
                $i = $filled['end'] - 1;
                continue;
            }
            if (self::isWordChar($char)) {
                if ($latin && !self::isMark($char)) {
                    $other = self::isForeign($char);
                    if ('' !== $state['current'] && $other !== $state['foreign']) {
                        self::flushWord($out, $state, $latin);
                    }
                    $state['foreign'] = $other;
                }
                if ($digits && !self::isMark($char)) {
                    // A letter after a digit, or a digit after a letter, starts a new word
                    $now = self::isDigit($char);
                    if ('' !== $state['current'] && null !== $state['digit'] && $state['digit'] !== $now) {
                        self::flushWord($out, $state, $latin);
                    }
                    $state['digit'] = $now;
                }
                if ('' === $state['current']) {
                    $state['wordStart'] = $state['seen'];
                }
                ++$state['seen'];
                $state['current'] .= $char;
                $lineBreaks = 0;
                $lineStart = false;
                continue;
            }
            if ($keepSigns && self::has('inner', $char) && self::isAsciiWord($chars[$i - 1] ?? null)) {
                $end = $i;
                while (self::has('inner', $chars[$end] ?? null)) {
                    ++$end;
                }
                if (self::isAsciiWord($chars[$end] ?? null)) {
                    $state['current'] .= implode('', \array_slice($chars, $i, $end - $i));
                    $i = $end - 1;
                    continue;
                }
            }
            self::flushWord($out, $state, $latin);
            // The last word is one that never ends a sentence, and nothing but spaces and line breaks came after it
            $direct = $state['afterWord'];
            $open = $direct && self::isOpenWord($out[\count($out) - 1] ?? null);
            if (self::has('lines', $char)) {
                // A carriage return and its line feed are one line break
                if (!("\n" === $char && "\r" === ($chars[$i - 1] ?? null))) {
                    ++$lineBreaks;
                }
                if ($lineBreaks >= 2) {
                    $state['ends'] |= $direct ? self::ENDS_DIRECT : self::ENDS_OTHER;
                }
                if ($lineBreaks >= 2 && !$open) {
                    $state['pendingBreak'] = true;
                }
                // One line break is a space for a request ("Enter your", new line, "PIN"), and parts what is said for an excuse
                $state['pendingPause'] = true;
                $lineStart = true;
                continue;
            }
            if (self::has('spaces', $char)) {
                continue;
            }
            $lineBreaks = 0;
            $state['afterWord'] = false;
            $between = self::isWordChar($chars[$i - 1] ?? null) && self::isWordChar($chars[$i + 1] ?? null);
            if (self::has('pauses', $char)) {
                // A hyphen, a dash or a bullet starts an item of a list at the start of a line, and is a pause anywhere else
                if ($lineStart) {
                    $state['ends'] |= $direct ? self::ENDS_DIRECT : self::ENDS_OTHER;
                }
                if ($lineStart && !$open) {
                    $state['pendingBreak'] = true;
                }
                // Between two words that it does not join ("re-enter"), it parts what is said
                if (!$between) {
                    $state['pendingPause'] = true;
                }
                $lineStart = false;
                continue;
            }
            $lineStart = false;
            $ellipsis = '.' === $char && ('.' === ($chars[$i - 1] ?? null) || '.' === ($chars[$i + 1] ?? null));
            // Directly between two word characters a mark ends nothing (`3.5`, `your.pin`)
            $ending = self::has('clause', $char) && !$between && !$ellipsis;
            if ($ending) {
                $question = self::has('question', $char);
                $state['ends'] |= $direct ? (self::ENDS_DIRECT | ($question ? self::ENDS_DIRECT_QUESTION : 0)) : (self::ENDS_OTHER | ($question ? self::ENDS_OTHER_QUESTION : 0));
            }
            if ($ending && !$open) {
                $state['pendingBreak'] = true;
                if (self::has('question', $char)) {
                    $count = \count($out);
                    for ($j = $state['clauseStart']; $j < $count; ++$j) {
                        $token = $out[$j];
                        $token['question'] = true;
                        $out[$j] = $token;
                    }
                }
            } elseif (self::has('commas', $char)) {
                $state['pendingComma'] = true;
            } elseif (!self::has('quotes', $char) && !($between && self::has('wordJoiners', $char))) {
                // Anything else that stands between two words parts what is said: a mark that ends nothing, a colon, a
                // bracket, a symbol. A request is read across it, an excuse is not. A quotation mark parts nothing, and
                // neither does a colon or a slash inside a word (`12:30`, `and/or`)
                $state['pendingPause'] = true;
            }
        }
        self::flushWord($out, $state, $latin);
        $tail = $state['ends'];

        return $out;
    }

    /**
     * True for a word that never ends a sentence: a full stop directly after it ends nothing.
     *
     * @param WordToken|null $token
     */
    private static function isOpenWord(?array $token): bool
    {
        return null !== $token && null === $token['placeholder'] && self::has('open', $token['bare']);
    }

    /**
     * Says again where the sentence parts of a way end, from what stands between its words: for a way whose words
     * are not the ones the text was cut into. The word before a sentence end is the word of the way that is read:
     * `y.o.u.r.` joined of its letters is `your`, after which nothing ends a sentence part.
     *
     * @param list<WordToken> $stream
     */
    private static function settle(array &$stream, int $tail): void
    {
        $start = 0;
        $count = \count($stream);
        // Where each sentence part ends with a question mark: [from, to)
        $asked = [];
        $open = false;
        foreach ($stream as $i => $token) {
            $token['question'] = false;
            if (0 === $i) {
                $token['breakBefore'] = false;
            } else {
                $ends = $token['ends'];
                // An end directly after a word that never ends a sentence ends nothing, and parts what is said
                if (0 !== ($ends & self::ENDS_DIRECT) && $open) {
                    $token['pauseBefore'] = true;
                }
                $token['breakBefore'] = 0 !== ($ends & self::ENDS_OTHER) || (0 !== ($ends & self::ENDS_DIRECT) && !$open);
                if ($token['breakBefore']) {
                    if (0 !== ($ends & self::ENDS_OTHER_QUESTION) || (0 !== ($ends & self::ENDS_DIRECT_QUESTION) && !$open)) {
                        $asked[] = [$start, $i];
                    }
                    $start = $i;
                }
            }
            $open = self::isOpenWord($token);
            $stream[$i] = $token;
        }
        if (0 !== ($tail & self::ENDS_OTHER_QUESTION) || (0 !== ($tail & self::ENDS_DIRECT_QUESTION) && !$open)) {
            $asked[] = [$start, $count];
        }
        foreach ($asked as [$from, $to]) {
            for ($j = $from; $j < $to; ++$j) {
                $token = $stream[$j];
                $token['question'] = true;
                $stream[$j] = $token;
            }
        }
    }

    /**
     * Ends the word being read, if any, and adds it with what stood before it. A word of marks only is no word, and
     * in the Latin reading neither is a word of one letter of another script.
     *
     * @param list<WordToken>                                                                                                                                                         $out
     * @param array{current: string, foreign: bool, pendingBreak: bool, pendingComma: bool, pendingPause: bool, ends: int, clauseStart: int, digit: ?bool, afterWord: bool, seen: int, wordStart: int} $state
     */
    private static function flushWord(array &$out, array &$state, bool $latin): void
    {
        $current = $state['current'];
        if ('' === $current) {
            return;
        }
        $bare = self::withoutMarks($current);
        if ('' !== $bare && !($latin && $state['foreign'] && 1 === Bytes::codePointLength($bare))) {
            $count = \count($out);
            if ($state['pendingBreak']) {
                $state['clauseStart'] = $count;
            }
            $out[] = [
                'raw' => $current,
                'bare' => $bare,
                'key' => self::skeleton($bare),
                'single' => self::isAsciiWord($bare),
                'breakBefore' => $state['pendingBreak'] && $count > 0,
                'commaBefore' => $state['pendingComma'] && $count > 0,
                'question' => false,
                'placeholder' => null,
                'offset' => $state['wordStart'],
                'size' => $state['seen'] - $state['wordStart'],
                'pauseBefore' => $state['pendingPause'] && $count > 0,
                'cut' => false,
                'ends' => $count > 0 ? $state['ends'] : 0,
            ];
            $state['pendingBreak'] = false;
            $state['pendingComma'] = false;
            $state['pendingPause'] = false;
            $state['ends'] = 0;
            $state['afterWord'] = true;
        } else {
            // A word that is left out stands between its neighbours like a sign
            $state['afterWord'] = false;
            $state['pendingPause'] = true;
        }
        $state['current'] = '';
        $state['digit'] = null;
    }

    /**
     * The same words with every run of two or more single-character words joined into one (`p i n`, `o.t.p`).
     *
     * @param list<WordToken> $plain
     *
     * @return list<WordToken>|null
     */
    private static function joinedSingles(array $plain, int $tail): ?array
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
        if (!$joined) {
            return null;
        }
        // The words of this way are its own: which sentence ends hold is asked of them
        self::settle($out, $tail);

        return $out;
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
            $last = $run[\count($run) - 1];
            $first['size'] = $last['offset'] + $last['size'] - $first['offset'];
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
     * The readings of one folded text: with the signs inside words kept and as separators, each with single
     * characters joined.
     *
     * @param list<list<WordToken>> $into
     */
    private static function readingsOf(string $folded, bool $latin, array &$into): void
    {
        $tails = [0, 0, 0];
        $kept = self::tokens($folded, true, $latin, false, $tails[0]);
        $base = [$kept];
        $signs = false;
        $lettersAndDigits = false;
        foreach ($kept as $token) {
            foreach (Data::INNER_SIGNS as $sign) {
                if (str_contains($token['raw'], $sign)) {
                    $signs = true;
                }
            }
            if (null === $token['placeholder'] && 1 === preg_match('/[0-9]/', $token['bare']) && 1 === preg_match('/[^0-9]/', $token['bare'])) {
                $lettersAndDigits = true;
            }
        }
        if ($signs) {
            $base[] = self::tokens($folded, false, $latin, false, $tails[\count($base)]);
        }
        // A word of letters and digits is also read with a word ending wherever the two meet ("enter0your")
        if ($lettersAndDigits) {
            $base[] = self::tokens($folded, false, $latin, true, $tails[\count($base)]);
        }
        foreach ($base as $index => $stream) {
            $into[] = $stream;
            $joined = self::joinedSingles($stream, $tails[$index]);
            if (null !== $joined) {
                $into[] = $joined;
            }
        }
    }

    /** True when a folded text holds a letter or a digit of a script other than the Latin one. */
    private static function hasForeign(string $folded): bool
    {
        if (1 !== preg_match('/[\x80-\xff]/', $folded)) {
            return false;
        }
        foreach (Bytes::chars($folded) as $char) {
            if (self::isForeign($char)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Every way a text's words are read: as the text was sent (with inner signs as letters, and as separators
     * when that differs; each with runs of single characters joined); the same in the Latin reading, for a text
     * that holds a letter of another script; and for a text with right-to-left characters, the same for every
     * order a screen shows it in (the orders an eye reads from the left in the Latin reading, the orders an eye
     * reads from the right in full).
     *
     * @return list<list<WordToken>>
     */
    private static function streamsOf(PreparedText $prepared): array
    {
        if (null !== $prepared->streams) {
            return $prepared->streams;
        }
        $streams = [];
        // Which order of the text each reading reads: the same words stand at the same place in every reading of one order
        $families = [];
        $mixed = 'mixed' === $prepared->direction;
        $texts = [['folded' => $prepared->folded, 'orders' => $mixed ? self::ordersOf($prepared) : null]];
        // The same text with its glued words set apart: at a capital, and where an invisible character stands
        $apart = self::capitalsApart($prepared->value);
        $foldedApart = self::fold($apart, true);
        if ($foldedApart !== $prepared->folded) {
            $texts[] = ['folded' => $foldedApart, 'orders' => $mixed ? self::foldedOrders($apart, true) : null];
        }
        $read = static function (string $folded, bool $latin, string $family) use (&$streams, &$families): void {
            self::readingsOf($folded, $latin, $streams);
            while (\count($families) < \count($streams)) {
                $families[] = $family;
            }
        };
        foreach ($texts as $item) {
            $read($item['folded'], false, 'sent');
            if (null !== $item['orders']) {
                foreach ($item['orders']['fromLeft'] as $index => $folded) {
                    $read($folded, true, "left {$index}");
                }
                foreach ($item['orders']['fromRight'] as $index => $folded) {
                    $read($folded, false, "right {$index}");
                }
            } elseif (self::hasForeign($item['folded'])) {
                $read($item['folded'], true, 'sent');
            }
        }
        // The first reading of each order says which words a reader sees: a word of a later reading that it doesn't
        // cut the same way was made by that reading
        $firsts = [];
        $cuts = [];
        foreach ($streams as $index => $stream) {
            $family = $families[$index] ?? 'sent';
            if (!isset($cuts[$family])) {
                $cuts[$family] = [];
                foreach ($stream as $token) {
                    $cuts[$family]["{$token['offset']}:{$token['size']}"] = true;
                }
                $firsts[$family] = $index;
                continue;
            }
            foreach ($stream as $at => $token) {
                if (!isset($cuts[$family]["{$token['offset']}:{$token['size']}"])) {
                    $token['cut'] = true;
                    $stream[$at] = $token;
                }
            }
            $streams[$index] = $stream;
        }
        $prepared->families = $families;
        $prepared->firsts = $firsts;

        return $prepared->streams = $streams;
    }

    /**
     * The orders a screen shows a text in, each folded.
     *
     * @return DisplayOrders
     */
    private static function foldedOrders(string $value, bool $apart): array
    {
        $orders = self::displayOrders($value);

        return [
            'fromLeft' => \array_map(static fn(string $item): string => self::fold($item, $apart), $orders['fromLeft']),
            'fromRight' => \array_map(static fn(string $item): string => self::fold($item, $apart), $orders['fromRight']),
        ];
    }

    /**
     * The orders a screen shows a text in, each folded. Empty for a text without right-to-left characters.
     *
     * @return DisplayOrders
     */
    private static function ordersOf(PreparedText $prepared): array
    {
        return $prepared->orders ??= 'mixed' === $prepared->direction ? self::foldedOrders($prepared->value, false) : ['fromLeft' => [], 'fromRight' => []];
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
        $shown = Bytes::trimSpaces($exact ? substr($written, 1) : $written);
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
     * Entries that aren't unspaced, numbered again by their place.
     *
     * @param list<Entry> $items
     *
     * @return list<Entry>
     */
    private static function spaced(array $items): array
    {
        $out = [];
        foreach ($items as $item) {
            if ('unspaced' !== $item['kind']) {
                $out[] = $item;
            }
        }

        return $out;
    }

    /** True for a placeholder whose value may be any few words (a name), as opposed to an amount or the app's own count. */
    private static function anyWords(?string $placeholder): bool
    {
        return null !== $placeholder && true === (Data::PLACEHOLDER_VALUES[$placeholder]['words'] ?? false);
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
     * True when the words at `$at`, `$at + 1` and `$at + 2` may be read as one: no sentence end, comma or
     * placeholder between or among them, and a middle word of at most `joined_middle` characters.
     *
     * @param list<WordToken> $stream
     */
    private static function joinsThree(array $stream, int $at): bool
    {
        $middle = $stream[$at + 1] ?? null;
        $last = $stream[$at + 2] ?? null;
        if (null === $middle || null === $last || $last['breakBefore'] || $last['commaBefore'] || null !== $last['placeholder']) {
            return false;
        }

        return Bytes::codePointLength($middle['bare']) <= Data::JOINED_MIDDLE;
    }

    /**
     * One past the last word when the words of an entry stand at `$at`, inside one sentence part; else -1. A loose
     * word matches a text word with the same letters once marks are set aside and look-alikes are read as letters;
     * it may also be two neighbouring text words run together (`pass word`), or three when the middle one is short
     * (`pass wo rd`). With `$noun`, a final `s` or `es` on the text word is allowed. An exact word matches only
     * itself, marks included. A placeholder whose value may be any words stands for any one word of an entry of
     * several words.
     *
     * @param list<WordToken>                                             $stream
     * @param array{kind: string, raws: list<string>, keys: list<string>} $item
     */
    private static function wordsEnd(array $stream, int $at, array $item, bool $noun, int $index = 0): int
    {
        $words = \count($item['keys']);
        if ($index === $words) {
            return $at;
        }
        $token = $stream[$at] ?? null;
        if (null === $token || ($index > 0 && $token['breakBefore'])) {
            return -1;
        }
        if (null !== $token['placeholder']) {
            return $words >= 2 && self::anyWords($token['placeholder']) ? self::wordsEnd($stream, $at + 1, $item, $noun, $index + 1) : -1;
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
        if (null !== $next && !$next['breakBefore'] && !$next['commaBefore'] && null === $next['placeholder']) {
            $key = $token['key'] . $next['key'];
            if ($key === $want || ($noun && self::plural($key, $want))) {
                $end = self::wordsEnd($stream, $at + 2, $item, $noun, $index + 1);
                if ($end >= 0) {
                    return $end;
                }
            }
            // Three neighbouring words, when the middle one is short: "pass wo rd"
            if (self::joinsThree($stream, $at)) {
                $three = $key . $stream[$at + 2]['key'];
                if ($three === $want || ($noun && self::plural($three, $want))) {
                    return self::wordsEnd($stream, $at + 3, $item, $noun, $index + 1);
                }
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
        $several = [];
        foreach ($items as $place => $item) {
            if (\count($item['keys']) >= 2) {
                $several[] = $place;
            }
            if ('exact' === $item['kind']) {
                $exact[$item['raws'][0]][] = $place;
            } else {
                $loose[$item['keys'][0]][] = $place;
            }
        }

        return ['exact' => $exact, 'loose' => $loose, 'several' => $several, 'size' => \count($items)];
    }

    /**
     * The places of the entries that could start at `$at`, in the order of the list. At a placeholder whose value
     * may be any words: the entries of several words, whose first word it may be.
     *
     * @param Index           $index
     * @param list<WordToken> $stream
     *
     * @return list<int>
     */
    private static function candidates(array $index, array $stream, int $at, bool $noun): array
    {
        $token = $stream[$at];
        if (null !== $token['placeholder']) {
            return self::anyWords($token['placeholder']) ? $index['several'] : [];
        }
        $out = [];
        foreach ($index['exact'][$token['raw']] ?? [] as $place) {
            $out[$place] = true;
        }
        $keys = [$token['key']];
        $next = $stream[$at + 1] ?? null;
        if (null !== $next && !$next['breakBefore'] && !$next['commaBefore'] && null === $next['placeholder']) {
            $keys[] = $token['key'] . $next['key'];
            if (self::joinsThree($stream, $at)) {
                $keys[] = $token['key'] . $next['key'] . $stream[$at + 2]['key'];
            }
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
     * @param WordSet        $set
     * @param WordToken|null $token
     */
    private static function inSet(array $set, ?array $token): bool
    {
        return null !== $token && !$token['cut'] && (isset($set['bares'][$token['bare']]) || isset($set['raws'][$token['raw']]));
    }

    /**
     * True when the words of a strictly compared entry stand at `$at`, inside one sentence part.
     *
     * @param list<WordToken> $stream
     * @param Entry           $item
     */
    private static function strictAt(array $stream, int $at, array $item): bool
    {
        $count = \count($item['bares']);
        if ($at < 0 || $at + $count > \count($stream)) {
            return false;
        }
        for ($j = 0; $j < $count; ++$j) {
            $token = $stream[$at + $j];
            // A word that the reading made is none of them
            if ($token['cut'] || ($j > 0 && $token['breakBefore'])) {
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
     * Where the allowed phrases stand in the first reading of an order: for each match, the place of its first
     * character and the place after its last. Allowed phrases are looked for in that reading and in no other: it
     * is the one that cuts the text where a reader sees it cut.
     *
     * @param list<WordToken> $stream
     * @param WordList        $list
     *
     * @return list<array{0: int, 1: int}>
     */
    private static function allowedPlaces(array $stream, array $list): array
    {
        $covered = [];
        $length = \count($stream);
        foreach ($list['allowed'] as $phrase) {
            if ('unspaced' === $phrase['kind']) {
                continue;
            }
            $count = \count($phrase['bares']);
            for ($i = 0; $i + $count <= $length; ++$i) {
                if (!self::strictAt($stream, $i, $phrase)) {
                    continue;
                }
                $last = $stream[$i + $count - 1];
                $covered[] = [$stream[$i]['offset'], $last['offset'] + $last['size']];
            }
        }

        return $covered;
    }

    /**
     * The allowed places of the order a reading reads, made when first asked for.
     *
     * @param list<list<WordToken>>                       $streams
     * @param WordList                                    $list
     * @param array<string, list<array{0: int, 1: int}>>  $made
     *
     * @return list<array{0: int, 1: int}>
     */
    private static function placesOf(PreparedText $text, array $streams, array $list, string $family, array &$made): array
    {
        return $made[$family] ??= self::allowedPlaces($streams[$text->firsts[$family] ?? 0] ?? [], $list);
    }

    /**
     * True when the words from `$from` up to `$to` of a reading stand inside one match of an allowed phrase.
     *
     * @param list<WordToken>             $stream
     * @param list<array{0: int, 1: int}> $covered
     */
    private static function inside(array $stream, int $from, int $to, array $covered): bool
    {
        if ([] === $covered || $to <= $from) {
            return false;
        }
        $low = $stream[$from]['offset'];
        $last = $stream[$to - 1];
        $high = $last['offset'] + $last['size'];
        foreach ($covered as [$start, $end]) {
            if ($low >= $start && $high <= $end) {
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
        $text = self::prepared($value);
        $streams = self::streamsOf($text);
        // An occurrence counts unless its words stand inside an allowed phrase of the first reading of its order
        $made = [];
        $hit = [];
        foreach ($streams as $index => $stream) {
            $covered = self::placesOf($text, $streams, $list, $text->families[$index] ?? 'sent', $made);
            $length = \count($stream);
            for ($at = 0; $at < $length; ++$at) {
                foreach (self::candidates($list['blocked'], $stream, $at, true) as $place) {
                    $item = $list['blockedItems'][$place];
                    if (isset($hit[$item['id']])) {
                        continue;
                    }
                    $end = self::wordsEnd($stream, $at, $item, true);
                    if ($end >= 0 && !self::inside($stream, $at, $end, $covered)) {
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

        return ['id' => $id, 'written' => Bytes::trimSpaces($shown), 'kind' => $first['kind'], 'raws' => $first['raws'], 'keys' => $first['keys'], 'parts' => $parts, 'words' => $words];
    }

    /**
     * One past the last word of `$item` when it stands at `$at`, else -1. `$pieces` is given where each piece of the
     * entry stands: the words between two pieces are no words of the entry.
     *
     * @param list<WordToken>                 $stream
     * @param Pattern                         $item
     * @param list<array{0: int, 1: int}>     $pieces
     */
    private static function patternEnd(array $stream, array $item, int $at, array &$pieces = []): int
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
                    $pieces[] = [$start, $partEnd];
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
            $ownMarked = [];
            foreach ([$words['requests'], $words['after'], $words['negations'], $words['auxiliaries'], $words['linked'], $words['conjunctions'], $words['softeners'], $words['conditions']] as $list) {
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
                'after' => self::index($after),
                'afterItems' => $after,
                'own' => self::wordSet($words['own']),
                'secondPerson' => self::wordSet($words['secondPerson']),
                'subordinators' => self::wordSet($words['subordinators']),
                'openers' => self::wordSet($words['openers']),
                'negations' => self::spaced(self::entries($words['negations'])),
                'subjectNegations' => self::spaced(self::entries($words['subjectNegations'])),
                'prepositions' => self::wordSet($words['prepositions']),
                'determiners' => self::wordSet($words['determiners']),
                'pronouns' => self::wordSet($words['pronouns']),
                'auxiliaries' => self::wordSet($words['auxiliaries']),
                'linked' => self::wordSet($words['linked']),
                'particles' => self::wordSet($words['particles']),
                'conjunctions' => self::wordSet($words['conjunctions']),
                'softeners' => self::wordSet($words['softeners']),
                'emphasis' => self::wordSet($words['emphasis']),
                'voidBefore' => self::wordSet($words['voidBefore']),
                'conditions' => self::spaced(self::entries($words['conditions'])),
                'ask' => self::wordSet($words['ask']),
                'objects' => self::wordSet($words['objects']),
                'to' => self::wordSet($words['to']),
                'askingForms' => self::wordSet($words['askingForms']),
                'announcing' => self::wordSet($words['announcing']),
                'hostile' => self::wordSet($words['hostile']),
                'neutral' => self::wordSet($words['neutral']),
                'warnings' => self::spaced(self::entries($words['warnings'])),
                'cautions' => self::wordSet($words['cautions']),
                'reaching' => self::wordSet($words['reaching']),
                'posing' => self::spaced(self::entries($words['posing'])),
                'thirdPerson' => self::wordSet($words['thirdPerson']),
                'demonstratives' => self::wordSet($words['demonstratives']),
                'relatives' => self::wordSet($words['relatives']),
                'verdicts' => self::wordSet($words['verdicts']),
                'being' => self::wordSet($words['being']),
                'articles' => self::wordSet($words['articles']),
                'refusals' => self::wordSet($words['refusals']),
                'firstPerson' => self::wordSet($words['firstPerson']),
                'ownMarked' => $ownMarked,
            ];
        }
        $secrets = [] === $groups ? [] : self::spaced(self::entries([...$secretWords, ...$extraSecrets]));

        return ['groups' => $groups, 'secrets' => self::index($secrets), 'secretItems' => $secrets];
    }

    /**
     * The request entries of one group as they stand in one reading: for each word, one past the last word of the
     * longest request entry that starts there (0: none), and for each word that such an entry ends on, where the
     * first such entry starts.
     *
     * @param Group           $group
     * @param list<WordToken> $stream
     *
     * @return Requests
     */
    private static function requestsOf(array $group, array $stream): array
    {
        $ends = [];
        $startOf = [];
        $entries = [];
        $pieces = [];
        $length = \count($stream);
        for ($at = 0; $at < $length; ++$at) {
            $best = null;
            $bestEnd = -1;
            $bestPieces = [];
            foreach (self::candidates($group['requests'], $stream, $at, false) as $place) {
                $request = $group['requestItems'][$place];
                $stands = [];
                $end = self::patternEnd($stream, $request, $at, $stands);
                if ($end >= 0 && (null === $best || $request['words'] > $best['words'])) {
                    $best = $request;
                    $bestEnd = $end;
                    $bestPieces = $stands;
                }
            }
            if (null === $best) {
                continue;
            }
            $ends[$at] = $bestEnd;
            $entries[$at] = $best;
            $pieces[$at] = $bestPieces;
            $startOf[$bestEnd - 1] ??= $at;
        }

        return ['ends' => $ends, 'startOf' => $startOf, 'entries' => $entries, 'pieces' => $pieces];
    }

    /**
     * Where a negation that ends on the word at `$end` starts, or -1. A negation right after a word of
     * `voidBefore` is none ("why not").
     *
     * @param Group           $group
     * @param list<WordToken> $stream
     */
    private static function negationEnding(array $group, array $stream, int $end): int
    {
        foreach ($group['negations'] as $negation) {
            $start = $end - \count($negation['bares']) + 1;
            if (!self::strictAt($stream, $start, $negation)) {
                continue;
            }
            $voided = $start > 0 && !$stream[$start]['breakBefore'] && self::inSet($group['voidBefore'], $stream[$start - 1]);
            if (!$voided) {
                return $start;
            }
        }

        return -1;
    }

    /**
     * True when the request entry that starts at `$start` is not the last of a list: a comma and another request
     * entry follow it, or a word of `conjunctions` and another request entry.
     *
     * @param Group           $group
     * @param list<WordToken> $stream
     * @param Requests        $requests
     */
    private static function listed(array $group, array $stream, int $start, array $requests): bool
    {
        $end = $requests['ends'][$start] ?? 0;
        $after = $stream[$end] ?? null;
        if ($end <= 0 || null === $after || $after['breakBefore']) {
            return false;
        }
        if (self::inSet($group['conjunctions'], $after)) {
            $following = $stream[$end + 1] ?? null;

            return null !== $following && !$following['breakBefore'] && ($requests['ends'][$end + 1] ?? 0) > 0;
        }

        return $after['commaBefore'] && ($requests['ends'][$end] ?? 0) > 0;
    }

    /**
     * Where a negation that reaches the word at `$at` starts, or -1. Going left from the word, inside its sentence
     * part, a negation must be reached through the words of one verb group: auxiliaries; a linked word when what
     * follows it, after any more of them and any particles, is a word of `to` or of `conjunctions`; a conjunction
     * directly before a request entry or a word of `ask`; a softener directly after a negation, an auxiliary or a
     * word of `to`; a whole request entry, when a comma or a conjunction follows it. A comma is crossed only after
     * such a request entry, and between a negation and a word of `emphasis`. A negation that is the one who acts
     * (`no`, `nobody`) may be parted from the verb group by its noun.
     *
     * @param Group           $group
     * @param list<WordToken> $stream
     * @param Requests        $requests
     */
    private static function negationBefore(array $group, array $stream, int $at, array $requests): int
    {
        $i = $at - 1;
        for ($steps = 0; $i >= 0 && $steps < Data::NEGATION_REACH; ++$steps) {
            $next = $stream[$i + 1];
            $current = $stream[$i];
            if ($next['breakBefore']) {
                return -1;
            }
            $start = self::negationEnding($group, $stream, $i);
            $entryStart = $requests['startOf'][$i] ?? -1;
            // A comma after a request entry is crossed only into a list: the entry after the comma is itself followed
            // by a comma or a conjunction and one more entry ("never share, send or give"). In "do not share, enter
            // your PIN" what follows the comma is a sentence of its own
            $coordinated = $entryStart >= 0 && ($next['commaBefore'] ? self::listed($group, $stream, $i + 1, $requests) : self::inSet($group['conjunctions'], $next));
            // Two verbs of reaching somebody are one list too: "never call, text or email you to ask"
            $reaching = self::inSet($group['linked'], $current) && self::inSet($group['linked'], $next);
            if ($next['commaBefore'] && !$coordinated && !$reaching && !($start >= 0 && self::inSet($group['emphasis'], $next))) {
                return -1;
            }
            if ($start >= 0) {
                return $start;
            }
            if ($coordinated) {
                $i = $entryStart - 1;
                continue;
            }
            if (self::inSet($group['auxiliaries'], $current)) {
                --$i;
                continue;
            }
            if (self::inSet($group['linked'], $current)) {
                $j = $i + 1;
                while ($j < $at && !$stream[$j]['breakBefore'] && (self::inSet($group['linked'], $stream[$j]) || self::inSet($group['particles'], $stream[$j]))) {
                    ++$j;
                }
                // What follows it, up to and with the request's first word ("never ask you to request …")
                if (!$stream[$j]['breakBefore'] && (self::inSet($group['to'], $stream[$j]) || self::inSet($group['conjunctions'], $stream[$j]))) {
                    --$i;
                    continue;
                }
            }
            if (self::inSet($group['conjunctions'], $current) && (($requests['ends'][$i + 1] ?? 0) > 0 || self::inSet($group['ask'], $next) || self::inSet($group['linked'], $next))) {
                --$i;
                continue;
            }
            if (self::inSet($group['softeners'], $current) && $i > 0 && !$current['breakBefore']
                && (self::negationEnding($group, $stream, $i - 1) >= 0 || self::inSet($group['auxiliaries'], $stream[$i - 1]) || self::inSet($group['to'], $stream[$i - 1]))) {
                --$i;
                continue;
            }
            // The noun of a negation that is the one who acts, directly before the first auxiliary of the verb
            // group: "no agent will ask", "no one from our team will ask"
            if (!self::inSet($group['auxiliaries'], $next) || $current['commaBefore']) {
                return -1;
            }

            return self::subjectNegation($group, $stream, $i);
        }

        return -1;
    }

    /**
     * Where the negation starts whose noun is the word at `$noun`, or -1: see {@see negationBefore()}.
     *
     * @param Group           $group
     * @param list<WordToken> $stream
     */
    private static function subjectNegation(array $group, array $stream, int $noun): int
    {
        // A pronoun is no noun: "no we will ask you" is "no", and then a sentence of its own
        if (self::inSet($group['pronouns'], $stream[$noun]) || self::inSet($group['firstPerson'], $stream[$noun])) {
            return -1;
        }
        $ending = static function (int $end) use ($group, $stream): int {
            if ($end < 0 || $stream[$end + 1]['breakBefore'] || $stream[$end + 1]['commaBefore']) {
                return -1;
            }
            foreach ($group['subjectNegations'] as $negation) {
                $start = $end - \count($negation['bares']) + 1;
                if (self::strictAt($stream, $start, $negation)) {
                    return $start;
                }
            }

            return -1;
        };
        // "no agent will"
        $direct = $ending($noun - 1);
        if ($direct >= 0) {
            return $direct;
        }
        // "no one from PayEase will", "nobody at the bank will"
        $before = $noun - 1;
        if ($before >= 1 && !$stream[$noun]['breakBefore'] && !$stream[$noun]['commaBefore'] && self::inSet($group['determiners'], $stream[$before])) {
            --$before;
        }
        if ($before >= 1 && !$stream[$before + 1]['breakBefore'] && !$stream[$before + 1]['commaBefore'] && self::inSet($group['prepositions'], $stream[$before])) {
            return $ending($before - 1);
        }

        return -1;
    }

    /**
     * True when a condition word (`if`, `unless`) stands left of the word at `$before`, in its sentence part, with
     * no comma between.
     *
     * @param Group           $group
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
     * True when the word at `$at` is negated: a negation reaches it, and no condition word stands left of that
     * negation with no comma between ("if you don't verify your BVN, …" is a threat).
     *
     * @param Group           $group
     * @param list<WordToken> $stream
     * @param Requests        $requests
     */
    private static function negated(array $group, array $stream, int $at, array $requests): bool
    {
        $start = self::negationBefore($group, $stream, $at, $requests);

        return $start >= 0 && !self::conditionBefore($group, $stream, $start);
    }

    /**
     * One past the last word of the entry of `$list` that stands at `$at`, inside one sentence part and with no
     * comma in it; else -1.
     *
     * @param list<WordToken> $stream
     * @param list<Entry>     $list
     */
    private static function entryAt(array $stream, int $at, array $list): int
    {
        foreach ($list as $item) {
            if (!self::strictAt($stream, $at, $item)) {
                continue;
            }
            $comma = false;
            $count = \count($item['bares']);
            for ($j = 1; $j < $count; ++$j) {
                if ($stream[$at + $j]['commaBefore']) {
                    $comma = true;
                }
            }
            if (!$comma) {
                return $at + $count;
            }
        }

        return -1;
    }

    /**
     * Where the entry of `$list` that ends on the word at `$end` starts, with no comma in it; else -1.
     *
     * @param list<WordToken> $stream
     * @param list<Entry>     $list
     */
    private static function entryEnding(array $stream, int $end, array $list): int
    {
        foreach ($list as $item) {
            $start = $end - \count($item['bares']) + 1;
            if ($start >= 0 && self::entryAt($stream, $start, [$item]) === $end + 1) {
                return $start;
            }
        }

        return -1;
    }

    /**
     * True when the words `$from` and `$to` stand in one sentence part with no comma between them (`$from` before `$to`).
     *
     * @param list<WordToken> $stream
     */
    private static function together(array $stream, int $from, int $to): bool
    {
        if ($from < 0 || $to >= \count($stream)) {
            return false;
        }
        for ($j = $from + 1; $j <= $to; ++$j) {
            if ($stream[$j]['breakBefore'] || $stream[$j]['commaBefore']) {
                return false;
            }
        }

        return true;
    }

    /**
     * True when a negation ends directly before the word at `$at`, with at most two auxiliaries or softeners between.
     *
     * @param Group           $group
     * @param list<WordToken> $stream
     */
    private static function negationJustBefore(array $group, array $stream, int $at): bool
    {
        $i = $at - 1;
        for ($passed = 0; $passed <= 2 && $i >= 0 && self::together($stream, $i, $at); ++$passed) {
            if (self::negationEnding($group, $stream, $i) >= 0) {
                return true;
            }
            if (!self::inSet($group['auxiliaries'], $stream[$i]) && !self::inSet($group['softeners'], $stream[$i])) {
                return false;
            }
            --$i;
        }

        return false;
    }

    /**
     * Where a telling-off that ends on the word at `$end` starts, or -1: an entry of `warnings` ("report", "hang
     * up") with no negation before it, or a negation followed by a word of `refusals` ("do not reply").
     *
     * @param Group           $group
     * @param list<WordToken> $stream
     */
    private static function tellingEnding(array $group, array $stream, int $end): int
    {
        $start = self::entryEnding($stream, $end, $group['warnings']);
        if ($start >= 0) {
            return self::negationJustBefore($group, $stream, $start) ? -1 : $start;
        }
        if (self::inSet($group['refusals'], $stream[$end] ?? null) && self::negationJustBefore($group, $stream, $end)) {
            return $end;
        }

        return -1;
    }

    /**
     * One past a verdict that starts at `$at`: a word of `being`, perhaps a word of `articles`, a word of `verdicts`
     * ("is a scam"); or a word of `being`, a negation and the sender ("is not us"). Else -1.
     *
     * @param Group           $group
     * @param list<WordToken> $stream
     */
    private static function verdictAt(array $group, array $stream, int $at): int
    {
        if (!self::inSet($group['being'], $stream[$at] ?? null)) {
            return -1;
        }
        $next = $at + 1;
        if (!self::together($stream, $at, $next)) {
            return -1;
        }
        if (self::negationEnding($group, $stream, $next) === $next) {
            return self::together($stream, $next, $next + 1) && self::inSet($group['firstPerson'], $stream[$next + 1] ?? null) ? $next + 2 : -1;
        }
        if (self::inSet($group['articles'], $stream[$next] ?? null)) {
            ++$next;
        }

        return self::together($stream, $at, $next) && self::inSet($group['verdicts'], $stream[$next] ?? null) ? $next + 1 : -1;
    }

    /**
     * True when a warning stands before the one who asks, at `$subject`, and is about it: a telling-off or a caution,
     * then at most two determiners, articles and prepositions ("ignore any message", "beware of calls"); or, before a
     * condition that stands directly before the subject, a verdict ("it is a scam if someone …") or a telling-off
     * with at most one pronoun or object after it ("hang up if anyone …"). No comma and no sentence end stands
     * anywhere between.
     *
     * @param Group           $group
     * @param list<WordToken> $stream
     */
    private static function warnedBefore(array $group, array $stream, int $subject): bool
    {
        $i = $subject - 1;
        $article = $i >= 0 && (self::inSet($group['articles'], $stream[$i]) || self::inSet($group['determiners'], $stream[$i]));
        // "… if a caller asks", "… when someone asks"
        $condition = self::entryEnding($stream, $article ? $i - 1 : $i, $group['conditions']);
        if ($condition >= 0 && self::together($stream, $condition, $subject)) {
            $before = $condition - 1;
            if ($before < 0 || !self::together($stream, $before, $condition)) {
                return false;
            }
            // "it is a scam if", "that's fraud when"
            for ($from = $before - 2; $from <= $before; ++$from) {
                if ($from >= 0 && self::verdictAt($group, $stream, $from) === $before + 1) {
                    return true;
                }
            }
            if (self::inSet($group['pronouns'], $stream[$before]) || self::inSet($group['objects'], $stream[$before])) {
                --$before;
            }

            return $before >= 0 && self::together($stream, $before, $condition) && self::tellingEnding($group, $stream, $before) >= 0;
        }
        for ($passed = 0; $passed < 2 && $i >= 0 && (self::inSet($group['determiners'], $stream[$i]) || self::inSet($group['articles'], $stream[$i]) || self::inSet($group['prepositions'], $stream[$i])); ++$passed) {
            --$i;
        }
        if ($i < 0 || !self::together($stream, $i, $subject)) {
            return false;
        }

        return self::tellingEnding($group, $stream, $i) >= 0 || (self::inSet($group['cautions'], $stream[$i]) && !self::negationJustBefore($group, $stream, $i));
    }

    /**
     * True when a warning follows the request whose secret ends before `$secretEnd`: a verdict directly after the
     * secret ("… is a scam"), or the clause after the next comma or sentence end, when it is a verdict (with or
     * without a pronoun before it); a telling-off at its start with after it nothing, a pronoun or object, the one
     * who asks again, a conjunction, or a preposition and one of those; a caution that ends its sentence part; or a
     * refusal (a negation and a word of `refusals`) with at most three more words in its clause. Softeners at the
     * start of the clause are passed over.
     *
     * @param Group           $group
     * @param list<WordToken> $stream
     */
    private static function warnedAfter(array $group, array $stream, int $secretEnd): bool
    {
        $length = \count($stream);
        if ($secretEnd < $length && self::together($stream, $secretEnd - 1, $secretEnd) && self::verdictAt($group, $stream, $secretEnd) >= 0) {
            return true;
        }
        $at = $secretEnd;
        while ($at < $length && $at < $secretEnd + Data::WARNING_REACH && !$stream[$at]['commaBefore'] && !$stream[$at]['breakBefore']) {
            ++$at;
        }
        if ($at >= $length || $at >= $secretEnd + Data::WARNING_REACH) {
            return false;
        }
        $inClause = static fn(int $index): bool => $index < $length && self::together($stream, $at, $index);
        while ($inClause($at + 1) && self::inSet($group['softeners'], $stream[$at])) {
            ++$at;
        }
        // "it's a scam", "is fraud"
        if (self::verdictAt($group, $stream, $at) >= 0 || (self::inSet($group['pronouns'], $stream[$at]) && $inClause($at + 1) && self::verdictAt($group, $stream, $at + 1) >= 0)) {
            return true;
        }
        // "be careful.", "beware."
        $caution = self::inSet($group['being'], $stream[$at]) && $inClause($at + 1) ? $at + 1 : $at;
        if (self::inSet($group['cautions'], $stream[$caution])) {
            return $caution + 1 === $length || $stream[$caution + 1]['breakBefore'];
        }
        // "report it", "do not respond", "hang up on them"
        $end = self::entryAt($stream, $at, $group['warnings']);
        if ($end < 0) {
            $start = $at;
            if ($inClause($start + 1) && self::inSet($group['secondPerson'], $stream[$start])) {
                ++$start;
            }
            for ($passed = 0; $passed < 2 && $inClause($start + 1) && self::inSet($group['auxiliaries'], $stream[$start]); ++$passed) {
                ++$start;
            }
            $negation = self::entryAt($stream, $start, $group['negations']);
            if ($negation < 0) {
                return false;
            }
            $next = $negation;
            for ($passed = 0; $passed < 2 && $inClause($next) && !self::inSet($group['refusals'], $stream[$next]) && (self::inSet($group['auxiliaries'], $stream[$next]) || self::inSet($group['softeners'], $stream[$next])); ++$passed) {
                ++$next;
            }
            if (!$inClause($next) || !self::inSet($group['refusals'], $stream[$next])) {
                return false;
            }

            // What follows the refusal in its clause is short: "it", "it with anyone", "to such calls"
            return !$inClause($next + 4);
        }
        if (!$inClause($end)) {
            return true;
        }
        if (self::inSet($group['prepositions'], $stream[$end]) && $inClause($end + 1)) {
            ++$end;
        }
        $word = $stream[$end];
        if (self::inSet($group['pronouns'], $word) || self::inSet($group['objects'], $word) || self::inSet($group['conjunctions'], $word) || self::inSet($group['neutral'], $word) || self::inSet($group['firstPerson'], $word)) {
            return true;
        }

        // "ignore the call"; in French the pronoun is written like the article, and ends the clause ("signalez-le")
        return (self::inSet($group['determiners'], $word) || self::inSet($group['articles'], $word)) && (!$inClause($end + 1) || self::inSet($group['neutral'], $stream[$end + 1] ?? null));
    }

    /**
     * True when the hostile one at `$subject` is the one who asks with the word at `$ask`. Between them stand only
     * auxiliaries; or those, then a verb of its own (a word of `reaching`, `posing` or `neutral`), at most six more
     * words, and then the asking word, which is a word of `askingForms` or has a conjunction or a word of
     * `relatives` directly before it. No comma stands anywhere between, and none of the six words is the sender's,
     * unless the verb is a word of `posing` ("pretend to be us").
     *
     * @param Group           $group
     * @param list<WordToken> $stream
     */
    private static function asksWith(array $group, array $stream, int $subject, int $ask): bool
    {
        for ($k = $subject + 1; $k <= $ask; ++$k) {
            if ($stream[$k]['commaBefore']) {
                return false;
            }
        }
        $k = $subject + 1;
        while ($k < $ask && self::inSet($group['auxiliaries'], $stream[$k])) {
            ++$k;
        }
        if ($k === $ask) {
            return true;
        }
        $posing = self::entryAt($stream, $k, $group['posing']) >= 0;
        if (!$posing && !self::inSet($group['reaching'], $stream[$k]) && !self::inSet($group['neutral'], $stream[$k])) {
            return false;
        }
        // The word that joins the asking word stands after the verb: in "a scammer whoever asks" the verb is that
        // word itself, and nothing joins
        $joined = $ask - 1 > $k && (self::inSet($group['conjunctions'], $stream[$ask - 1] ?? null) || self::inSet($group['relatives'], $stream[$ask - 1] ?? null));
        // Somebody who pretends is known for what he is, whatever word he asks with
        if (!$joined && !$posing && !self::inSet($group['askingForms'], $stream[$ask])) {
            return false;
        }
        $until = $joined ? $ask - 1 : $ask;
        if ($until - ($k + 1) > 6) {
            return false;
        }
        if (!$posing) {
            for ($j = $k + 1; $j < $until; ++$j) {
                if (self::inSet($group['firstPerson'], $stream[$j])) {
                    return false;
                }
            }
        }

        return true;
    }

    /**
     * A word that may stand between the asking word and the `to` word before a request: who is asked, and the
     * words of the verb group.
     *
     * @param Group     $group
     * @param WordToken $token
     */
    private static function skippable(array $group, array $token): bool
    {
        return self::inSet($group['objects'], $token) || self::inSet($group['auxiliaries'], $token) || self::inSet($group['linked'], $token)
            || self::inSet($group['conjunctions'], $token) || self::inSet($group['softeners'], $token);
    }

    /**
     * True when the request that starts at `$at` and ends before `$end` is someone else's, reported in a warning:
     * "if anyone asks you to share your PIN, report it".
     *
     * `$words` are the words of the request entry as it stands in the text, without what stands between its pieces.
     *
     * @param Group                       $group
     * @param list<WordToken>             $stream
     * @param list<array{0: int, 1: int}> $words
     */
    private static function reported(array $group, array $stream, int $at, array $words, int $secretEnd): bool
    {
        // The asking word: one of the request entry's own words ("asks you for"), or the one left of the `to` word
        // before the request ("asks you to share")
        $ask = -1;
        foreach ($words as [$from, $to]) {
            for ($j = $from; $j < $to && $ask < 0; ++$j) {
                if (self::inSet($group['ask'], $stream[$j] ?? null)) {
                    $ask = $j;
                }
            }
        }
        if ($ask < 0) {
            if ($at < 2 || $stream[$at]['breakBefore'] || !self::inSet($group['to'], $stream[$at - 1])) {
                return false;
            }
            $i = $at - 2;
            while ($i >= 0 && !$stream[$i + 1]['breakBefore'] && !self::inSet($group['ask'], $stream[$i]) && self::skippable($group, $stream[$i])) {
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
            $ask = $i;
        }
        // Who asks: looked for up to `report_reach` words left of the asking word. The asking word itself may say
        // that somebody will ask ("demandera")
        $announced = self::inSet($group['announcing'], $stream[$ask]);
        for ($j = $ask - 1; $j >= 0 && $j >= $ask - Data::REPORT_REACH; --$j) {
            $token = $stream[$j];
            if ($stream[$j + 1]['breakBefore']) {
                return false;
            }
            if (self::inSet($group['firstPerson'], $token)) {
                // The sender, as the one somebody pretends to be: "pretend to be us", "claiming to be from our team"
                $k = $j - 1;
                $start = -1;
                for ($passed = 0; $passed <= 3 && $k >= 0 && self::together($stream, $k, $j); ++$passed) {
                    $start = self::entryEnding($stream, $k, $group['posing']);
                    if ($start >= 0 || !(self::inSet($group['to'], $stream[$k]) || self::inSet($group['being'], $stream[$k]) || self::inSet($group['prepositions'], $stream[$k]))) {
                        break;
                    }
                    --$k;
                }
                if ($start < 0) {
                    return false;
                }
                $j = $start + 1;
                continue;
            }
            if (self::inSet($group['announcing'], $token)) {
                $announced = true;
            }
            $before = $j > 0 && !$token['breakBefore'] ? $stream[$j - 1] : null;
            // Somebody who pretends is a hostile one: "someone pretending to be from PayEase"
            $pretender = self::inSet($group['neutral'], $token) && self::together($stream, $j, $j + 1) && self::entryAt($stream, $j + 1, $group['posing']) >= 0;
            if (self::inSet($group['hostile'], $token) || $pretender) {
                if (self::asksWith($group, $stream, $j, $ask)) {
                    return true;
                }
                continue;
            }
            // "they", "it" directly after a condition are whoever it may be: "if they ask for your PIN, …"
            $whoever = self::inSet($group['thirdPerson'], $token) && null !== $before && !$token['commaBefore'] && self::entryEnding($stream, $j - 1, $group['conditions']) >= 0;
            if (!$whoever) {
                if (!self::inSet($group['neutral'], $token)) {
                    continue;
                }
                // Right after a verb of its own group, or after the hostile one, it is a verb ("may call", "scammers
                // call and ask"), and who asks stands further left. After a word of `to` it is what the verb is about
                if (null !== $before && ((self::inSet($group['auxiliaries'], $before) && !self::inSet($group['to'], $before)) || self::inSet($group['hostile'], $before))) {
                    continue;
                }
                // Right after a verb of reaching somebody it is what somebody sends, and who sends it stands further left
                if (null !== $before && self::inSet($group['reaching'], $before)) {
                    continue;
                }
                // The sender's own: "our caller", "this message"
                if (null !== $before && (self::inSet($group['firstPerson'], $before) || self::inSet($group['demonstratives'], $before))) {
                    return false;
                }
            }
            // Somebody will ask: an announcement, whatever is said around it
            if ($announced) {
                return false;
            }
            if (!$whoever && self::warnedBefore($group, $stream, $j)) {
                return true;
            }
            // A question about somebody's request speaks of whoever asks, like a condition: "Did someone ask for your
            // PIN? Report it"
            $general = $whoever || self::inSet($group['askingForms'], $stream[$ask]) || self::inSet($group['relatives'], $stream[$ask - 1] ?? null) || $stream[$ask]['question'] || self::conditionBefore($group, $stream, $j);

            return $general && self::warnedAfter($group, $stream, $secretEnd);
        }

        return false;
    }

    /**
     * True when the request that starts at `$at` says what the reader needs, and so asks nothing: one of the words
     * of its entry (`$words`: not what stands between its pieces) is a word of `own` ("need", "request") and, left
     * of it through auxiliaries only, stands a word of `secondPerson` that starts its clause ("you'll need your PIN
     * to pay", but not "the agent who calls you will request your PIN"). It starts its clause when it is the first
     * word of its sentence part or follows a comma; or follows a word of `subordinators` or a condition ("what you
     * need", "if you need"); or follows a word of `openers` or of `conjunctions` that itself is the first word of
     * its sentence part or follows a comma ("all you need").
     *
     * @param Group                       $group
     * @param list<WordToken>             $stream
     * @param list<array{0: int, 1: int}> $words
     */
    private static function readersOwn(array $group, array $stream, int $at, array $words): bool
    {
        $own = false;
        foreach ($words as [$from, $to]) {
            for ($j = $from; $j < $to; ++$j) {
                if (self::inSet($group['own'], $stream[$j] ?? null)) {
                    $own = true;
                }
            }
        }
        if (!$own) {
            return false;
        }
        $i = $at - 1;
        while ($i >= 0 && !$stream[$i + 1]['breakBefore'] && !$stream[$i + 1]['commaBefore'] && self::inSet($group['auxiliaries'], $stream[$i])) {
            --$i;
        }
        if ($i < 0 || $stream[$i + 1]['breakBefore'] || $stream[$i + 1]['commaBefore'] || !self::inSet($group['secondPerson'], $stream[$i])) {
            return false;
        }
        $reader = $stream[$i];
        if (0 === $i || $reader['breakBefore'] || $reader['commaBefore']) {
            return true;
        }
        $before = $stream[$i - 1];
        if (self::inSet($group['subordinators'], $before)) {
            return true;
        }
        foreach ($group['conditions'] as $condition) {
            if (self::strictAt($stream, $i - \count($condition['bares']), $condition)) {
                return true;
            }
        }

        return (self::inSet($group['openers'], $before) || self::inSet($group['conjunctions'], $before)) && (1 === $i || $before['breakBefore'] || $before['commaBefore']);
    }

    /**
     * True when a request is excused: it lies inside an allowed phrase, it is negated (and isn't in a question), it
     * is someone else's reported in a warning, or (for a request entry) it says what the reader needs. `$at` is
     * where the request starts, `$words` the words of its entry, `$to` the end of everything it is made of. The
     * excuses read `$view`, the words with a comma wherever a pause stands, and `$context` gives the request
     * entries found in it.
     *
     * @param Group                       $group
     * @param list<WordToken>             $stream
     * @param list<WordToken>             $view
     * @param callable(): Requests        $context
     * @param Requests                    $requests the request entries found in `$stream`
     * @param list<array{0: int, 1: int}> $covered
     * @param array<array-key, mixed>     $words
     */
    private static function excused(array $group, array $stream, array $view, callable $context, array $requests, array $covered, int $at, array $words, int $to, bool $entry): bool
    {
        $spans = [];
        foreach ($words as $span) {
            if (\is_array($span) && \is_int($span[0] ?? null) && \is_int($span[1] ?? null)) {
                $spans[] = [$span[0], $span[1]];
            }
        }

        if (self::inside($stream, $at, $to, $covered)) {
            return true;
        }
        // An excuse holds only when it holds both ways: with a comma read at every pause, and with a space read
        // there. So a pause carries no excuse across it, and gives none either
        $paused = $view !== $stream;
        if (!$stream[$at]['question'] && self::negated($group, $view, $at, $context()) && (!$paused || self::negated($group, $stream, $at, $requests))) {
            return true;
        }
        if (self::reported($group, $view, $at, $spans, $to) && (!$paused || self::reported($group, $stream, $at, $spans, $to))) {
            return true;
        }

        return $entry && self::readersOwn($group, $view, $at, $spans) && (!$paused || self::readersOwn($group, $stream, $at, $spans));
    }

    /**
     * The requests for secrets in a text: a request word followed, within `request_reach` words and inside one
     * sentence part, by a secret word; unless the request is negated, is someone else's reported in a warning,
     * says what the reader needs, or stands inside an allowed phrase. A value a phone fills in that may be any few
     * words is read as a word that asks. Each is returned once, as `<request word> … <secret word>` in the lists'
     * own spelling. Plain mentions of a secret are not requests.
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
        $text = self::prepared($value);
        $streams = self::streamsOf($text);
        // Each request found, by the order it is read in and where its words stand there: two readings of one order
        // cut the same characters into words differently, and find the same request at the same place. The first
        // reading that finds a request decides whether it is excused (for any language that has this request word
        // there), and what a later reading makes of it changes nothing. The first reading of an order cuts the text
        // where a reader sees it cut; in a later reading a word that the reading made is no word of a list that is
        // compared strictly
        $found = [];
        $made = [];
        foreach ($streams as $index => $stream) {
            $family = $text->families[$index] ?? 'sent';
            $note = static function (string $key, string $written, bool $isExcused) use (&$found, $index): void {
                if (!isset($found[$key])) {
                    $found[$key] = ['value' => $written, 'excused' => $isExcused, 'reading' => $index];
                } elseif ($isExcused && $found[$key]['reading'] === $index) {
                    $found[$key]['excused'] = true;
                }
            };
            $offsetOf = static fn(int $at): int => $stream[$at]['offset'];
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
            $covered = self::placesOf($text, $streams, $list, $family, $made);
            // A value a phone fills in is not signed and may be any few words: it is read as a word that asks.
            // Nothing excuses it but an allowed phrase, since the value may as well end one sentence and start the next
            for ($at = 0; $at < $length; ++$at) {
                $name = $stream[$at]['placeholder'];
                if (!self::anyWords($name)) {
                    continue;
                }
                for ($start = $at + 1; $start <= $at + 1 + Data::REQUEST_REACH && $start < $length; ++$start) {
                    if ($stream[$start]['breakBefore']) {
                        break;
                    }
                    $secret = $secretsAt[$start] ?? null;
                    if (null === $secret) {
                        continue;
                    }
                    $note("{$family}:{$offsetOf($at)}:value", "{{$name}} … {$secret['written']}", self::inside($stream, $at, $secret['end'], $covered));
                    break;
                }
            }
            // The words as the excuses read them: with a comma wherever a pause stands. A request is found across a
            // dash, a colon or an ellipsis ("Enter your – PIN"); an excuse is not carried across one ("We never will –
            // enter your PIN")
            $view = $stream;
            $paused = false;
            foreach ($stream as $j => $token) {
                if ($token['pauseBefore'] && !$token['commaBefore']) {
                    $token['commaBefore'] = true;
                    $view[$j] = $token;
                    $paused = true;
                }
            }
            foreach ($rules['groups'] as $group) {
                $requests = self::requestsOf($group, $stream);
                // The request entries that the excuses speak of, found in those words
                $viewed = null;
                $context = static function () use ($group, $view, $paused, $requests, &$viewed): array {
                    return $viewed ??= $paused ? self::requestsOf($group, $view) : $requests;
                };
                // `$at` is where the request starts, `$words` the words of its entry (for a request that follows its
                // secret: of the secret, and the reader's own need is then no excuse), `$to` the end of everything
                // it is made of
                $excused = static fn(int $at, array $words, int $to, bool $entry): bool => self::excused($group, $stream, $view, $context, $requests, $covered, $at, $words, $to, $entry);
                foreach ($requests['entries'] as $at => $best) {
                    $bestEnd = $requests['ends'][$at];
                    // An entry with a placeholder among its words is the same request as the placeholder's own, when
                    // that one is reported: nothing more is looked for at this word. When an allowed phrase excused
                    // the placeholder's own, the entry counts like any other
                    $known = false;
                    for ($j = $at; $j < $bestEnd && !$known; ++$j) {
                        $known = null !== $stream[$j]['placeholder'] && false === ($found["{$family}:{$offsetOf($j)}:value"]['excused'] ?? null);
                    }
                    if ($known) {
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
                        $note("{$family}:{$offsetOf($at)}:{$offsetOf($start)}", "{$best['written']} … {$secret['written']}", $excused($at, $requests['pieces'][$at] ?? [[$at, $bestEnd]], $secret['end'], true));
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
                        $note("{$family}:{$offsetOf($start)}:after", "{$secret['written']} … {$matched['written']}", $excused($start, [[$start, $secret['end']]], $end, false));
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
            'entries' => \array_map(static fn(string $item): string => Bytes::trimSpaces(self::withoutMarks(self::fold($item))), $contactDetails),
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
     * `8:00`, `08:00`, `23:59:59`: an hour of one or two digits, then minutes, then perhaps seconds, joined by
     * colons and nothing else.
     *
     * @param list<string> $groups
     * @param list<string> $separators
     */
    private static function isTime(array $groups, array $separators): bool
    {
        $count = \count($groups);
        if (2 !== $count && 3 !== $count) {
            return false;
        }
        if (\strlen($groups[0]) > 2 || !self::inRange($groups[0], 0, 23)) {
            return false;
        }
        foreach (\array_slice($groups, 1) as $group) {
            if (2 !== \strlen($group) || !self::inRange($group, 0, 59)) {
                return false;
            }
        }
        foreach ($separators as $separator) {
            if (':' !== $separator) {
                return false;
            }
        }

        return true;
    }

    /**
     * A date, a time, or two of them side by side: `2026-12-31 23:59`, `08:00-17:00`, `01/12/2026 - 31/12/2026`.
     *
     * @param list<string> $groups
     * @param list<string> $separators
     */
    private static function isDatesAndTimes(array $groups, array $separators): bool
    {
        $piece = static function (int $from, int $to) use ($groups, $separators): bool {
            $part = \array_slice($groups, $from, $to - $from);

            return self::isDate($part) || self::isTime($part, \array_slice($separators, $from, max(0, $to - 1 - $from)));
        };
        $count = \count($groups);
        foreach ([2, 3] as $first) {
            if ($first > $count || !$piece(0, $first)) {
                continue;
            }
            if ($first === $count) {
                return true;
            }
            if (\in_array($count - $first, [2, 3], true) && $piece($first, $count)) {
                return true;
            }
        }

        return false;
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
     * `5,000,000`: a count written with commas, of at most nine digits.
     *
     * @param list<string> $groups
     * @param list<string> $separators
     */
    private static function commaGrouped(array $groups, array $separators): bool
    {
        $whole = self::wholePart($groups, $separators);

        return \strlen(implode('', $whole['groups'])) <= self::MAX_AMOUNT_DIGITS && self::grouped($whole['groups'], $whole['separators'], [',']);
    }

    /**
     * No leading zero and at most nine digits: in one group, or with its thousands in threes.
     *
     * @param list<string> $groups
     * @param list<string> $separators
     */
    private static function looksLikeAmount(array $groups, array $separators): bool
    {
        $whole = self::wholePart($groups, $separators);
        $first = $whole['groups'][0];
        if (\strlen(implode('', $whole['groups'])) > self::MAX_AMOUNT_DIGITS) {
            return false;
        }
        if (1 === \count($whole['groups'])) {
            return '0' === $first || !str_starts_with($first, '0');
        }

        return self::grouped($whole['groups'], $whole['separators'], [',', '.', ' ']);
    }

    /**
     * The contact details in a text, in the order found, each kind and value once: in the text as it was sent,
     * then as a screen shows it to an eye that reads from the left. The text is folded first and its marks are set
     * aside, so digits of any script, full-width forms and letters with accents count.
     *
     * @param Allowances $allow
     *
     * @return list<array{kind: string, value: string}>
     */
    public static function contactDetails(string|PreparedText $value, array $allow): array
    {
        $text = self::prepared($value);
        $found = [];
        $seen = [];
        $add = static function (string $kind, string $item) use (&$found, &$seen): void {
            $key = "{$kind}\n{$item}";
            if (!isset($seen[$key])) {
                $seen[$key] = true;
                $found[] = ['kind' => $kind, 'value' => $item];
            }
        };
        self::contactsIn($text->folded, $allow, $add);
        foreach (self::ordersOf($text)['fromLeft'] as $folded) {
            self::contactsIn($folded, $allow, $add);
        }

        return $found;
    }

    /**
     * The contact details of one folded text.
     *
     * @param Allowances                     $allow
     * @param callable(string, string): void $add
     */
    private static function contactsIn(string $folded, array $allow, callable $add): void
    {
        $chars = Bytes::chars(self::withoutMarks($folded));
        $length = \count($chars);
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
        $isSpace = static fn(string $char): bool => self::has('spaces', $char) || self::has('lines', $char);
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
            // A dot before it hides nothing: ".evil.com" is looked at like "evil.com"
            if (!$isLabel($chars[$i]) || $isLabel($before) || '@' === $before) {
                continue;
            }
            $target = $host($i);
            $labels = $target['labels'];
            $count = \count($labels);
            $last = $labels[$count - 1] ?? '';
            $second = $labels[$count - 2] ?? null;
            $path = '/' === ($chars[$target['end']] ?? null);
            // "5.am" and "10.pm" are times of day, and the only numbers before a top-level domain that are no address
            $hour = 2 === $count && null !== $second && 1 === preg_match('/^[0-9]{1,2}$/D', $second) && ('am' === $last || 'pm' === $last);
            $isAddress = $count >= 2 && !$hour && !$isLabel($chars[$target['end']] ?? null) && ('www' === $labels[0] || isset($tlds[$last]));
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

        // Dial codes: *123#, *123*4*5#, #123#, with spaces or without ("* 901 #"), and with letters read as digits ("*9O1#")
        $pastSpaces = static function (int $from) use ($chars): int {
            $at = $from;
            while (self::has('spaces', $chars[$at] ?? null)) {
                ++$at;
            }

            return $at;
        };
        for ($i = 0; $i < $length; ++$i) {
            if (('*' !== $chars[$i] && '#' !== $chars[$i]) || $taken[$i]) {
                continue;
            }
            $at = $i;
            $spaced = false;
            for (;;) {
                $from = $pastSpaces($at + 1);
                $to = $from;
                while (self::isDigit($digits[$to] ?? null)) {
                    ++$to;
                }
                $sign = $pastSpaces($to);
                if ($to === $from || ('*' !== ($chars[$sign] ?? null) && '#' !== ($chars[$sign] ?? null))) {
                    break;
                }
                if ($from !== $at + 1 || $sign !== $to) {
                    $spaced = true;
                }
                $at = $sign;
            }
            // A code ends with "#". Written with spaces, it is one only when no letter or digit follows it ("* 500 #winners")
            if ($at === $i || '#' !== $chars[$at] || ($spaced && self::isAsciiWord($chars[$at + 1] ?? null))) {
                continue;
            }
            $item = $slice($i, $at + 1);
            $take($i, $at + 1);
            if (!$allowedText($item)) {
                $add('ussd_code', $item);
            }
            $i = $at;
        }

        // Where a placeholder starts, with its end and the digits its value can bring
        $filled = [];
        for ($i = 0; $i < $length; ++$i) {
            $place = '{' === $chars[$i] ? self::placeholderAt($chars, $i) : null;
            if (null === $place) {
                continue;
            }
            $brings = Data::PLACEHOLDER_VALUES[$place['name']]['digits'] ?? 0;
            if ($brings > 0) {
                $filled[$i] = ['end' => $place['end'], 'digits' => $brings];
            }
            $i = $place['end'] - 1;
        }

        // Phone and account numbers: 7 or more digits, alone or in groups
        // Between two groups of a number a paragraph separator is a sign like any other, not a line break: a screen
        // that draws nothing for it shows the groups together
        $isLineBreak = static fn(?string $char): bool => self::PARAGRAPH !== $char && self::has('lines', $char);
        $report = static function (int $from, int $end, array $groups, array $separators, bool $plus, bool $brackets, array $brought) use (&$taken, $chars, $allow, $add, $slice): void {
            /** @var list<string> $groups */
            /** @var list<string> $separators */
            /** @var list<int> $brought */
            $all = implode('', $groups);
            $values = array_sum($brought);
            if (\strlen($all) + $values < 7) {
                return;
            }
            for ($j = $from; $j < $end; ++$j) {
                if ($taken[$j]) {
                    return;
                }
            }
            if ($values > 0) {
                // A number that a value is part of: the value may be any digits, so no shape excuses it. A
                // placeholder by itself is no number. Nor are two groups that are each a name or a year
                $pair = 2 === \count($groups);
                foreach ($groups as $index => $group) {
                    $by = $brought[$index] ?? 0;
                    if (!($by > 0 ? $by <= 4 : 4 === \strlen($group) && self::inRange($group, 1900, 2100))) {
                        $pair = false;
                    }
                }
                if (\count($groups) >= 2 && !$pair) {
                    $add('phone_or_account_number', $slice($from, $end));
                }

                return;
            }
            if (!$plus && !$brackets) {
                if (self::commaGrouped($groups, $separators) || self::isDatesAndTimes($groups, $separators)) {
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
            if (!isset($filled[$i]) && (!self::isDigit($digits[$i]) || self::isDigit($digits[$i - 1] ?? null))) {
                continue;
            }
            $plus = '+' === ($chars[$i - 1] ?? null);
            $groups = [];
            $starts = [];
            $ends = [];
            $separators = [];
            $lineBreakAfter = [];
            $bracketAfter = [];
            // The digits that the values of the placeholders in this number can bring, for each group and in all
            $valuesOf = [];
            $values = 0;
            $at = $i;
            for (;;) {
                $start = $at;
                $value = $filled[$at] ?? null;
                if (null !== $value) {
                    $at = $value['end'];
                    $groups[] = '';
                    $valuesOf[] = $value['digits'];
                    $values += $value['digits'];
                } else {
                    while (self::isDigit($digits[$at] ?? null)) {
                        ++$at;
                    }
                    $groups[] = implode('', \array_slice($digits, $start, $at - $start));
                    $valuesOf[] = 0;
                }
                $starts[] = $start;
                $ends[] = $at;
                // What may stand between two groups: any run of spaces, at most one line break, and at most
                // `NUMBER_SIGNS` other characters that are no letters, no digits and no currency signs. A letter that
                // is drawn as a dash or a dot is a sign here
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
                    if ((self::isWordChar($char) && !self::has('numberDashes', $char)) || self::has('currency', $char) || isset($filled[$next]) || Data::NUMBER_SIGNS === $others) {
                        break;
                    }
                    ++$others;
                }
                // A placeholder stands for digits: it joins the group next to it with or without anything between them
                $touching = null !== $value || isset($filled[$next]);
                if (($next === $at && !$touching) || $breaks > 1 || !(self::isDigit($digits[$next] ?? null) || isset($filled[$next]))) {
                    break;
                }
                $between = \array_slice($chars, $at, $next - $at);
                $text = implode('', $between);
                $bracketAfter[] = str_contains($text, '(') || str_contains($text, ')');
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
            $total = \strlen(implode('', $groups)) + $values;
            if ($total >= 10 || !\in_array(true, $lineBreakAfter, true)) {
                $report($from, $end, $groups, $separators, $plus, \in_array(true, $bracketAfter, true), $valuesOf);
                continue;
            }
            // A number of fewer than ten digits doesn't run over a line break: each line's part is looked at by itself,
            // with the brackets that stand between its own groups
            $first = 0;
            $count = \count($separators);
            for ($j = 0; $j <= $count; ++$j) {
                if ($j < $count && true !== $lineBreakAfter[$j]) {
                    continue;
                }
                // A "+" directly before a line's first group belongs to that line's part, as it does to a number
                $partStart = $starts[$first];
                $partPlus = 0 === $first ? $plus : '+' === ($chars[$partStart - 1] ?? null);
                $report(
                    $partPlus ? $partStart - 1 : $partStart,
                    $ends[$j],
                    \array_slice($groups, $first, $j + 1 - $first),
                    \array_slice($separators, $first, $j - $first),
                    $partPlus,
                    \in_array(true, \array_slice($bracketAfter, $first, $j - $first), true),
                    \array_slice($valuesOf, $first, $j + 1 - $first),
                );
                $first = $j + 1;
            }
        }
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
                if (self::has('currencyWords', $word) || (!$spaced && self::has('prefixes', $word))) {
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
            if (!self::isDigit($chars[$end] ?? null) && self::has('currencyWords', implode('', \array_slice($chars, $after, $end - $after)))) {
                return true;
            }
        }

        return false;
    }

    // PLACEHOLDERS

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
     * The placeholders of a folded text that are joined to what stands next to them, each once, in the order
     * found. A phone puts a value or a fallback text in a placeholder's place, so a placeholder must be a word of
     * its own: with a letter, a digit, a mark, another placeholder or a joining sign directly against it, the text
     * and what is filled in would read as one word, one number or one address.
     *
     * @return list<string>
     */
    public static function joinedPlaceholders(string $folded): array
    {
        $chars = Bytes::chars($folded);
        $count = \count($chars);
        $out = [];
        $ends = [];
        $starts = [];
        for ($i = 0; $i < $count; ++$i) {
            $found = '{' === $chars[$i] ? self::placeholderAt($chars, $i) : null;
            if (null === $found) {
                continue;
            }
            $starts[$i] = $found;
            $ends[$found['end']] = true;
            $i = $found['end'] - 1;
        }
        // A letter, a digit or a mark of any script; or the brace of another placeholder
        $word = static fn(int $at): bool => self::isWordChar($chars[$at] ?? null) || ($at >= 0 && isset($ends[$at + 1])) || isset($starts[$at]);
        $sign = static fn(int $at): bool => self::has('signs', $chars[$at] ?? null);
        $currency = static function (int $from, int $to, bool $prefix) use ($chars): bool {
            $text = implode('', \array_slice($chars, $from, $to - $from));

            return self::has('currencyWords', $text) || ($prefix && self::has('prefixes', $text));
        };
        foreach ($starts as $start => ['end' => $end, 'name' => $name]) {
            $joined = false;
            // Before it
            if ($word($start - 1)) {
                // A currency word may stand directly before an amount: "NGN{reward_amount}"
                $from = $start - 1;
                while (self::isLetter($chars[$from - 1] ?? null)) {
                    --$from;
                }
                $joined = !('reward_amount' === $name && self::isLetter($chars[$start - 1] ?? null) && !$word($from - 1) && $currency($from, $start, true));
            } elseif ($sign($start - 1)) {
                $from = $start - 1;
                $hard = false;
                while ($sign($from)) {
                    if (!self::has('soft', $chars[$from])) {
                        $hard = true;
                    }
                    --$from;
                }
                $joined = $hard || $word($from);
            }
            // After it
            if (!$joined && $word($end)) {
                $to = $end;
                while (self::isLetter($chars[$to] ?? null)) {
                    ++$to;
                }
                $joined = !('reward_amount' === $name && self::isLetter($chars[$end] ?? null) && !$word($to) && $currency($end, $to, false));
            } elseif (!$joined && $sign($end)) {
                $to = $end;
                $hard = false;
                while ($sign($to)) {
                    if (!self::has('soft', $chars[$to])) {
                        $hard = true;
                    }
                    ++$to;
                }
                $joined = $hard || $word($to);
            }
            if ($joined && !\in_array($name, $out, true)) {
                $out[] = $name;
            }
        }

        return $out;
    }

    /**
     * A text as a phone shows it when some of its placeholders have no value: each `{name}` of `$fallbacks`
     * replaced by its fallback text, in one pass, so that what is put in is never looked at for placeholders again.
     *
     * @param array<string, string> $fallbacks
     */
    public static function withFallbacks(string $value, array $fallbacks): string
    {
        $chars = Bytes::chars($value);
        $count = \count($chars);
        $out = '';
        for ($i = 0; $i < $count; ++$i) {
            $found = '{' === $chars[$i] ? self::placeholderAt($chars, $i) : null;
            $filled = null === $found ? null : ($fallbacks[$found['name']] ?? null);
            if (null === $found || null === $filled) {
                $out .= $chars[$i];
            } else {
                $out .= $filled;
                $i = $found['end'] - 1;
            }
        }

        return $out;
    }

    // WHAT A PHONE COMPARES A VALUE WITH

    /**
     * The built-in request words of one word as a phone compares them, in every language: what a value of several
     * words may not hold. An entry written with `=` isn't one of them: it is a word only with its own marks.
     *
     * @return list<string>
     */
    public static function valueRequestWords(): array
    {
        $out = [];
        $lists = Data::REQUEST_WORDS;
        foreach (Data::REQUEST_LANGUAGES as $language) {
            $words = $lists[$language];
            foreach (self::entries([...$words['requests'], ...$words['after']]) as $item) {
                $word = $item['keys'][0];
                // A word that an app's tables don't hold yet is left out, by the word as it is written in its list
                if ('loose' === $item['kind'] && 1 === \count($item['keys']) && 1 === preg_match('/^[a-z0-9]+$/D', $word) && !self::has('held', $item['bares'][0]) && !\in_array($word, $out, true)) {
                    $out[] = $word;
                }
            }
        }

        return $out;
    }

    /**
     * The contact words as a phone compares them.
     *
     * @return list<string>
     */
    public static function valueContactWords(): array
    {
        $out = [];
        foreach (self::entries(self::VALUE_CONTACT_WORDS) as $item) {
            $word = $item['keys'][0];
            if (1 === \count($item['keys']) && !\in_array($word, $out, true)) {
                $out[] = $word;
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
                if ('unspaced' !== $item['kind'] && 1 === preg_match('/^[a-z0-9 ]+$/D', $words) && !self::has('held', implode(' ', $item['bares'])) && !\in_array($words, $out, true)) {
                    $out[] = $words;
                }
            }
        }

        return $out;
    }
}
