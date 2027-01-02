<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * Canonical JSON: the one byte form of every signed document.
 *
 * Whoever makes a document writes it with {@see canonicalize()}; the signer reads it with {@see parse()}, which
 * accepts exactly the text `canonicalize()` can produce and nothing else, so the text the rules checked is, byte
 * for byte, the text that gets signed and that the phone later reads. The form is a strict profile of RFC 8785.
 *
 * Values: `null`, `true`, `false`, integers, {@see Decimal}, strings (UTF-8), lists and {@see JsonObject}. The
 * writer also takes associative arrays and `stdClass` as objects, and floats that have a canonical form.
 */
final class Canonical
{
    public const MAX_BYTES = 1_048_576;
    public const MAX_DEPTH = 32;
    public const MAX_INTEGER = 9_007_199_254_740_991;

    /**
     * True when `$literal` is a canonical number: an integer from -(2^53 - 1) to 2^53 - 1, or a decimal with at
     * most 15 significant digits whose size is at least 0.000001.
     */
    public static function isCanonicalNumber(string $literal): bool
    {
        if (1 !== preg_match('/^-?(0|[1-9][0-9]*)(\.[0-9]*[1-9])?$/D', $literal)) {
            return false;
        }
        $negative = str_starts_with($literal, '-');
        $unsigned = $negative ? substr($literal, 1) : $literal;
        $point = strpos($unsigned, '.');
        if (false === $point) {
            if ('0' === $unsigned) {
                return !$negative;
            }
            if (\strlen($unsigned) > 16) {
                return false;
            }

            return \strlen($unsigned) < 16 || strcmp($unsigned, (string) self::MAX_INTEGER) <= 0;
        }
        $whole = substr($unsigned, 0, $point);
        $fraction = substr($unsigned, $point + 1);
        if ('0' === $whole) {
            $zeros = \strlen($fraction) - \strlen(ltrim($fraction, '0'));
            if ($zeros > 5) {
                return false;
            }

            return \strlen($fraction) - $zeros <= 15;
        }

        return \strlen($whole) + \strlen($fraction) <= 15;
    }

    /** The canonical text of a float, or null when it has none (NaN, infinities, -0, too large, too precise). */
    public static function floatText(float $value): ?string
    {
        if (!is_finite($value) || (0.0 === $value && fdiv(1.0, $value) < 0)) {
            return null;
        }
        if (floor($value) === $value && abs($value) <= self::MAX_INTEGER) {
            return (string) (int) $value;
        }
        // The shortest text that reads back as this float, written out without an exponent
        $precision = \ini_get('serialize_precision');
        ini_set('serialize_precision', '-1');
        try {
            $shortest = json_encode($value);
        } finally {
            ini_set('serialize_precision', false === $precision ? '-1' : $precision);
        }
        if (false === $shortest || 1 !== preg_match('/^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/D', $shortest, $m)) {
            return null;
        }
        // The value is 0.<all digits> × 10^(length of the whole part + exponent)
        $all = $m[2] . ($m[3] ?? '');
        $point = \strlen($m[2]) + (int) ($m[4] ?? '0');
        $trimmed = ltrim($all, '0');
        $point -= \strlen($all) - \strlen($trimmed);
        $trimmed = rtrim($trimmed, '0');
        if ('' === $trimmed) {
            return null;
        }
        if ($point <= 0) {
            $text = '0.' . str_repeat('0', -$point) . $trimmed;
        } elseif ($point >= \strlen($trimmed)) {
            $text = $trimmed . str_repeat('0', $point - \strlen($trimmed));
        } else {
            $text = substr($trimmed, 0, $point) . '.' . substr($trimmed, $point);
        }
        $text = $m[1] . $text;

        return self::isCanonicalNumber($text) ? $text : null;
    }

    /**
     * The canonical text of a value. Throws {@see CanonicalException} for anything that has no canonical form: a
     * number outside the profile, a control character other than tab, line feed and carriage return, a key with a
     * character above U+D7FF, text that isn't UTF-8, or nesting deeper than 32.
     */
    public static function canonicalize(mixed $value): string
    {
        $text = self::write($value, 0);
        if (\strlen($text) > self::MAX_BYTES) {
            throw new CanonicalException('too_large');
        }

        return $text;
    }

    private static function writeString(string $text, bool $key): string
    {
        if (!Bytes::isUtf8($text)) {
            throw new CanonicalException('invalid_unicode');
        }
        $out = '"';
        $length = \strlen($text);
        for ($i = 0; $i < $length; ++$i) {
            $byte = \ord($text[$i]);
            if ($key && $byte >= 0xEE) {
                throw new CanonicalException('invalid_key');
            }
            if (0x22 === $byte) {
                $out .= '\\"';
            } elseif (0x5C === $byte) {
                $out .= '\\\\';
            } elseif (0x0A === $byte) {
                $out .= '\\n';
            } elseif (0x0D === $byte) {
                $out .= '\\r';
            } elseif (0x09 === $byte) {
                $out .= '\\t';
            } elseif ($byte < 0x20) {
                throw new CanonicalException('invalid_string');
            } else {
                $out .= $text[$i];
            }
        }

        return $out . '"';
    }

    private static function write(mixed $value, int $depth): string
    {
        if (null === $value) {
            return 'null';
        }
        if (true === $value) {
            return 'true';
        }
        if (false === $value) {
            return 'false';
        }
        if (\is_string($value)) {
            return self::writeString($value, false);
        }
        if (\is_int($value)) {
            if ($value > self::MAX_INTEGER || $value < -self::MAX_INTEGER) {
                throw new CanonicalException('invalid_number');
            }

            return (string) $value;
        }
        if (\is_float($value)) {
            $text = self::floatText($value);
            if (null === $text) {
                throw new CanonicalException('invalid_number');
            }

            return $text;
        }
        if ($value instanceof Decimal) {
            return $value->text;
        }
        if ($depth >= self::MAX_DEPTH) {
            throw new CanonicalException('too_deep');
        }
        if (\is_array($value) && array_is_list($value)) {
            $parts = [];
            foreach ($value as $item) {
                $parts[] = self::write($item, $depth + 1);
            }

            return '[' . implode(',', $parts) . ']';
        }
        if ($value instanceof JsonObject) {
            $entries = [];
            foreach ($value as $key => $item) {
                $entries[$key] = $item;
            }
        } elseif ($value instanceof \stdClass || \is_array($value)) {
            $entries = [];
            foreach ((array) $value as $key => $item) {
                $entries[(string) $key] = $item;
            }
        } else {
            throw new CanonicalException('unsupported_value');
        }
        $keys = \array_map('strval', array_keys($entries));
        // Keys hold no character above U+D7FF, so byte order is code unit order
        usort($keys, static fn(string $a, string $b): int => strcmp($a, $b));
        $parts = [];
        foreach ($keys as $key) {
            $parts[] = self::writeString($key, true) . ':' . self::write($entries[$key], $depth + 1);
        }

        return '{' . implode(',', $parts) . '}';
    }

    /**
     * Reads canonical JSON, strictly: the value is returned only when `$text` (UTF-8 bytes) is exactly what
     * {@see canonicalize()} writes for it. Any other spelling of the same data throws {@see CanonicalException}.
     */
    public static function parse(string $text): mixed
    {
        if (\strlen($text) > self::MAX_BYTES) {
            throw new CanonicalException('too_large');
        }
        if (!Bytes::isUtf8($text)) {
            throw new CanonicalException('invalid_unicode');
        }
        $parser = new CanonicalParser($text);

        return $parser->parse();
    }
}
