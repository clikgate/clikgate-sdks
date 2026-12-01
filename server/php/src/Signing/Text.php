<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The text rules: folding a text so look-alikes, case and digits of any script compare as one thing, then finding
 * requests for secrets, blocked words and contact details in it. Every step is spelt out and uses the fixed
 * tables of {@see Data}, so every SDK gives the same answer for the same text. Folding needs ext-intl (Unicode
 * normalisation).
 *
 * @phpstan-type Entry array{written: string, kind: string, words: list<string>, run: string}
 * @phpstan-type Pattern array{written: string, kind: string, parts: list<list<string>>}
 * @phpstan-type Group array{requests: list<Pattern>, requestWords: list<array{kind: string, word: string}>, after: list<Entry>, negations: list<Entry>, bridges: list<Entry>, voidBefore: list<Entry>, ask: list<Entry>, objects: list<Entry>, to: list<Entry>, thirdParty: list<Entry>, firstPerson: list<Entry>}
 * @phpstan-type WordList array{blocked: list<Entry>, allowed: list<Entry>}
 * @phpstan-type SecretRules array{groups: list<Group>, secrets: list<Entry>}
 * @phpstan-type Allowances array{entries: list<string>, domains: list<string>}
 */
final class Text
{
    private const NUMBER_SEPARATORS = [' ', '-', '.', '(', ')'];
    /** What ends a web address written in a text. */
    private const SPACES = ["\t", "\n", "\u{000b}", "\f", "\r", ' ', "\u{0085}", "\u{1680}", "\u{2028}", "\u{2029}"];

    /** @param list<array{0: int, 1: int}>|array<int, array<int, int>> $ranges */
    public static function inRanges(int $codePoint, array $ranges): bool
    {
        foreach ($ranges as $range) {
            if ($codePoint >= $range[0] && $codePoint <= $range[1]) {
                return true;
            }
        }

        return false;
    }

    private static function digitValue(int $codePoint): int
    {
        $zeros = Data::DIGIT_ZEROS;
        $low = 0;
        $high = \count($zeros) - 1;
        while ($low <= $high) {
            $middle = ($low + $high) >> 1;
            $zero = $zeros[$middle];
            if ($codePoint < $zero) {
                $high = $middle - 1;
            } elseif ($codePoint > $zero + 9) {
                $low = $middle + 1;
            } else {
                return $codePoint - $zero;
            }
        }

        return -1;
    }

    private static function lookalikes(string $text): string
    {
        $out = '';
        foreach (Bytes::chars($text) as $char) {
            $out .= Data::LOOKALIKES[$char] ?? $char;
        }

        return $out;
    }

    public static function requireIntl(): void
    {
        if (!class_exists(\Normalizer::class) || !class_exists(\IntlChar::class)) {
            throw new MissingExtensionException('ext-intl', 'Signing rules need the PHP extension intl (ext-intl) for Unicode normalisation: install or enable it');
        }
    }

    /**
     * Folds a text for matching: look-alikes to Latin letters, Unicode NFKD, look-alikes again, invisible
     * characters removed, lowercase one code point at a time inside the listed blocks, digits of any script to 0-9.
     */
    public static function fold(string $text): string
    {
        self::requireIntl();
        $normalized = \Normalizer::normalize(self::lookalikes($text), \Normalizer::FORM_KD);
        $decomposed = self::lookalikes(\is_string($normalized) ? $normalized : $text);
        $out = '';
        foreach (Bytes::chars($decomposed) as $char) {
            $codePoint = Bytes::codePoint($char);
            if (self::inRanges($codePoint, Data::IGNORABLE)) {
                continue;
            }
            $digit = self::digitValue($codePoint);
            if ($digit >= 0) {
                $out .= (string) $digit;
                continue;
            }
            if (self::inRanges($codePoint, Data::LOWERCASE)) {
                $lower = \IntlChar::tolower($codePoint);
                $out .= \is_int($lower) ? Bytes::fromCodePoint($lower) : $char;
                continue;
            }
            $out .= $char;
        }

        return $out;
    }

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

    private static function isWordChar(string $char): bool
    {
        $codePoint = Bytes::codePoint($char);
        if ($codePoint < 0x80) {
            return self::isAsciiWord($char);
        }

        return !self::inRanges($codePoint, Data::SEPARATORS);
    }

