<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The settings file, `clikgate-signing.yaml`: a small, strict subset of YAML read by this parser and no other,
 * then checked against the one schema. A policy file has to mean the same thing to every SDK, and YAML libraries
 * disagree with each other (`no`, `on`, `010`, anchors, tags), so nothing here is left to a library and nothing
 * is guessed: an unknown setting or a construct outside the subset stops the load, with the line.
 *
 * Nodes: `['scalar', value, line]`, `['list', items, line]`, `['map', entries, line]`.
 *
 * @phpstan-type Node array{kind: string, value?: string, items?: list<array<string, mixed>>, entries?: array<string, array<string, mixed>>, line: int}
 */
final class RulesFile
{
    private const KEY = '/^([A-Za-z_][A-Za-z0-9_]*):(?: ([^\r\n\x{2028}\x{2029}]*))?$/Du';

    /** Cuts a comment off a line: `#` at the start, or after a space, outside quotes. */
    private static function withoutComment(string $text, int $number): string
    {
        $quote = '';
        $length = \strlen($text);
        for ($i = 0; $i < $length; ++$i) {
            $char = $text[$i];
            if ('"' === $quote) {
                if ('\\' === $char) {
                    ++$i;
                } elseif ('"' === $char) {
                    $quote = '';
                }
            } elseif ("'" === $quote) {
                if ("'" === $char) {
                    if ("'" === ($text[$i + 1] ?? null)) {
                        ++$i;
                    } else {
                        $quote = '';
                    }
                }
            } elseif ('"' === $char || "'" === $char) {
                // A quote opens a quoted value only where a value can start
                $before = self::trimEnd(substr($text, 0, $i));
                if ('' === $before || 1 === preg_match('/[:,\[-]$/D', $before)) {
                    $quote = $char;
                }
            } elseif ('#' === $char && (0 === $i || ' ' === $text[$i - 1])) {
                return substr($text, 0, $i);
            }
        }
        if ('' !== $quote) {
            throw new RulesException('a quoted value has no closing quote', $number);
        }

        return $text;
    }

    /** @return list<array{indent: int, text: string, number: int}> */
    private static function lines(string $source): array
    {
        $out = [];
        if (!Bytes::isUtf8($source)) {
            throw new RulesException('the settings must be UTF-8 text');
        }
        if (str_starts_with($source, "\u{FEFF}")) {
            $source = substr($source, 3);
        }
        $raw = explode("\n", $source);
        foreach ($raw as $i => $whole) {
            $number = $i + 1;
            if (str_ends_with($whole, "\r")) {
                $whole = substr($whole, 0, -1);
            }
            $leading = substr($whole, 0, \strlen($whole) - \strlen(self::trimStart($whole)));
            // Indentation is counted the way every implementation counts it: in UTF-16 code units
            $indent = Bytes::utf16Length($leading);
            if (str_contains($leading, "\t")) {
                throw new RulesException('indent with spaces, not tabs', $number);
            }
            $text = self::trimEnd(self::withoutComment(substr($whole, \strlen($leading)), $number));
            if ('' === $text) {
                continue;
            }
            if ('---' === $text) {
                if ([] !== $out) {
                    throw new RulesException('only one document per file', $number);
                }
                continue;
            }
            if ('...' === $text) {
                throw new RulesException('only one document per file', $number);
            }
            $out[] = ['indent' => $indent, 'text' => $text, 'number' => $number];
        }

        return $out;
    }

    private const WHITE = '[\s\x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]';

    /** JavaScript's `trimStart()`. */
    public static function trimStart(string $text): string
    {
        return (string) preg_replace('/^' . self::WHITE . '+/u', '', $text);
    }

    /** JavaScript's `trimEnd()`. */
    public static function trimEnd(string $text): string
    {
        return (string) preg_replace('/' . self::WHITE . '+$/Du', '', $text);
    }

