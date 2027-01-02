<?php

declare(strict_types=1);

namespace Clikgate\Messages;

use Clikgate\Signing\Bytes;
use Clikgate\Signing\Data;
use Clikgate\Signing\Text;

/**
 * Fills a message's variables: one set of variables and values, for one or several contents. A customer's text stays
 * text wherever it is put. Each value is read and judged once. No error here holds the content or a value.
 *
 * @internal
 */
final class Filler
{
    public const FORMATS = ['html', 'text', 'line'];

    private const NAME = '[A-Za-z][A-Za-z0-9_]{0,39}';
    // ASCII patterns over bytes: they find the same places in any UTF-8 text. No step back inside a run of spaces
    private const STYLES = [
        '{{ }}' => '/\{\{[ \t]*+(' . self::NAME . ')[ \t]*+\}\}/',
        '{ }' => '/\{[ \t]*+(' . self::NAME . ')[ \t]*+\}/',
        '*| |*' => '/\*\|[ \t]*+(' . self::NAME . ')[ \t]*+\|\*/',
        '% %' => '/%(' . self::NAME . ')%/',
    ];
    private const ENDS = " \t\r\n";
    private const MAX_TEXT = 1000;
    private const MAX_LINK = 2048;
    private const LINK = '~\Ahttps://[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::[0-9]{1,5})?(?:[/?#][!-\~]*)?\z~';
    private const SCHEME_OR_WWW = '~://|www\.~i';
    private const OCTET = '(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])';
    /** `192.0.2.7`, also with a port or a path. Not `2.5`, `1.250.000.000`, `v1.2.3.4` or five groups. Read in a folded text. */
    private const IPV4 = '/(?<![0-9a-z])(?<![0-9a-z]\\.)' . self::OCTET . '(?:\\.' . self::OCTET . '){3}(?![0-9a-z]|\\.[0-9])/';
    private const DIRECTIONS = '/[\x{202A}-\x{202E}\x{2066}-\x{2069}]/u';
    private const CONTROLS = '/[\x{0}-\x{1F}\x{7F}-\x{9F}\x{2028}\x{2029}]++/u';
    // What stands around a variable's name while a content is judged. The content itself is rid of it first
    private const MARK = "\x01";
    /** What a reader sees between two spaces. */
    private const PIECE = '/[^ \t\r\n\x{A0}\x{2028}\x{2029}]++/u';
    /** How often a content is judged before it counts as one that never settles. */
    private const MAX_PASSES = 20;
    private const CONTROLS_BUT_TAB_AND_LF = '/[\x{0}-\x{8}\x{B}-\x{1F}\x{7F}-\x{9F}\x{2028}\x{2029}]++/u';

    /** @var array<string, Variable> */
    private array $variables = [];
    /** @var array<string, array{text: string|null, given: bool}> what stands for each: its value, else its fallback (not given), else null */
    private array $resolved = [];
    /** @var array<string, true> */
    private array $missing = [];

