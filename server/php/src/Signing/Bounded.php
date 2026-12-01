<?php

declare(strict_types=1);

namespace Clikgate\Signing;

use Clikgate\Http\ResponseTooLargeException;

/** @internal One call with a bound on its answer, through any {@see Http}. */
final class Bounded
{
    /**
     * @param array<string, string> $headers
     *
     * @throws ResponseTooLargeException when the answer has more than `$maxBytes` bytes
     */
    public static function request(Http $http, string $method, string $url, array $headers, ?string $body, float $timeout, int $maxBytes): HttpResponse
    {
        if ($http instanceof BoundedHttp) {
            return $http->requestBounded($method, $url, $headers, $body, $timeout, $maxBytes);
        }
        $response = $http->request($method, $url, $headers, $body, $timeout);
        if (\strlen($response->body) > $maxBytes) {
            throw new ResponseTooLargeException($response->status);
        }

        return $response;
    }
}
