<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * A JSON object with text keys, as the strict reader returns it. PHP arrays turn keys such as "10" into integers
 * and can't tell `{}` from `[]`, so objects get their own type; lists stay PHP lists.
 *
 * Iterating yields the keys as text, in the order every implementation of the core uses: keys that are array
 * indexes ("0", "1", "10") first, in numeric order, then the others in the order they were added.
 *
 * @implements \IteratorAggregate<string, mixed>
 * @implements \ArrayAccess<string, mixed>
 */
final class JsonObject implements \IteratorAggregate, \ArrayAccess, \Countable
{
    /** @var array<array-key, mixed> */
    private array $items = [];

    /**
     * @param iterable<array-key, mixed> $items
     */
    public function __construct(iterable $items = [])
    {
        foreach ($items as $key => $value) {
            $this->items[(string) $key] = $value;
        }
    }

    public function has(string $key): bool
    {
        return \array_key_exists($key, $this->items);
    }

    public function get(string $key): mixed
    {
        return $this->items[$key] ?? null;
    }

    public function set(string $key, mixed $value): void
    {
        $this->items[$key] = $value;
    }

    /**
     * The keys, in iteration order.
     *
     * @return list<string>
     */
    public function keys(): array
    {
        $indexes = [];
        $others = [];
        foreach (array_keys($this->items) as $key) {
            $key = (string) $key;
            if (1 === preg_match('/^(0|[1-9][0-9]{0,9})$/D', $key) && (int) $key < 4294967295) {
                $indexes[] = $key;
            } else {
                $others[] = $key;
            }
        }
        usort($indexes, static fn(string $a, string $b): int => (int) $a <=> (int) $b);

        return [...$indexes, ...$others];
    }

    /** @return \Generator<string, mixed> */
    public function getIterator(): \Generator
    {
        foreach ($this->keys() as $key) {
            yield $key => $this->items[$key];
        }
    }

    public function count(): int
    {
        return \count($this->items);
    }

    public function offsetExists(mixed $offset): bool
    {
        return \array_key_exists((string) $offset, $this->items);
    }

    public function offsetGet(mixed $offset): mixed
    {
        return $this->items[(string) $offset] ?? null;
    }

    public function offsetSet(mixed $offset, mixed $value): void
    {
        $this->items[(string) $offset] = $value;
    }

    public function offsetUnset(mixed $offset): void
    {
        unset($this->items[(string) $offset]);
    }

    /**
     * Plain PHP data: objects as arrays with text keys, lists as lists, decimals as their text.
     *
     * @return array<string, mixed>
     */
    public function toArray(): array
    {
        $out = [];
        foreach ($this as $key => $value) {
            $out[$key] = self::plain($value);
        }

        return $out;
    }

    public static function plain(mixed $value): mixed
    {
        if ($value instanceof self) {
            return $value->toArray();
        }
        if ($value instanceof Decimal) {
            return $value->text;
        }
        if (\is_array($value)) {
            return array_map(self::plain(...), $value);
        }

        return $value;
    }

    /**
     * Turns what `json_decode()` returns (objects as `stdClass`) into the core's values: objects as
     * {@see JsonObject}, whole numbers as integers.
     */
    public static function fromDecoded(mixed $value): mixed
    {
        if ($value instanceof \stdClass) {
            $out = new self();
            foreach (get_object_vars($value) as $key => $item) {
                $out->set((string) $key, self::fromDecoded($item));
            }

            return $out;
        }
        if (\is_array($value)) {
            return array_values(array_map(self::fromDecoded(...), $value));
        }
        // JSON has one kind of number: 1.0 and 1e2 are the whole numbers 1 and 100
        if (\is_float($value) && is_finite($value) && floor($value) === $value && abs($value) <= 9007199254740991.0) {
            return (int) $value;
        }

        return $value;
    }

    /**
     * Any object-like value (a {@see JsonObject}, a `stdClass`, an associative array) as the core's values, for
     * input given in code.
     */
    public static function from(mixed $value): mixed
    {
        if ($value instanceof self) {
            return $value;
        }
        if ($value instanceof \stdClass) {
            return self::fromDecoded($value);
        }
        if (\is_array($value)) {
            if (array_is_list($value)) {
                return array_map(self::from(...), $value);
            }
            $out = new self();
            foreach ($value as $key => $item) {
                $out->set((string) $key, self::from($item));
            }

            return $out;
        }

        return $value;
    }

    /** Reads JSON text with an ordinary JSON reader (for requests, never for a document that is signed). */
    public static function decode(string $json): mixed
    {
        return self::fromDecoded(json_decode($json, false, 512, \JSON_THROW_ON_ERROR));
    }

    /** JSON text of plain data, without escaped slashes or Unicode, as the core writes its answers. */
    public static function encode(mixed $value): string
    {
        return json_encode(self::forJson($value), \JSON_UNESCAPED_SLASHES | \JSON_UNESCAPED_UNICODE | \JSON_UNESCAPED_LINE_TERMINATORS | \JSON_THROW_ON_ERROR);
    }

    private static function forJson(mixed $value): mixed
    {
        if ($value instanceof self) {
            $out = new \stdClass();
            foreach ($value as $key => $item) {
                $out->{$key} = self::forJson($item);
            }

            return $out;
        }
        if ($value instanceof Decimal) {
            return (float) $value->text;
        }
        if (\is_array($value)) {
            if (array_is_list($value)) {
                return array_map(self::forJson(...), $value);
            }
            $out = new \stdClass();
            foreach ($value as $key => $item) {
                $out->{(string) $key} = self::forJson($item);
            }

            return $out;
        }

        return $value;
    }
}
