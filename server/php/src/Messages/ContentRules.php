<?php

declare(strict_types=1);

namespace Clikgate\Messages;

use Clikgate\Signing\Address;
use Clikgate\Signing\Bytes;
use Clikgate\Signing\PreparedText;
use Clikgate\Signing\Rules;
use Clikgate\Signing\Text;

/**
 * The text rules on a message's content, before it is filled: with message signing on, a message that asks for a secret
 * or leads to a web address that isn't the organisation's isn't sent, whoever wrote it. The rules and their settings are
 * the signer's own.
 *
 * @internal
 */
final class ContentRules
{
    // What stands for a variable while the content is read: a `text` variable's number between two of the first mark,
    // or the second one for a `link` variable. Both are controls that the content itself is rid of first
    private const TEXT_MARK = "\x01";
    private const LINK_MARK = "\x02";
    private const MARKED_TEXT = '/\x01([0-9]+)\x01/';

    private const ADDRESS = '~\Ahttps://([A-Za-z0-9.-]++)(?:[/?#][^\x00-\x20\x7f\\\\]*+)?\z~i';
    private const CONTACT = '/\A(?:mailto|tel|sms):/i';
    /** A variable in a run without spaces after `://`. */
    private const IN_ADDRESS = '~://[^ \t\r\n\x{A0}\x{2028}\x{2029}]*+~u';
    private const AFTER_HOST = '~\A(?:[/?#].*+|[.,;:!?)\]}\'"»”’]*+)\z~su';
    private const FOUND = '~\A(?:(.*?)://)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(.*+)\z~s';

