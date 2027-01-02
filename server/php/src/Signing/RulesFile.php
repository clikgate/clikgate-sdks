<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The settings file, `clikgate-signing.yaml`: a small, strict subset of YAML read by this parser and no other,
 * then checked against the one schema. A policy file has to mean the same thing to every SDK, and YAML libraries
 * disagree with each other (`no`, `on`, `010`, anchors, tags), so nothing here is left to a library and nothing
 * is guessed: an unknown setting or a construct outside the subset stops the load, with the line. The file is
 * read as bytes, and bytes that aren't UTF-8 stop the load.
 *
 * Nodes: `['scalar', value, line]`, `['list', items, line]`, `['map', entries, line]`.
 *
 * @phpstan-type Node array{kind: string, value?: string, items?: list<array<string, mixed>>, entries?: array<string, array<string, mixed>>, line: int}
 */
final class RulesFile
{
    private const KEY = '/^([A-Za-z_][A-Za-z0-9_]*):(?: ([^\r\n\x{2028}\x{2029}]*))?$/Du';

    /**
     * Takes anything that could be a key out of a message: a secret key or a request key, whole or in part; the
     * body of a key that was parted from its prefix (a run of 40 or more of the characters a key is written in,
     * `a` to `z` and `2` to `7`); and any unbroken run of more than 60 characters. Every configuration error goes
     * through this, so a key put into the wrong setting or variable is never repeated in an error, a log line or a
     * crash report.
     */
    public static function redact(string $message): string
    {
        $message = (string) preg_replace_callback('/[a-z2-7]{40,}/', static fn(array $run): string => substr($run[0], 0, 4) . "\u{2026}", self::redactKeys($message));
        // A run ends at a space, a tab, a line break or a quote mark, and its length is counted in code points
        $unicode = Bytes::isUtf8($message);

        return (string) preg_replace_callback(
            $unicode ? '/[^ \t\r\n"\'`]{61,}/u' : '/[^ \t\r\n"\'`]{61,}/',
            static fn(array $run): string => ($unicode ? Bytes::firstCodePoints($run[0], 12) : substr($run[0], 0, 12)) . "\u{2026}",
            $message,
        );
    }

