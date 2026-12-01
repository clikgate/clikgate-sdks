<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * Byte and text encodings used by the signing core: base32 (keys), base64url (signatures), hex (digests), strict
 * UTF-8, SHA-256, HMAC and a constant-time comparison. Strings here are byte strings.
 *
 * @internal
 */
final class Bytes
{
    private const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

    /** RFC 4648 base32, lowercase, no padding. */
    public static function base32Encode(string $bytes): string
    {
        $out = '';
        $buffer = 0;
        $bits = 0;
        $length = \strlen($bytes);
        for ($i = 0; $i < $length; ++$i) {
            $buffer = ($buffer << 8) | \ord($bytes[$i]);
            $bits += 8;
            while ($bits >= 5) {
                $bits -= 5;
                $out .= self::BASE32[($buffer >> $bits) & 31];
            }
            $buffer &= (1 << $bits) - 1;
        }
        if ($bits > 0) {
            $out .= self::BASE32[($buffer << (5 - $bits)) & 31];
        }

        return $out;
    }

    /**
     * Strict decoder for {@see base32Encode()}: lowercase letters and the digits 2 to 7 only, no padding, and the
     * unused low bits of the last character must be zero. Null for anything else.
     */
    public static function base32Decode(string $text): ?string
    {
        $rest = \strlen($text) % 8;
        if (1 === $rest || 3 === $rest || 6 === $rest) {
            return null;
        }
        $out = '';
        $buffer = 0;
        $bits = 0;
        $length = \strlen($text);
        for ($i = 0; $i < $length; ++$i) {
            $value = strpos(self::BASE32, $text[$i]);
            if (false === $value) {
                return null;
            }
            $buffer = ($buffer << 5) | $value;
            $bits += 5;
            if ($bits >= 8) {
                $bits -= 8;
                $out .= \chr(($buffer >> $bits) & 255);
                $buffer &= (1 << $bits) - 1;
            }
        }
        if (0 !== $buffer) {
            return null;
        }

        return $out;
    }

    /** base64url without padding. */
    public static function base64UrlEncode(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }

    /** Strict base64url: the URL alphabet only, no padding, canonical trailing bits. Null for anything else. */
    public static function base64UrlDecode(string $text): ?string
    {
        if (1 !== preg_match('/^[A-Za-z0-9_-]*$/D', $text) || 1 === \strlen($text) % 4) {
            return null;
        }
        $bytes = base64_decode(strtr($text, '-_', '+/'), false);

        return self::base64UrlEncode($bytes) === $text ? $bytes : null;
    }

    /** Lowercase hex only. Null for anything else. */
    public static function hexDecode(string $text): ?string
    {
        if (0 !== \strlen($text) % 2 || 1 !== preg_match('/^[0-9a-f]*$/D', $text)) {
            return null;
        }
        $bytes = hex2bin($text);

        return false === $bytes ? null : $bytes;
    }

    /** True for valid UTF-8 (no overlong forms, no surrogates, nothing above U+10FFFF). */
    public static function isUtf8(string $bytes): bool
    {
        return 1 === preg_match('//u', $bytes);
    }

    public static function sha256(string ...$parts): string
    {
        $context = hash_init('sha256');
        foreach ($parts as $part) {
            hash_update($context, $part);
        }

        return hash_final($context, true);
    }

    public static function hmacSha256(string $key, string $message): string
    {
        return hash_hmac('sha256', $message, $key, true);
    }

    /** Constant-time comparison; a different length is a mismatch. */
    public static function equal(string $a, string $b): bool
    {
        return hash_equals($a, $b);
    }

    /**
     * The code points of a UTF-8 text, one per item.
     *
     * @return list<string>
     */
    public static function chars(string $text): array
    {
        if ('' === $text) {
            return [];
        }
        $chars = preg_split('//u', $text, -1, \PREG_SPLIT_NO_EMPTY);

        return false === $chars ? str_split($text) : $chars;
    }