    private static function quoted(string $text, int $number): string
    {
        if (str_starts_with($text, "'")) {
            $end = \strlen($text) - 1;
            $body = substr($text, 1, max(0, $end - 1));
            if ("'" !== $text[$end] || 0 === $end || str_contains(str_replace("''", '', $body), "'")) {
                throw new RulesException('a quoted value must end with its quote and nothing after it', $number);
            }

            return str_replace("''", "'", $body);
        }
        $out = '';
        $length = \strlen($text);
        $i = 1;
        for (; $i < $length; ++$i) {
            $char = $text[$i];
            if ('"' === $char) {
                break;
            }
            if ('\\' !== $char) {
                $out .= $char;
                continue;
            }
            $next = $text[$i + 1] ?? null;
            if ('"' === $next || '\\' === $next || '/' === $next) {
                $out .= $next;
            } elseif ('n' === $next) {
                $out .= "\n";
            } elseif ('t' === $next) {
                $out .= "\t";
            } elseif ('u' === $next && 1 === preg_match('/^[0-9A-Fa-f]{4}$/D', substr($text, $i + 2, 4))) {
                $unit = (int) hexdec(substr($text, $i + 2, 4));
                // A lone surrogate has no UTF-8 form: it becomes U+FFFD, as it would when the text is encoded
                $out .= $unit >= 0xD800 && $unit <= 0xDFFF ? "\u{FFFD}" : Bytes::fromCodePoint($unit);
                $i += 4;
            } else {
                throw new RulesException('in double quotes use only \\" \\\\ \\/ \\n \\t and \\uXXXX', $number);
            }
            ++$i;
        }
        if ($i !== $length - 1) {
            throw new RulesException('a quoted value must end with its quote and nothing after it', $number);
        }

        return $out;
    }

    /** @return array{kind: string, value: string, line: int} */
    private static function scalar(string $text, int $number, bool $inFlow): array
    {
        $first = $text[0];
        if ('"' === $first || "'" === $first) {
            return ['kind' => 'scalar', 'value' => self::quoted($text, $number), 'line' => $number];
        }
        if ('&' === $first || '*' === $first || '!' === $first) {
            throw new RulesException("anchors, aliases and tags aren't supported; put quotes around a value that starts with {$first}", $number);
        }
        if ('|' === $first || '>' === $first) {
            throw new RulesException("text over several lines isn't supported; write the value on one line", $number);
        }
        if ('{' === $first) {
            throw new RulesException("mappings in braces aren't supported; use indented lines (or quotes, for a value that starts with {)", $number);
        }
        if (str_contains('[]},#%@`', $first) || 1 === preg_match('/^[-?:]( |$)/D', $text)) {
            throw new RulesException("put quotes around a value that starts with {$first}", $number);
        }
        if (1 === preg_match('/: |:$/D', $text)) {
            throw new RulesException('put quotes around a value that has a colon followed by a space', $number);
        }
        if ($inFlow && 1 === preg_match('/[\[\]{},]/', $text)) {
            throw new RulesException('put quotes around a list value that has a comma or a bracket in it', $number);
        }

        return ['kind' => 'scalar', 'value' => $text, 'line' => $number];
    }

