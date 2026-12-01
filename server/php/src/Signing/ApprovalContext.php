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
        public readonly array $env,
        public readonly Http $http,
        callable $warn,
    ) {
        $this->callback = null === $callback ? null : \Closure::fromCallable($callback);
        $this->warn = \Closure::fromCallable($warn);
    }
}
