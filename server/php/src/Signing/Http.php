<?php

declare(strict_types=1);

namespace Clikgate\Signing;

/**
 * The one HTTP call the signing core needs: one request, no redirects, a timeout for the whole call. The SDK
 * passes its own transport (with its proxy and TLS settings); tests pass a fake.
 */
interface Http
{
    /**
     * @param array<string, string> $headers
     *
     * @throws \Throwable when the network fails
     */
    public function request(string $method, string $url, array $headers, ?string $body = null, float $timeout = 10.0): HttpResponse;
}
