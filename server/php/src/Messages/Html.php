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
     * The last two lists are what a reader doesn't see: every tag without its quoted `alt` and `title` (a closing tag whole)
     * and what stands in a `style` or `script`; then the comments.
     *
     * @return array{0: list<string>, 1: list<string>, 2: string, 3: list<string>, 4: list<string>} each `alt` and `title`; the `href`s; the text between the tags; elsewhere; the comments
     */
    public static function read(#[\SensitiveParameter] string $html): array
    {
        $texts = [];
        $hrefs = [];
        $elsewhere = [];
        $comments = [];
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
                $comments[] = substr($html, $open, $at - $open);
                continue;
            }
            $next = substr($html, $open + 1, 1);
            $closing = '/' === $next;
            if ('!' === $next || '?' === $next || ($closing && !self::isLetter(substr($html, $open + 2, 1)))) {
                $at = self::find($html, '>', $open + 1) + 1;
                $elsewhere[] = substr($html, $open, $at - $open);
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
            [$attributes, $at, $read] = self::attributes($html, $i + $size);
            if ($closing) {
                $elsewhere[] = substr($html, $open, $at - $open);
            } else {
                $from = $open;
                foreach ($read as [$start, $end]) {
                    $elsewhere[] = substr($html, $from, $start - $from);
                    $from = $end;
                }
                $elsewhere[] = substr($html, $from, $at - $from);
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
                $from = $at;
                $at = $at < $length && 1 === preg_match("~</{$name}(?=[ \\t\\n\\f\\r/>])~i", $html, $m, \PREG_OFFSET_CAPTURE, $at) ? $m[0][1] : $length;
                $elsewhere[] = substr($html, $from, max(0, $at - $from));
            }
        }

        return [$texts, $hrefs, $body, $elsewhere, $comments];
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
     * The attributes of a tag whose name ends at `$at`, the first of each name; where the tag ends; and from where to where
     * each quoted `alt` and `title` is.
     *
     * @return array{0: array<array-key, string>, 1: int, 2: list<array{0: int, 1: int}>}
     */
    private static function attributes(#[\SensitiveParameter] string $html, int $at): array
    {
        $found = [];
        $read = [];
        $length = \strlen($html);
        while (true) {
            $at += strspn($html, self::BLANK . '/', $at);
            if ($at >= $length || '>' === $html[$at]) {
                return [$found, $at + 1, $read];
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
                    if ('alt' === $name || 'title' === $name) {
                        $read[] = [$at, $end];
                    }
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