    private const NAMED = ['amp' => '&', 'lt' => '<', 'gt' => '>', 'quot' => '"', 'apos' => "'", 'nbsp' => "\u{A0}", 'shy' => "\u{AD}", 'zwnj' => "\u{200C}", 'zwj' => "\u{200D}"];
    private const REFERENCE = '/&(?:#([0-9]{1,8});?|#[xX]([0-9A-Fa-f]{1,7});?|(amp|lt|gt|quot|apos|nbsp|shy|zwnj|zwj);)/';
    /** Tags that join what is around them; every other one is a line break. */
    private const INLINE = ['a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'code', 'em', 'font', 'i', 'mark', 's', 'small', 'span', 'strong', 'sub', 'sup', 'tt', 'u', 'wbr'];
    private const BLANK = " \t\n\f\r";

    /**
     * `content_refused`, `link_not_allowed`, or null when the rules have nothing against it.
     *
     * @throws \RuntimeException when the content can't be read
     */
    public static function refused(Rules $rules, #[\SensitiveParameter] SendRequest $request): ?string
    {
        $c = $request->content;
        [$plain, $html, $deepLink] = match ($request->channel) {
            'email' => [[$c['subject'] ?? null, $c['from_name'] ?? null, $c['text'] ?? null], $c['html'] ?? null, null],
            'sms' => [[$c['text'] ?? null], null, null],
            default => [[$c['title'] ?? null, $c['body'] ?? null], null, $c['deep_link'] ?? null],
        };
        $variables = $request->variables;
        $index = [];
        foreach ($variables as $i => $item) {
            $index[$item->name] = $i;
        }
        $marked = static fn(string $content): string => Filler::replace(
            str_replace([self::TEXT_MARK, self::LINK_MARK], '', $content),
            $request->style,
            static function (string $name, string $whole) use ($index, $variables): string {
                $i = $index[$name] ?? null;
                if (null === $i) {
                    return $whole;
                }

                return 'link' === $variables[$i]->kind ? self::LINK_MARK : self::TEXT_MARK . $i . self::TEXT_MARK;
            },
        );

        $texts = [];
        foreach ($plain as $item) {
            if (null !== $item && '' !== $item) {
                $texts[] = $marked($item);
            }
        }
        $hrefs = [];
        if (null !== $html && '' !== $html) {
            [$more, $hrefs] = self::readHtml($marked($html));
            $texts = [...$texts, ...$more];
        }
        if (null !== $deepLink && 1 === preg_match('/\Ahttps?:/i', $deepLink)) {
            $hrefs[] = $marked($deepLink);
        }
        $badLink = false;
        foreach ($hrefs as $item) {
            $badLink = $badLink || !self::addressAllowed($rules, $item);
        }

        $readings = [];
        foreach ($texts as $text) {
            foreach (self::all(self::IN_ADDRESS, $text) as $run) {
                $badLink = $badLink || self::holdsMark($run);
            }
            $spaced = str_replace(self::LINK_MARK, ' ', $text);
            $readings[] = self::with(self::MARKED_TEXT, static fn(): string => ' ', $spaced);
            if (str_contains($text, self::TEXT_MARK)) {
                $readings[] = self::with(self::MARKED_TEXT, static fn(array $m): string => self::inPlaceOf($variables[(int) $m[1]]), $spaced);
            }
        }
        foreach (array_unique($readings, \SORT_STRING) as $reading) {
            $text = Text::prepareText($reading);
            if ('refused' === $text->direction || [] !== Text::secretRequests($text, $rules->requests, $rules->words) || [] !== Text::blockedWords($text, $rules->words)) {
                return 'content_refused';
            }
            if ($badLink) {
                continue;
            }
            foreach (self::hostsIn($text) as $host) {
                $badLink = $badLink || null === $host || !self::hostAllowed($rules, $host);
            }
            $badLink = $badLink || self::hasLookAlikeHost($reading);
        }

        return $badLink ? 'link_not_allowed' : null;
    }

    /** What a text with this variable says when its own value isn't known: Clikgate's value or the fallback. */
    private static function inPlaceOf(#[\SensitiveParameter] Variable $item): string
    {
        $value = 'clikgate' === $item->source && (\is_string($item->value) || \is_int($item->value)) ? (string) $item->value : $item->fallback;

        return $value ?? ' ';
    }

    private static function holdsMark(#[\SensitiveParameter] string $text): bool
    {
        return \strlen($text) !== strcspn($text, self::TEXT_MARK . self::LINK_MARK);
    }

    private static function hostAllowed(Rules $rules, string $host): bool
    {
        $name = Bytes::asciiLower($host);
        if (Address::domainAllowed($name, $rules->domains) || Address::isClikgateLinkHost($name)) {
            return true;
        }
        foreach ($rules->linkDomains as $item) {
            if (Address::underDomain($name, $item['host'])) {
                return true;
            }
        }

        return false;
    }

    private static function addressAllowed(Rules $rules, #[\SensitiveParameter] string $value): bool
    {
        $address = trim($value, self::BLANK);
        if (self::LINK_MARK === $address) {
            return true;
        }
        if (self::holdsMark($address)) {
            return false;
        }
        if (str_starts_with($address, '#') || 1 === preg_match(self::CONTACT, $address)) {
            return true;
        }

        return 1 === preg_match(self::ADDRESS, $address, $m) && self::hostAllowed($rules, $m[1]);
    }

    /**
     * The hosts of the web addresses in a text; null stands for one that can't be read as `https` on a plain host.
     *
     * @return list<string|null>
     */
    private static function hostsIn(#[\SensitiveParameter] string|PreparedText $text): array
    {
        $out = [];
        foreach (Text::contactDetails($text, Text::contactAllowances([], [])) as $found) {
            if ('web_address' !== $found['kind']) {
                continue;
            }
            $read = 1 === preg_match(self::FOUND, $found['value'], $m, \PREG_UNMATCHED_AS_NULL);
            $out[] = $read && (null === $m[1] || 'https' === $m[1]) && 1 === preg_match(self::AFTER_HOST, $m[3]) ? $m[2] : null;
        }

        return $out;
    }

    /**
     * True for a text with a host that only reads as it does because look-alike letters were taken for Latin ones: it
     * looks like the organisation's host and is another one.
     */
    private static function hasLookAlikeHost(#[\SensitiveParameter] string $text): bool
    {
        foreach (self::all('/[^ \t\r\n]++/', $text) as $word) {
            if (1 !== preg_match('/[^\x00-\x7F]/', $word) || !str_contains(Text::fold($word), '.')) {
                continue;
            }
            $written = self::hostsIn(self::with('/[^\x{0}-\x{7F}]/u', static fn(): string => ' ', $word));
            foreach (self::hostsIn($word) as $host) {
                if (!\in_array($host, $written, true)) {
                    return true;
                }
            }
        }

        return false;
    }

    private static function readReferences(#[\SensitiveParameter] string $text): string
    {
        if (!str_contains($text, '&')) {
            return $text;
        }

        return self::with(self::REFERENCE, static function (array $m): string {
            if ('' !== ($m[3] ?? '')) {
                return self::NAMED[$m[3]];
            }
            $point = '' !== $m[1] ? (int) $m[1] : (int) hexdec($m[2] ?? '');
            if (9 === $point || 10 === $point || 13 === $point) {
                return \chr($point);
            }

            return $point < 0x20 || $point > 0x10FFFF || ($point >= 0xD800 && $point <= 0xDFFF) ? "\u{FFFD}" : Bytes::fromCodePoint($point);
        }, $text);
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
     * @return array{0: list<string>, 1: list<string>}
     */
    private static function readHtml(#[\SensitiveParameter] string $html): array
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
        $texts[] = $body;

        return [$texts, $hrefs];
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

    /**
     * Every place a pattern finds. A pattern that gives up must not pass for one that found nothing.
     *
     * @param non-empty-string $pattern
     *
     * @return list<string>
     */
    private static function all(string $pattern, #[\SensitiveParameter] string $text): array
    {
        if (false === preg_match_all($pattern, $text, $m)) {
            throw new \RuntimeException('The content could not be read.');
        }

        return $m[0];
    }

    /**
     * @param non-empty-string                  $pattern
     * @param callable(array<string>): string $with
     */
    private static function with(string $pattern, callable $with, #[\SensitiveParameter] string $text): string
    {
        return preg_replace_callback($pattern, $with, $text) ?? throw new \RuntimeException('The content could not be read.');
    }
}