    private static function stripMarks(string $text): string
    {
        $out = '';
        foreach (Bytes::chars($text) as $char) {
            if (!self::inRanges(Bytes::codePoint($char), Data::MARKS)) {
                $out .= $char;
            }
        }

        return $out;
    }

    /**
     * The words of a folded text, with what stands between them.
     *
     * @return list<Token>
     */
    private static function tokens(string $folded): array
    {
        $chars = Bytes::chars($folded);
        $count = \count($chars);
        /** @var list<Token> $out */
        $out = [];
        $current = '';
        $pendingBreak = false;
        $pendingComma = false;
        $clauseStart = 0;
        for ($i = 0; $i < $count; ++$i) {
            $char = $chars[$i];
            if (self::isWordChar($char)) {
                $current .= $char;
                continue;
            }
            if (('@' === $char || '$' === $char) && self::isAsciiWord($chars[$i - 1] ?? null)) {
                $end = $i;
                while (($chars[$end] ?? null) === '@' || ($chars[$end] ?? null) === '$') {
                    ++$end;
                }
                if (self::isAsciiWord($chars[$end] ?? null)) {
                    $current .= implode('', \array_slice($chars, $i, $end - $i));
                    $i = $end - 1;
                    continue;
                }
            }
            self::flushWord($out, $current, $pendingBreak, $pendingComma, $clauseStart);
            if (\in_array($char, Data::CLAUSE_ENDS, true) || ('.' === $char && !(self::isDigit($chars[$i - 1] ?? null) && self::isDigit($chars[$i + 1] ?? null)))) {
                $pendingBreak = true;
                if (\in_array($char, Data::QUESTION_MARKS, true)) {
                    for ($j = $clauseStart; $j < \count($out); ++$j) {
                        $out[$j]->question = true;
                    }
                }
            } elseif (\in_array($char, Data::COMMAS, true)) {
                $pendingComma = true;
            }
        }
        self::flushWord($out, $current, $pendingBreak, $pendingComma, $clauseStart);

        return $out;
    }

    /** @param list<Token> $out */
    private static function flushWord(array &$out, string &$current, bool &$pendingBreak, bool &$pendingComma, int &$clauseStart): void
    {
        if ('' === $current) {
            return;
        }
        if ($pendingBreak) {
            $clauseStart = \count($out);
        }
        $out[] = new Token($current, \count($out), \count($out) + 1, $pendingBreak, $pendingComma);
        $current = '';
        $pendingBreak = false;
        $pendingComma = false;
    }

    /**
     * @param list<Token> $out
     * @param list<Token> $run
     */
    private static function flushRun(array &$out, array &$run): void
    {
        if (\count($run) >= 2) {
            $first = $run[0];
            $last = $run[\count($run) - 1];
            $out[] = new Token(implode('', array_map(static fn(Token $token): string => $token->text, $run)), $first->from, $last->to, $first->breakBefore, $first->commaBefore, $first->question);
        } else {
            foreach ($run as $token) {
                $out[] = $token;
            }
        }
        $run = [];
    }

    /**
     * The same words with every run of single-character words joined into one.
     *
     * @param list<Token> $plain
     *
     * @return list<Token>
     */
    private static function joined(array $plain): array
    {
        $out = [];
        $run = [];
        foreach ($plain as $token) {
            if (1 === \count(Bytes::chars($token->text)) && self::isAsciiWord($token->text)) {
                $run[] = $token;
            } else {
                self::flushRun($out, $run);
                $out[] = $token;
            }
        }
        self::flushRun($out, $run);

        return $out;
    }

    private static function leet(string $word): string
    {
        $out = '';
        foreach (Bytes::chars($word) as $char) {
            $out .= Data::LEET[$char] ?? $char;
        }

        return $out;
    }

    private static function isPlain(string $word): bool
    {
        return 1 === preg_match('/^[a-z0-9]+$/D', $word);
    }

