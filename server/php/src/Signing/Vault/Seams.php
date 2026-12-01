<?php

declare(strict_types=1);

namespace Clikgate\Signing\Vault;

use Clikgate\Signing\Hidden;
use Clikgate\Signing\Http;
use Clikgate\Signing\HttpResponse;
use Clikgate\Signing\JsonObject;

/**
 * What the key vault adapters share: the network, the environment, the clock and file reading.
 *
 * @internal
 */
final class Seams
{
    /** @var \Closure(): int */
    public readonly \Closure $now;
    /** @var \Closure(string): string */
    public readonly \Closure $readFile;

    /**
     * @param array<string, string>  $env
     * @param callable(): int        $now      milliseconds since 1970
     * @param callable(string): string $readFile
     */
    public function __construct(public readonly Http $http, #[\SensitiveParameter] array $env, callable $now, callable $readFile)
    {
        // The environment holds credentials: kept outside the object's properties
        Hidden::set($this, 'env', $env);
        $this->now = \Closure::fromCallable($now);
        $this->readFile = \Closure::fromCallable($readFile);
    }

    /** @return array<string, string> */
    public function env(): array
    {
        /** @var array<string, string> $env */
        $env = Hidden::get($this, 'env') ?? [];

        return $env;
    }

    /** @return array<string, mixed> */
    public function __debugInfo(): array
    {
        return [];
    }

    /** @return array<string, mixed> */
    public function __serialize(): array
    {
        Hidden::refuseSerialising($this);
    }

    /** The JSON object of an answer, or a {@see VaultException} that names the vault's own short reason. */
    public static function json(HttpResponse $response, string $what): JsonObject
    {
        if ($response->status < 200 || $response->status >= 300) {
            $reason = '';
            $body = $response->json();
            if ($body instanceof JsonObject) {
                $error = $body->get('error');
                $found = $error instanceof JsonObject ? ($error->get('status') ?? $error->get('code')) : null;
                $found ??= $body->get('__type') ?? '';
                $reason = \is_string($found) ? ' (' . substr($found, 0, 80) . ')' : '';
            }
            throw new VaultException("{$what} answered {$response->status}{$reason}");
        }
        $value = $response->json();
        if ($value instanceof JsonObject) {
            return $value;
        }

        throw new VaultException("{$what} didn't answer JSON");
    }

    /**
     * A cache for a token or credentials: asks again shortly before `expiresAt` (milliseconds).
     *
     * @template T
     *
     * @param callable(): array{value: T, expiresAt: int} $load
     *
     * @return \Closure(): T
     */
    public function cached(callable $load, int $marginMs = 120_000): \Closure
    {
        $held = null;
        $now = $this->now;

        return static function () use (&$held, $load, $now, $marginMs): mixed {
            if (null !== $held && $now() < $held['expiresAt'] - $marginMs) {
                return $held['value'];
            }
            $held = $load();

            return $held['value'];
        };
    }
}