    /**
     * The first half of {@see redact()}: a secret key or a request key, whole or in part, becomes its prefix and
     * `…`. For a text that is known not to be a key, such as the path of a settings file that was read: a path is
     * not a secret, and is shown whole however long it is.
     */
    public static function redactKeys(string $text): string
    {
        return (string) preg_replace('/cg(sk|rk)_[A-Za-z0-9_]*/', "cg\$1_\u{2026}", $text);
    }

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
                $before = rtrim(substr($text, 0, $i), " \t");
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
        // A byte order mark at the very start is passed over
        if (str_starts_with($source, "\u{FEFF}")) {
            $source = substr($source, 3);
        }
        foreach (explode("\n", $source) as $i => $whole) {
            $number = $i + 1;
            if (str_ends_with($whole, "\r")) {
                $whole = substr($whole, 0, -1);
            }
            $indent = strspn($whole, ' ');
            $text = rtrim(self::withoutComment(substr($whole, $indent), $number), " \t");
            if ('' === $text) {
                continue;
            }
            // Only U+0020 indents. A tab, or any other kind of space, at the start of a line stops the load
            $first = Bytes::codePoint($text);
            if (0x09 === $first || Bytes::inRanges($first, Data::OTHER_SPACES)) {
                throw new RulesException('indent with spaces, not tabs or other kinds of space', $number);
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

    private static function quoted(string $text, int $number): string
    {
        if (str_starts_with($text, "'")) {
            $end = \strlen($text) - 1;
            $body = substr($text, 1, max(0, $end - 1));
            // Inside single quotes a quote is written twice; a single one would end the value early
            if ("'" !== $text[$end] || 0 === $end || str_contains(str_replace("''", '', $body), "'")) {
                throw new RulesException('a quoted value must end with its quote and nothing after it', $number);
            }

            return str_replace("''", "'", $body);
        }
        $out = '';
        $length = \strlen($text);
        // An escape for the first half of a pair waits for an escape for its second half; anything else breaks it
        $high = null;
        $broken = false;
        $i = 1;
        for (; $i < $length; ++$i) {
            $char = $text[$i];
            if ('"' === $char) {
                break;
            }
            $unit = null;
            if ('\\' === $char && 'u' === ($text[$i + 1] ?? null) && 1 === preg_match('/^[0-9A-Fa-f]{4}$/D', substr($text, $i + 2, 4))) {
                $unit = (int) hexdec(substr($text, $i + 2, 4));
            }
            if (null !== $high && (null === $unit || $unit < 0xDC00 || $unit > 0xDFFF)) {
                $broken = true;
                $high = null;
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
            } elseif (null !== $unit) {
                if (null !== $high) {
                    $out .= Bytes::fromCodePoint(0x10000 + (($high - 0xD800) << 10) + ($unit - 0xDC00));
                    $high = null;
                } elseif ($unit >= 0xD800 && $unit <= 0xDBFF) {
                    $high = $unit;
                } elseif ($unit >= 0xDC00 && $unit <= 0xDFFF) {
                    $broken = true;
                } else {
                    $out .= Bytes::fromCodePoint($unit);
                }
                $i += 4;
            } else {
                throw new RulesException('in double quotes use only \\" \\\\ \\/ \\n \\t and \\uXXXX', $number);
            }
            ++$i;
        }
        if ($i !== $length - 1) {
            throw new RulesException('a quoted value must end with its quote and nothing after it', $number);
        }
        if ($broken || null !== $high) {
            throw new RulesException('a \\uXXXX escape for half of a pair needs its other half', $number);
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
        $inner = Bytes::trimSpaces(substr($text, 1, -1));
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
                $item = Bytes::trimSpaces(substr($inner, $at, $end - $at));
                if ('' === $item) {
                    throw new RulesException('a list has an empty value', $number);
                }
                $items[] = self::scalar($item, $number, true);
            }
            if ($end >= $length) {
                break;
            }
            $at = $end + 1;
            if ('' === Bytes::trimSpaces(substr($inner, $at))) {
                throw new RulesException('a list has an empty value', $number);
            }
        }

        return ['kind' => 'list', 'items' => $items, 'line' => $number];
    }

    /**
     * Parses a settings file from its bytes. Throws {@see RulesException} with the line of the first problem; bytes
     * that aren't UTF-8 stop the load.
     */
    public static function parse(string $yaml): Rules
    {
        if (!Bytes::isUtf8($yaml)) {
            throw new RulesException('the settings must be UTF-8 text');
        }
        $parser = new RulesYaml(self::lines($yaml));

        return RulesSchema::build($parser->document(), 'sha256:' . hash('sha256', $yaml));
    }

    /**
     * The settings in use: from the text of a file, from settings given in code (an array, a `stdClass` or a
     * {@see JsonObject} of the file's shape), or the built-in rules when nothing is given. In settings given in
     * code a value that is null is a setting that wasn't given. Their name is `sha256:` and the SHA-256 of their
     * canonical JSON, without what is null, so the same settings have the same name in every SDK.
     *
     * @param string|array<array-key, mixed>|\stdClass|JsonObject|null $input
     */
    public static function load(string|array|\stdClass|JsonObject|null $input): Rules
    {
        if (null === $input) {
            return RulesSchema::build(['kind' => 'map', 'entries' => [], 'line' => 0], 'built-in');
        }
        if (\is_string($input)) {
            return self::parse($input);
        }
        // An empty array is an empty group of settings
        $given = [] === $input ? new JsonObject() : JsonObject::from($input);
        // Checked first, so that the digest is only ever made of settings that read; then named by the canonical
        // JSON of what was given, which is the same text in every SDK
        $tree = self::fromValue($given, '');
        RulesSchema::build($tree, '');
        try {
            $written = Canonical::canonicalize(self::given($given));
        } catch (CanonicalException) {
            throw new RulesException('the settings hold a value that has no canonical form (a control character, or half of a pair)');
        }

        return RulesSchema::build($tree, 'sha256:' . hash('sha256', $written));
    }

    /** The built-in rules: what applies when no settings file is given. */
    public static function defaults(): Rules
    {
        return self::load(null);
    }

    /** A whole number, from an integer or a float that holds one (JSON can't tell them apart). */
    private static function wholeNumber(mixed $value): ?int
    {
        if (\is_int($value)) {
            return abs($value) <= Canonical::MAX_INTEGER ? $value : null;
        }
        if (\is_float($value) && is_finite($value) && floor($value) === $value && abs($value) <= Canonical::MAX_INTEGER) {
            return (int) $value;
        }

        return null;
    }

    /** Settings given in code without what wasn't given. */
    private static function given(mixed $value): mixed
    {
        if ($value instanceof JsonObject) {
            $out = new JsonObject();
            foreach ($value as $key => $item) {
                if (null !== $item) {
                    $out->set($key, self::given($item));
                }
            }

            return $out;
        }
        if (\is_array($value)) {
            return array_values(\array_map(self::given(...), array_filter($value, static fn(mixed $item): bool => null !== $item)));
        }

        return self::wholeNumber($value) ?? $value;
    }

    /**
     * Turns settings given in code into the same tree the file parser makes.
     *
     * @return array<string, mixed>
     */
    private static function fromValue(mixed $value, string $path): array
    {
        if (\is_string($value)) {
            return ['kind' => 'scalar', 'value' => $value, 'line' => 0];
        }
        if (\is_bool($value)) {
            return ['kind' => 'scalar', 'value' => $value ? 'true' : 'false', 'line' => 0];
        }
        $number = self::wholeNumber($value);
        if (null !== $number) {
            return ['kind' => 'scalar', 'value' => (string) $number, 'line' => 0];
        }
        if (\is_array($value)) {
            $items = [];
            foreach (array_values(array_filter($value, static fn(mixed $item): bool => null !== $item)) as $index => $item) {
                $items[] = self::fromValue($item, "{$path}[{$index}]");
            }

            return ['kind' => 'list', 'items' => $items, 'line' => 0];
        }
        if ($value instanceof JsonObject) {
            $entries = [];
            foreach ($value as $key => $item) {
                // A setting that is null is a setting that wasn't given
                if (null !== $item) {
                    $entries[$key] = self::fromValue($item, '' === $path ? $key : "{$path}.{$key}");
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
