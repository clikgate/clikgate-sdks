<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The block structure of the settings file's YAML subset: settings grouped by indentation, and lists.
 *
 * @internal
 */
final class RulesYaml
{
    private int $at = 0;

    /**
     * @param list<array{indent: int, text: string, number: int}> $all
     */
    public function __construct(private readonly array $all) {}

    /** @return array<string, mixed> */
    public function document(): array
    {
        if ([] === $this->all) {
            return ['kind' => 'map', 'entries' => [], 'line' => 0];
        }
        $first = $this->all[0];
        if (0 !== $first['indent']) {
            throw new RulesException("the first setting can't be indented", $first['number']);
        }
        $node = $this->block(0);
        if ($this->at < \count($this->all)) {
            throw new RulesException('this line is indented less than the lines above it allow', $this->all[$this->at]['number']);
        }

        return $node;
    }

    private static function isItem(string $text): bool
    {
        return '-' === $text || str_starts_with($text, '- ');
    }

    /** @return array<string, mixed> */
    private function block(int $indent): array
    {
        return self::isItem($this->all[$this->at]['text']) ? $this->list($indent) : $this->map($indent);
    }

    /** @return array<string, mixed> */
    private function list(int $indent): array
    {
        $items = [];
        $start = $this->all[$this->at]['number'];
        while ($this->at < \count($this->all)) {
            $line = $this->all[$this->at];
            if ($line['indent'] < $indent) {
                break;
            }
            if ($line['indent'] > $indent) {
                throw new RulesException('this line is indented more than the list it is in', $line['number']);
            }
            if (!self::isItem($line['text'])) {
                break;
            }
            $value = Bytes::trimSpaces(substr($line['text'], 1));
            if ('' === $value) {
                throw new RulesException('a list has an empty value', $line['number']);
            }
            if (1 === preg_match(RulesFile::keyPattern(), $value) || str_starts_with($value, '- ') || str_starts_with($value, '[')) {
                throw new RulesException('lists hold plain values, one per line', $line['number']);
            }
            $items[] = RulesFile::scalarNode($value, $line['number']);
            ++$this->at;
        }

        return ['kind' => 'list', 'items' => $items, 'line' => $start];
    }

    /** @return array<string, mixed> */
    private function map(int $indent): array
    {
        $entries = [];
        $start = $this->all[$this->at]['number'];
        while ($this->at < \count($this->all)) {
            $line = $this->all[$this->at];
            if ($line['indent'] < $indent) {
                break;
            }
            if ($line['indent'] > $indent) {
                throw new RulesException('this line is indented more than the lines above it', $line['number']);
            }
            if (1 !== preg_match(RulesFile::keyPattern(), $line['text'], $match)) {
                if (self::isItem($line['text'])) {
                    throw new RulesException('a list item where a setting was expected', $line['number']);
                }
                throw new RulesException('expected "name: value"', $line['number']);
            }
            $key = $match[1];
            if (\array_key_exists($key, $entries)) {
                throw new RulesException("\"{$key}\" is set twice", $line['number']);
            }
            $value = Bytes::trimSpaces($match[2] ?? '');
            ++$this->at;
            if ('' !== $value) {
                $entries[$key] = str_starts_with($value, '[') ? RulesFile::flowNode($value, $line['number']) : RulesFile::scalarNode($value, $line['number']);
                continue;
            }
            $next = $this->all[$this->at] ?? null;
            if (null !== $next && $next['indent'] > $indent) {
                $entries[$key] = $this->block($next['indent']);
            } elseif (null !== $next && $next['indent'] === $indent && self::isItem($next['text'])) {
                $entries[$key] = $this->list($indent);
            } else {
                throw new RulesException("\"{$key}\" has no value", $line['number']);
            }
        }

        return ['kind' => 'map', 'entries' => $entries, 'line' => $start];
    }
}
