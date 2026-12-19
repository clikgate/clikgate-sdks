<?php

declare(strict_types=1);

namespace Clikgate\Messages;

use Clikgate\Signing\Bytes;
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
        $refused = $this->madeLinks($content, $format);

        return self::replace($content, $this->style, fn(string $name, string $whole): string => isset($this->variables[$name]) ? $this->put($name, $format, isset($refused[$name])) : $whole);
    }

    /**
     * The names whose values make a link in this content, together or with the text next to them: "bad" and ".com" in
     * `{{a}}{{b}}`. Their fallbacks take their place in all of it.
     *
     * @return array<string, true>
     */
    private function madeLinks(#[\SensitiveParameter] string $content, string $format): array
    {
        $given = [];
        $marked = self::replace(str_replace(self::MARK, '', $content), $this->style, function (string $name, string $whole) use (&$given): string {
            if (!isset($this->variables[$name])) {
                return $whole;
            }
            if ('text' === $this->variables[$name]->kind && $this->resolved($name)['given']) {
                $given[$name] = true;
            }

            return self::MARK . $name . self::MARK;
        });
        if ([] === $given) {
            return [];
        }
        if ('html' === $format) {
            // `alt` and `title` are left out: each value was judged by itself
            $marked = Html::read($marked)[2];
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
        $refused = [];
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
        return array_map(strval(...), array_keys($this->missing));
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
