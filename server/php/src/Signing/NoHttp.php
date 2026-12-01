<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * Used when no HTTP client was given: every call fails.
 *
 * @internal
 */
final class NoHttp implements Http
{
    public function request(string $method, string $url, array $headers, ?string $body = null, float $timeout = 10.0): HttpResponse
    {
        throw new \RuntimeException('no HTTP client was given to the signer');
    }
}