    /** @return array{kind: string, items: list<array{kind: string, value: string, line: int}>, line: int} */
    private static function flowList(string $text, int $number): array
    {
        if (!str_ends_with($text, ']')) {
            throw new RulesException('a list in brackets must close on the same line', $number);
        }
        $inner = Text::jsTrim(substr($text, 1, -1));
        $items = [];
        if ('' === $inner) {
            return ['kind' => 'list', 'items' => $items, 'line' => $number];
        }
        $length = \strlen($inner);
        $at = 0;
        while ($at <= $length) {
            while (' ' === ($inner[$at] ?? null)) {
                ++$at;
            }
            $end = $at;
            $first = $inner[$at] ?? null;
            if ('"' === $first || "'" === $first) {
                ++$end;
                for (; $end < $length; ++$end) {
                    if ('"' === $first && '\\' === $inner[$end]) {
                        ++$end;
                    } elseif ($inner[$end] === $first) {
                        if ("'" === $first && "'" === ($inner[$end + 1] ?? null)) {
                            ++$end;
                        } else {
                            break;
                        }
                    }
                }
                ++$end;
                $rest = (string) substr($inner, min($end, $length));
                $after = strspn($rest, ' ');
                $found = $after < \strlen($rest);
                if ($found && ',' !== $rest[$after]) {
                    throw new RulesException('a quoted value must end with its quote and nothing after it', $number);
                }
                $items[] = self::scalar(substr($inner, $at, $end - $at), $number, true);
                $end = $found ? $end + $after : $length;
            } else {
                $comma = strpos($inner, ',', $at);
                $end = false === $comma ? $length : $comma;
                $item = Text::jsTrim(substr($inner, $at, $end - $at));
                if ('' === $item) {
                    throw new RulesException('a list has an empty value', $number);
                }
                $items[] = self::scalar($item, $number, true);
            }
            if ($end >= $length) {
                break;
            }
            $at = $end + 1;
            if ('' === Text::jsTrim(substr($inner, $at))) {
                throw new RulesException('a list has an empty value', $number);
            }
        }

        return ['kind' => 'list', 'items' => $items, 'line' => $number];
    }

    /**
     * Parses the text of a settings file. Throws {@see RulesException} with the line of the first problem.
     */
    public static function parse(string $yaml): Rules
    {
        $parser = new RulesYaml(self::lines($yaml));

        return RulesSchema::build($parser->document(), 'sha256:' . hash('sha256', $yaml));
    }

    /**
     * The settings in use: from the text of a file, from an array of the same shape, or the built-in rules when
     * nothing is given.
     *
     * @param string|array<string, mixed>|null $input
     */
    public static function load(string|array|null $input): Rules
    {
        if (null === $input) {
            return RulesSchema::build(['kind' => 'map', 'entries' => [], 'line' => 0], 'built-in');
        }
        if (\is_string($input)) {
            return self::parse($input);
        }

        return RulesSchema::build(self::fromArray($input, ''), 'sha256:' . hash('sha256', JsonObject::encode($input)));
    }

    /** The built-in rules: what applies when no settings file is given. */
    public static function defaults(): Rules
    {
        return self::load(null);
    }

    /**
     * Turns settings given in code into the same tree the file parser makes.
     *
     * @return array<string, mixed>
     */
    private static function fromArray(mixed $value, string $path): array
    {
        if (\is_string($value)) {
            return ['kind' => 'scalar', 'value' => $value, 'line' => 0];
        }
        if (\is_bool($value)) {
            return ['kind' => 'scalar', 'value' => $value ? 'true' : 'false', 'line' => 0];
        }
        if (\is_int($value) && abs($value) <= Canonical::MAX_INTEGER) {
            return ['kind' => 'scalar', 'value' => (string) $value, 'line' => 0];
        }
        if (\is_array($value) && array_is_list($value)) {
            $items = [];
            foreach ($value as $index => $item) {
                $items[] = self::fromArray($item, "{$path}[{$index}]");
            }

            return ['kind' => 'list', 'items' => $items, 'line' => 0];
        }
        if (\is_array($value) || $value instanceof \stdClass || $value instanceof JsonObject) {
            $entries = [];
            foreach ($value instanceof JsonObject ? $value : (array) $value as $key => $item) {
                if (null !== $item) {
                    $key = (string) $key;
                    $entries[$key] = self::fromArray($item, '' === $path ? $key : "{$path}.{$key}");
                }
            }

            return ['kind' => 'map', 'entries' => $entries, 'line' => 0];
        }

        throw new RulesException("\"{$path}\" must be text, a whole number, true or false, a list or an object");
    }

    /**
     * @internal for the parser
     *
     * @return array<string, mixed>
     */
    public static function scalarNode(string $text, int $number): array
    {
        return self::scalar($text, $number, false);
    }

    /**
     * @internal for the parser
     *
     * @return array<string, mixed>
     */
    public static function flowNode(string $text, int $number): array
    {
        return self::flowList($text, $number);
    }

    public static function keyPattern(): string
    {
        return self::KEY;
    }
}