    /** The code point of one UTF-8 character. */
    public static function codePoint(string $char): int
    {
        $byte = \ord($char[0]);
        if ($byte < 0x80) {
            return $byte;
        }
        if ($byte < 0xE0) {
            return (($byte & 0x1F) << 6) | (\ord($char[1]) & 0x3F);
        }
        if ($byte < 0xF0) {
            return (($byte & 0x0F) << 12) | ((\ord($char[1]) & 0x3F) << 6) | (\ord($char[2]) & 0x3F);
        }

        return (($byte & 0x07) << 18) | ((\ord($char[1]) & 0x3F) << 12) | ((\ord($char[2]) & 0x3F) << 6) | (\ord($char[3]) & 0x3F);
    }

    /** One code point as UTF-8. */
    public static function fromCodePoint(int $codePoint): string
    {
        if ($codePoint < 0x80) {
            return \chr($codePoint & 0x7F);
        }
        if ($codePoint < 0x800) {
            return \chr(0xC0 | ($codePoint >> 6)) . \chr(0x80 | ($codePoint & 0x3F));
        }
        if ($codePoint < 0x10000) {
            return \chr(0xE0 | ($codePoint >> 12)) . \chr(0x80 | (($codePoint >> 6) & 0x3F)) . \chr(0x80 | ($codePoint & 0x3F));
        }

        return \chr((0xF0 | ($codePoint >> 18)) & 0xFF) . \chr(0x80 | (($codePoint >> 12) & 0x3F)) . \chr(0x80 | (($codePoint >> 6) & 0x3F)) . \chr(0x80 | ($codePoint & 0x3F));
    }

    /** The number of code points in a UTF-8 text: how every length in characters is counted. */
    public static function codePointLength(string $text): int
    {
        $length = 0;
        $bytes = \strlen($text);
        for ($i = 0; $i < $bytes; ++$i) {
            if (0x80 !== (\ord($text[$i]) & 0xC0)) {
                ++$length;
            }
        }

        return $length;
    }

    /** The first `$count` code points of a UTF-8 text. */
    public static function firstCodePoints(string $text, int $count): string
    {
        $seen = 0;
        $bytes = \strlen($text);
        for ($i = 0; $i < $bytes; ++$i) {
            if (0x80 !== (\ord($text[$i]) & 0xC0)) {
                if ($seen === $count) {
                    return substr($text, 0, $i);
                }
                ++$seen;
            }
        }

        return $text;
    }

    /**
     * True when the code point is inside one of the ranges, which are sorted and don't overlap.
     *
     * @param array<int, array<int, int>> $ranges inclusive pairs of code points
     */
    public static function inRanges(int $codePoint, array $ranges): bool
    {
        $low = 0;
        $high = \count($ranges) - 1;
        while ($low <= $high) {
            $middle = ($low + $high) >> 1;
            $range = $ranges[$middle];
            if ($codePoint < $range[0]) {
                $high = $middle - 1;
            } elseif ($codePoint > $range[1]) {
                $low = $middle + 1;
            } else {
                return true;
            }
        }

        return false;
    }

    /** `A` to `Z` as `a` to `z`, and nothing else: never a locale's or the runtime's own case mapping. */
    public static function asciiLower(string $text): string
    {
        return strtr($text, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz');
    }

    /** Without the spaces (U+0020) and tabs (U+0009) at its ends: only these two. */
    public static function trimSpaces(string $text): string
    {
        return trim($text, " \t");
    }

    /** Big-endian unsigned comparison of two byte strings of the same length: -1, 0 or 1. */
    public static function compare(string $a, string $b): int
    {
        return strcmp($a, $b) <=> 0;
    }

    /** `$a - $b` for big-endian unsigned byte strings of the same length, with `$a >= $b`. */
    public static function subtract(string $a, string $b): string
    {
        $out = '';
        $borrow = 0;
        for ($i = \strlen($a) - 1; $i >= 0; --$i) {
            $value = \ord($a[$i]) - \ord($b[$i]) - $borrow;
            $borrow = $value < 0 ? 1 : 0;
            $out = \chr(($value + 256) & 0xFF) . $out;
        }

        return $out;
    }

    /** A big-endian unsigned byte string shifted right by one bit. */
    public static function half(string $a): string
    {
        $out = '';
        $carry = 0;
        $length = \strlen($a);
        for ($i = 0; $i < $length; ++$i) {
            $byte = \ord($a[$i]);
            $out .= \chr((($byte >> 1) | ($carry << 7)) & 0xFF);
            $carry = $byte & 1;
        }

        return $out;
    }
}
