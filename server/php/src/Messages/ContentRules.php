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
            [$shown, $hrefs, $body] = Html::read($marked($html));
            $texts = [...$texts, ...$shown, $body];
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
        $address = trim($value, Html::BLANK);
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
