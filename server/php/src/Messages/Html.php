<?php

declare(strict_types=1);

namespace Clikgate\Messages;

use Clikgate\Signing\Bytes;

/**
 * What a person reads in an HTML document, and where its links go. Not a sanitiser.
 *
 * @internal
 */
final class Html
{
    private const NAMED = ['amp' => '&', 'lt' => '<', 'gt' => '>', 'quot' => '"', 'apos' => "'", 'nbsp' => "\u{A0}", 'shy' => "\u{AD}", 'zwnj' => "\u{200C}", 'zwj' => "\u{200D}"];
    private const REFERENCE = '/&(?:#([0-9]{1,8});?|#[xX]([0-9A-Fa-f]{1,7});?|(amp|lt|gt|quot|apos|nbsp|shy|zwnj|zwj);)/';
    /** Tags that join what is around them; every other one is a line break. */
    private const INLINE = ['a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'code', 'em', 'font', 'i', 'mark', 's', 'small', 'span', 'strong', 'sub', 'sup', 'tt', 'u', 'wbr'];
    public const BLANK = " \t\n\f\r";

    private static function readReferences(#[\SensitiveParameter] string $text): string
    {
        if (!str_contains($text, '&')) {
            return $text;
        }

        return preg_replace_callback(self::REFERENCE, static function (array $m): string {
            if ('' !== ($m[3] ?? '')) {
                return self::NAMED[$m[3]];
            }
            $point = '' !== $m[1] ? (int) $m[1] : (int) hexdec($m[2]);
            if (9 === $point || 10 === $point || 13 === $point) {
                return \chr($point);
            }

            return $point < 0x20 || $point > 0x10FFFF || ($point >= 0xD800 && $point <= 0xDFFF) ? "\u{FFFD}" : Bytes::fromCodePoint($point);
        }, $text) ?? throw new \RuntimeException('The content could not be read.');
    }

    private static function isLetter(string $char): bool
    {
        return 1 === strspn($char, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz');
    }

    /** Where `$what` is next, or the end. */
    private static function find(string $html, string $what, int $from): int
    {
        $at = $from < \strlen($html) ? strpos($html, $what, $from) : false;

        return false === $at ? \strlen($html) : $at;
    }

    /**
     * Reads the texts and the `href`s of an HTML document, the way a browser splits it into tags and text. Every
     * character that splits it is ASCII, so it is read byte by byte.
     *
     * @return array{0: list<string>, 1: list<string>, 2: string} each `alt` and `title`; the `href`s; the text between the tags
     */
    public static function read(#[\SensitiveParameter] string $html): array
    {
        $texts = [];
        $hrefs = [];
        $body = '';
        $length = \strlen($html);
        $at = 0;
        while ($at < $length) {
            $open = self::find($html, '<', $at);
            $body .= self::readReferences(substr($html, $at, $open - $at));
            if ($open >= $length) {
                break;
            }
            if (0 === substr_compare($html, '<!--', $open, 4)) {
                $at = self::afterComment($html, $open + 4);
                continue;
            }
            $next = substr($html, $open + 1, 1);
            $closing = '/' === $next;
            if ('!' === $next || '?' === $next || ($closing && !self::isLetter(substr($html, $open + 2, 1)))) {
                $at = self::find($html, '>', $open + 1) + 1;
                continue;
            }
            if (!$closing && !self::isLetter($next)) {
                $body .= '<';
                $at = $open + 1;
                continue;
            }
            $i = $open + ($closing ? 2 : 1);
            $size = strcspn($html, self::BLANK . '/>', $i);
            $name = Bytes::asciiLower(substr($html, $i, $size));
            [$attributes, $at] = self::attributes($html, $i + $size);
            if (!$closing) {
                if (isset($attributes['href'])) {
                    $hrefs[] = self::readReferences($attributes['href']);
                }
                foreach (['alt', 'title'] as $shown) {
                    if (isset($attributes[$shown])) {
                        $texts[] = self::readReferences($attributes[$shown]);
                    }
                }
            }
            if (!\in_array($name, self::INLINE, true)) {
                $body .= "\n";
            }
            if (!$closing && ('style' === $name || 'script' === $name)) {
                $at = $at < $length && 1 === preg_match("~</{$name}(?=[ \\t\\n\\f\\r/>])~i", $html, $m, \PREG_OFFSET_CAPTURE, $at) ? $m[0][1] : $length;
            }
        }

        return [$texts, $hrefs, $body];
    }

    /** Where a comment whose text starts at `$from` ends, as a browser ends it: `<!-->` and `<!--->` are whole ones, and `--!>` ends one too. */
    private static function afterComment(#[\SensitiveParameter] string $html, int $from): int
    {
        $start = substr($html, $from, 2);
        if (str_starts_with($start, '>')) {
            return $from + 1;
        }
        if ('->' === $start) {
            return $from + 2;
        }
        $length = \strlen($html);

        return $from < $length && 1 === preg_match('/--!?>/', $html, $m, \PREG_OFFSET_CAPTURE, $from) ? $m[0][1] + \strlen($m[0][0]) : $length;
    }

    /**
     * The attributes of a tag whose name ends at `$at`, the first of each name, and where the tag ends.
     *
     * @return array{0: array<array-key, string>, 1: int}
     */
    private static function attributes(#[\SensitiveParameter] string $html, int $at): array
    {
        $found = [];
        $length = \strlen($html);
        while (true) {
            $at += strspn($html, self::BLANK . '/', $at);
            if ($at >= $length || '>' === $html[$at]) {
                return [$found, $at + 1];
            }
            // A "=" in the first place belongs to the name
            $size = 1 + strcspn($html, self::BLANK . '/>=', $at + 1);
            $name = Bytes::asciiLower(substr($html, $at, $size));
            $at += $size;
            $at += strspn($html, self::BLANK, $at);
            $value = '';
            if ($at < $length && '=' === $html[$at]) {
                ++$at;
                $at += strspn($html, self::BLANK, $at);
                $quote = substr($html, $at, 1);
                if ('"' === $quote || "'" === $quote) {
                    $end = self::find($html, $quote, $at + 1);
                    $value = substr($html, $at + 1, $end - $at - 1);
                    $at = min($length, $end + 1);
                } else {
                    $size = strcspn($html, self::BLANK . '>', $at);
                    $value = substr($html, $at, $size);
                    $at += $size;
                }
            }
            $found[$name] ??= $value;
        }
    }
}
