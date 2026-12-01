<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * Keeps secret values (secret keys, the request key, the API key, the environment, vault credentials) outside the
 * objects that use them. No `var_dump`, `print_r`, `var_export`, `(array)` cast, `json_encode` or `serialize` of
 * those objects can show what isn't one of their properties.
 *
 * @internal
 */
final class Hidden
{
    /** @var \WeakMap<object, array<string, mixed>>|null */
    private static ?\WeakMap $values = null;

    private function __construct() {}

    public static function set(object $owner, string $name, #[\SensitiveParameter] mixed $value): void
    {
        self::$values ??= new \WeakMap();
        $all = self::$values[$owner] ?? [];
        $all[$name] = $value;
        self::$values[$owner] = $all;
    }

    public static function get(object $owner, string $name): mixed
    {
        return (self::$values[$owner] ?? [])[$name] ?? null;
    }

    public static function string(object $owner, string $name): string
    {
        $value = self::get($owner, $name);
        if (!\is_string($value)) {
            throw new \LogicException("no {$name} is set");
        }

        return $value;
    }

    public static function closure(object $owner, string $name): \Closure
    {
        $value = self::get($owner, $name);
        if (!$value instanceof \Closure) {
            throw new \LogicException("no {$name} is set");
        }

        return $value;
    }

    /** For `__serialize` of an object that holds a secret: it is never serialised. */
    public static function refuseSerialising(object $owner): never
    {
        throw new \LogicException(\sprintf('%s holds a secret and is never serialised', $owner::class));
    }
}
