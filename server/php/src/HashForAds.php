<?php

declare(strict_types=1);

namespace Clikgate;

use Clikgate\Exception\ErrorMapper;
use Clikgate\Exception\InvalidRequestException;

/**
 * Hashed email and phone for ad network matching. The values Clikgate accepts as
 * `hashed_email`, `hashed_phone_e164` and `hashed_phone_digits`: SHA-256 as 64 lowercase hex characters.
 */
final class HashForAds
{
    /** @internal The goal options and their wire fields. */
    public const FIELDS = ['hashedEmail' => 'hashed_email', 'hashedPhoneE164' => 'hashed_phone_e164', 'hashedPhoneDigits' => 'hashed_phone_digits'];

    /** Other_Lowercase and Other_Uppercase (cased characters outside Lu, Ll and Lt), as inclusive ranges. */
    private const OTHER_CASED = [
        0x00AA, 0x00AA, 0x00BA, 0x00BA, 0x02B0, 0x02B8, 0x02C0, 0x02C1, 0x02E0, 0x02E4, 0x0345, 0x0345,
        0x037A, 0x037A, 0x0558, 0x0558, 0x058B, 0x058C, 0x10FC, 0x10FC, 0x1D2C, 0x1D6A, 0x1D78, 0x1D78,
        0x1D9B, 0x1DBF, 0x2071, 0x2071, 0x207F, 0x207F, 0x2090, 0x209F, 0x2160, 0x217F, 0x24B6, 0x24E9,
        0x2C7C, 0x2C7D, 0xA69C, 0xA69D, 0xA770, 0xA770, 0xA7F1, 0xA7F4, 0xA7F8, 0xA7F9, 0xAB5C, 0xAB5F,
        0xAB69, 0xAB69, 0x10780, 0x10780, 0x10783, 0x10785, 0x10787, 0x107B0, 0x107B2, 0x107BF,
        0x1DFCD, 0x1DFFF, 0x1E030, 0x1E06D, 0x1F130, 0x1F149, 0x1F150, 0x1F169, 0x1F170, 0x1F189,
    ];

    /** Word_Break MidLetter, MidNumLet and Single_Quote (case-ignorable outside Mn, Me, Cf, Lm and Sk). */
    private const WORD_BREAK_MID = [
        0x0027, 0x0027, 0x002E, 0x002E, 0x003A, 0x003A, 0x00B7, 0x00B7, 0x0387, 0x0387, 0x055F, 0x055F,
        0x05F4, 0x05F4, 0x2018, 0x2019, 0x2024, 0x2024, 0x2027, 0x2027, 0xFE13, 0xFE13, 0xFE52, 0xFE52,
        0xFE55, 0xFE55, 0xFF07, 0xFF07, 0xFF0E, 0xFF0E, 0xFF1A, 0xFF1A,
    ];

    private function __construct() {}

    /**
     * Normalise and hash an email and / or phone on your own server, for a goal's ad network matching. Pure and
     * offline: no client needed. In private mode Clikgate never hashes for you: hash on your own server with this
     * helper and send only the hashes. A null argument gives no field.
     *
     * - email: trimmed and lowercased (a word-final capital sigma becomes `ς`, as in JavaScript and Python); it must
     *   contain `@`.
     * - phone: must include its country code (start with `+` or `00`); spaces and punctuation are removed, and the
     *   result must be 7-15 digits starting with 1-9. A national number such as `0803 123 4567` is refused.
     *
     * ```php
     * $clikgate->goal('account_opened', [
     *     'reference' => 'APP-55231',
     *     'clickId' => $clickId,
     * ] + HashForAds::hash($customer->email, $customer->phone)); // e.g. '+234 803 123 4567'
     * ```
     *
     * @return array{hashedEmail?: string, hashedPhoneE164?: string, hashedPhoneDigits?: string} goal options, only
     *                                                                                          for the values given
     *
     * @throws InvalidRequestException `invalid_argument` (param `email` or `phone`); the input is never in the message
     */
    public static function hash(?string $email = null, ?string $phone = null): array
    {
        $out = [];
        if (null !== $email) {
            $trimmed = self::trim($email);
            $value = null === $trimmed ? '' : self::lower($trimmed);
            if (!str_contains($value, '@')) {
                throw ErrorMapper::local('invalid_argument', 'email must be an email address (it contains @).', 'email');
            }
            $out['hashedEmail'] = hash('sha256', $value);
        }
        if (null !== $phone) {
            $trimmed = self::trim($phone) ?? '';
            $digits = (string) preg_replace('/[^0-9]/', '', $trimmed);
            if (str_starts_with($trimmed, '00')) {
                $digits = substr($digits, 2);
            } elseif (!str_starts_with($trimmed, '+')) {
                $digits = '';
            }
            if (1 !== preg_match('/^[1-9][0-9]{6,14}$/D', $digits)) {
                throw ErrorMapper::local('invalid_argument', 'phone must include its country code, e.g. "+234 803 123 4567" (7-15 digits after the +).', 'phone');
            }
            $out['hashedPhoneE164'] = hash('sha256', '+' . $digits);
            $out['hashedPhoneDigits'] = hash('sha256', $digits);
        }

        return $out;
    }

