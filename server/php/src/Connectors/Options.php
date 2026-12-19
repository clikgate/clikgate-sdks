<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

use Clikgate\Exception\ConfigurationException;
use Clikgate\Signing\Bytes;

/**
 * Reads a connector's options: everything that can be wrong is said when the connector is made, by the option's name
 * and never with its value. The options are taken out by name; {@see done()} refuses what is left.
 *
 * @internal
 */
final class Options
{
    private const DEFAULT_TIMEOUT = 10.0;
    private const MAX_TIMEOUT = 15;
    private const ADDRESS = '~\A(?:(https?)://)?(\[[0-9A-Fa-f:.]{2,45}\]|[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)(?::([0-9]{1,5}))?/?\z~i';

    /** @var array<string, true> */
    private array $known = [];

    /** @param array<array-key, mixed> $given */
    public function __construct(private readonly string $connector, #[\SensitiveParameter] private readonly array $given) {}

    public function refuse(string $param, string $message): never
    {
        throw new ConfigurationException("Connectors::{$this->connector}(): {$message}", 'invalid_option', param: $param);
    }

    /** The option as it was given; null when it wasn't. */
    public function raw(string $name): mixed
    {
        $this->known[$name] = true;

        return $this->given[$name] ?? null;
    }

    public function optional(string $name, ?string $pattern = null): ?string
    {
        $value = $this->raw($name);
        if (null === $value) {
            return null;
        }
        if (!\is_string($value) || '' === trim($value) || !Bytes::isUtf8($value) || 1 === preg_match('/[\x00-\x1F\x7F]/', $value)) {
            $this->refuse($name, "{$name} must be a text that isn't empty.");
        }
        if (null !== $pattern && 1 !== preg_match($pattern, $value)) {
            $this->refuse($name, "{$name} doesn't look right.");
        }

        return $value;
    }

    public function text(string $name, ?string $pattern = null): string
    {
        return $this->optional($name, $pattern) ?? $this->refuse($name, "{$name} is missing.");
    }

    /** @param non-empty-list<string> $values the first one is the default */
    public function oneOf(string $name, array $values): string
    {
        $value = $this->raw($name) ?? $values[0];
        if (!\is_string($value) || !\in_array($value, $values, true)) {
            $this->refuse($name, "{$name} must be '" . implode("' or '", $values) . "'.");
        }

        return $value;
    }

    public function fn(string $name): ?\Closure
    {
        $value = $this->raw($name);
        if (null === $value) {
            return null;
        }

        return \is_callable($value) ? \Closure::fromCallable($value) : $this->refuse($name, "{$name} must be a function.");
    }

    /** Seconds. */
    public function timeout(): float
    {
        $value = $this->raw('timeout') ?? self::DEFAULT_TIMEOUT;
        if ((!\is_int($value) && !\is_float($value)) || !($value > 0) || $value > self::MAX_TIMEOUT) {
            $this->refuse('timeout', 'timeout must be more than 0 and at most ' . self::MAX_TIMEOUT . ' seconds.');
        }

        return (float) $value;
    }

    /** The address of an account's own API: https, a host, and nothing else. */
    public function baseUrl(string $name): string
    {
        if (1 !== preg_match(self::ADDRESS, $this->text($name), $m)) {
            $this->refuse($name, "{$name} must be an https address with a host and nothing after it.");
        }
        $scheme = '' === $m[1] ? 'https' : Bytes::asciiLower($m[1]);
        $host = Bytes::asciiLower($m[2]);
        if ('https' !== $scheme && !\in_array($host, ['localhost', '127.0.0.1', '[::1]'], true)) {
            $this->refuse($name, "{$name} must be an https address.");
        }
        $port = (int) ($m[3] ?? 0);
        if ($port > 65_535) {
            $this->refuse($name, "{$name} must be an https address.");
        }

        return "{$scheme}://{$host}" . (0 === $port || ('https' === $scheme ? 443 : 80) === $port ? '' : ":{$port}");
    }

    public function done(): void
    {
        foreach (array_keys($this->given) as $name) {
            if (!isset($this->known[$name])) {
                $shown = 1 === preg_match('/\A[A-Za-z0-9_]{1,40}\z/', (string) $name) ? (string) $name : 'of that name';
                $this->refuse((string) $name, "there is no option {$shown}. Known: " . implode(', ', array_keys($this->known)) . '.');
            }
        }
    }

    /** @return array<string, mixed> */
    public function __debugInfo(): array
    {
        return ['connector' => $this->connector];
    }
}
