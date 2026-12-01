<?php

declare(strict_types=1);

namespace Clikgate\Signing;

use Clikgate\Http\ResponseTooLargeException;

/**
 * An {@see Http} that stops reading an answer once it is larger than a bound. {@see self::request()} works with any
 * Http: one that can't stop early is read whole, and its answer is then refused when it is too large.
 *
 * @internal
 */
interface BoundedHttp extends Http
{
    /**
     * @param array<string, string> $headers
     *
     * @throws ResponseTooLargeException when the answer has more than `$maxBytes` bytes
     */
    public function requestBounded(string $method, string $url, array $headers, ?string $body, float $timeout, int $maxBytes): HttpResponse;
}
