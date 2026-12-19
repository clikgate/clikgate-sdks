<?php

declare(strict_types=1);

namespace Clikgate\Connectors;

/** @internal One `POST` to a provider. */
final class Ask
{
    /**
     * @param array<string, string> $headers names in lower case
     * @param float                 $timeout seconds, for the whole call
     */
    public function __construct(
        #[\SensitiveParameter]
        public readonly string $url,
        #[\SensitiveParameter]
        public readonly array $headers,
        #[\SensitiveParameter]
        public readonly string $body,
        public readonly float $timeout,
    ) {}
}
