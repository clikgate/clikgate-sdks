<?php

declare(strict_types=1);

namespace Clikgate\Messages;

use Clikgate\Signing\Bytes;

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
    private const HOLDS_LINK = '~://|www\.~i';
    private const DIRECTIONS = '/[\x{202A}-\x{202E}\x{2066}-\x{2069}]/u';
    private const CONTROLS = '/[\x{0}-\x{1F}\x{7F}-\x{9F}\x{2028}\x{2029}]++/u';
    private const CONTROLS_BUT_TAB_AND_LF = '/[\x{0}-\x{8}\x{B}-\x{1F}\x{7F}-\x{9F}\x{2028}\x{2029}]++/u';

    /** @var array<string, Variable> */
    private array $variables = [];
    /** @var array<string, string|null> */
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
        return self::replace($content, $this->style, fn(string $name, string $whole): string => isset($this->variables[$name]) ? $this->put($name, $format) : $whole);
    }

    /** One variable, as one line. */
    public function value(string $name): string
    {
        return $this->put($name, 'line');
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
            $out[$item->name] = $this->put($item->name, 'line');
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

    private function put(string $name, string $format): string
    {
        if (!\array_key_exists($name, $this->resolved)) {
            $variable = $this->variables[$name];
            $this->resolved[$name] = self::usable('server' === $variable->source ? ($this->values[$name] ?? null) : $variable->value, $variable->kind)
                ?? ('link' === $variable->kind ? null : $variable->fallback);
        }
        $value = $this->resolved[$name];
        if (null === $value) {
            $this->missing[$name] = true;

            return '';
        }

        return self::written($value, $format);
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
        // What the cleaning takes away must not have hidden a link ("www", a direction mark, ".")
        if (self::holdsLink(self::changed(preg_replace([self::DIRECTIONS, self::CONTROLS], '', $text)))) {
            return null;
        }

        return '' === self::written($text, 'line') ? null : $text;
    }

    private static function holdsLink(#[\SensitiveParameter] string $text): bool
    {
        return 0 !== preg_match(self::HOLDS_LINK, $text);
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
