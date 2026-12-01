<?php

declare(strict_types=1);

namespace Clikgate\Http;

use Clikgate\Exception\ClikgateNetworkException;
use Clikgate\Exception\ClikgateTimeoutException;

/**
 * @internal A transport that can stop reading an answer once it is larger than a bound, so that a large answer
 * never has to be held in memory.
 */
interface BoundedTransport extends Transport
{
    /**
     * @param array<string, string> $headers
     *
     * @throws ClikgateNetworkException|ClikgateTimeoutException
     * @throws ResponseTooLargeException when the answer has more than `$maxBytes` bytes (null: no bound)
     */
    public function sendBounded(string $method, string $url, array $headers, ?string $body, float $timeout, ?int $maxBytes): RawResponse;
}