    /**
     * @param list<Variable>      $variables
     * @param array<mixed, mixed> $values
     */
    public function __construct(array $variables, #[\SensitiveParameter] private readonly array $values, private readonly string $style)
    {
        foreach ($variables as $item) {
            $this->variables[$item->name] = $item;
        }
    }

    public static function isStyle(mixed $value): bool
    {
        return \is_string($value) && isset(self::STYLES[$value]);
    }

    /** True for a text that is a variable's name. */
    public static function isName(mixed $value): bool
    {
        return \is_string($value) && 1 === preg_match('/\A' . self::NAME . '\z/', $value);
    }

    /**
     * Puts `$with(name, as written)` in place of every variable of `$style`, in one pass: what was put in is never read
     * again, and nothing in it means anything to a pattern.
     *
     * @param callable(string, string): string $with
     */
    public static function replace(#[\SensitiveParameter] string $content, string $style, callable $with): string
    {
        return self::changed(preg_replace_callback(self::STYLES[$style], static fn(array $m): string => $with($m[1], $m[0]), $content));
    }

    /** The content with its variables filled. What is missing is noted, and left empty. */
    public function fill(#[\SensitiveParameter] string $content, string $format): string
    {
        if (false === preg_match_all(self::STYLES[$this->style], $content, $found, \PREG_SET_ORDER | \PREG_OFFSET_CAPTURE)) {
            throw new \RuntimeException('The content could not be read.');
        }
        // Text and names by turns: the names are the odd ones. What is filled in is never read again
        $parts = [];
        $from = 0;
        foreach ($found as [[$whole, $at], [$name]]) {
            if (!isset($this->variables[$name])) {
                continue;
            }
            $before = substr($content, $from, $at - $from);
            array_push($parts, 'html' === $format ? self::shut($before) : $before, $name);
            $from = $at + \strlen($whole);
        }
        $parts[] = substr($content, $from);
        $refused = $this->refused($parts, $format);
        $out = '';
        foreach ($parts as $i => $part) {
            $out .= 0 === $i % 2 ? $part : $this->put($part, $format, isset($refused[$part]));
        }

        return $out;
    }

    /**
     * The content's HTML right before a variable, so that the value can't finish what it began: a tag ("<") or a character
     * reference ("&", "&#4").
     */
    private static function shut(#[\SensitiveParameter] string $html): string
    {
        return self::changed(preg_replace(['~<(/?)\z~', '/&([#0-9A-Za-z]*+)\z/'], ['&lt;$1', '&amp;$1'], $html));
    }

    /**
     * The names whose values can't be used in this content: those that make a link, together or with the text next to them
     * ("bad" and ".com" in `{{a}}{{b}}`), and in HTML those that don't stand in text or a quoted `alt` or `title`, or could end a
     * comment. Their fallbacks take their place in all of it.
     *
     * @param list<string> $content text and names by turns
     *
     * @return array<string, true>
     */
    private function refused(#[\SensitiveParameter] array $content, string $format): array
    {
        $given = [];
        $marked = '';
        foreach ($content as $i => $part) {
            if (0 === $i % 2) {
                $marked .= str_replace(self::MARK, '', $part);
                continue;
            }
            if ('text' === $this->variables[$part]->kind && $this->resolved($part)['given']) {
                $given[$part] = true;
            }
            $marked .= self::MARK . $part . self::MARK;
        }
        if ([] === $given) {
            return [];
        }
        $refused = [];
        if ('html' === $format) {
            // `alt` and `title` are left out: each value was judged by itself
            [, , $marked, $elsewhere, $comments] = Html::read($marked);
            foreach (self::namesIn($elsewhere) as $name) {
                if (isset($given[$name])) {
                    $refused[$name] = true;
                }
            }
            foreach (self::namesIn($comments) as $name) {
                // "-->", "--!>", "<!-->" and "<!--->" end one, also when the value makes only a part of it
                if (isset($given[$name]) && 0 !== preg_match('/\A[-!]|--|-\z/', self::written($this->resolved($name)['text'] ?? '', 'text'))) {
                    $refused[$name] = true;
                }
            }
        }
        if (false === preg_match_all(self::PIECE, $marked, $found)) {
            throw new \RuntimeException('The content could not be read.');
        }
        // Text and names by turns: the names are the odd ones
        $pieces = [];
        $holding = [];
        foreach (array_unique($found[0], \SORT_STRING) as $piece) {
            if (!str_contains($piece, self::MARK)) {
                continue;
            }
            $parts = explode(self::MARK, $piece);
            for ($i = 1; $i < \count($parts); $i += 2) {
                $holding[$parts[$i]][\count($pieces)] = true;
            }
            $pieces[] = $parts;
        }

        // In order, then again from the first, until nothing changes; a piece is read again only when a value in it changed
        $due = array_fill_keys(array_keys($pieces), true);
        for ($pass = 1; [] !== $due; ++$pass) {
            if ($pass > self::MAX_PASSES) {
                return $given;
            }
            foreach ($pieces as $at => $parts) {
                if (!isset($due[$at])) {
                    continue;
                }
                unset($due[$at]);
                $here = [];
                $shown = '';
                foreach ($parts as $i => $part) {
                    if (0 === $i % 2) {
                        $shown .= $part;
                        continue;
                    }
                    if (isset($given[$part]) && !isset($refused[$part])) {
                        $here[] = $part;
                    }
                    $shown .= 'link' === $this->variables[$part]->kind ? 'https://' : self::written($this->standsFor($part, isset($refused[$part])) ?? '', 'text');
                }
                if ([] === $here || !self::holdsLink($shown)) {
                    continue;
                }
                foreach ($here as $name) {
                    $refused[$name] = true;
                    $due += $holding[$name];
                }
            }
        }

        return $refused;
    }

    /**
     * The names of the variables in some parts of a marked content.
     *
     * @param list<string> $texts
     *
     * @return list<string>
     */
    private static function namesIn(#[\SensitiveParameter] array $texts): array
    {
        $names = [];
        foreach ($texts as $text) {
            foreach (explode(self::MARK, $text) as $i => $part) {
                if (1 === $i % 2) {
                    $names[] = $part;
                }
            }
        }

        return $names;
    }

    /** One variable, as one line. */
    public function value(string $name): string
    {
        return $this->put($name, 'line', false);
    }

    /**
     * Every variable by name, each as one line.
     *
     * @return array<string, string>
     */
    public function all(): array
    {
        $out = [];
        foreach ($this->variables as $item) {
            $out[$item->name] = $this->put($item->name, 'line', false);
        }

        return $out;
    }

    /**
     * The names whose value is missing, in order of first use.
     *
     * @return list<string>
     */
    public function missing(): array
    {
        return \array_map(\strval(...), array_keys($this->missing));
    }

    private function put(string $name, string $format, bool $refused): string
    {
        $value = $this->standsFor($name, $refused);
        if (null === $value) {
            $this->missing[$name] = true;

            return '';
        }

        return self::written($value, $format);
    }

    /** What is written for a variable; its fallback when its value was refused; null when there is nothing. */
    private function standsFor(string $name, bool $refused): ?string
    {
        return $refused ? $this->fallback($name) : $this->resolved($name)['text'];
    }

    private function fallback(string $name): ?string
    {
        $variable = $this->variables[$name];

        return 'link' === $variable->kind ? null : $variable->fallback;
    }

    /** @return array{text: string|null, given: bool} */
    private function resolved(string $name): array
    {
        if (!isset($this->resolved[$name])) {
            $variable = $this->variables[$name];
            $value = self::usable('server' === $variable->source ? ($this->values[$name] ?? null) : $variable->value, $variable->kind);
            $this->resolved[$name] = null === $value ? ['text' => $this->fallback($name), 'given' => false] : ['text' => $value, 'given' => true];
        }

        return $this->resolved[$name];
    }

    /**
     * The plain text of a value: a text, or an object that stands for one (Laravel's `Str::of()` or an "already safe"
     * `HtmlString`), whose text is escaped like any other. A model, a collection or a date isn't text, although PHP can
     * print it.
     */
    private static function plain(#[\SensitiveParameter] mixed $value): ?string
    {
        if ($value instanceof \Stringable && !$value instanceof \Throwable && !method_exists($value, 'toArray')) {
            try {
                $value = (string) $value;
            } catch (\Throwable) {
                return null;
            }
        }
        if (\is_int($value)) {
            return (string) $value;
        }

        return \is_string($value) && Bytes::isUtf8($value) ? $value : null;
    }

    /** A value that can be used, trimmed; null when it counts as missing. */
    private static function usable(#[\SensitiveParameter] mixed $value, string $kind): ?string
    {
        $text = trim(self::plain($value) ?? '', self::ENDS);
        if ('' === $text) {
            return null;
        }
        if ('link' === $kind) {
            return \strlen($text) <= self::MAX_LINK && 1 === preg_match(self::LINK, $text) && \strlen($text) === strcspn($text, "\"'<>\\`{}|^") ? $text : null;
        }
        if (\strlen($text) > 4 * self::MAX_TEXT || Bytes::codePointLength($text) > self::MAX_TEXT || self::holdsLink($text)) {
            return null;
        }
        return '' === self::written($text, 'line') ? null : $text;
    }

    /** A link, as it is or once what the cleaning takes away is gone ("www", a direction mark, "."). */
    private static function holdsLink(#[\SensitiveParameter] string $text): bool
    {
        if (0 !== preg_match(self::SCHEME_OR_WWW, $text) || 0 !== preg_match(self::SCHEME_OR_WWW, self::changed(preg_replace([self::DIRECTIONS, self::CONTROLS], '', $text))) || self::hasWebAddress($text)) {
            return true;
        }
        $cleaned = self::written($text, 'text');

        return $cleaned !== $text && self::hasWebAddress($cleaned);
    }

    /** True when a mail or phone program would make a link of a part of it, also with look-alike letters or another full stop. */
    private static function hasWebAddress(#[\SensitiveParameter] string $text): bool
    {
        if (!str_contains($text, '.') && 0 === preg_match('/[^\x00-\x7F]/', $text)) {
            return false;
        }
        // Many programs end a link where another script begins: "bad.com" in "bad.comж"
        $latin = self::onlyAscii($text);

        return 0 !== preg_match(self::IPV4, $latin) || self::findsWebAddress($text) || ($latin !== $text && self::findsWebAddress($latin));
    }

    /** The text folded, without its accents, and with a space for every character that still isn't ASCII. */
    private static function onlyAscii(#[\SensitiveParameter] string $text): string
    {
        return self::changed(preg_replace_callback('/[^\x{0}-\x{7F}]/u', static fn(array $m): string => Bytes::inRanges(Bytes::codePoint($m[0]), Data::MARKS) ? '' : ' ', Text::fold($text)));
    }

    private static function findsWebAddress(#[\SensitiveParameter] string $text): bool
    {
        $asItStands = Text::prepareText($text);
        // Not the orders a screen shows a right-to-left text in
        $asItStands->orders = ['fromLeft' => [], 'fromRight' => []];

        return \in_array('web_address', array_column(Text::contactDetails($asItStands, Text::contactAllowances([], [])), 'kind'), true);
    }

    /** A value or fallback as it is written in `$format`. */
    private static function written(#[\SensitiveParameter] string $value, string $format): string
    {
        $plain = self::changed(preg_replace(self::DIRECTIONS, '', $value));
        if ('line' === $format) {
            return trim(self::changed(preg_replace(self::CONTROLS, ' ', $plain)), self::ENDS);
        }
        $lines = self::changed(preg_replace(self::CONTROLS_BUT_TAB_AND_LF, '', str_replace(["\r\n", "\r"], "\n", $plain)));

        // "&" first; nothing else is escaped
        return 'text' === $format ? $lines : str_replace(['&', '<', '>', '"', "'"], ['&amp;', '&lt;', '&gt;', '&quot;', '&#39;'], $lines);
    }

    /** What a pattern made of a text. PHP answers null when a pattern gave up: that must never pass for an empty text. */
    private static function changed(#[\SensitiveParameter] ?string $text): string
    {
        return $text ?? throw new \RuntimeException('A text could not be read.');
    }
}
