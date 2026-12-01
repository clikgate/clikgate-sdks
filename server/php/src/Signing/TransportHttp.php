<?php

declare(strict_types=1);

namespace Clikgate\Signing;

use Clikgate\Http\Transport;

/**
 * {@see Http} over the SDK's own transport, so signing uses the same HTTP stack, proxy and TLS settings as every
 * other call.
 *
 * @internal
 */
final class TransportHttp implements Http
{
    public function __construct(private readonly Transport $transport) {}

    public function request(string $method, string $url, array $headers, ?string $body = null, float $timeout = 10.0): HttpResponse
    {
        $response = $this->transport->send($method, $url, $headers, $body, $timeout);

        return new HttpResponse($response->status, $response->body, $response->headers);
    }
}