    /** @return Entry|null */
    private static function entry(string $written): ?array
    {
        $exact = str_starts_with($written, '=');
        $shown = $exact ? substr($written, 1) : $written;
        $folded = self::fold($shown);
        $words = array_map(static fn(Token $token): string => $token->text, self::tokens($folded));
        if ([] === $words) {
            return null;
        }
        if ($exact) {
            return ['written' => $shown, 'kind' => 'exact', 'words' => $words, 'run' => ''];
        }
        foreach (Bytes::chars($folded) as $char) {
            if (self::inRanges(Bytes::codePoint($char), Data::UNSPACED_SCRIPTS)) {
                return ['written' => $shown, 'kind' => 'unspaced', 'words' => $words, 'run' => implode('', $words)];
            }
        }
        foreach ($words as $word) {
            if (!self::isPlain($word)) {
                return ['written' => $shown, 'kind' => 'loose', 'words' => array_map(self::stripMarks(...), $words), 'run' => ''];
            }
        }

        return ['written' => $shown, 'kind' => 'plain', 'words' => $words, 'run' => ''];
    }

    /**
     * @param list<string> $items
     *
     * @return list<Entry>
     */
    private static function entries(array $items): array
    {
        $seen = [];
        $out = [];
        foreach ($items as $item) {
            $prepared = self::entry($item);
            if (null === $prepared) {
                continue;
            }
            $key = $prepared['kind'] . ':' . implode(' ', $prepared['words']);
            if (!isset($seen[$key])) {
                $seen[$key] = true;
                $out[] = $prepared;
            }
        }

        return $out;
    }

    private static function sameWord(string $kind, string $textWord, string $entryWord): bool
    {
        if ('loose' === $kind) {
            return self::stripMarks($textWord) === $entryWord;
        }
        if ('exact' === $kind) {
            return $textWord === $entryWord;
        }

        // A plain entry matches only a plain word: Yoruba "pín" (share) keeps its tone mark and isn't "pin"
        return $textWord === $entryWord || self::leet($textWord) === $entryWord;
    }

    /**
     * True when `$words` stand at `$at` in the stream, inside one sentence part.
     *
     * @param list<Token>  $stream
     * @param list<string> $words
     */
    private static function wordsAt(array $stream, string $kind, array $words, int $at): bool
    {
        if ($at < 0 || $at + \count($words) > \count($stream)) {
            return false;
        }
        foreach ($words as $j => $word) {
            $token = $stream[$at + $j];
            if (($j > 0 && $token->breakBefore) || !self::sameWord($kind, $token->text, $word)) {
                return false;
            }
        }

        return true;
    }

    /**
     * @param list<Token>  $stream
     * @param list<string> $words
     *
     * @return list<array{0: int, 1: int}>
     */
    private static function occurrences(array $stream, string $kind, array $words): array
    {
        $found = [];
        $count = \count($words);
        for ($i = 0; $i + $count <= \count($stream); ++$i) {
            if (self::wordsAt($stream, $kind, $words, $i)) {
                $found[] = [$stream[$i]->from, $stream[$i + $count - 1]->to];
            }
        }

        return $found;
    }

    /**
     * A prepared word list: built once from the rules, used for every text.
     *
     * @param list<string> $blocked
     * @param list<string> $allowedPhrases
     *
     * @return WordList
     */
    public static function wordList(array $blocked, array $allowedPhrases): array
    {
        // Allowed phrases always match loosely: with or without accents, never through digits read as letters
        $allowed = array_map(
            static fn(array $item): array => 'unspaced' === $item['kind'] ? $item : ['written' => $item['written'], 'kind' => 'loose', 'words' => array_map(self::stripMarks(...), $item['words']), 'run' => $item['run']],
            self::entries($allowedPhrases),
        );

        return ['blocked' => self::entries($blocked), 'allowed' => $allowed];
    }

    /**
     * @param list<list<Token>> $streams
     * @param WordList          $list
     *
     * @return list<array{0: int, 1: int}>
     */
    private static function allowedRanges(array $streams, array $list): array
    {
        $covered = [];
        foreach ($list['allowed'] as $phrase) {
            if ('unspaced' === $phrase['kind']) {
                continue;
            }
            foreach ($streams as $stream) {
                foreach (self::occurrences($stream, 'loose', $phrase['words']) as $range) {
                    $covered[] = $range;
                }
            }
        }

        return $covered;
    }

    /**
     * @param array{0: int, 1: int}       $range
     * @param list<array{0: int, 1: int}> $covered
     */
    private static function inside(array $range, array $covered): bool
    {
        foreach ($covered as [$low, $high]) {
            if ($range[0] >= $low && $range[1] <= $high) {
                return true;
            }
        }

        return false;
    }

