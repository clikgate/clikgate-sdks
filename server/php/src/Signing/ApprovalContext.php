<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * What one pass of the approval step works with.
 *
 * @internal
 *
 * @phpstan-import-type ApprovalLinks from Rules
 */
final class ApprovalContext
{
    /** @var \Closure(string, string): void */
    public readonly \Closure $warn;
    /** @var (\Closure(ApprovalRequest): mixed)|null */
    public readonly ?\Closure $callback;

    /**
     * @param list<SigningKey>                            $keys     the keys this request would be signed with: the first signs tokens, any of them verifies one
     * @param array<string, string>                       $env
     * @param array{url: string, secretEnv: string}|null  $webhook
     * @param ApprovalLinks|null                          $links
     * @param callable(string, string): void              $warn
     * @param callable(ApprovalRequest): mixed|null       $callback
     * @param NotifiedMemory|null                         $notified requests a link was already sent for, by this process
     */
    public function __construct(
        public readonly SigningRequest $request,
        public readonly string $digest,
        public readonly array $keys,
        public readonly int $nowSeconds,
        public readonly int $timeoutHours,
        ?callable $callback,
        public readonly ?array $webhook,
        public readonly ?array $links,
        #[\SensitiveParameter]
        array $env,
        public readonly Http $http,
        callable $warn,
        public readonly ?NotifiedMemory $notified = null,
    ) {
        // The environment holds the webhook secrets: kept outside the object's properties
        Hidden::set($this, 'env', $env);
        $this->callback = null === $callback ? null : \Closure::fromCallable($callback);
        $this->warn = \Closure::fromCallable($warn);
    }

    /** @return array<string, string> */
    public function env(): array
    {
        /** @var array<string, string> $env */
        $env = Hidden::get($this, 'env') ?? [];

        return $env;
    }

    /** Reads a secret by the name of its environment variable. */
    public function secret(string $name): ?string
    {
        $value = $this->env()[$name] ?? null;

        return null === $value || '' === $value ? null : $value;
    }

    /** @return array<string, mixed> */
    public function __debugInfo(): array
    {
        return ['request' => $this->request->id, 'digest' => $this->digest];
    }

    /** @return array<string, mixed> */
    public function __serialize(): array
    {
        Hidden::refuseSerialising($this);
    }
}