    /**
     * @internal Refuse a hashed wire field that isn't 64 lowercase hex characters (the value is never echoed).
     *
     * @param array<array-key, mixed> $wire
     *
     * @throws InvalidRequestException `invalid_hashed_identifier`
     */
    public static function checkFields(array $wire): void
    {
        foreach (self::FIELDS as $field) {
            $v = $wire[$field] ?? null;
            if (null === $v) {
                continue;
            }
            if (!\is_string($v) || 1 !== preg_match('/^[0-9a-f]{64}$/D', $v)) {
                throw ErrorMapper::local('invalid_hashed_identifier', \sprintf('%s must be a SHA-256 hash as 64 lowercase hex characters (use HashForAds::hash).', $field), $field);
            }
        }
    }

    /**
     * Lowercase as JavaScript's `toLowerCase()` and Python's `lower()` do, on every supported PHP version:
     * `mb_strtolower` applies Unicode's Final_Sigma rule only from PHP 8.3, so a capital sigma `Σ` is lowercased here
     * first, to the final `ς` where the condition holds, else `σ`. So `ΟΔΟΣ@EXAMPLE.COM` hashes as
     * `οδος@example.com` in every SDK.
     */
    private static function lower(string $value): string
    {
        if (str_contains($value, "\u{03A3}")) {
            $chars = mb_str_split($value, 1, 'UTF-8');
            foreach ($chars as $i => $char) {
                if ("\u{03A3}" === $char) {
                    $chars[$i] = self::finalSigma($chars, $i) ? "\u{03C2}" : "\u{03C3}";
                }
            }
            $value = implode('', $chars);
        }

        return mb_strtolower($value, 'UTF-8');
    }

    /**
     * Unicode's Final_Sigma condition for the `Σ` at `$at`: a cased letter comes before it and none after it,
     * skipping case-ignorable characters (such as `.` and combining marks) on both sides.
     *
     * @param list<string> $chars
     */
    private static function finalSigma(array $chars, int $at): bool
    {
        $before = false;
        for ($j = $at - 1; $j >= 0; --$j) {
            if (self::caseIgnorable($chars[$j])) {
                continue;
            }
            $before = self::cased($chars[$j]);
            break;
        }
        if (!$before) {
            return false;
        }
        $count = \count($chars);
        for ($j = $at + 1; $j < $count; ++$j) {
            if (!self::caseIgnorable($chars[$j])) {
                return !self::cased($chars[$j]);
            }
        }

        return true;
    }

    /** Unicode's Cased property: upper, lower and title case letters, and Other_Lowercase and Other_Uppercase. */
    private static function cased(string $char): bool
    {
        return 1 === preg_match('/^[\p{Lu}\p{Ll}\p{Lt}]$/u', $char) || self::inRanges($char, self::OTHER_CASED);
    }

    /**
     * Unicode's Case_Ignorable property: marks (Mn, Me), format characters (Cf), modifier letters and symbols (Lm,
     * Sk), and the Word_Break MidLetter, MidNumLet and Single_Quote characters.
     */
    private static function caseIgnorable(string $char): bool
    {
        return 1 === preg_match('/^[\p{Mn}\p{Me}\p{Cf}\p{Lm}\p{Sk}]$/u', $char) || self::inRanges($char, self::WORD_BREAK_MID);
    }

    /** @param list<int> $ranges inclusive pairs, in order */
    private static function inRanges(string $char, array $ranges): bool
    {
        $cp = mb_ord($char, 'UTF-8');
        if (false === $cp) {
            return false;
        }
        for ($k = 0, $n = \count($ranges); $k < $n; $k += 2) {
            if ($cp < $ranges[$k]) {
                return false;
            }
            if ($cp <= $ranges[$k + 1]) {
                return true;
            }
        }

        return false;
    }

    /** Unicode whitespace at both ends; null for a string that isn't valid UTF-8. */
    private static function trim(string $value): ?string
    {
        return preg_replace('/^[\s\p{Z}]+|[\s\p{Z}]+$/u', '', $value);
    }
}
