<?php

declare(strict_types=1);

namespace Clikgate\Signing;

use Clikgate\Http\BoundedTransport;
use Clikgate\Http\ResponseTooLargeException;
use Clikgate\Http\Transport;

/**
 * {@see Http} over the SDK's own transport, so signing uses the same HTTP stack, proxy and TLS settings as every
 * other call.
 *
 * @internal
 */
final class TransportHttp implements BoundedHttp
{
    public function __construct(private readonly Transport $transport) {}

    public function request(string $method, string $url, array $headers, ?string $body = null, float $timeout = 10.0): HttpResponse
    {
        $response = $this->transport->send($method, $url, $headers, $body, $timeout);

        return new HttpResponse($response->status, $response->body, $response->headers);
    }

    public function requestBounded(string $method, string $url, array $headers, ?string $body, float $timeout, int $maxBytes): HttpResponse
    {
        if (!$this->transport instanceof BoundedTransport) {
            // This transport hands over whole answers: the bound is applied once the answer is here
            $response = $this->request($method, $url, $headers, $body, $timeout);
            if (\strlen($response->body) > $maxBytes) {
                throw new ResponseTooLargeException($response->status);
            }

            return $response;
        }
        $response = $this->transport->sendBounded($method, $url, $headers, $body, $timeout, $maxBytes);

        return new HttpResponse($response->status, $response->body, $response->headers);
    }
}