    /**
     * The blocked words in a text, as they are written in the list, in the list's order. An occurrence inside an
     * allowed phrase doesn't count; any other occurrence of the same word still does.
     *
     * @param WordList $list
     *
     * @return list<string>
     */
    public static function blockedWords(string $text, array $list): array
    {
        if ([] === $list['blocked']) {
            return [];
        }
        $plain = self::tokens(self::fold($text));
        $streams = [$plain, self::joined($plain)];
        $covered = self::allowedRanges($streams, $list);
        $run = implode('', array_map(static fn(Token $token): string => $token->text, $plain));
        foreach ($list['allowed'] as $phrase) {
            if ('unspaced' === $phrase['kind'] && '' !== $phrase['run']) {
                $run = implode(' ', explode($phrase['run'], $run));
            }
        }
        $out = [];
        foreach ($list['blocked'] as $item) {
            $hit = false;
            if ('unspaced' === $item['kind']) {
                $hit = str_contains($run, $item['run']);
            } else {
                foreach ($streams as $stream) {
                    foreach (self::occurrences($stream, $item['kind'], $item['words']) as $range) {
                        if (!self::inside($range, $covered)) {
                            $hit = true;
                            break 2;
                        }
                    }
                }
            }
            if ($hit) {
                $out[] = $item['written'];
            }
        }

        return $out;
    }

    // REQUESTS FOR SECRETS

    /** @return Pattern|null */
    private static function pattern(string $written): ?array
    {
        $exact = str_starts_with($written, '=');
        $body = $exact ? substr($written, 1) : $written;
        $parts = [];
        foreach (explode('...', $body) as $piece) {
            $prepared = self::entry(($exact ? '=' : '') . trim($piece));
            if (null === $prepared || 'unspaced' === $prepared['kind']) {
                return null;
            }
            $parts[] = $prepared;
        }
        $kind = 'plain';
        if ($exact) {
            $kind = 'exact';
        } else {
            foreach ($parts as $part) {
                if ('plain' !== $part['kind']) {
                    $kind = 'loose';
                }
            }
        }

        return [
            'written' => $body,
            'kind' => $kind,
            'parts' => array_map(static fn(array $piece): array => 'loose' === $kind ? array_map(self::stripMarks(...), $piece['words']) : $piece['words'], $parts),
        ];
    }

