<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * What one pass of the approval step works with.
 *
 * @internal
 */
final class ApprovalContext
{
    /** @var \Closure(string, string): void */
    public readonly \Closure $warn;
    /** @var (\Closure(array<string, mixed>): mixed)|null */
    public readonly ?\Closure $callback;

    /**
     * @param list<SigningKey>                                                     $keys    the keys this request would be signed with: the first signs tokens
     * @param array<string, string>                                                $env
     * @param array{url: string, secretEnv: string}|null                           $webhook
     * @param array{baseUrl: string, slackWebhookEnv: ?string, notifyWebhook: ?string}|null $links
     * @param callable(string, string): void                                       $warn
     * @param callable(array<string, mixed>): mixed|null                           $callback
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

    /** @return array<string, mixed> */
    public function __serialize(): array
    {
        Hidden::refuseSerialising($this);
    }
}