    /**
     * One past the last word of `$item` when it stands at `$at`, else -1.
     *
     * @param list<Token> $stream
     * @param Pattern     $item
     */
    private static function patternEnd(array $stream, array $item, int $at): int
    {
        $end = $at;
        foreach ($item['parts'] as $index => $words) {
            $found = -1;
            for ($gap = 0; $gap <= (0 === $index ? 0 : Data::REQUEST_GAP); ++$gap) {
                $start = $end + $gap;
                if ($index > 0 && (!isset($stream[$start]) || $stream[$start]->breakBefore)) {
                    break;
                }
                if (self::wordsAt($stream, $item['kind'], $words, $start)) {
                    $found = $start + \count($words);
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
     * `$extraRequests` are the organisation's own additions. No language: the rule is off.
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
        $secretWords = Data::SECRET_WORDS['all'];
        foreach ($languages as $language) {
            $words = Data::REQUEST_WORDS[$language] ?? null;
            if (null === $words) {
                continue;
            }
            foreach (Data::SECRET_WORDS[$language] ?? [] as $word) {
                $secretWords[] = $word;
            }
            $requests = [];
            foreach ([...$words['requests'], ...$extraRequests] as $item) {
                $prepared = self::pattern($item);
                if (null !== $prepared) {
                    $requests[] = $prepared;
                }
            }
            $requestWords = [];
            foreach ($requests as $item) {
                foreach ($item['parts'] as $part) {
                    foreach ($part as $word) {
                        $requestWords[] = ['kind' => $item['kind'], 'word' => $word];
                    }
                }
            }
            $groups[] = [
                'requests' => $requests,
                'requestWords' => $requestWords,
                'after' => self::entries($words['after']),
                'negations' => self::entries($words['negations']),
                'bridges' => self::entries($words['bridges']),
                'voidBefore' => self::entries($words['voidBefore']),
                'ask' => self::entries($words['ask']),
                'objects' => self::entries($words['objects']),
                'to' => self::entries($words['to']),
                'thirdParty' => self::entries($words['thirdParty']),
                'firstPerson' => self::entries($words['firstPerson']),
            ];
        }
        $secrets = [];
        if ([] !== $groups) {
            foreach (self::entries([...$secretWords, ...$extraSecrets]) as $item) {
                if ('unspaced' !== $item['kind']) {
                    $secrets[] = $item;
                }
            }
        }

        return ['groups' => $groups, 'secrets' => $secrets];
    }

    /** @param list<Entry> $list */
    private static function isOne(array $list, ?Token $token): bool
    {
        if (null === $token) {
            return false;
        }
        foreach ($list as $item) {
            if (1 === \count($item['words']) && self::sameWord($item['kind'], $token->text, $item['words'][0])) {
                return true;
            }
        }

        return false;
    }

    /** @param Group $group */
    private static function isRequestWord(array $group, Token $token): bool
    {
        foreach ($group['requestWords'] as $item) {
            if (self::sameWord($item['kind'], $token->text, $item['word'])) {
                return true;
            }
        }

        return false;
    }

    /**
     * @param Group       $group
     * @param list<Token> $stream
     */
    private static function negated(array $group, array $stream, int $at): bool
    {
        for ($i = $at - 1; $i >= 0; --$i) {
            $next = $stream[$i + 1];
            $current = $stream[$i];
            if ($next->breakBefore) {
                return false;
            }
            if ($next->commaBefore && !self::isRequestWord($group, $current)) {
                return false;
            }
            foreach ($group['negations'] as $negation) {
                $start = $i - \count($negation['words']) + 1;
                if (!self::wordsAt($stream, $negation['kind'], $negation['words'], $start)) {
                    continue;
                }
                // "why not", "why don't you": a suggestion, not a negation
                $voided = $start > 0 && !$stream[$start]->breakBefore && self::isOne($group['voidBefore'], $stream[$start - 1]);
                if (!$voided) {
                    return true;
                }
            }
            if (!self::isOne($group['bridges'], $current) && !self::isRequestWord($group, $current)) {
                return false;
            }
        }

        return false;
    }

    /**
     * @param Group       $group
     * @param list<Token> $stream
     */
    private static function reported(array $group, array $stream, int $at): bool
    {
        if ([] === $group['to'] || $at < 2 || $stream[$at]->breakBefore || !self::isOne($group['to'], $stream[$at - 1])) {
            return false;
        }
        $i = $at - 2;
        $skippable = static fn(?Token $token): bool => self::isOne($group['objects'], $token) || self::isOne($group['bridges'], $token);
        while ($i >= 0 && !$stream[$i + 1]->breakBefore && !self::isOne($group['ask'], $stream[$i]) && $skippable($stream[$i])) {
            --$i;
        }
        if ($i < 0 || $stream[$i + 1]->breakBefore || !self::isOne($group['ask'], $stream[$i])) {
            return false;
        }
        for ($j = $i + 1; $j < $at; ++$j) {
            if (self::isOne($group['firstPerson'], $stream[$j])) {
                return false;
            }
        }
        for ($j = $i - 1; $j >= 0 && $j >= $i - Data::REPORT_REACH; --$j) {
            if ($stream[$j + 1]->breakBefore || self::isOne($group['firstPerson'], $stream[$j])) {
                return false;
            }
            if (self::isOne($group['thirdParty'], $stream[$j])) {
                return true;
            }
        }

        return false;
    }

    /**
     * The requests for secrets in a text: a request word followed, within reach and inside one sentence part, by
     * a secret word; unless the request is negated, is someone else's reported in a warning, or stands inside an
     * allowed phrase. Each is returned once, as `<request word> … <secret word>` in the lists' own spelling.
     *
     * @param SecretRules $rules
     * @param WordList    $list
     *
     * @return list<string>
     */
    public static function secretRequests(string $text, array $rules, array $list): array
    {
        if ([] === $rules['groups']) {
            return [];
        }
        $plain = self::tokens(self::fold($text));
        $streams = [$plain, self::joined($plain)];
        $covered = self::allowedRanges($streams, $list);
        /** @var array<string, array{value: string, excused: bool}> $found */
        $found = [];
        $note = static function (string $key, string $value, bool $isExcused) use (&$found): void {
            if (!isset($found[$key])) {
                $found[$key] = ['value' => $value, 'excused' => $isExcused];
            } elseif ($isExcused) {
                $found[$key]['excused'] = true;
            }
        };
        foreach ($streams as $index => $stream) {
            $length = \count($stream);
            /** @var array<int, array{end: int, written: string}> $secretsAt */
            $secretsAt = [];
            foreach ($rules['secrets'] as $secret) {
                for ($i = 0; $i + \count($secret['words']) <= $length; ++$i) {
                    if (!isset($secretsAt[$i]) && self::wordsAt($stream, $secret['kind'], $secret['words'], $i)) {
                        $secretsAt[$i] = ['end' => $i + \count($secret['words']), 'written' => $secret['written']];
                    }
                }
            }
            if ([] === $secretsAt) {
                continue;
            }
            foreach ($rules['groups'] as $group) {
                foreach ($group['requests'] as $request) {
                    for ($at = 0; $at < $length; ++$at) {
                        $end = self::patternEnd($stream, $request, $at);
                        if ($end < 0) {
                            continue;
                        }
                        for ($start = $end; $start <= $end + Data::REQUEST_REACH && $start < $length; ++$start) {
                            if ($stream[$start]->breakBefore) {
                                break;
                            }
                            $secret = $secretsAt[$start] ?? null;
                            if (null === $secret) {
                                continue;
                            }
                            $note("{$index}:{$at}:{$request['written']}", "{$request['written']} … {$secret['written']}", self::excused($group, $stream, $covered, $at, $at, $secret['end']));
                            break;
                        }
                    }
                }
                foreach ($group['after'] as $word) {
                    foreach ($secretsAt as $start => $secret) {
                        for ($at = $secret['end']; $at <= $secret['end'] + Data::REQUEST_GAP && $at < $length; ++$at) {
                            if ($stream[$at]->breakBefore) {
                                break;
                            }
                            if (!self::wordsAt($stream, $word['kind'], $word['words'], $at)) {
                                continue;
                            }
                            $note("{$index}:{$start}:{$word['written']}:after", "{$secret['written']} … {$word['written']}", self::excused($group, $stream, $covered, $start, $start, $at + \count($word['words'])));
                            break;
                        }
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

    /**
     * @param Group                       $group
     * @param list<Token>                 $stream
     * @param list<array{0: int, 1: int}> $covered
     */
    private static function excused(array $group, array $stream, array $covered, int $at, int $from, int $to): bool
    {
        return self::inside([$stream[$from]->from, $stream[$to - 1]->to], $covered)
            || (!$stream[$at]->question && self::negated($group, $stream, $at))
            || self::reported($group, $stream, $at);
    }

    // CONTACT DETAILS

    /**
     * What the organisation allows in text: contact details as written in the rules, and its web domains.
     *
     * @param list<string> $contactDetails
     * @param list<string> $domains
     *
     * @return Allowances
     */
    public static function contactAllowances(array $contactDetails, array $domains): array
    {
        return [
            'entries' => array_map(static fn(string $item): string => self::jsTrim(self::fold($item)), $contactDetails),
            'domains' => array_map('strtolower', $domains),
        ];
    }

    /** Trims the white space JavaScript's `trim()` does (ASCII and Unicode spaces, line ends, BOM). */
    public static function jsTrim(string $text): string
    {
        return (string) preg_replace('/^[\s\x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]+|[\s\x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]+$/u', '', $text);
    }

    private static function digitsOf(string $text): string
    {
        return (string) preg_replace('/[^0-9]/', '', $text);
    }

    /** @param Allowances $allow */
    private static function hostAllowed(string $host, array $allow): bool
    {
        foreach ($allow['domains'] as $pattern) {
            if (str_starts_with($pattern, '*.') ? str_ends_with($host, substr($pattern, 1)) : $host === $pattern) {
                return true;
            }
        }
        foreach ($allow['entries'] as $item) {
            if (1 === preg_match('/^[a-z0-9-]+(\.[a-z0-9-]+)+$/D', $item) && ($host === $item || str_ends_with($host, '.' . $item))) {
                return true;
            }
        }

        return false;
    }

    private static function inRange(string $value, int $low, int $high): bool
    {
        return (int) $value >= $low && (int) $value <= $high;
    }

    /** @param list<string> $groups */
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
     * The contact details in a text, in the order found, each kind and value once. The text is folded first.
     *
     * @param Allowances $allow
     *
     * @return list<array{kind: string, value: string}>
     */
    public static function contactDetails(string $text, array $allow): array
    {
        $chars = Bytes::chars(self::fold($text));
        $length = \count($chars);
        $c = static fn(int $i): ?string => $i >= 0 && $i < $length ? $chars[$i] : null;
        $found = [];
        $add = static function (string $kind, string $value) use (&$found): void {
            foreach ($found as $item) {
                if ($item['kind'] === $kind && $item['value'] === $value) {
                    return;
                }
            }
            $found[] = ['kind' => $kind, 'value' => $value];
        };
        $slice = static fn(int $from, int $to): string => implode('', \array_slice($chars, $from, max(0, $to - $from)));
        $allowedText = static fn(string $value): bool => \in_array($value, $allow['entries'], true);
        $taken = array_fill(0, $length, false);
        $take = static function (int $from, int $to) use (&$taken, $length): void {
            for ($i = max(0, $from); $i < $to && $i < $length; ++$i) {
                $taken[$i] = true;
            }
        };
        $isLocal = static fn(?string $char): bool => self::isAsciiWord($char) || (null !== $char && \in_array($char, ['.', '_', '%', '+', '-'], true));
        $isLabel = static fn(?string $char): bool => self::isAsciiWord($char) || '-' === $char;
        $host = static function (int $from) use ($c, $isLabel, $slice): array {
            $labels = [];
            $at = $from;
            for (;;) {
                $start = $at;
                while ($isLabel($c($at))) {
                    ++$at;
                }
                if ($at === $start) {
                    break;
                }
                $labels[] = $slice($start, $at);
                if ('.' === $c($at) && $isLabel($c($at + 1))) {
                    ++$at;
                } else {
                    break;
                }
            }

            return ['end' => $at, 'labels' => $labels];
        };
        $untilSpace = static function (int $from) use ($c, $length): int {
            $at = $from;
            while ($at < $length && $at - $from < 200 && !\in_array($c($at), self::SPACES, true)) {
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
            while ($isLocal($c($start - 1))) {
                --$start;
            }
            $domain = $host($i + 1);
            $last = $domain['labels'][\count($domain['labels']) - 1] ?? null;
            if ($start === $i || \count($domain['labels']) < 2 || null === $last || 1 !== preg_match('/^[a-z]{2,}$/D', $last)) {
                continue;
            }
            $value = $slice($start, $domain['end']);
            $take($start, $domain['end']);
            if (!$allowedText($value)) {
                $add('email_address', $value);
            }
        }

        // Web addresses: a scheme, "www.", or a host that ends in a known top-level domain
        for ($i = 0; $i < $length; ++$i) {
            if ($taken[$i]) {
                continue;
            }
            $before = $c($i - 1);
            if (':' === $chars[$i] && '/' === $c($i + 1) && '/' === $c($i + 2) && self::isLetter($before)) {
                $start = $i;
                while (self::isAsciiWord($c($start - 1)) || '+' === $c($start - 1) || '.' === $c($start - 1) || '-' === $c($start - 1)) {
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
            $name = implode('.', $labels);
            $path = '/' === $c($target['end']);
            $second = $labels[$count - 2] ?? null;
            $isAddress = $count >= 2
                && null !== $second
                && 1 === preg_match('/[a-z]/', $second)
                && !$isLabel($c($target['end']))
                && ('www' === $labels[0] || \in_array($last, Data::TOP_LEVEL_DOMAINS, true) || ($path && \in_array($last, Data::WORD_LIKE_DOMAINS, true)));
            if ($isAddress) {
                $end = $path ? $untilSpace($target['end']) : $target['end'];
                $take($i, $end);
                if (!self::hostAllowed($name, $allow)) {
                    $add('web_address', $slice($i, $end));
                }
            }
            $i = max($i, $target['end'] - 1);
        }

        // Handles: "@name" that isn't the middle of an email address
        for ($i = 0; $i < $length; ++$i) {
            if ('@' !== $chars[$i] || $taken[$i] || self::isAsciiWord($c($i - 1))) {
                continue;
            }
            $end = $i + 1;
            while (self::isAsciiWord($c($end)) || '_' === $c($end) || '.' === $c($end)) {
                ++$end;
            }
            while ($end > $i + 1 && '.' === $c($end - 1)) {
                --$end;
            }
            if ($end - $i - 1 < 3) {
                continue;
            }
            $value = $slice($i, $end);
            if (!$allowedText($value)) {
                $add('social_handle', $value);
            }
        }

        // USSD codes: *123#, *123*4*5#
        for ($i = 0; $i < $length; ++$i) {
            if ('*' !== $chars[$i] || !self::isDigit($c($i + 1))) {
                continue;
            }
            $at = $i;
            while ('*' === $c($at) && self::isDigit($c($at + 1))) {
                ++$at;
                while (self::isDigit($c($at))) {
                    ++$at;
                }
            }
            if ('#' !== $c($at)) {
                continue;
            }
            $value = $slice($i, $at + 1);
            $take($i, $at + 1);
            if (!$allowedText($value)) {
                $add('ussd_code', $value);
            }
            $i = $at;
        }

        // Phone and account numbers: 7 or more digits, alone or in groups with up to three separators between them
        for ($i = 0; $i < $length; ++$i) {
            if (!self::isDigit($chars[$i]) || self::isDigit($c($i - 1))) {
                continue;
            }
            $plus = '+' === $c($i - 1);
            $groups = [];
            $at = $i;
            $end = $i;
            $brackets = false;
            for (;;) {
                $start = $at;
                while (self::isDigit($c($at))) {
                    ++$at;
                }
                $groups[] = $slice($start, $at);
                $end = $at;
                $next = $at;
                while ($next - $at < 3 && null !== $c($next) && \in_array($c($next), self::NUMBER_SEPARATORS, true)) {
                    ++$next;
                }
                if ($next === $at || !self::isDigit($c($next))) {
                    break;
                }
                $between = $slice($at, $next);
                if (str_contains($between, '(') || str_contains($between, ')')) {
                    $brackets = true;
                }
                $at = $next;
            }
            $digits = implode('', $groups);
            $from = $plus ? $i - 1 : $i;
            $value = $slice($from, $end);
            $wasTaken = false;
            for ($j = $from; $j < $end; ++$j) {
                if ($taken[$j]) {
                    $wasTaken = true;
                }
            }
            $i = $end - 1;
            if (\strlen($digits) < 7 || $wasTaken) {
                continue;
            }
            if (!$plus && !$brackets && self::isDate($groups)) {
                continue;
            }
            if (!$plus && !$brackets && self::isAmount($chars, $from, $end)) {
                continue;
            }
            foreach ($allow['entries'] as $item) {
                $itemDigits = self::digitsOf($item);
                if (\strlen($itemDigits) >= 7 && $itemDigits === $digits) {
                    continue 2;
                }
            }
            $add('phone_or_account_number', $value);
        }

        return $found;
    }

    /** @param list<string> $chars */
    private static function isAmount(array $chars, int $from, int $to): bool
    {
        $c = static fn(int $i): ?string => $chars[$i] ?? null;
        $before = $from - 1;
        if (' ' === $c($before)) {
            --$before;
        }
        $sign = $c($before);
        if (null !== $sign && \in_array($sign, Data::CURRENCY_SIGNS, true)) {
            return true;
        }
        if (self::isLetter($sign)) {
            $start = $before;
            while (self::isLetter($c($start - 1))) {
                --$start;
            }
            if (!self::isDigit($c($start - 1)) && \in_array(implode('', \array_slice($chars, $start, $before + 1 - $start)), Data::CURRENCY_WORDS, true)) {
                return true;
            }
        }
        $after = $to;
        if (' ' === $c($after)) {
            ++$after;
        }
        $next = $c($after);
        if (null !== $next && \in_array($next, Data::CURRENCY_SIGNS, true)) {
            return true;
        }
        if (self::isLetter($next)) {
            $end = $after;
            while (self::isLetter($c($end))) {
                ++$end;
            }
            if (!self::isDigit($c($end)) && \in_array(implode('', \array_slice($chars, $after, $end - $after)), Data::CURRENCY_WORDS, true)) {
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
    public static function placeholdersIn(string $text): array
    {
        $out = [];
        if (false !== preg_match_all('/\{([^{}]*)\}/', $text, $matches)) {
            foreach ($matches[1] as $name) {
                if (!\in_array($name, $out, true)) {
                    $out[] = $name;
                }
            }
        }

        return $out;
    }
}
